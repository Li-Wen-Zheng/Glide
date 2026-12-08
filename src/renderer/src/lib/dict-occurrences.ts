/**
 * 「本书出现 N 次」索引（docs/18 §3.8，docs/15 §3 面板图）。
 *
 * 与 `lib/book-search.ts` 共用 `lib/book-corpus.ts` 语料与 `search-worker.ts`：
 *   - 语料共享 + IndexedDB 持久化，同一本书不重复跑 `createDocument()`；
 *   - 正则分词与四元组构建在 Web Worker 批处理完成，返回零对象分配的 `Int32Array`；
 *   - `count()` 是分片 Map 求和，`countAfter()` 在有序分片内二分查找，`list()` 最多惰性物化 120 条；
 *   - 进度通知按 140ms 节流，避免百章长书建索引期间频繁触发 React 面板重绘。
 */
import {
  collectLeafBlocks,
  getBookCorpus,
  scanOccurrencesInWorker,
  type SectionLike
} from './book-corpus'
import type { FoliateViewElement } from './foliate'
import { normalizeCorpusText, WORD_SOURCE } from './search-core'
import { BLOCK_SELECTOR, offsetOfRangeStart, rangeFromOffsets } from './selection'

/** 一处出现 */
export interface DictOccurrence {
  section: number
  block: number
  start: number
  end: number
  chapterLabel: string
  excerpt: string
  excerptStart: number
  excerptEnd: number
}

/** 当前阅读查词在全书里的位置坐标，供统计「后续还会出现 N 次」 */
export interface OccurrencePosition {
  section: number
  block: number
  offset: number
}

export interface BookOccurrences {
  readonly ready: boolean
  readonly progress: { done: number; total: number }
  count(word: string): number
  countAfter(word: string, pos: OccurrencePosition): number
  list(word: string): DictOccurrence[]
  subscribe(listener: () => void): () => void
}

/** 一次展开最多渲染多少条：`the` 这种词可能有上千处，全渲染会把面板卡住 */
export const MAX_OCCURRENCES = 120

const WORD_SCAN = new RegExp(WORD_SOURCE, 'g')
const EXCERPT_RADIUS = 36
const WORKER_BATCH_SIZE = 12
const NOTIFY_THROTTLE_MS = 140

const cache = new Map<string, OccurrenceIndex>()
const CACHE_LIMIT = 2

/** 查询拆词：小写归一、去外层标点后按空白切成英文词 */
function queryParts(word: string): string[] {
  return normalizeCorpusText(word)
    .toLowerCase()
    .split(' ')
    .map((part) => part.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, ''))
    .filter((part) => /[a-z]/.test(part))
}

function isAfterPosition(sec: number, blk: number, start: number, pos: OccurrencePosition): boolean {
  if (sec > pos.section) return true
  if (sec < pos.section || pos.block < 0) return false
  return blk > pos.block || (blk === pos.block && start > pos.offset)
}

interface IndexedBatch {
  minSection: number
  maxSection: number
  wordToIdx: Map<string, number>
  ranges: Uint32Array
  coords: Int32Array
}

class OccurrenceIndex implements BookOccurrences {
  ready = false
  progress = { done: 0, total: 0 }

  private readonly batches: IndexedBatch[] = []
  private sections: Array<{ blocks: string[]; label: string }> = []
  private readonly listeners = new Set<() => void>()
  private notifyTimer: number | null = null
  private lastNotifyAt = 0

  count(word: string): number {
    if (!this.ready) return 0
    const parts = queryParts(word)
    if (!parts.length) return 0
    if (parts.length === 1) {
      const key = parts[0]
      let total = 0
      for (const batch of this.batches) {
        const idx = batch.wordToIdx.get(key)
        if (idx === undefined) continue
        total += (batch.ranges[idx + 1] - batch.ranges[idx]) >>> 2
      }
      return total
    }
    let total = 0
    this.forEachPhraseMatch(parts, () => {
      total += 1
    })
    return total
  }

