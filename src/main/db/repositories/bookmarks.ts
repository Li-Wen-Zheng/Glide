import { randomUUID } from 'node:crypto'
import { isHighlightColor } from '@core/types'
import type { Bookmark, BookmarkColor, BookmarkInput, BookmarkPatch } from '@core/types'
import { getDb } from '../connection'

interface BookmarkRow {
  id: string
  book_id: string
  cfi: string
  fraction: number
  chapter_index: number
  chapter_label: string
  excerpt: string
  note: string
  color: string
  created_at: number
  updated_at: number
}

/** 颜色是固定六档（与高亮共用一套色），坏数据一律回落到 amber */
function toColor(value: string): BookmarkColor {
  return isHighlightColor(value) ? value : 'amber'
}

const toBookmark = (row: BookmarkRow): Bookmark => ({
  id: row.id,
  bookId: row.book_id,
  cfi: row.cfi,
  fraction: row.fraction,
  chapterIndex: row.chapter_index,
  chapterLabel: row.chapter_label,
  excerpt: row.excerpt,
  note: row.note,
  color: toColor(row.color),
  createdAt: row.created_at,
  updatedAt: row.updated_at
})

/**
 * 一本书的全部书签，按全书进度升序 —— 就是"从前到后"的阅读顺序，
 * 目录面板里按章节分组后仍然保持这个顺序。
 */
export function listBookmarks(bookId: string): Bookmark[] {
  const rows = getDb()
    .prepare(
      `SELECT * FROM bookmarks
        WHERE book_id = ?
        ORDER BY fraction ASC, created_at ASC`
    )
    .all(bookId) as unknown as BookmarkRow[]
  return rows.map(toBookmark)
}

export function getBookmark(id: string): Bookmark | null {
  const row = getDb().prepare('SELECT * FROM bookmarks WHERE id = ?').get(id) as
    | BookmarkRow
    | undefined
  return row ? toBookmark(row) : null
}

/**
 * 同一页重复加书签：直接返回已有的那条，不制造两条一模一样的书签。
 * 比较用 CFI —— 同一个排版下同一页的 relocate CFI 是稳定的。
 */
export function findBookmarkAt(bookId: string, cfi: string): Bookmark | null {
  const row = getDb()
    .prepare('SELECT * FROM bookmarks WHERE book_id = ? AND cfi = ? LIMIT 1')
    .get(bookId, cfi) as BookmarkRow | undefined
  return row ? toBookmark(row) : null
}

export function insertBookmark(input: BookmarkInput): Bookmark {
  const existing = findBookmarkAt(input.bookId, input.cfi)
  if (existing) return existing

  const id = randomUUID()
  const now = Date.now()
  getDb()
    .prepare(
      `INSERT INTO bookmarks (
         id, book_id, cfi, fraction, chapter_index, chapter_label,
         excerpt, note, color, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      input.bookId,
      input.cfi,
      input.fraction,
      input.chapterIndex,
      input.chapterLabel,
      input.excerpt ?? '',
      input.note ?? '',
      input.color ?? 'amber',
      now,
      now
    )
  return getBookmark(id) as Bookmark
}

/** 局部更新：备注 / 颜色（锚点字段也留着，将来重排回写用得上） */
export function updateBookmark(id: string, patch: BookmarkPatch): Bookmark | null {
  const current = getBookmark(id)
  if (!current) return null
  const next = {
    cfi: patch.cfi ?? current.cfi,
    fraction: patch.fraction ?? current.fraction,
    chapterIndex: patch.chapterIndex ?? current.chapterIndex,
    chapterLabel: patch.chapterLabel ?? current.chapterLabel,
    note: patch.note ?? current.note,
    color: patch.color ?? current.color
  }
  getDb()
    .prepare(
      `UPDATE bookmarks SET
         cfi = ?, fraction = ?, chapter_index = ?, chapter_label = ?,
         note = ?, color = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(
      next.cfi,
      next.fraction,
      next.chapterIndex,
      next.chapterLabel,
      next.note,
      next.color,
      Date.now(),
      id
    )
  return getBookmark(id)
}

export function deleteBookmark(id: string): void {
  getDb().prepare('DELETE FROM bookmarks WHERE id = ?').run(id)
}
