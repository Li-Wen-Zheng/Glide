/**
 * 主进程侧的 EPUB 元数据解析（只给预置书首次导入用）。
 *
 * 渲染层导入用户图书时用 foliate-js 解析；预置书要在窗口创建之前就带上书名、作者和封面，
 * 那时渲染进程还不存在，所以这里用 fflate 直接读 OPF——只取书目信息与封面图，不碰正文。
 */
import { unzipSync, strFromU8 } from 'fflate'
import { posix } from 'node:path'
import type { BookMeta, CoverBytes } from '@core/types'

export interface EpubMetaResult {
  meta: BookMeta
  cover: CoverBytes | null
}

const COVER_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif'
}

function decodeEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
      if (body[0] === '#') {
        const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
        return Number.isFinite(code) ? String.fromCodePoint(code) : whole
      }
      switch (body) {
        case 'amp':
          return '&'
        case 'lt':
          return '<'
        case 'gt':
          return '>'
        case 'quot':
          return '"'
        case 'apos':
          return "'"
        default:
          return whole
      }
    })
}

/** 去掉简介里的 HTML 标签与多余空白，存进库的是纯文本 */
function plainText(raw: string): string {
  return decodeEntities(raw.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function tagValues(opf: string, localName: string): string[] {
  const pattern = new RegExp(
    `<(?:[A-Za-z0-9]+:)?${localName}\\b[^>]*>([\\s\\S]*?)</(?:[A-Za-z0-9]+:)?${localName}>`,
    'g'
  )
  const values: string[] = []
  for (const match of opf.matchAll(pattern)) {
    const text = plainText(match[1] ?? '')
    if (text) values.push(text)
  }
  return values
}

function attr(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i'))
  return match ? decodeEntities(match[1]) : null
}

interface ManifestItem {
  id: string
  href: string
  mediaType: string
  properties: string
}

function manifestItems(opf: string): ManifestItem[] {
  const items: ManifestItem[] = []
  for (const match of opf.matchAll(/<item\b[^>]*\/?>/gi)) {
    const tag = match[0]
    items.push({
      id: attr(tag, 'id') ?? '',
      href: attr(tag, 'href') ?? '',
      mediaType: attr(tag, 'media-type') ?? '',
      properties: attr(tag, 'properties') ?? ''
    })
  }
  return items
}

/** OPF 里的 href 相对 OPF 所在目录；zip 条目名是 POSIX 路径 */
function resolveEntry(opfPath: string, href: string): string {
  const dir = posix.dirname(opfPath)
  const joined = posix.normalize(posix.join(dir, href.split('#')[0]))
  return joined
}

function pickCover(items: ManifestItem[], opfPath: string, opf: string): ManifestItem | null {
  const byId = new Map(items.map((item) => [item.id, item]))
  const isImage = (item: ManifestItem): boolean =>
    item.mediaType.startsWith('image/') || /\.(jpe?g|png|webp|gif)$/i.test(item.href)

  // EPUB 3：manifest 上直接标 cover-image
  const marked = items.find((item) => item.properties.split(/\s+/).includes('cover-image'))
  if (marked && isImage(marked)) return marked

  // EPUB 2：<meta name="cover" content="cover-id"/>
  for (const match of opf.matchAll(/<meta\b[^>]*\/?>/gi)) {
    const tag = match[0]
    if ((attr(tag, 'name') ?? '').toLowerCase() !== 'cover') continue
    const item = byId.get(attr(tag, 'content') ?? '')
    if (item && isImage(item)) return item
  }

  // 兜底：文件名里带 cover 的图片
  return items.find((item) => isImage(item) && /cover/i.test(item.href)) ?? null
}

export function readEpubMeta(bytes: Uint8Array): EpubMetaResult | null {
  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(bytes)
  } catch {
    return null
  }

  const container = entries['META-INF/container.xml']
  if (!container) return null
  const rootfile = strFromU8(container).match(/<rootfile\b[^>]*\/?>/i)?.[0]
  const opfPath = rootfile ? attr(rootfile, 'full-path') : null
  if (!opfPath || !entries[opfPath]) return null

  const opf = strFromU8(entries[opfPath])
  const titles = tagValues(opf, 'title')
  const creators = tagValues(opf, 'creator')

  const meta: BookMeta = {
    title: titles[0] ?? null,
    author: creators.length ? creators.join('、') : null,
    language: tagValues(opf, 'language')[0] ?? null,
    publisher: tagValues(opf, 'publisher')[0] ?? null,
    description: tagValues(opf, 'description')[0] ?? null
  }

  const coverItem = pickCover(manifestItems(opf), opfPath, opf)
  let cover: CoverBytes | null = null
  if (coverItem) {
    const entryName = resolveEntry(opfPath, coverItem.href)
    const raw = entries[entryName] ?? entries[decodeURIComponent(entryName)]
    const ext = entryName.split('.').pop()?.toLowerCase() ?? ''
    const mime = COVER_MIME[ext]
    if (raw && mime) cover = { bytes: raw, mime }
  }

  return { meta, cover }
}