  countAfter(word: string, pos: OccurrencePosition): number {
    if (!this.ready) return 0
    const parts = queryParts(word)
    if (!parts.length) return 0
    if (parts.length === 1) {
      const key = parts[0]
      let total = 0
      for (const batch of this.batches) {
        if (batch.maxSection < pos.section) continue
        if (batch.maxSection === pos.section && pos.block < 0) continue
        const idx = batch.wordToIdx.get(key)
        if (idx === undefined) continue
        const startCursor = batch.ranges[idx]
        const endCursor = batch.ranges[idx + 1]
        const hitCount = (endCursor - startCursor) >>> 2
        if (hitCount === 0) continue
        if (batch.minSection > pos.section) {
          total += hitCount
          continue
        }
        // 分片内部按 (section, block, start) 严格升序：二分定位首条严格在 pos 之后的命中
        let lo = 0
        let hi = hitCount - 1
        let firstTrue = hitCount
        const coords = batch.coords
        while (lo <= hi) {
          const mid = (lo + hi) >>> 1
          const base = startCursor + (mid << 2)
          if (isAfterPosition(coords[base], coords[base + 1], coords[base + 2], pos)) {
            firstTrue = mid
            hi = mid - 1
          } else {
            lo = mid + 1
          }
        }
        total += hitCount - firstTrue
      }
      return total
    }
    let total = 0
    this.forEachPhraseMatch(parts, (sec, blk, start) => {
      if (isAfterPosition(sec, blk, start, pos)) total += 1
    })
    return total
  }

