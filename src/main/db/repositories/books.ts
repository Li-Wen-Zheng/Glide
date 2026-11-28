import { getDb } from '../connection'
import type { Book, BookMeta } from '@core/types'
import { resolveDataPath } from '../../paths'

interface BookRow {
  id: string
  title: string
  author: string | null
  language: string | null
  format: string
  file_hash: string
  file_path: string
  file_size: number
  cover_path: string | null
  added_at: number
  last_opened_at: number | null
  percent: number | null
}

const toBook = (row: BookRow): Book => ({
  id: row.id,
  title: row.title,
  author: row.author,
  language: row.language,
  format: row.format,
  fileHash: row.file_hash,
  fileSize: row.file_size,
  addedAt: row.added_at,
  lastOpenedAt: row.last_opened_at,
  percent: row.percent ?? 0,
  hasCover: !!row.cover_path
})

/** 书库排序：最近读过的在前，没读过的按导入时间 */
export function listBooks(): Book[] {
  const rows = getDb()
    .prepare(
      `SELECT b.*, p.fraction AS percent
         FROM books b
         LEFT JOIN reading_progress p ON p.book_id = b.id
        ORDER BY COALESCE(b.last_opened_at, b.added_at) DESC`
    )
    .all() as unknown as BookRow[]
  return rows.map(toBook)
}

export function getBook(id: string): Book | null {
  const row = getDb()
    .prepare(
      `SELECT b.*, p.fraction AS percent
         FROM books b
         LEFT JOIN reading_progress p ON p.book_id = b.id
        WHERE b.id = ?`
    )
    .get(id) as unknown as BookRow | undefined
  return row ? toBook(row) : null
}

export function findIdByHash(hash: string): string | null {
  const row = getDb().prepare('SELECT id FROM books WHERE file_hash = ?').get(hash) as
    | { id: string }
    | undefined
  return row?.id ?? null
}

export function getAbsoluteFilePath(id: string): string | null {
  const row = getDb().prepare('SELECT file_path FROM books WHERE id = ?').get(id) as
    | { file_path: string }
    | undefined
  return row ? resolveDataPath(row.file_path) : null
}

export function getAbsoluteCoverPath(id: string): string | null {
  const row = getDb().prepare('SELECT cover_path FROM books WHERE id = ?').get(id) as
    | { cover_path: string | null }
    | undefined
  return row?.cover_path ? resolveDataPath(row.cover_path) : null
}

export interface NewBookRow {
  id: string
  title: string
  format: string
  fileHash: string
  filePath: string
  fileSize: number
  addedAt: number
}

export function insertBook(row: NewBookRow): void {
  getDb()
    .prepare(
      `INSERT INTO books (id, title, format, file_hash, file_path, file_size, added_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(row.id, row.title, row.format, row.fileHash, row.filePath, row.fileSize, row.addedAt)
}

/** 元数据解析成功后回填；只覆盖解析到值的字段，避免把占位标题冲成 NULL */
export function updateMeta(id: string, meta: BookMeta): void {
  getDb()
    .prepare(
      `UPDATE books SET
         title       = COALESCE(NULLIF(?, ''), title),
         author      = COALESCE(?, author),
         language    = COALESCE(?, language),
         publisher   = COALESCE(?, publisher),
         description = COALESCE(?, description)
       WHERE id = ?`
    )
    .run(meta.title ?? null, meta.author ?? null, meta.language ?? null,
         meta.publisher ?? null, meta.description ?? null, id)
}

export function setCoverPath(id: string, relativePath: string): void {
  getDb().prepare('UPDATE books SET cover_path = ? WHERE id = ?').run(relativePath, id)
}

export function markOpened(id: string): void {
  getDb().prepare('UPDATE books SET last_opened_at = ? WHERE id = ?').run(Date.now(), id)
}

/** 删除记录并返回需要一并删掉的文件绝对路径 */
export function deleteBook(id: string): { file: string | null; cover: string | null } {
  const file = getAbsoluteFilePath(id)
  const cover = getAbsoluteCoverPath(id)
  getDb().prepare('DELETE FROM books WHERE id = ?').run(id)
  return { file, cover }
}
