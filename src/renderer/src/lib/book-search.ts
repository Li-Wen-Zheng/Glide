/**
 * 书内全文搜索（MiniSearch + Web Worker + 共享语料缓存）。
 *
 * 与 `lib/dict-occurrences.ts` 共用 `lib/book-corpus.ts` 提取的正文与 `search-worker.ts`：
 *   - 整书 XML 只解析一次（同会话搜索/查词共享，关书重开走 IndexedDB 缓存）；
 *   - 分词（Intl.Segmenter 中文分词）与建索引全程跑在 Web Worker，主线程不掉帧；
 *   - 索引粒度仍为「段」，跳转重建 Range → foliate getCFI → goTo，落点精确到句。
 */
import MiniSearch from 'minisearch'
import { buildMiniSearchInWorker, collectLeafBlocks, getBookCorpus, type SectionLike } from './book-corpus'
import type { FoliateViewElement } from './foliate'
import { createMiniSearchOptions, type SearchDoc } from './search-core'
import { rangeFromOffsets } from './selection'

export interface SearchHit {
  id: string
  section: number
  block: number
  /** 归一化空白后的段落文本（展示用） */
  text: string
  score: number
}

export interface BookSearchIndex {
  /** 收录的段落数 */
  readonly size: number
  search(query: string): SearchHit[]
  /** 跳到命中段落：重新打开该章 → 段内定位 → CFI → goTo */
  jump(hit: SearchHit, query: string): Promise<void>
}

/** 一次最多返回多少条：搜索面板是"快速定位"，不是结果浏览器 */
const MAX_RESULTS = 60

const searchIndexCache = new WeakMap<object, Promise<BookSearchIndex>>()

/**
 * 给整本书建索引，并按 book 对象做会话级缓存。
 */
export function buildBookSearch(
  view: FoliateViewElement,
  onProgress?: (done: number, total: number) => void
): Promise<BookSearchIndex> {
  const key = view.book as unknown as object | undefined
  if (key && typeof key === 'object') {
    const cached = searchIndexCache.get(key)
    if (cached) {
      return cached.then((index) => {
        const total = (view.book.sections ?? []).length
        onProgress?.(total, total)
        return index
      })
    }
  }

  const task = buildBookSearchInternal(view, onProgress).catch((err) => {
    if (key && typeof key === 'object') searchIndexCache.delete(key)
    throw err
  })
  if (key && typeof key === 'object') {
    searchIndexCache.set(key, task)
  }
  return task
}

async function buildBookSearchInternal(
  view: FoliateViewElement,
  onProgress?: (done: number, total: number) => void
): Promise<BookSearchIndex> {
  const sections = (view.book.sections ?? []) as SectionLike[]
  const corpus = getBookCorpus(view)

  onProgress?.(corpus.done, corpus.total)
  const unsubscribe = corpus.subscribe(() => {
    onProgress?.(corpus.done, corpus.total)
  })

  let rawSections: ReadonlyArray<string[]>
  try {
    rawSections = await corpus.promise
  } finally {
    unsubscribe()
  }
  onProgress?.(corpus.total, corpus.total)

  const workerInput = rawSections.map((blocks, section) => ({ section, blocks }))
  const { json, size } = await buildMiniSearchInWorker(workerInput)
  const engine = await MiniSearch.loadJSONAsync<SearchDoc>(json, createMiniSearchOptions())

  return {
    size,
    search(query: string): SearchHit[] {
      const q = query.trim()
      if (!q) return []
      const results = engine.search(q) as unknown as Array<{
        id: string
        section: number
        block: number
        text: string
        score: number
      }>
      return results.slice(0, MAX_RESULTS).map((r) => ({
        id: r.id,
        section: r.section,
        block: r.block,
        text: r.text,
        score: r.score
      }))
    },
    async jump(hit: SearchHit, query: string): Promise<void> {
      const section = sections[hit.section]
      const create = section?.createDocument ?? section?.load
      if (!create) throw new Error('这一章打不开了')
      const doc = await create.call(section)
      const block = collectLeafBlocks(doc)[hit.block]
      if (!block) throw new Error('原位置变了，请重新搜索')
      const text = block.textContent ?? ''
      const needle = query.trim().toLowerCase()
      // 索引里存的是归一化文本，偏移必须按原始 textContent 重算
      const at = needle ? text.toLowerCase().indexOf(needle) : -1
      const start = at >= 0 ? at : 0
      const end = at >= 0 ? at + needle.length : Math.min(text.length, 1)
      const range = rangeFromOffsets(doc, block, start, end)
      if (!range) throw new Error('定位失败')
      await view.goTo(view.getCFI(hit.section, range))
    }
  }
}
