import { nativeImage } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type { CoverBytes, ImportResult } from '@core/types'
import { booksDir, coverCacheDir, coversDir, toDataPath } from '../paths'
import * as booksRepo from '../db/repositories/books'

const COVER_THUMB_MAX_W = 480
const COVER_THUMB_MAX_H = 720
const COVER_THUMB_QUALITY = 82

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

/** EPUB/CBZ 本质是 zip，头四个字节必然是 PK\x03\x04 */
function looksLikeZip(bytes: Uint8Array): boolean {
  return bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04
}

function looksLikePdf(bytes: Uint8Array): boolean {
  return (
    bytes.length > 4 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 // F
  )
}

/**
 * 校验扩展名与文件头。
 *
 * 这一步不能省：不校验的话，任何文件（比如一张封面图）都能变成"书"，
 * 直到用户点开时才报 "File type not supported"——错误离现场太远，根本查不出来。
 */
function assertSupported(fileName: string, bytes: Uint8Array): string {
  const format = extname(fileName).replace('.', '').toLowerCase()
  if (!SUPPORTED.has(format)) {
    throw new Error(`不支持的文件类型「${format || '无扩展名'}」，仅支持 EPUB / PDF / MOBI / AZW3 / FB2 / CBZ / TXT`)
  }
  if ((format === 'epub' || format === 'cbz') && !looksLikeZip(bytes)) {
    throw new Error('这个文件不是有效的 EPUB（文件头不是 zip，可能已损坏或受 DRM 保护）')
  }
  if (format === 'pdf' && !looksLikePdf(bytes)) {
    throw new Error('这个文件不是有效的 PDF（文件头不匹配）')
  }
  return format
}

/**
 * 导入一本书。
 *
 * 三条约束：
 *   1. 文件用 sha1 命名落盘——用户原文件名可能是"新建文件夹(2)\1.epub"，直接存会炸；
 *   2. 同一文件重复导入走哈希去重，不产生第二条记录；
 *   3. 标题先用文件名占位，元数据等渲染层用 foliate-js 解析后回填。
 */
export function importBook(fileName: string, bytes: Uint8Array, addedAt = Date.now()): ImportResult {
  const format = assertSupported(fileName, bytes)

  const hash = createHash('sha1').update(bytes).digest('hex')
  const existing = booksRepo.findIdByHash(hash)
  if (existing) {
    const book = booksRepo.getBook(existing)
    return { bookId: existing, duplicate: true, title: book?.title ?? '' }
  }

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
    addedAt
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

const inflightThumbs = new Map<string, Promise<CoverBytes | null>>()

function thumbPathFor(bookId: string): string {
  return join(coverCacheDir(), `${bookId}.jpg`)
}

/**
 * 书架封面缩略图读取与按需生成（原图仍在 library/covers 保持无损以供备份）。
 *
 * 将动辄 1600×2500+ 的封面缩放到 ≤480×720 JPEG（约 15–35 KB），
 * 把 GPU 解码内存和滚动期 ImageDecodeCache 淘汰压力压低一个数量级。
 */
export function readCoverThumb(bookId: string, coverPath: string): Promise<CoverBytes | null> {
  const existing = inflightThumbs.get(bookId)
  if (existing) return existing

  const task = (async (): Promise<CoverBytes | null> => {
    const thumbPath = thumbPathFor(bookId)
    try {
      const cached = await readFile(thumbPath)
      if (cached.length > 0) return { bytes: cached, mime: 'image/jpeg' }
    } catch {
      // 尚未生成缩略图，继续从原图派生
    }

    let raw: Buffer
    try {
      raw = await readFile(coverPath)
    } catch {
      return null
    }

    const fallbackMime = coverMimeForPath(coverPath)
    try {
      const image = nativeImage.createFromBuffer(raw)
      if (image.isEmpty()) return { bytes: raw, mime: fallbackMime }
      const { width, height } = image.getSize()
      if (width <= COVER_THUMB_MAX_W && height <= COVER_THUMB_MAX_H) {
        return { bytes: raw, mime: fallbackMime }
      }
      const scale = Math.min(COVER_THUMB_MAX_W / width, COVER_THUMB_MAX_H / height)
      const targetW = Math.max(1, Math.round(width * scale))
      const targetH = Math.max(1, Math.round(height * scale))
      const jpeg = image.resize({ width: targetW, height: targetH, quality: 'good' }).toJPEG(COVER_THUMB_QUALITY)
      if (jpeg.length > 0) {
        try {
          mkdirSync(coverCacheDir(), { recursive: true })
          await writeFile(thumbPath, jpeg)
        } catch {
          // 写缓存失败不影响本次返回
        }
        return { bytes: jpeg, mime: 'image/jpeg' }
      }
    } catch {
      // nativeImage 解码异常（如特殊 webp/gif）直接回落原图
    }
    return { bytes: raw, mime: fallbackMime }
  })().finally(() => {
    inflightThumbs.delete(bookId)
  })

  inflightThumbs.set(bookId, task)
  return task
}

export function dropCoverThumb(bookId: string): void {
  void unlink(thumbPathFor(bookId)).catch(() => {
    // 缩略图可能尚未生成或已清理
  })
}
