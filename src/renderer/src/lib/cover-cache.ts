/**
 * 书卡封面的 blob URL 缓存。
 *
 * 书架上有几百本书时，逐本 IPC 取封面 + 建 blob URL + 解码大图会把滚动拖成幻灯片。
 * 这里只让「接近视口」的书卡去取封面，取到的按 bookId 缓存，来回滚动不再重复取。
 *
 * URL 不主动回收：开书 / 合书过场和拖拽替身都要用同一个 URL 画封面，
 * 提前 revoke 会让飞行中的封面变成裂图。书从书库删掉时再由 dropCoverUrl 回收。
 */
import { bytesToBlob } from './foliate'

const urls = new Map<string, string>()
const inflight = new Map<string, Promise<string | null>>()
const loadedUrls = new Set<string>()

export function cachedCoverUrl(bookId: string): string | null {
  return urls.get(bookId) ?? null
}

export function isCoverLoaded(url: string | null): boolean {
  return Boolean(url && loadedUrls.has(url))
}

export function markCoverLoaded(url: string | null): void {
  if (url) loadedUrls.add(url)
}

export function loadCoverUrl(bookId: string): Promise<string | null> {
  const cached = urls.get(bookId)
  if (cached) return Promise.resolve(cached)

  const pending = inflight.get(bookId)
  if (pending) return pending

  const task = window.api.books
    .getCover(bookId)
    .then((cover) => {
      if (!cover) return null
      const url = URL.createObjectURL(bytesToBlob(cover.bytes, cover.mime))
      urls.set(bookId, url)
      return url
    })
    .catch(() => null)
    .finally(() => {
      inflight.delete(bookId)
    })

  inflight.set(bookId, task)
  return task
}

export function dropCoverUrl(bookId: string): void {
  const url = urls.get(bookId)
  if (!url) return
  urls.delete(bookId)
  loadedUrls.delete(url)
  URL.revokeObjectURL(url)
}
