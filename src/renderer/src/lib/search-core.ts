/**
 * 书内检索与词频统计的纯计算核心：不依赖 DOM / React，可在 Web Worker 与主线程兜底路径共用。
 */
import MiniSearch, { type Options as MiniSearchOptions } from 'minisearch'

export interface SearchDoc {
  id: string
  section: number
  block: number
  text: string
}

export interface CorpusSectionInput {
  section: number
  blocks: string[]
}

export interface OccurrenceBatchPayload {
  /** 去重后的小写词表；ranges[i]..ranges[i+1] 为第 i 个词在 coords 中的起止（4 的倍数） */
  vocab: string[]
  ranges: Uint32Array
  /** 四元组 [section, block, start, end] 扁平整型数组，按正文顺序单调递增 */
  coords: Int32Array
}

/** 英文词形：字母开头，允许撇号（含弯撇号）与连字符——与 lib/selection.ts 的 ENTRY 同口径 */
export const WORD_SOURCE = "[A-Za-z][A-Za-z'\\u2019-]*"

/** 归一化空白与弯撇号：展示、搜索与出现位置三处同口径 */
export function normalizeCorpusText(text: string): string {
  return text.replace(/[\u2018\u2019\u02BC]/g, "'").replace(/\s+/g, ' ').trim()
}

/**
 * 中文按 ICU 分词，英文按词切。
 * MiniSearch 默认按空白/标点切，中文整段会变成一个 token，搜"海"永远搜不到。
 */
const segmenter = (() => {
  try {
    return typeof Intl.Segmenter === 'function'
      ? new Intl.Segmenter('zh', { granularity: 'word' })
      : null
  } catch {
    return null
  }
})()

export function tokenizeSearchText(text: string): string[] {
  if (!segmenter) {
    return text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean)
  }
  const tokens: string[] = []
  for (const part of segmenter.segment(text)) {
    if (part.isWordLike) tokens.push(part.segment.toLowerCase())
  }
  return tokens
}

export function createMiniSearchOptions(): MiniSearchOptions<SearchDoc> {
  return {
    fields: ['text'],
    storeFields: ['section', 'block', 'text'],
    tokenize: tokenizeSearchText,
    searchOptions: { prefix: true, fuzzy: 0.2, combineWith: 'AND' }
  }
}

export function buildSearchDocs(sections: readonly CorpusSectionInput[]): SearchDoc[] {
  const docs: SearchDoc[] = []
  for (const sec of sections) {
    for (let blockIndex = 0; blockIndex < sec.blocks.length; blockIndex += 1) {
      const text = sec.blocks[blockIndex].replace(/\s+/g, ' ').trim()
      if (text.length < 2) continue
      docs.push({ id: `${sec.section}:${blockIndex}`, section: sec.section, block: blockIndex, text })
    }
  }
  return docs
}

export function buildMiniSearchSerialized(sections: readonly CorpusSectionInput[]): {
  json: string
  size: number
} {
  const docs = buildSearchDocs(sections)
  const engine = new MiniSearch<SearchDoc>(createMiniSearchOptions())
  engine.addAll(docs)
  return { json: JSON.stringify(engine), size: docs.length }
}

/**
 * 扫描一批章节的正文块，生成紧凑的 TypedArray 词频位置索引（零每词对象分配）。
 * 输入章节须按 section 升序排列，输出每词 coords 严格按 (section, block, start) 升序。
 */
export function scanOccurrenceBatches(
  sections: readonly CorpusSectionInput[]
): OccurrenceBatchPayload {
  const scan = new RegExp(WORD_SOURCE, 'g')
  const byWord = new Map<string, number[]>()
  let totalCoords = 0

  for (const sec of sections) {
    const { section, blocks } = sec
    for (let block = 0; block < blocks.length; block += 1) {
      const text = blocks[block]
      if (!text) continue
      scan.lastIndex = 0
      for (let match = scan.exec(text); match; match = scan.exec(text)) {
        const word = match[0].replace(/[\u2018\u2019\u02BC]/g, "'").toLowerCase()
        let list = byWord.get(word)
        if (!list) {
          list = []
          byWord.set(word, list)
        }
        list.push(section, block, match.index, match.index + match[0].length)
        totalCoords += 4
      }
    }
  }

  const vocab = Array.from(byWord.keys())
  const ranges = new Uint32Array(vocab.length + 1)
  const coords = new Int32Array(totalCoords)
  let cursor = 0
  for (let i = 0; i < vocab.length; i += 1) {
    ranges[i] = cursor
    const list = byWord.get(vocab[i])!
    coords.set(list, cursor)
    cursor += list.length
  }
  ranges[vocab.length] = cursor

  return { vocab, ranges, coords }
}
