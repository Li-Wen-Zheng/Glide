/**
 * 统一书内语料提取、会话级共享、IndexedDB 跨会话缓存与索引 Worker 调度。
 *
 * 解决的问题：
 *   1. 旧实现里 `book-search.ts` 与 `dict-occurrences.ts` 各自逐章 `createDocument()` 解析全书，
 *      同本书会被完整解析两遍；
 *   2. 关书重开或重启应用后，下次搜索/查词还要重新解压 XML；
 *   3. Web Worker 把 CPU 密集的分词/建库移出主线程，避免翻页/打字掉帧。
 */
import { BLOCK_SELECTOR } from './selection'
import type { FoliateViewElement } from './foliate'
import {
  buildMiniSearchSerialized,
  scanOccurrenceBatches,
  type CorpusSectionInput,
  type OccurrenceBatchPayload
} from './search-core'
import type { SearchWorkerRequest, SearchWorkerResponse } from './search-worker'

export interface SectionLike {
  id?: string
  createDocument?: () => Promise<Document>
  load?: () => Promise<Document>
}

export interface BookCorpus {
  readonly total: number
  readonly done: number
  readonly ready: boolean
  readonly cached: boolean
  readonly labels: readonly string[]
  readonly sections: ReadonlyArray<string[] | undefined>
  readonly promise: Promise<ReadonlyArray<string[]>>
  subscribe(listener: () => void): () => void
}

/** 章节里的段级元素；只留叶子块，避免 blockquote 套 p 时同一段算两遍 */
export function collectLeafBlocks(doc: Document): HTMLElement[] {
  return Array.from(doc.querySelectorAll<HTMLElement>(BLOCK_SELECTOR)).filter(
    (el) => !el.querySelector(BLOCK_SELECTOR)
  )
}

/** 目录 → 章节名（对不上目录的封面/版权页用「第 N 章」兜底） */
export function resolveSectionLabels(view: FoliateViewElement, sections: SectionLike[]): string[] {
  const byPath = new Map<string, string>()
  const walk = (items: Array<{ label?: unknown; href?: unknown; subitems?: unknown }>): void => {
    for (const item of items) {
      const href = typeof item.href === 'string' ? item.href : ''
      const label = typeof item.label === 'string' ? item.label : ''
      const path = href.split('#')[0]
      if (path && label && !byPath.has(path)) byPath.set(path, label)
      if (Array.isArray(item.subitems)) walk(item.subitems as typeof items)
    }
  }
  walk((view.book.toc ?? []) as Array<{ label?: unknown; href?: unknown; subitems?: unknown }>)
  return sections.map((section, index) => {
    const path = typeof section.id === 'string' ? section.id.split('#')[0] : ''
    return (path ? byPath.get(path) : undefined) || `第 ${index + 1} 章`
  })
}

// ---------------------------------------------------------------- IndexedDB 持久化语料缓存

const CORPUS_DB_NAME = 'glide_corpus_v1'
const CORPUS_STORE = 'corpora'
const MAX_CACHED_BOOKS = 6

interface CachedCorpusRecord {
  key: string
  updatedAt: number
  sections: string[][]
}

function normalizeBookMetaTitle(meta: Record<string, unknown> | undefined): string {
  if (!meta) return ''
  const id = typeof meta.identifier === 'string' ? meta.identifier.trim() : ''
  if (id) return id
  const rawTitle = meta.title
  if (typeof rawTitle === 'string') return rawTitle.trim()
  if (rawTitle && typeof rawTitle === 'object') {
    const first = Object.values(rawTitle as Record<string, unknown>).find((v) => typeof v === 'string')
    if (typeof first === 'string') return first.trim()
  }
  return ''
}

function computeCorpusKey(view: FoliateViewElement, sections: SectionLike[]): string | null {
  if (!sections.length) return null
  const meta = view.book.metadata as unknown as Record<string, unknown> | undefined
  const titleOrId = normalizeBookMetaTitle(meta)
  const firstId = typeof sections[0]?.id === 'string' ? sections[0].id : ''
  const lastId = typeof sections[sections.length - 1]?.id === 'string' ? sections[sections.length - 1].id : ''
  if (!titleOrId && !firstId) return null
  return `${titleOrId}|${sections.length}|${firstId}|${lastId}`
}

