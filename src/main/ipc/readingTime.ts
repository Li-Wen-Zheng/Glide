import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import type { OpenDialogOptions, SaveDialogOptions } from 'electron'
import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  allocateUniqueFileNames,
  buildBookExportMarkdown,
  safeExportFileName
} from '@core/export/markdown'
import { buildDayHourlyBuckets } from '@core/reading-time'
import type {
  BookDetailInfo,
  BookExportBatchItemResult,
  BookExportBatchResult,
  BookExportOptions,
  BookExportSingleResult,
  ReadingSessionInput
} from '@core/types'
import * as booksRepo from '../db/repositories/books'
import * as highlightsRepo from '../db/repositories/highlights'
import * as readingTimeRepo from '../db/repositories/readingTime'
import { allowsExplicitPaths } from '../paths'
import log from '../logger'
import { errorMessage } from '../utils/errors'

function cleanSessionInput(raw: unknown): ReadingSessionInput | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  if (typeof obj.sessionId !== 'string' || typeof obj.bookId !== 'string') return null
  return {
    sessionId: obj.sessionId,
    bookId: obj.bookId,
    startedAt: Number(obj.startedAt),
    endedAt: Number(obj.endedAt),
    durationSeconds: Number(obj.durationSeconds)
  }
}

function cleanExportOptions(raw: unknown): BookExportOptions {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    includeNotes: Boolean(obj.includeNotes),
    includeDuration: Boolean(obj.includeDuration),
    includeDaily: Boolean(obj.includeDaily)
  }
}

function hasAnyExportOption(options: BookExportOptions): boolean {
  return options.includeNotes || options.includeDuration || options.includeDaily
}

