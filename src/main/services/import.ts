import { createHash, randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type { CoverBytes, ImportResult } from '@core/types'
import { booksDir, coversDir, toDataPath } from '../paths'
import * as booksRepo from '../db/repositories/books'

const SUPPORTED = new Set(['epub', 'pdf', 'mobi', 'azw3', 'fb2', 'cbz', 'txt'])

const MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif'
}

const EXT_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif'
}

function normalizeFormat(fileName: string): string {
  const ext = extname(fileName).replace('.', '').toLowerCase()
  return SUPPORTED.has(ext) ? ext : 'epub'
}

/**
 * 导入一本书。
 *
 * 三条约束：
 *   1. 文件用 sha1 命名落盘——用户原文件名可能是"新建文件夹(2)\1.epub"，直接存会炸；
 *   2. 同一文件重复导入走哈希去重，不产生第二条记录；
 *   3. 标题先用文件名占位，元数据等渲染层用 foliate-js 解析后回填。
 */
export function importBook(fileName: string, bytes: Uint8Array): ImportResult {
  const hash = createHash('sha1').update(bytes).digest('hex')
  const existing = booksRepo.findIdByHash(hash)
  if (existing) {
    const book = booksRepo.getBook(existing)
    return { bookId: existing, duplicate: true, title: book?.title ?? '' }
  }

  const format = normalizeFormat(fileName)
  const absolute = join(booksDir(), `${hash}.${format}`)
  writeFileSync(absolute, bytes)

  const fallbackTitle = basename(fileName, extname(fileName)).trim() || '未命名'
  const id = randomUUID()
  booksRepo.insertBook({
    id,
    title: fallbackTitle,
    format,
    fileHash: hash,
    filePath: toDataPath(absolute),
    fileSize: bytes.length,
    addedAt: Date.now()
  })
  return { bookId: id, duplicate: false, title: fallbackTitle }
}

/** 封面单独存文件（不进数据库），命名同样用书的哈希，便于备份与清理 */
export function saveCover(bookId: string, cover: CoverBytes): void {
  const ext = MIME_EXT[cover.mime] ?? 'jpg'
  const hash = getFileHash(bookId)
  const absolute = join(coversDir(), `${hash}.${ext}`)
  writeFileSync(absolute, cover.bytes)
  booksRepo.setCoverPath(bookId, toDataPath(absolute))
}

function getFileHash(bookId: string): string {
  const book = booksRepo.getBook(bookId)
  return book?.fileHash ?? bookId
}

export function coverMimeForPath(path: string): string {
  return EXT_MIME[extname(path).replace('.', '').toLowerCase()] ?? 'image/jpeg'
}
