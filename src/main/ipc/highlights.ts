import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import type { SaveDialogOptions } from 'electron'
import { writeFileSync } from 'node:fs'
import { statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { HIGHLIGHT_STYLES, isHighlightColor } from '@core/types'
import type {
  Highlight,
  HighlightColor,
  HighlightExportFormat,
  HighlightExportResult,
  HighlightInput,
  HighlightKind,
  HighlightPatch,
  HighlightStyle
} from '@core/types'
import * as booksRepo from '../db/repositories/books'
import * as highlightsRepo from '../db/repositories/highlights'
import { allowsExplicitPaths } from '../paths'
import log from '../logger'
import { errorMessage } from '../utils/errors'

const KINDS: HighlightKind[] = ['highlight', 'note']
/** 颜色 / 样式的清单以 core/types 为唯一真源（六色、四样式） */
const STYLES: readonly HighlightStyle[] = HIGHLIGHT_STYLES
const FORMATS: HighlightExportFormat[] = ['json', 'csv', 'markdown']
const EXT: Record<HighlightExportFormat, string> = { json: 'json', csv: 'csv', markdown: 'md' }

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

function cleanCfi(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2000 || !/^epubcfi\(/.test(value)) {
    throw new Error('高亮锚点不是有效的 EPUB CFI')
  }
  return value
}

function cleanIndex(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100000) {
    throw new Error('高亮章节下标无效')
  }
  return value
}

function cleanKind(value: unknown): HighlightKind {
  return KINDS.includes(value as HighlightKind) ? (value as HighlightKind) : 'highlight'
}

function cleanColor(value: unknown): HighlightColor {
  return isHighlightColor(value) ? value : 'amber'
}

/** 笔记样式：非法值（老客户端不传 / 脏数据）统一回落到默认下划线 */
function cleanStyle(value: unknown): HighlightStyle {
  return STYLES.includes(value as HighlightStyle) ? (value as HighlightStyle) : 'underline'
}

function cleanInput(input: unknown): HighlightInput {
  const raw = (input ?? {}) as Partial<HighlightInput>
  const bookId = typeof raw.bookId === 'string' ? raw.bookId : ''
  if (!bookId || !booksRepo.getBook(bookId)) throw new Error('这本书不在书库里')
  const quote = cleanText(raw.quote, 4000)
  if (!quote.trim()) throw new Error('高亮内容为空')
  const clean: HighlightInput = {
    bookId,
    kind: cleanKind(raw.kind),
    color: cleanColor(raw.color),
    cfiStart: cleanCfi(raw.cfiStart),
    cfiEnd: cleanCfi(raw.cfiEnd),
    quote,
    prefix: cleanText(raw.prefix, 500),
    suffix: cleanText(raw.suffix, 500),
    chapterIndex: cleanIndex(raw.chapterIndex),
    chapterLabel: cleanText(raw.chapterLabel, 200)
  }
  // note / style 只在调用方明确传了才带下去：
  // 仓层的"纯高亮升级成笔记"分支要靠 undefined 区分"没传"和"传了空串"，
  // 否则会把已有备注/样式误清掉（`input.note ?? existing.note` 对空串无效）。
  if (raw.note !== undefined) clean.note = cleanText(raw.note, 20000)
  if (raw.style !== undefined) clean.style = cleanStyle(raw.style)
  return clean
}

function cleanPatch(input: unknown): HighlightPatch {
  const raw = (input ?? {}) as Record<string, unknown>
  const patch: HighlightPatch = {}
  if (raw.kind !== undefined) patch.kind = cleanKind(raw.kind)
  if (raw.color !== undefined) patch.color = cleanColor(raw.color)
  if (raw.style !== undefined) patch.style = cleanStyle(raw.style)
  if (raw.note !== undefined) patch.note = cleanText(raw.note, 20000)
  if (raw.cfiStart !== undefined) patch.cfiStart = cleanCfi(raw.cfiStart)
  if (raw.cfiEnd !== undefined) patch.cfiEnd = cleanCfi(raw.cfiEnd)
  if (raw.chapterIndex !== undefined) patch.chapterIndex = cleanIndex(raw.chapterIndex)
  if (raw.chapterLabel !== undefined) patch.chapterLabel = cleanText(raw.chapterLabel, 200)
  return patch
}

function formatStamp(): string {
  const now = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`
}

function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 80) || '笔记'
}

/** CSV 一行：双引号包裹 + 内部双引号翻倍，Excel 打开不乱 */
function csvCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`
}

