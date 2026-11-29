import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'

/**
 * 书的字节与封面存哪。
 *
 * 用 Capacitor 的 Filesystem 而不是浏览器 IndexedDB，是因为它有两个身份：
 *   - 在 iOS 上：写进 App 沙盒的 Documents（真实文件，能被 iCloud 备份、
 *     能用「文件」App 导出来，也不会像 WebView 的网站数据那样被系统清理）
 *   - 在浏览器预览里：插件自己退化成 IndexedDB，所以同一套代码在本地也能跑通
 *
 * 也就是说，这段代码在预览里验证过的路径，就是手机上跑的路径——
 * 这是当初选它而不是自己写 IndexedDB 的全部理由。
 *
 * 代价：原生端二进制要走 base64（插件只接受 base64 字符串写文件），
 * 一本书 10MB 大约多花一两百毫秒。相比"书被系统清掉"，这个代价可以接受。
 */

const BOOK_DIR = 'books'
const COVER_DIR = 'covers'
const EXPORT_DIR = 'exports'

/**
 * 存在 Documents 而不是 Data：
 * Documents 配合 Info.plist 里的 UIFileSharingEnabled，会在「文件」App 里
 * 以 AYreader 文件夹的形式出现——书能拷出来备份，也能直接拖 EPUB 进去。
 * 代价是用户也能手动删改这些文件，所以 read 失败时给的是"文件不在了"这种明确提示。
 */
const ROOT = Directory.Documents

/** Uint8Array → base64。分块拼接，避免 String.fromCharCode(...大数组) 爆栈 */
export function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

/** base64 → Uint8Array。容忍带 data URL 前缀的写法 */
export function base64ToBytes(base64: string): Uint8Array {
  const payload = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64
  const binary = atob(payload)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** 书的路径由 id + 格式推出来，不用在数据库里另存一列 */
export function bookFilePath(bookId: string, format: string): string {
  return `${BOOK_DIR}/${bookId}.${format}`
}

export function coverFilePath(bookId: string, mime: string): string {
  const ext = mime.includes('png')
    ? 'png'
    : mime.includes('webp')
      ? 'webp'
      : mime.includes('gif')
        ? 'gif'
        : 'jpg'
  return `${COVER_DIR}/${bookId}.${ext}`
}

/** recursive 让子目录在第一次写入时自动建出来 */
async function writeBinary(path: string, bytes: Uint8Array): Promise<void> {
  await Filesystem.writeFile({
    path,
    data: bytesToBase64(bytes),
    directory: ROOT,
    recursive: true
  })
}

async function readBinary(path: string): Promise<Uint8Array | null> {
  try {
    const result = await Filesystem.readFile({ path, directory: ROOT })
    // Web 端可能直接给 Blob，原生端给 base64 字符串
    if (typeof result.data === 'string') return base64ToBytes(result.data)
    return new Uint8Array(await result.data.arrayBuffer())
  } catch {
    // 文件不在（被用户清过数据 / 导入失败）时返回 null，交给上层报错
    return null
  }
}

export async function saveBookBytes(
  bookId: string,
  format: string,
  bytes: Uint8Array
): Promise<void> {
  await writeBinary(bookFilePath(bookId, format), bytes)
}

export async function readBookBytes(bookId: string, format: string): Promise<Uint8Array | null> {
  return readBinary(bookFilePath(bookId, format))
}

export async function saveCover(
  bookId: string,
  mime: string,
  bytes: Uint8Array
): Promise<void> {
  await writeBinary(coverFilePath(bookId, mime), bytes)
}

export async function readCover(bookId: string, mime: string): Promise<Uint8Array | null> {
  return readBinary(coverFilePath(bookId, mime))
}

/** 删除时把候选扩展名都试一遍：记不清当初存成什么格式也不会留下垃圾文件 */
export async function deleteBookFiles(bookId: string, format: string, hasCover: boolean): Promise<void> {
  const targets = [bookFilePath(bookId, format)]
  if (hasCover) {
    for (const ext of ['jpg', 'png', 'webp', 'gif']) targets.push(`${COVER_DIR}/${bookId}.${ext}`)
  }
  await Promise.all(
    targets.map((path) =>
      Filesystem.deleteFile({ path, directory: ROOT }).catch(() => {
        // 文件本来就不在，忽略
      })
    )
  )
}

/**
 * 写一个纯文本导出（生词本 CSV 之类）。
 *
 * 存在的理由：iOS 的 WKWebView 里 `a[download]` 没有落盘的地方——
 * 点了要么没反应，要么弹个分享面板。写到 Documents/exports 才是真的"存下来了"，
 * 而且因为开了 UIFileSharingEnabled，用户在「文件」App 里能直接看到它。
 */
export async function saveTextExport(fileName: string, text: string): Promise<string> {
  const path = `${EXPORT_DIR}/${fileName}`
  await Filesystem.writeFile({
    path,
    data: text,
    directory: ROOT,
    encoding: Encoding.UTF8,
    recursive: true
  })
  return path
}
