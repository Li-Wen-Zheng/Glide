import { getDb } from '../connection'
import type { ReadingProgress } from '@core/types'

interface ProgressRow {
  book_id: string
  cfi: string | null
  fraction: number
  updated_at: number
}

export function getProgress(bookId: string): ReadingProgress | null {
  const row = getDb()
    .prepare('SELECT book_id, cfi, fraction, updated_at FROM reading_progress WHERE book_id = ?')
    .get(bookId) as unknown as ProgressRow | undefined
  if (!row) return null
  return {
    bookId: row.book_id,
    cfi: row.cfi,
    fraction: row.fraction,
    updatedAt: row.updated_at
  }
}

/**
 * 进度保存是高频写操作（每次翻页都调），所以：
 *   - 用 UPSERT 一条语句完成"有则更新、无则插入"
 *   - 调用方（渲染层）负责节流，避免每翻一页写一次盘
 */
export function saveProgress(bookId: string, cfi: string | null, fraction: number): void {
  getDb()
    .prepare(
      `INSERT INTO reading_progress (book_id, cfi, fraction, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(book_id) DO UPDATE SET
         cfi = excluded.cfi,
         fraction = excluded.fraction,
         updated_at = excluded.updated_at`
    )
    .run(bookId, cfi, fraction, Date.now())
}
