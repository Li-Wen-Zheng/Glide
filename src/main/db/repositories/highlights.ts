import { randomUUID } from 'node:crypto'
import type { Highlight, HighlightInput, HighlightPatch } from '@core/types'
import { getDb } from '../connection'

interface HighlightRow {
  id: string
  book_id: string
  kind: string
  color: string
  cfi_start: string
  cfi_end: string
  quote: string
  prefix: string
  suffix: string
  note: string
  chapter_index: number
  chapter_label: string
  created_at: number
  updated_at: number
}

const toHighlight = (row: HighlightRow): Highlight => ({
  id: row.id,
  bookId: row.book_id,
  kind: row.kind === 'note' ? 'note' : 'highlight',
  color:
    row.color === 'green' || row.color === 'blue' || row.color === 'pink' ? row.color : 'amber',
  cfiStart: row.cfi_start,
  cfiEnd: row.cfi_end,
  quote: row.quote,
  prefix: row.prefix,
  suffix: row.suffix,
  note: row.note,
  chapterIndex: row.chapter_index,
  chapterLabel: row.chapter_label,
  createdAt: row.created_at,
  updatedAt: row.updated_at
})

/** 一本书的全部高亮 / 笔记：按章节、创建顺序排（渲染层决定展示顺序） */
export function listHighlights(bookId: string): Highlight[] {
  const rows = getDb()
    .prepare(
      `SELECT * FROM highlights
        WHERE book_id = ?
        ORDER BY chapter_index ASC, created_at ASC`
    )
    .all(bookId) as unknown as HighlightRow[]
  return rows.map(toHighlight)
}

export function getHighlight(id: string): Highlight | null {
  const row = getDb().prepare('SELECT * FROM highlights WHERE id = ?').get(id) as
    | HighlightRow
    | undefined
  return row ? toHighlight(row) : null
}

export function insertHighlight(input: HighlightInput): Highlight {
  const id = randomUUID()
  const now = Date.now()
  getDb()
    .prepare(
      `INSERT INTO highlights (
         id, book_id, kind, color, cfi_start, cfi_end, quote, prefix, suffix,
         note, chapter_index, chapter_label, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      input.bookId,
      input.kind,
      input.color,
      input.cfiStart,
      input.cfiEnd,
      input.quote,
      input.prefix,
      input.suffix,
      input.note ?? '',
      input.chapterIndex,
      input.chapterLabel,
      now,
      now
    )
  return getHighlight(id) as Highlight
}

/** 局部更新：只写传进来的字段，锚点恢复回写也走这里 */
export function updateHighlight(id: string, patch: HighlightPatch): Highlight | null {
  const current = getHighlight(id)
  if (!current) return null
  const next = {
    kind: patch.kind ?? current.kind,
    color: patch.color ?? current.color,
    cfiStart: patch.cfiStart ?? current.cfiStart,
    cfiEnd: patch.cfiEnd ?? current.cfiEnd,
    note: patch.note ?? current.note,
    chapterIndex: patch.chapterIndex ?? current.chapterIndex,
    chapterLabel: patch.chapterLabel ?? current.chapterLabel
  }
  getDb()
    .prepare(
      `UPDATE highlights SET
         kind = ?, color = ?, cfi_start = ?, cfi_end = ?, note = ?,
         chapter_index = ?, chapter_label = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(
      next.kind,
      next.color,
      next.cfiStart,
      next.cfiEnd,
      next.note,
      next.chapterIndex,
      next.chapterLabel,
      Date.now(),
      id
    )
  return getHighlight(id)
}

export function deleteHighlight(id: string): void {
  getDb().prepare('DELETE FROM highlights WHERE id = ?').run(id)
}
