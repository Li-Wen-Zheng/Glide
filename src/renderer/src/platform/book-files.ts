/**
 * 浏览器预览里书的字节与封面存哪：IndexedDB。
 *
 * 为什么不是 localStorage：它只收字符串，一本书十几 MB 转成 base64 还会再涨三分之一，
 * 并且同步读写会卡住主线程；IndexedDB 能直接存二进制、异步读写、容量按配额走。
 *
 * 为什么不是真正的文件：浏览器预览没有主进程，网页也拿不到用户的本地目录
 * （File System Access API 只有 Chromium 系，且每次都要用户授权）。
 * 预览版的目的只是"改 UI 不用起 Electron"，数据留在浏览器里正合适。
 *
 * 桌面版完全不经过这里：书的字节由主进程写进 `%APPDATA%\Glide\library\books`，
 * 见 `src/main/services/import.ts`。
 */

const DB_NAME = 'glide-books'
const DB_VERSION = 1
const STORE = 'files'

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE)
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error ?? new Error('打不开本地书库'))
    })
  }
  return dbPromise
}

/** 书的路径由 id + 格式推出来，不用在书单里另存一列 */
function bookKey(bookId: string, format: string): string {
  return `books/${bookId}.${format}`
}

function coverKey(bookId: string, mime: string): string {
  const ext = mime.includes('png')
    ? 'png'
    : mime.includes('webp')
      ? 'webp'
      : mime.includes('gif')
        ? 'gif'
        : 'jpg'
  return `covers/${bookId}.${ext}`
}

async function writeBinary(key: string, bytes: Uint8Array): Promise<void> {
  const db = await openDb()
  // slice 出来一份独立的 buffer：避免把调用方更大的 ArrayBuffer（含无关字节）整个存进去
  const copy = bytes.slice()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).put(copy, key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('写入失败'))
    tx.onabort = () => reject(tx.error ?? new Error('写入被中止'))
  })
}

async function readBinary(key: string): Promise<Uint8Array | null> {
  try {
    const db = await openDb()
    return await new Promise<Uint8Array | null>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly')
      const request = tx.objectStore(STORE).get(key)
      request.onsuccess = () => {
        const value = request.result as Uint8Array | undefined
        resolve(value ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : null)
      }
      request.onerror = () => reject(request.error ?? new Error('读取失败'))
    })
  } catch {
    // 数据库打不开（隐私模式 / 被清过）时返回 null，交给上层报"文件不在了"
    return null
  }
}

async function deleteKey(key: string): Promise<void> {
  const db = await openDb()
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).delete(key)
    tx.oncomplete = () => resolve()
    // 删不掉不阻塞删除书籍：留下一个孤儿二进制，下次导入同 id 时会被覆盖
    tx.onerror = () => resolve()
    tx.onabort = () => resolve()
  })
}

export async function saveBookBytes(
  bookId: string,
  format: string,
  bytes: Uint8Array
): Promise<void> {
  await writeBinary(bookKey(bookId, format), bytes)
}

export async function readBookBytes(bookId: string, format: string): Promise<Uint8Array | null> {
  return readBinary(bookKey(bookId, format))
}

export async function saveCover(
  bookId: string,
  mime: string,
  bytes: Uint8Array
): Promise<void> {
  await writeBinary(coverKey(bookId, mime), bytes)
}

export async function readCover(bookId: string, mime: string): Promise<Uint8Array | null> {
  return readBinary(coverKey(bookId, mime))
}

/** 删除时把候选扩展名都试一遍：记不清当初存成什么格式也不会留下垃圾 */
export async function deleteBookFiles(
  bookId: string,
  format: string,
  hasCover: boolean
): Promise<void> {
  const keys = [bookKey(bookId, format)]
  if (hasCover) {
    for (const ext of ['jpg', 'png', 'webp', 'gif']) keys.push(`covers/${bookId}.${ext}`)
  }
  await Promise.all(keys.map((key) => deleteKey(key)))
}
