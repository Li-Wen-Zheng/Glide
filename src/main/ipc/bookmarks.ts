import { ipcMain } from 'electron'
import { HIGHLIGHT_COLORS, isBookmarkScope } from '@core/types'
import type {
  Bookmark,
  BookmarkColor,
  BookmarkInput,
  BookmarkPatch,
  BookmarkScope
} from '@core/types'
import * as booksRepo from '../db/repositories/books'
import * as bookmarksRepo from '../db/repositories/bookmarks'
import log from '../logger'

/** 书签色点与高亮共用同一套六色（唯一真源在 core/types 的 HIGHLIGHT_COLORS） */
const COLORS: readonly BookmarkColor[] = HIGHLIGHT_COLORS

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

function cleanCfi(value: unknown): string {
  if (typeof value !== 'string' || value.length > 4000 || !/^epubcfi\(/.test(value)) {
    throw new Error('书签位置不是有效的 EPUB CFI')
  }
  return value
}

function cleanFraction(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return 0
  return Math.min(1, Math.max(0, n))
}

function cleanIndex(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100000) {
    throw new Error('书签章节下标无效')
  }
  return value
}

function cleanColor(value: unknown): BookmarkColor {
  return COLORS.includes(value as BookmarkColor) ? (value as BookmarkColor) : 'amber'
}

function cleanScope(value: unknown): BookmarkScope {
  return isBookmarkScope(value) ? value : 'page'
}

function cleanInput(input: unknown): BookmarkInput {
  const raw = (input ?? {}) as Partial<BookmarkInput>
  const bookId = typeof raw.bookId === 'string' ? raw.bookId : ''
  if (!bookId || !booksRepo.getBook(bookId)) throw new Error('这本书不在书库里')
  return {
    bookId,
    cfi: cleanCfi(raw.cfi),
    fraction: cleanFraction(raw.fraction),
    chapterIndex: cleanIndex(raw.chapterIndex),
    chapterLabel: cleanText(raw.chapterLabel, 200),
    excerpt: cleanText(raw.excerpt, 300),
    note: cleanText(raw.note, 20000),
    color: raw.color === undefined ? 'amber' : cleanColor(raw.color),
    scope: raw.scope === undefined ? 'page' : cleanScope(raw.scope)
  }
}

function cleanPatch(input: unknown): BookmarkPatch {
  const raw = (input ?? {}) as Record<string, unknown>
  const patch: BookmarkPatch = {}
  if (raw.note !== undefined) patch.note = cleanText(raw.note, 20000)
  if (raw.color !== undefined) patch.color = cleanColor(raw.color)
  if (raw.scope !== undefined) patch.scope = cleanScope(raw.scope)
  if (raw.cfi !== undefined) patch.cfi = cleanCfi(raw.cfi)
  if (raw.fraction !== undefined) patch.fraction = cleanFraction(raw.fraction)
  if (raw.chapterIndex !== undefined) patch.chapterIndex = cleanIndex(raw.chapterIndex)
  if (raw.chapterLabel !== undefined) patch.chapterLabel = cleanText(raw.chapterLabel, 200)
  return patch
}

export function registerBookmarksIpc(): void {
  ipcMain.handle('bookmarks:list', (_event, bookId: unknown): Bookmark[] => {
    if (typeof bookId !== 'string' || !bookId) return []
    return bookmarksRepo.listBookmarks(bookId)
  })

  ipcMain.handle('bookmarks:create', (_event, input: unknown) => {
    const clean = cleanInput(input)
    const created = bookmarksRepo.insertBookmark(clean)
    log.info('bookmark created', {
      bookId: clean.bookId,
      chapter: clean.chapterIndex,
      fraction: clean.fraction.toFixed(3)
    })
    return created
  })

  ipcMain.handle('bookmarks:update', (_event, id: unknown, patch: unknown) => {
    if (typeof id !== 'string' || !id) throw new Error('缺少书签 id')
    const updated = bookmarksRepo.updateBookmark(id, cleanPatch(patch))
    if (!updated) throw new Error('这条书签已经不存在了')
    return updated
  })

  ipcMain.handle('bookmarks:remove', (_event, id: unknown) => {
    if (typeof id === 'string' && id) bookmarksRepo.deleteBookmark(id)
  })
}
