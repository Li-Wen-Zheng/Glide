import { getDb } from '../connection'

/**
 * 每本书各自的排版。
 *
 * 为什么单独一张表而不是塞进 settings 的 key-value：
 *   - 书被删除时要跟着一起清掉，走外键级联比手工删 key 可靠；
 *   - 将来"按书导出/同步"时这张表可以直接搬。
 *
 * 存的是一整份 ReaderStyle 的 JSON，不做列拆分：字段会随版本增删，
 * 列拆开每次都要迁移，而这里没有按字段查询的需求。
 */

interface StyleRow {
  style: string
}

/** 没有这本书的记录时返回 null，由调用方回落到全局默认 */
export function readBookStyle(bookId: string): string | null {
  const row = getDb()
    .prepare('SELECT style FROM book_styles WHERE book_id = ?')
    .get(bookId) as unknown as StyleRow | undefined
  return row?.style ?? null
}

export function writeBookStyle(bookId: string, style: string): void {
  getDb()
    .prepare(
      `INSERT INTO book_styles (book_id, style, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(book_id) DO UPDATE SET
         style = excluded.style,
         updated_at = excluded.updated_at`
    )
    .run(bookId, style, Date.now())
}

export function removeBookStyle(bookId: string): void {
  getDb().prepare('DELETE FROM book_styles WHERE book_id = ?').run(bookId)
}