export function registerReadingTimeAndExportIpc(): void {
  ipcMain.handle('reading-time:record', (_event, raw: unknown) => {
    const clean = cleanSessionInput(raw)
    if (!clean) return
    try {
      readingTimeRepo.upsertReadingSession(clean)
    } catch (error) {
      log.error('reading-time:record 失败', error)
    }
  })

  // 关窗前最后一次补写：这里抛错会变成主进程 uncaughtException，必须兜住
  ipcMain.on('reading-time:flush', (_event, raw: unknown) => {
    const clean = cleanSessionInput(raw)
    if (!clean) return
    try {
      readingTimeRepo.upsertReadingSession(clean)
    } catch (error) {
      log.error('reading-time:flush 失败', error)
    }
  })

  ipcMain.handle('reading-time:book-stats', (_event, bookId: unknown) => {
    if (typeof bookId !== 'string' || !bookId) {
      return {
        bookId: '',
        totalSeconds: 0,
        activeDays: 0,
        sessionCount: 0,
        firstDay: null,
        lastDay: null,
        daily: []
      }
    }
    return readingTimeRepo.getBookReadingStats(bookId)
  })

  ipcMain.handle('reading-time:book-day-hours', (_event, bookId: unknown, day: unknown) => {
    if (typeof bookId !== 'string' || !bookId) return new Array<number>(24).fill(0)
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      return new Array<number>(24).fill(0)
    }
    return buildDayHourlyBuckets(readingTimeRepo.listSessionsForDay(bookId, day), day)
  })

  ipcMain.handle('books:detail', (_event, bookId: unknown): BookDetailInfo | null => {
    if (typeof bookId !== 'string' || !bookId) return null
    try {
      const book = booksRepo.getBook(bookId)
      if (!book) return null
      const extra = booksRepo.getBookExtraMeta(bookId)
      const counts = highlightsRepo.countHighlights(bookId)
      const stats = readingTimeRepo.getBookReadingStats(bookId)
      return {
        book,
        publisher: extra?.publisher ?? null,
        description: extra?.description ?? null,
        highlightCount: counts.total,
        noteCount: counts.withNote,
        stats
      }
    } catch (error) {
      log.error('books:detail 失败', error)
      return null
    }
  })

  ipcMain.handle(
    'books:export-markdown',
    async (
      event,
      bookId: unknown,
      rawOptions: unknown,
      explicitPath?: unknown
    ): Promise<BookExportSingleResult> => {
      try {
        if (typeof bookId !== 'string' || !bookId) {
          return { canceled: false, error: '没有指定要导出的图书' }
        }
        const options = cleanExportOptions(rawOptions)
        if (!hasAnyExportOption(options)) {
          return { canceled: false, error: '请至少勾选一项导出内容' }
        }
        const book = booksRepo.getBook(bookId)
        if (!book) {
          return { canceled: false, error: '这本书不在书库里' }
        }

        const highlights = options.includeNotes ? highlightsRepo.listHighlights(bookId) : []
        const stats =
          options.includeDuration || options.includeDaily
            ? readingTimeRepo.getBookReadingStats(bookId)
            : {
                bookId,
                totalSeconds: 0,
                activeDays: 0,
                sessionCount: 0,
                firstDay: null,
                lastDay: null,
                daily: []
              }

        const markdown = buildBookExportMarkdown({ book, stats, highlights, options })

        let target: string | null =
          allowsExplicitPaths() && typeof explicitPath === 'string' && explicitPath.trim()
            ? explicitPath
            : null
        if (!target) {
          const win = BrowserWindow.fromWebContents(event.sender)
          const dialogOpts: SaveDialogOptions = {
            title: `导出《${book.title}》`,
            buttonLabel: '导出',
            defaultPath: join(app.getPath('documents'), `${safeExportFileName(book.title)}.md`),
            filters: [{ name: 'Markdown 文件', extensions: ['md'] }],
            properties: ['createDirectory', 'showOverwriteConfirmation']
          }
          const picked = win
            ? await dialog.showSaveDialog(win, dialogOpts)
            : await dialog.showSaveDialog(dialogOpts)
          if (picked.canceled || !picked.filePath) return { canceled: true }
          target = picked.filePath
        }
        if (!target.toLowerCase().endsWith('.md')) {
          target = `${target}.md`
        }

        writeFileSync(target, markdown, 'utf8')
        const bytes = statSync(target).size
        log.info('book markdown exported', { bookId, path: target, bytes })
        return { canceled: false, path: target, bytes }
      } catch (error) {
        const message = errorMessage(error)
        log.warn('book markdown export failed', { message })
        return { canceled: false, error: message }
      }
    }
  )

  ipcMain.handle(
    'books:export-batch-markdown',
    async (
      event,
      rawBookIds: unknown,
      rawOptions: unknown,
      explicitDir?: unknown
    ): Promise<BookExportBatchResult> => {
      try {
        const ids = Array.isArray(rawBookIds)
          ? Array.from(
              new Set(rawBookIds.filter((id): id is string => typeof id === 'string' && id.length > 0))
            )
          : []
        if (!ids.length) {
          return { canceled: false, error: '请至少选择一本书' }
        }
        const options = cleanExportOptions(rawOptions)
        if (!hasAnyExportOption(options)) {
          return { canceled: false, error: '请至少勾选一项导出内容' }
        }

        const books = ids
          .map((id) => booksRepo.getBook(id))
          .filter((book): book is NonNullable<typeof book> => book !== null)
        if (!books.length) {
          return { canceled: false, error: '选中的书籍已不在书库里' }
        }

        let dir: string | null =
          allowsExplicitPaths() && typeof explicitDir === 'string' && explicitDir.trim()
            ? explicitDir.trim()
            : null
        if (!dir) {
          const win = BrowserWindow.fromWebContents(event.sender)
          const dialogOpts: OpenDialogOptions = {
            title: `选择导出文件夹（将生成 ${books.length} 个 Markdown 文件）`,
            buttonLabel: '导出到此文件夹',
            defaultPath: app.getPath('documents'),
            properties: ['openDirectory', 'createDirectory']
          }
          const picked = win
            ? await dialog.showOpenDialog(win, dialogOpts)
            : await dialog.showOpenDialog(dialogOpts)
          if (picked.canceled || !picked.filePaths[0]) return { canceled: true }
          dir = picked.filePaths[0]
        }

        mkdirSync(dir, { recursive: true })
        const fileNames = allocateUniqueFileNames(books)
        const files: BookExportBatchItemResult[] = []
        const now = new Date()

        for (const book of books) {
          const highlights = options.includeNotes ? highlightsRepo.listHighlights(book.id) : []
          const stats =
            options.includeDuration || options.includeDaily
              ? readingTimeRepo.getBookReadingStats(book.id)
              : {
                  bookId: book.id,
                  totalSeconds: 0,
                  activeDays: 0,
                  sessionCount: 0,
                  firstDay: null,
                  lastDay: null,
                  daily: []
                }

          const markdown = buildBookExportMarkdown({
            book,
            stats,
            highlights,
            options,
            exportedAt: now
          })
          const fileName = fileNames.get(book.id) ?? `${safeExportFileName(book.title)}.md`
          const filePath = join(dir, fileName)
          writeFileSync(filePath, markdown, 'utf8')
          files.push({
            bookId: book.id,
            title: book.title,
            path: filePath,
            bytes: statSync(filePath).size
          })
        }

        log.info('books batch markdown exported', { dir, count: files.length })
        return { canceled: false, dir, files }
      } catch (error) {
        const message = errorMessage(error)
        log.warn('books batch markdown export failed', { message })
        return { canceled: false, error: message }
      }
    }
  )
}
