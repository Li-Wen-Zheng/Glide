import { randomUUID } from 'node:crypto'
import type { Book, BookGroup, BookMeta } from '@core/types'
import { getDb } from '../connection'
import { withTx } from '../tx'
import { invalidateWordKnowledgeCache } from './wordKnowledge'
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
  sort_order: number | null
  group_id: string | null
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
  hasCover: !!row.cover_path,
  sortOrder: row.sort_order ?? null,
  groupId: row.group_id ?? null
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

/** 详情页补充信息：出版社与简介（列表页不查这些大文本） */
export function getBookExtraMeta(id: string): { publisher: string | null; description: string | null } | null {
  const row = getDb()
    .prepare('SELECT publisher, description FROM books WHERE id = ?')
    .get(id) as unknown as { publisher: string | null; description: string | null } | undefined
  if (!row) return null
  return {
    publisher: row.publisher ?? null,
    description: row.description ?? null
  }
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

/** 批量写入自定义排序序号（整表事务，失败回滚不留半截顺序） */
export function reorderBooks(orderedIds: string[]): void {
  const stmt = getDb().prepare('UPDATE books SET sort_order = ? WHERE id = ?')
  withTx(() => {
    orderedIds.forEach((id, index) => {
      stmt.run(index, id)
    })
  })
}

/** 删除记录并返回需要一并删掉的文件绝对路径 */
export function deleteBook(id: string): { file: string | null; cover: string | null } {
  const file = getAbsoluteFilePath(id)
  const cover = getAbsoluteCoverPath(id)
  getDb().prepare('DELETE FROM books WHERE id = ?').run(id)
  invalidateWordKnowledgeCache()
  return { file, cover }
}

interface BookGroupRow {
  id: string
  name: string
  sort_order: number | null
  created_at: number
}

const toGroup = (row: BookGroupRow): BookGroup => ({
  id: row.id,
  name: row.name,
  sortOrder: row.sort_order ?? null,
  createdAt: row.created_at
})

function normalizeGroupName(raw: string): string {
  const name = raw.trim()
  if (!name) throw new Error('分组名称不能为空')
  return name.slice(0, 60)
}

export function listBookGroups(): BookGroup[] {
  const rows = getDb()
    .prepare(
      `SELECT id, name, sort_order, created_at
         FROM book_groups
        ORDER BY COALESCE(sort_order, 2147483647) ASC, created_at ASC`
    )
    .all() as unknown as BookGroupRow[]
  return rows.map(toGroup)
}

export function getBookGroup(id: string): BookGroup | null {
  const row = getDb()
    .prepare('SELECT id, name, sort_order, created_at FROM book_groups WHERE id = ?')
    .get(id) as unknown as BookGroupRow | undefined
  return row ? toGroup(row) : null
}

/** 幂等确保某个固定 id 的内置分组存在（存在则返回原记录，不覆盖用户改过的名字） */
export function ensureBookGroup(id: string, name: string): BookGroup {
  const existing = getBookGroup(id)
  if (existing) return existing
  const cleanName = normalizeGroupName(name)
  const createdAt = Date.now()
  getDb()
    .prepare('INSERT INTO book_groups (id, name, sort_order, created_at) VALUES (?, ?, NULL, ?)')
    .run(id, cleanName, createdAt)
  return { id, name: cleanName, sortOrder: null, createdAt }
}

export function createBookGroup(name: string, bookIds: string[] = []): BookGroup {
  const cleanName = normalizeGroupName(name)
  const id = randomUUID()
  const createdAt = Date.now()
  const uniqueIds = [...new Set(bookIds.filter((item) => typeof item === 'string' && item.length > 0))]
  return withTx(() => {
    getDb()
      .prepare('INSERT INTO book_groups (id, name, sort_order, created_at) VALUES (?, ?, NULL, ?)')
      .run(id, cleanName, createdAt)
    if (uniqueIds.length > 0) {
      const stmt = getDb().prepare('UPDATE books SET group_id = ? WHERE id = ?')
      for (const bookId of uniqueIds) stmt.run(id, bookId)
    }
    return { id, name: cleanName, sortOrder: null, createdAt }
  })
}

export function renameBookGroup(groupId: string, name: string): BookGroup {
  const cleanName = normalizeGroupName(name)
  const info = getDb().prepare('UPDATE book_groups SET name = ? WHERE id = ?').run(cleanName, groupId)
  if (info.changes === 0) throw new Error('这个分组已经不存在了')
  return getBookGroup(groupId)!
}

/** 解散分组：解除书本的分组归属并删掉分组行，书本本身保留 */
export function deleteBookGroup(groupId: string): void {
  withTx(() => {
    getDb().prepare('UPDATE books SET group_id = NULL WHERE group_id = ?').run(groupId)
    getDb().prepare('DELETE FROM book_groups WHERE id = ?').run(groupId)
  })
}

export function assignBooksToGroup(bookIds: string[], groupId: string | null): void {
  const uniqueIds = [...new Set(bookIds.filter((item) => typeof item === 'string' && item.length > 0))]
  if (uniqueIds.length === 0) return
  if (groupId !== null && !getBookGroup(groupId)) {
    throw new Error('目标分组不存在')
  }
  const stmt = getDb().prepare('UPDATE books SET group_id = ? WHERE id = ?')
  withTx(() => {
    for (const bookId of uniqueIds) {
      stmt.run(groupId, bookId)
    }
  })
}

/** 根据 sha1 哈希查找尚未分组的书籍 id（用于升级时把默认安装书收纳进默认分组） */
export function findUngroupedIdsByHashes(hashes: string[]): string[] {
  const unique = [...new Set(hashes.filter(Boolean))]
  if (unique.length === 0) return []
  const placeholders = unique.map(() => '?').join(', ')
  const rows = getDb()
    .prepare(`SELECT id FROM books WHERE group_id IS NULL AND file_hash IN (${placeholders})`)
    .all(...unique) as unknown as Array<{ id: string }>
  return rows.map((row) => row.id)
}