  list(word: string): DictOccurrence[] {
    if (!this.ready) return []
    const parts = queryParts(word)
    if (!parts.length) return []
    const out: DictOccurrence[] = []
    if (parts.length === 1) {
      const key = parts[0]
      for (const batch of this.batches) {
        const idx = batch.wordToIdx.get(key)
        if (idx === undefined) continue
        const startCursor = batch.ranges[idx]
        const endCursor = batch.ranges[idx + 1]
        const coords = batch.coords
        for (let c = startCursor; c < endCursor; c += 4) {
          out.push(this.describe(coords[c], coords[c + 1], coords[c + 2], coords[c + 3]))
          if (out.length >= MAX_OCCURRENCES) return out
        }
      }
      return out
    }
    this.forEachPhraseMatch(parts, (sec, blk, start, end) => {
      out.push(this.describe(sec, blk, start, end))
      return out.length < MAX_OCCURRENCES
    })
    return out
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async build(view: FoliateViewElement): Promise<void> {
    const corpus = getBookCorpus(view)
    this.sections = corpus.labels.map((label, idx) => ({
      blocks: corpus.sections[idx] ?? [],
      label
    }))
    this.progress = { done: corpus.done, total: corpus.total }
    this.flushNotify()

    let nextToDispatch = 0
    let workerChain: Promise<void> = Promise.resolve()

    const flushAvailableBatches = (force: boolean): void => {
      const readyCount = corpus.done
      for (let i = nextToDispatch; i < readyCount; i += 1) {
        const blk = corpus.sections[i]
        if (blk && this.sections[i]) this.sections[i].blocks = blk
      }
      while (
        nextToDispatch < readyCount &&
        (force || readyCount - nextToDispatch >= WORKER_BATCH_SIZE)
      ) {
        const from = nextToDispatch
        const to = force ? readyCount : Math.min(readyCount, from + WORKER_BATCH_SIZE)
        nextToDispatch = to
        const batchInputs: Array<{ section: number; blocks: string[] }> = []
        for (let s = from; s < to; s += 1) {
          batchInputs.push({ section: s, blocks: corpus.sections[s] ?? [] })
        }
        workerChain = workerChain.then(async () => {
          const payload = await scanOccurrencesInWorker(batchInputs)
          const wordToIdx = new Map<string, number>()
          for (let w = 0; w < payload.vocab.length; w += 1) {
            wordToIdx.set(payload.vocab[w], w)
          }
          this.batches.push({
            minSection: from,
            maxSection: to - 1,
            wordToIdx,
            ranges: payload.ranges,
            coords: payload.coords
          })
        })
      }
    }

    flushAvailableBatches(corpus.ready)
    const unsubscribe = corpus.subscribe(() => {
      this.progress = { done: corpus.done, total: corpus.total }
      flushAvailableBatches(corpus.ready)
      this.scheduleNotify()
    })

    try {
      await corpus.promise
      this.progress = { done: corpus.total, total: corpus.total }
      flushAvailableBatches(true)
      await workerChain
    } finally {
      unsubscribe()
      this.ready = true
      this.flushNotify()
    }
  }

  private forEachPhraseMatch(
    parts: string[],
    visit: (sec: number, blk: number, start: number, end: number) => boolean | void
  ): void {
    const lead = parts[0]
    for (const batch of this.batches) {
      const idx = batch.wordToIdx.get(lead)
      if (idx === undefined) continue
      const startCursor = batch.ranges[idx]
      const endCursor = batch.ranges[idx + 1]
      const coords = batch.coords
      for (let c = startCursor; c < endCursor; c += 4) {
        const sec = coords[c]
        const blk = coords[c + 1]
        const start = coords[c + 2]
        const end = this.phraseEndAt(sec, blk, start, parts)
        if (end !== null && visit(sec, blk, start, end) === false) return
      }
    }
  }

  /** 从 start 处的首词开始，核验后面每个词是否依次出现；返回词组终点 */
  private phraseEndAt(
    section: number,
    block: number,
    start: number,
    parts: string[]
  ): number | null {
    const text = this.sections[section]?.blocks[block]
    if (text === undefined) return null
    WORD_SCAN.lastIndex = start
    let end = start
    for (const part of parts) {
      const match = WORD_SCAN.exec(text)
      if (!match || match[0].replace(/[\u2018\u2019\u02BC]/g, "'").toLowerCase() !== part) {
        return null
      }
      end = match.index + match[0].length
    }
    return end
  }

  /** 把位置变成可展示的一条：章节名 + 命中词前后各截一小段 */
  private describe(section: number, block: number, start: number, end: number): DictOccurrence {
    const raw = this.sections[section]?.blocks[block] ?? ''
    const label = this.sections[section]?.label ?? `第 ${section + 1} 章`
    const leftCut = Math.max(0, start - EXCERPT_RADIUS)
    const rightCut = Math.min(raw.length, end + EXCERPT_RADIUS)
    const left = normalizeCorpusText(raw.slice(leftCut, start))
    const hit = normalizeCorpusText(raw.slice(start, end))
    const right = normalizeCorpusText(raw.slice(end, rightCut))
    const prefix = leftCut > 0 && left ? '…' : ''
    const suffix = rightCut < raw.length && right ? '…' : ''
    const excerpt = `${prefix}${left}${left && hit ? ' ' : ''}${hit}${hit && right ? ' ' : ''}${right}${suffix}`
    const excerptStart = prefix.length + (left ? left.length + (hit ? 1 : 0) : 0)
    return {
      section,
      block,
      start,
      end,
      chapterLabel: label,
      excerpt,
      excerptStart,
      excerptEnd: excerptStart + hit.length
    }
  }

  private scheduleNotify(): void {
    const elapsed = performance.now() - this.lastNotifyAt
    if (elapsed >= NOTIFY_THROTTLE_MS) {
      this.flushNotify()
      return
    }
    if (this.notifyTimer !== null) return
    this.notifyTimer = window.setTimeout(() => {
      this.notifyTimer = null
      this.flushNotify()
    }, NOTIFY_THROTTLE_MS - elapsed)
  }

  private flushNotify(): void {
    if (this.notifyTimer !== null) {
      window.clearTimeout(this.notifyTimer)
      this.notifyTimer = null
    }
    this.lastNotifyAt = performance.now()
    for (const listener of this.listeners) listener()
  }
}

export function getBookOccurrences(view: FoliateViewElement, bookId: string): BookOccurrences {
  const cached = cache.get(bookId)
  if (cached) return cached
  const index = new OccurrenceIndex()
  cache.set(bookId, index)
  if (cache.size > CACHE_LIMIT) {
    for (const key of cache.keys()) {
      if (key !== bookId) {
        cache.delete(key)
        break
      }
    }
  }
  void index.build(view)
  return index
}

export async function occurrenceCfi(
  view: FoliateViewElement,
  occurrence: DictOccurrence
): Promise<string | null> {
  const section = (view.book.sections ?? [])[occurrence.section] as SectionLike | undefined
  const create = section?.createDocument ?? section?.load
  if (!create) return null
  const doc = await create.call(section)
  const block = collectLeafBlocks(doc)[occurrence.block]
  if (!block) return null
  const range = rangeFromOffsets(doc, block, occurrence.start, occurrence.end)
  if (!range) return null
  return view.getCFI(occurrence.section, range)
}

export function resolveOccurrencePosition(
  doc: Document,
  section: number,
  range: Range,
  fallbackBlock?: HTMLElement | null
): OccurrencePosition {
  const blocks = collectLeafBlocks(doc)
  let blockEl: HTMLElement | null =
    fallbackBlock && blocks.includes(fallbackBlock) ? fallbackBlock : null
  if (!blockEl) {
    const startNode = range.startContainer
    const containerEl =
      startNode.nodeType === Node.ELEMENT_NODE
        ? (startNode as Element)
        : startNode.parentElement
    const candidate = containerEl?.closest(BLOCK_SELECTOR) as HTMLElement | null
    if (candidate && blocks.includes(candidate)) {
      blockEl = candidate
    } else {
      blockEl = blocks.find((el) => el.contains(startNode)) ?? null
    }
  }
  const blockIndex = blockEl ? blocks.indexOf(blockEl) : -1
  if (blockIndex < 0 || !blockEl) {
    return { section, block: -1, offset: 0 }
  }
  const offset = offsetOfRangeStart(doc, blockEl, range)
  return { section, block: blockIndex, offset }
}