function buildExportContent(
  format: HighlightExportFormat,
  bookTitle: string,
  bookId: string,
  highlights: Highlight[]
): string {
  const exportedAt = new Date().toISOString()
  if (format === 'json') {
    return JSON.stringify({ app: 'Glide', bookId, bookTitle, exportedAt, highlights }, null, 2)
  }
  if (format === 'csv') {
    const header = ['chapter', 'quote', 'note', 'kind', 'color', 'createdAt', 'cfiStart', 'cfiEnd']
    const rows = highlights.map((item) =>
      [
        item.chapterLabel || `第 ${item.chapterIndex + 1} 章`,
        item.quote,
        item.note,
        item.kind,
        item.color,
        new Date(item.createdAt).toISOString(),
        item.cfiStart,
        item.cfiEnd
      ]
        .map(csvCell)
        .join(',')
    )
    // BOM：Windows Excel 直接双击打开中文 CSV 不乱码
    return `\uFEFF${[header.map(csvCell).join(','), ...rows].join('\r\n')}\r\n`
  }
  // Markdown：按章节分组，引用在前、笔记在后
  const lines: string[] = [`# ${bookTitle || '未命名'} · 高亮与笔记`, '']
  lines.push(`导出时间：${exportedAt}；共 ${highlights.length} 条。`, '')
  let lastChapter = ''
  for (const item of highlights) {
    const chapter = item.chapterLabel || `第 ${item.chapterIndex + 1} 章`
    if (chapter !== lastChapter) {
      lines.push(`## ${chapter}`, '')
      lastChapter = chapter
    }
    lines.push(`> ${item.quote.replace(/\n/g, ' ')}`, '')
    if (item.note.trim()) lines.push(item.note.trim(), '')
    const kind = item.kind === 'note' ? '笔记' : '高亮'
    lines.push(
      `*${kind} · ${new Date(item.createdAt).toLocaleString('zh-CN', { hour12: false })}*`,
      ''
    )
  }
  return `${lines.join('\n')}\n`
}

export function registerHighlightsIpc(): void {
  ipcMain.handle('highlights:list', (_event, bookId: unknown) => {
    if (typeof bookId !== 'string' || !bookId) return []
    return highlightsRepo.listHighlights(bookId)
  })

  ipcMain.handle('highlights:create', (_event, input: unknown) => {
    return highlightsRepo.insertHighlight(cleanInput(input))
  })

  ipcMain.handle('highlights:update', (_event, id: unknown, patch: unknown) => {
    if (typeof id !== 'string' || !id) throw new Error('缺少高亮 id')
    const updated = highlightsRepo.updateHighlight(id, cleanPatch(patch))
    if (!updated) throw new Error('这条高亮已经不存在了')
    return updated
  })

  ipcMain.handle('highlights:remove', (_event, id: unknown) => {
    if (typeof id === 'string' && id) highlightsRepo.deleteHighlight(id)
  })

  ipcMain.handle(
    'highlights:export',
    async (
      event,
      bookId: unknown,
      bookTitle: unknown,
      format: unknown,
      explicitPath?: unknown
    ): Promise<HighlightExportResult> => {
      try {
        if (typeof bookId !== 'string' || !bookId) {
          return { canceled: false, error: '没有指定书' }
        }
        const selected = FORMATS.includes(format as HighlightExportFormat)
          ? (format as HighlightExportFormat)
          : 'markdown'
        const highlights = highlightsRepo.listHighlights(bookId)
        if (!highlights.length) return { canceled: false, error: '这本书还没有高亮或笔记' }
        const title = cleanText(bookTitle, 200) || '未命名'

        let target: string | null =
          allowsExplicitPaths() && typeof explicitPath === 'string' && explicitPath.trim()
            ? explicitPath
            : null
        if (!target) {
          const win = BrowserWindow.fromWebContents(event.sender)
          const options: SaveDialogOptions = {
            title: '导出高亮 / 笔记',
            buttonLabel: '导出',
            defaultPath: join(
              app.getPath('documents'),
              `${safeFileName(title)}-笔记-${formatStamp()}.${EXT[selected]}`
            ),
            filters: [{ name: '导出文件', extensions: [EXT[selected]] }],
            properties: ['createDirectory', 'showOverwriteConfirmation']
          }
          const picked = win
            ? await dialog.showSaveDialog(win, options)
            : await dialog.showSaveDialog(options)
          if (picked.canceled || !picked.filePath) return { canceled: true }
          target = picked.filePath
        }
        if (!target.toLowerCase().endsWith(`.${EXT[selected]}`)) {
          target = `${target}.${EXT[selected]}`
        }
        const content = buildExportContent(selected, title, bookId, highlights)
        writeFileSync(target, content, 'utf8')
        const bytes = statSync(target).size
        log.info('highlights exported', {
          format: selected,
          path: dirname(target),
          file: basename(target),
          count: highlights.length,
          bytes
        })
        return { canceled: false, path: target, bytes }
      } catch (error) {
        const message = errorMessage(error)
        log.warn('highlights export failed', { message })
        return { canceled: false, error: message }
      }
    }
  )
}