let dbPromise: Promise<IDBDatabase | null> | null = null

function openCorpusDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(CORPUS_DB_NAME, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(CORPUS_STORE)) {
          const store = db.createObjectStore(CORPUS_STORE, { keyPath: 'key' })
          store.createIndex('updatedAt', 'updatedAt', { unique: false })
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
      req.onblocked = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
  return dbPromise
}

/** 统计 IndexedDB 中缓存的书内语料份数与估算字节数（设置页「存储与缓存管理」用） */
export async function getCorpusCacheStats(): Promise<{ count: number; bytes: number }> {
  const db = await openCorpusDb()
  if (!db) return { count: 0, bytes: 0 }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(CORPUS_STORE, 'readonly')
      const req = tx.objectStore(CORPUS_STORE).getAll()
      req.onsuccess = () => {
        const list = (req.result as CachedCorpusRecord[] | undefined) ?? []
        let bytes = 0
        for (const rec of list) {
          for (const sec of rec.sections ?? []) {
            for (const block of sec) bytes += block.length * 2
          }
        }
        resolve({ count: list.length, bytes })
      }
      req.onerror = () => resolve({ count: 0, bytes: 0 })
    } catch {
      resolve({ count: 0, bytes: 0 })
    }
  })
}

/** 清空全部书内语料缓存（可随时按需重建，不影响图书与笔记） */
export async function clearCorpusCache(): Promise<void> {
  const db = await openCorpusDb()
  if (!db) return
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(CORPUS_STORE, 'readwrite')
      tx.objectStore(CORPUS_STORE).clear()
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    } catch {
      resolve()
    }
  })
}

async function readCachedCorpus(key: string, expectedSections: number): Promise<string[][] | null> {
  const db = await openCorpusDb()
  if (!db) return null
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(CORPUS_STORE, 'readonly')
      const req = tx.objectStore(CORPUS_STORE).get(key)
      req.onsuccess = () => {
        const record = req.result as CachedCorpusRecord | undefined
        if (record && Array.isArray(record.sections) && record.sections.length === expectedSections) {
          resolve(record.sections)
          return
        }
        resolve(null)
      }
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function writeCachedCorpus(key: string, sections: string[][]): Promise<void> {
  const db = await openCorpusDb()
  if (!db) return
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(CORPUS_STORE, 'readwrite')
      const store = tx.objectStore(CORPUS_STORE)
      const record: CachedCorpusRecord = { key, updatedAt: Date.now(), sections }
      store.put(record)

      const countReq = store.count()
      countReq.onsuccess = () => {
        const excess = countReq.result - MAX_CACHED_BOOKS
        if (excess <= 0) return
        const idx = store.index('updatedAt')
        let remaining = excess
        idx.openCursor().onsuccess = (ev) => {
          const cursor = (ev.target as IDBRequest<IDBCursorWithValue | null>).result
          if (!cursor || remaining <= 0) return
          if ((cursor.value as CachedCorpusRecord).key !== key) {
            cursor.delete()
            remaining -= 1
          }
          cursor.continue()
        }
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    } catch {
      resolve()
    }
  })
}

// ---------------------------------------------------------------- 会话级共享语料流

class BookCorpusSession implements BookCorpus {
  readonly total: number
  done = 0
  ready = false
  cached = false
  readonly labels: string[]
  readonly sections: Array<string[] | undefined>
  readonly promise: Promise<ReadonlyArray<string[]>>

  private readonly listeners = new Set<() => void>()

