/**
 * 书内全文搜索（MiniSearch）。
 *
 * 为什么自己建索引而不是用 foliate 自带的 `view.search()`：
 *   - 自带搜索是"逐章扫文本"，每次输入都从头扫一遍，长书输入时明显卡；
 *   - 它只做子串匹配，没有前缀/模糊/相关度排序，中文也只能按整串匹。
 * MiniSearch 是一次建索引、多次查询（O(词)），还能复用 ICU 分词处理中文。
 *
 * 索引粒度是"段"：一个 <p>/<li>/标题 一条文档。跳转时重新打开该章，
 * 用段内字符偏移建 Range，再交给 foliate 的 getCFI 转成 EPUB CFI——落点精确到句。
 */
import MiniSearch from 'minisearch'
import { BLOCK_SELECTOR, rangeFromOffsets } from './selection'
import type { FoliateViewElement } from './foliate'

/** foliate 的 section 只声明到 unknown，这里补上实际用到的两个方法 */
interface SectionLike {
  createDocument?: () => Promise<Document>
  load?: () => Promise<Document>
}

interface SearchDoc {
  id: string
  section: number
  block: number
  text: string
}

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

/**
 * 中文按 ICU 分词，英文按词切。
 * MiniSearch 默认按空白/标点切，中文整段会变成一个 token，搜"海"永远搜不到。
 * 没有 Segmenter 的运行时（理论上不会有）退回正则切词，英文仍可用。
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

function tokenize(text: string): string[] {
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

/** 章节里的段级元素；只留叶子块，避免 blockquote 套 p 时同一段算两遍 */
function collectBlocks(doc: Document): HTMLElement[] {
  return Array.from(doc.querySelectorAll<HTMLElement>(BLOCK_SELECTOR)).filter(
    (el) => !el.querySelector(BLOCK_SELECTOR)
  )
}

/**
 * 给整本书建索引。
 *
 * 逐章 `createDocument()` 解析，每章之间让出一次主线程——几百段的长书建索引时
 * 界面仍然能响应（进度条要动）。单章解析失败只跳过该章，不整体失败。
 */
export async function buildBookSearch(
  view: FoliateViewElement,
  onProgress?: (done: number, total: number) => void
): Promise<BookSearchIndex> {
  const sections = (view.book.sections ?? []) as SectionLike[]
  const docs: SearchDoc[] = []

  for (let i = 0; i < sections.length; i += 1) {
    const section = sections[i]
    const create = section.createDocument ?? section.load
    if (create) {
      try {
        const doc = await create.call(section)
        const blocks = collectBlocks(doc)
        blocks.forEach((el, blockIndex) => {
          const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim()
          if (text.length < 2) return
          docs.push({ id: `${i}:${blockIndex}`, section: i, block: blockIndex, text })
        })
      } catch {
        // 单章坏了不影响其它章
      }
    }
    onProgress?.(i + 1, sections.length)
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  const engine = new MiniSearch<SearchDoc>({
    fields: ['text'],
    storeFields: ['section', 'block', 'text'],
    tokenize,
    searchOptions: { prefix: true, fuzzy: 0.2, combineWith: 'AND' }
  })
  engine.addAll(docs)

  return {
    size: docs.length,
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
      const block = collectBlocks(doc)[hit.block]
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
