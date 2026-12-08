import { randomUUID } from 'node:crypto'
import { isHighlightColor, isHighlightStyle } from '@core/types'
import type { Highlight, HighlightInput, HighlightPatch } from '@core/types'
import { getDb } from '../connection'

interface HighlightRow {
  id: string
  book_id: string
  kind: string
  color: string
  style: string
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
  color: isHighlightColor(row.color) ? row.color : 'amber',
  // v8 之前的老行由迁移写成 'underline'；脏数据也统一回落默认下划线
  style: isHighlightStyle(row.style) ? row.style : 'underline',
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

/**
 * 一本书的高亮条数、以及其中带笔记的条数。
 *
 * 详情弹窗只要这两个数：走 SQL 计数，不必把整本书的 quote / CFI 全拉进内存。
 */
export function countHighlights(bookId: string): { total: number; withNote: number } {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN TRIM(COALESCE(note, '')) <> '' THEN 1 ELSE 0 END) AS with_note
         FROM highlights
        WHERE book_id = ?`
    )
    .get(bookId) as { total: number; with_note: number | null } | undefined
  return { total: row?.total ?? 0, withNote: row?.with_note ?? 0 }
}

/**
 * 按锚点找同一位置的那一条高亮 / 笔记。
 *
 * 口径是「**一个位置只有一条笔记**」：锚点 = (book_id, cfi_start, cfi_end)，
 * v8 起库里有唯一索引兜底。重复划同一段、或从纯高亮升级成笔记时都先找这一行，
 * 而不是再插一条；锚点恢复（重排后回写 CFI）也靠它定位。
 */
export function findHighlightAt(
  bookId: string,
  cfiStart: string,
  cfiEnd: string
): Highlight | null {
  const row = getDb()
    .prepare(
      `SELECT * FROM highlights
        WHERE book_id = ? AND cfi_start = ? AND cfi_end = ?
        LIMIT 1`
    )
    .get(bookId, cfiStart, cfiEnd) as HighlightRow | undefined
  return row ? toHighlight(row) : null
}

/**
 * 新建高亮 / 笔记（幂等，不会撞唯一索引）。
 *
 * 同锚点已经有行时：
 *   - 已有的是纯高亮、而这次要写笔记：原地升级成 note，补上 style 与 note
 *     （用户刚写的笔记不丢；style/note 没传就保留旧值），返回升级后的行；
 *   - 其他情况：直接返回已有行，不重复插入 —— 界面拿到的就是这一条。
 * 没有已有行才真正 INSERT，style 缺省 'underline'。
 */
export function insertHighlight(input: HighlightInput): Highlight {
  const existing = findHighlightAt(input.bookId, input.cfiStart, input.cfiEnd)
  if (existing) {
    if (existing.kind === 'highlight' && input.kind === 'note') {
      const upgraded = updateHighlight(existing.id, {
        kind: 'note',
        note: input.note ?? existing.note,
        style: input.style ?? existing.style
      })
      return upgraded ?? existing
    }
    return existing
  }

  const id = randomUUID()
  const now = Date.now()
  getDb()
    .prepare(
      `INSERT INTO highlights (
         id, book_id, kind, color, style, cfi_start, cfi_end, quote, prefix, suffix,
         note, chapter_index, chapter_label, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      input.bookId,
      input.kind,
      input.color,
      input.style ?? 'underline',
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
    style: patch.style ?? current.style,
    cfiStart: patch.cfiStart ?? current.cfiStart,
    cfiEnd: patch.cfiEnd ?? current.cfiEnd,
    note: patch.note ?? current.note,
    chapterIndex: patch.chapterIndex ?? current.chapterIndex,
    chapterLabel: patch.chapterLabel ?? current.chapterLabel
  }
  getDb()
    .prepare(
      `UPDATE highlights SET
         kind = ?, color = ?, style = ?, cfi_start = ?, cfi_end = ?, note = ?,
         chapter_index = ?, chapter_label = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(
      next.kind,
      next.color,
      next.style,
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