  constructor(view: FoliateViewElement) {
    const rawSections = (view.book.sections ?? []) as SectionLike[]
    this.total = rawSections.length
    this.labels = resolveSectionLabels(view, rawSections)
    this.sections = new Array<string[] | undefined>(rawSections.length)
    this.promise = this.extractAll(view, rawSections)
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private notify(): void {
    for (const listener of this.listeners) listener()
  }

  private async extractAll(view: FoliateViewElement, rawSections: SectionLike[]): Promise<string[][]> {
    const cacheKey = computeCorpusKey(view, rawSections)
    if (cacheKey) {
      const cachedSections = await readCachedCorpus(cacheKey, rawSections.length)
      if (cachedSections) {
        for (let i = 0; i < cachedSections.length; i += 1) {
          this.sections[i] = cachedSections[i]
        }
        this.done = rawSections.length
        this.cached = true
        this.ready = true
        this.notify()
        return cachedSections
      }
    }

    const collected: string[][] = new Array(rawSections.length)
    for (let index = 0; index < rawSections.length; index += 1) {
      const section = rawSections[index]
      const create = section.createDocument ?? section.load
      let blocks: string[] = []
      if (create) {
        try {
          const doc = await create.call(section)
          blocks = collectLeafBlocks(doc).map((el) => el.textContent ?? '')
        } catch {
          // 单章损坏不影响其它章
        }
      }
      this.sections[index] = blocks
      collected[index] = blocks
      this.done = index + 1
      this.notify()
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }

    this.ready = true
    this.notify()
    if (cacheKey) void writeCachedCorpus(cacheKey, collected)
    return collected
  }
}

const corpusCache = new WeakMap<object, BookCorpusSession>()

export function getBookCorpus(view: FoliateViewElement): BookCorpus {
  const key = view.book as unknown as object | undefined
  if (key && typeof key === 'object') {
    const existing = corpusCache.get(key)
    if (existing) return existing
    const session = new BookCorpusSession(view)
    corpusCache.set(key, session)
    return session
  }
  return new BookCorpusSession(view)
}

// ---------------------------------------------------------------- Web Worker 单例 RPC + 主线程兜底

let workerInstance: Worker | null = null
let workerDisabled = false
let nextWorkerReqId = 1
const pendingWorkerRequests = new Map<
  number,
  { resolve: (res: SearchWorkerResponse) => void; reject: (err: Error) => void }
>()

function rejectAllWorkerRequests(reason: string): void {
  const err = new Error(reason)
  for (const [, entry] of pendingWorkerRequests) entry.reject(err)
  pendingWorkerRequests.clear()
}

function ensureSearchWorker(): Worker | null {
  if (workerDisabled || typeof Worker !== 'function') return null
  if (workerInstance) return workerInstance
  try {
    const worker = new Worker(new URL('./search-worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event: MessageEvent<SearchWorkerResponse>) => {
      const msg = event.data
      const entry = pendingWorkerRequests.get(msg.id)
      if (!entry) return
      pendingWorkerRequests.delete(msg.id)
      if (!msg.ok) {
        entry.reject(new Error(msg.error))
      } else {
        entry.resolve(msg)
      }
    }
    worker.onerror = () => {
      workerDisabled = true
      workerInstance = null
      try {
        worker.terminate()
      } catch {
        // 忽略关闭错误
      }
      rejectAllWorkerRequests('search worker crashed')
    }
    workerInstance = worker
    return worker
  } catch {
    workerDisabled = true
    return null
  }
}

async function callSearchWorker(req: SearchWorkerRequest): Promise<SearchWorkerResponse | null> {
  const worker = ensureSearchWorker()
  if (!worker) return null
  return new Promise<SearchWorkerResponse | null>((resolve) => {
    pendingWorkerRequests.set(req.id, {
      resolve: (res) => resolve(res),
      reject: () => resolve(null)
    })
    try {
      worker.postMessage(req)
    } catch {
      pendingWorkerRequests.delete(req.id)
      resolve(null)
    }
  })
}

export async function buildMiniSearchInWorker(
  sections: CorpusSectionInput[]
): Promise<{ json: string; size: number }> {
  const res = await callSearchWorker({ id: nextWorkerReqId++, kind: 'mini', sections })
  if (res && res.ok && res.kind === 'mini') {
    return { json: res.json, size: res.size }
  }
  return buildMiniSearchSerialized(sections)
}

export async function scanOccurrencesInWorker(
  sections: CorpusSectionInput[]
): Promise<OccurrenceBatchPayload> {
  const res = await callSearchWorker({ id: nextWorkerReqId++, kind: 'occ', sections })
  if (res && res.ok && res.kind === 'occ') {
    return res.payload
  }
  return scanOccurrenceBatches(sections)
}
