import type { ReaderStyle } from '@core/types'
import {
  createEncounterMatcher,
  extractEncounterWordsFromText,
  findEncounterSpansInBlock,
  mergeEncounterIntervals,
  normalizeEncounterWord
} from '@core/text/encounter'

export { normalizeEncounterWord }

/**
 * 「再遇见加成」与正文提示的取词入口（docs/15 §8.4，D91）。
 *
 * 翻页时把当前页可见文本里的候选词形 + 按块分行的正文快照交给主进程 `review:encounter`：
 * - 单词走 `c.lemma IN (...)` 索引查询；
 * - 多词词组（`kind = 'phrase'`，如 `cloud cover` / `a lot of`）由主进程拿库里未毕业词组
 *   在当前页按块文本中精确匹配，既不会跨段/跨标点误命中，也能同时享受每天一次的再遇见加成；
 * - 渲染层收到命中的 `lemmas` 后统一给单词和多词词组画 1px 极浅虚线下划线。
 */
const MAX_LEMMAS = 400
const MAX_PAGE_TEXT = 24_000

const ENCOUNTER_BLOCK_SELECTOR =
  'p, li, blockquote, dd, dt, figcaption, h1, h2, h3, h4, h5, h6, td, th, pre, div, section, article, aside, header, footer, main'

const DOC_POS_PRECEDING = 2
const DOC_POS_FOLLOWING = 4

interface TextSlice {
  node: Text
  nodeStart: number
  flatStart: number
  flatEnd: number
}

interface BlockSegment {
  text: string
  slices: TextSlice[]
}

function closestEncounterBlock(parent: Element, fallback: Element): Element {
  return parent.closest(ENCOUNTER_BLOCK_SELECTOR) ?? fallback
}

function hasInterveningBr(prev: Text, next: Text, block: Element): boolean {
  const brs = block.getElementsByTagName('br')
  for (let i = 0; i < brs.length; i += 1) {
    const br = brs[i]
    const afterPrev = (prev.compareDocumentPosition(br) & DOC_POS_FOLLOWING) !== 0
    const beforeNext = (next.compareDocumentPosition(br) & DOC_POS_PRECEDING) !== 0
    if (afterPrev && beforeNext) return true
  }
  return false
}

/**
 * 收集与 `pageRange` 相交的可见文本节点，并按块级容器（及 `<br>`）切成若干段。
 * 同一个段落内跨 `<em>`/`<span>` 等行内标签的文本会拼在同一段里（支持 `<em>cloud</em> cover`），
 * 不同段落/块级元素绝不拼在一起（防止上段末尾与下段开头误拼成词组）。
 */
function collectVisibleBlockSegments(doc: Document, pageRange: Range): BlockSegment[] {
  if (!doc.body) return []
  const filter = (doc.defaultView ?? window).NodeFilter
  const walker = doc.createTreeWalker(doc.body, filter.SHOW_TEXT)
  const segments: BlockSegment[] = []

  let currentBlock: Element | null = null
  let currentBlockHasBr = false
  let lastTextNode: Text | null = null
  let currentSlices: TextSlice[] = []
  let currentParts: string[] = []
  let currentOffset = 0

  const flush = (): void => {
    if (!currentSlices.length) return
    segments.push({
      text: currentParts.join(''),
      slices: currentSlices
    })
    currentSlices = []
    currentParts = []
    currentOffset = 0
    lastTextNode = null
  }

  try {
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node as Text
      if (!text.data) continue
      const parent = text.parentElement
      if (!parent || parent.closest('script, style, noscript, template')) continue
      if (!pageRange.intersectsNode(text)) continue

      const from = text === pageRange.startContainer ? pageRange.startOffset : 0
      const to = text === pageRange.endContainer ? pageRange.endOffset : text.data.length
      if (to <= from) continue

      const block = closestEncounterBlock(parent, doc.body)
      if (block !== currentBlock) {
        flush()
        currentBlock = block
        currentBlockHasBr = block.getElementsByTagName('br').length > 0
      } else if (currentBlockHasBr && lastTextNode && hasInterveningBr(lastTextNode, text, block)) {
        flush()
      }

      const sliceText = text.data.slice(from, to)
      currentSlices.push({
        node: text,
        nodeStart: from,
        flatStart: currentOffset,
        flatEnd: currentOffset + sliceText.length
      })
      currentParts.push(sliceText)
      currentOffset += sliceText.length
      lastTextNode = text
    }
  } catch {
    // Range 在换章后失效 / 文档正在销毁：当这一页没有命中
    return []
  }

  flush()
  return segments
}

function rangeFromSegmentOffsets(
  doc: Document,
  slices: readonly TextSlice[],
  start: number,
  end: number
): Range | null {
  if (end <= start || !slices.length) return null
  let startNode: Text | null = null
  let startOffset = 0
  let endNode: Text | null = null
  let endOffset = 0

  for (const slice of slices) {
    if (!startNode && slice.flatEnd > start) {
      startNode = slice.node
      startOffset = slice.nodeStart + Math.max(0, start - slice.flatStart)
    }
    if (slice.flatEnd >= end) {
      endNode = slice.node
      endOffset = slice.nodeStart + Math.max(0, end - slice.flatStart)
      break
    }
  }

  if (!startNode || !endNode) return null
  try {
    const range = doc.createRange()
    range.setStart(startNode, Math.max(0, Math.min(startOffset, startNode.data.length)))
    range.setEnd(endNode, Math.max(0, Math.min(endOffset, endNode.data.length)))
    return range
  } catch {
    return null
  }
}

export interface EncounterPagePayload {
  /** 当前页去重后的单词候选（小写归一，上限 400） */
  lemmas: string[]
  /** 当前页按块分行的正文快照（供主进程精确匹配多词词组，上限 24KB） */
  pageText: string
}

/**
 * 一次从当前页 Range 里抽出单词候选列表 + 按块分行的正文快照。
 * 若传入的是简化 mock Range（无 DOM 容器），退化为 `range.toString()`。
 */
export function extractEncounterPage(range: Range | null | undefined): EncounterPagePayload {
  if (!range) return { lemmas: [], pageText: '' }
  const doc = (range as { startContainer?: Node | null }).startContainer?.ownerDocument ?? null
  if (doc?.body && typeof range.intersectsNode === 'function') {
    const segments = collectVisibleBlockSegments(doc, range)
    if (!segments.length) return { lemmas: [], pageText: '' }
    const lines: string[] = []
    let totalLen = 0
    for (const seg of segments) {
      const cleaned = seg.text.replace(/\s+/g, ' ').trim()
      if (!cleaned) continue
      if (totalLen > 0) {
        if (totalLen + 1 >= MAX_PAGE_TEXT) break
        totalLen += 1
      }
      const remaining = MAX_PAGE_TEXT - totalLen
      if (cleaned.length > remaining) {
        lines.push(cleaned.slice(0, remaining))
        totalLen = MAX_PAGE_TEXT
        break
      }
      lines.push(cleaned)
      totalLen += cleaned.length
    }
    const pageText = lines.join('\n')
    const lemmas = extractEncounterWordsFromText(pageText, MAX_LEMMAS)
    return { lemmas, pageText }
  }

  let text: string
  try {
    text = range.toString()
  } catch {
    return { lemmas: [], pageText: '' }
  }
  if (!text) return { lemmas: [], pageText: '' }
  const pageText = text.length > MAX_PAGE_TEXT ? text.slice(0, MAX_PAGE_TEXT) : text
  return {
    lemmas: extractEncounterWordsFromText(pageText, MAX_LEMMAS),
    pageText
  }
}

/**
 * 从一页的 Range 里取出去重后的小写单词候选。
 * - 只收含拉丁字母的词（2..32 字符）；
 * - Range 在换章后可能随旧文档一起失效，`toString()` 会抛，这时当这一页没有词。
 */
export function lemmasFromRange(range: Range | null | undefined): string[] {
  return extractEncounterPage(range).lemmas
}

// ---------------------------------------------------------------- 正文可视化提示（可优化项 3）

/**
 * 「再遇见」正文提示：给当前页命中在学词形 / 多词词组的 Range 画极浅虚线下划线。
 *
 * 为什么用 CSS Custom Highlight 而不是包 DOM：
 * 不改书页结构、不参与分页、不影响 CFI；和存储高亮 / 悬停 / 朗读共用同一套机制。
 * 高亮名单独一个（`glide-encounter`），priority 压在存储高亮（2 起）和 TTS（10）下面：
 * 用户自己画的高亮、笔记、朗读词始终盖在提示之上，这层只是"纸面底纹"。
 */
export const ENCOUNTER_HIGHLIGHT = 'glide-encounter'
const ENCOUNTER_STYLE_ID = 'glide-encounter-style'
/** 自己插的那份样式表的标记属性（XML 文档里按属性找比按 id 找稳） */
const ENCOUNTER_STYLE_FLAG = 'data-glide-encounter'
/** 一页（滚动模式可能整章）最多画多少条：防止极端长页把 Custom Highlight 撑爆 */
const MAX_ENCOUNTER_RANGES = 1200

export interface EncounterPaintedMatch {
  /** 命中的词条（小写，如 `strapped` 或 `cloud cover`） */
  lemma: string
  /** 归一后的词条 */
  norm: string
  /** 词元数：1 为单词，>= 2 为多词词组 */
  wordCount: number
  /** 对应的书页 DOM Range（可跨行内标签与换行） */
  range: Range
}

interface EncounterHighlightEntry {
  priority: number
  add?: (range: Range) => void
}

interface EncounterCapableWindow extends Window {
  CSS?: { highlights?: Map<string, EncounterHighlightEntry> }
  Highlight?: new (...ranges: Range[]) => EncounterHighlightEntry
}

/** 极浅虚线的墨色：亮纸压暗、夜间提亮；透明度刻意低于存储高亮的下划线 */
const ENCOUNTER_LINE_COLOR: Record<ReaderStyle['theme'], string> = {
  light: 'rgba(112, 98, 74, 0.42)',
  sepia: 'rgba(126, 94, 42, 0.46)',
  dark: 'rgba(226, 200, 146, 0.44)'
}

/**
 * 把 `::highlight(glide-encounter)` 的样式注入当前书页文档。
 *
 * 书页 iframe 每次加载/重排都会换一份文档，样式跟着文档走，所以绘制时按需补一份
 * （已经存在就只更新颜色）。样式写在 head 的独立 <style> 里，不碰 foliate 自己的样式表。
 */
function ensureEncounterStyle(doc: Document, theme: ReaderStyle['theme']): void {
  const head = doc.head ?? doc.documentElement
  if (!head) return
  // 书页可能是 XHTML（XML 文档）：XML 里 id 不一定是 ID 类型，getElementById 不可靠，
  // 用属性选择器找自己插的那一份，避免每次重画都追加一个 <style>。
  let style = head.querySelector(
    `style[${ENCOUNTER_STYLE_FLAG}]`
  ) as HTMLStyleElement | null
  if (!style) {
    // 用 XHTML 命名空间建 <style>，HTML / XHTML 两种文档都能识别
    style = doc.createElementNS('http://www.w3.org/1999/xhtml', 'style') as HTMLStyleElement
    style.setAttribute('id', ENCOUNTER_STYLE_ID)
    style.setAttribute(ENCOUNTER_STYLE_FLAG, '')
    head.appendChild(style)
  }
  const color = ENCOUNTER_LINE_COLOR[theme] ?? ENCOUNTER_LINE_COLOR.light
  style.textContent = `::highlight(${ENCOUNTER_HIGHLIGHT}) {
  color: inherit;
  text-decoration-line: underline;
  text-decoration-style: dotted;
  text-decoration-thickness: 1px;
  text-decoration-color: ${color};
  text-underline-offset: 2px;
}`
}

function collectEncounterResults(
  doc: Document,
  pageRange: Range,
  lemmas: Iterable<string>
): { paintRanges: Range[]; matches: EncounterPaintedMatch[] } {
  const matcher = createEncounterMatcher(lemmas)
  if (matcher.size === 0 || !doc.body) return { paintRanges: [], matches: [] }

  const segments = collectVisibleBlockSegments(doc, pageRange)
  if (!segments.length) return { paintRanges: [], matches: [] }

  const paintRanges: Range[] = []
  const matches: EncounterPaintedMatch[] = []

  for (const segment of segments) {
    const remaining = MAX_ENCOUNTER_RANGES - paintRanges.length
    if (remaining <= 0) break
    const spans = findEncounterSpansInBlock(segment.text, matcher, remaining * 2)
    if (!spans.length) continue

    for (const span of spans) {
      const range = rangeFromSegmentOffsets(doc, segment.slices, span.start, span.end)
      if (!range) continue
      matches.push({
        lemma: span.lemma,
        norm: span.norm,
        wordCount: span.wordCount,
        range
      })
    }

    const merged = mergeEncounterIntervals(spans)
    for (const interval of merged) {
      const range = rangeFromSegmentOffsets(doc, segment.slices, interval.start, interval.end)
      if (!range) continue
      paintRanges.push(range)
      if (paintRanges.length >= MAX_ENCOUNTER_RANGES) break
    }
  }

  return { paintRanges, matches }
}

/**
 * 在一页的 Range 里找出命中 `lemmas`（含单词与多词词组）的书页 Range。
 *
 * 只扫与这一页相交的文本节点：翻页模式下整章文本都在文档里，不裁掉的话
 * 会把「下一页」的词也画上线。同一块内重叠区间会合并为干净的连续 Range，
 * 避免单词与包含它的词组在同一位置叠画两次虚线。
 */
export function encounterWordRanges(
  doc: Document,
  pageRange: Range,
  lemmas: Iterable<string>
): Range[] {
  return collectEncounterResults(doc, pageRange, lemmas).paintRanges
}

/**
 * 把当前页命中的在学词 / 多词词组画上极浅虚线下划线，返回实际画上去的条数与命中明细。
 *
 * 不支持 Custom Highlight 的内核（老内核 / 测试环境）静默返回空结果，不影响阅读。
 */
export function paintEncounterMatches(
  doc: Document,
  pageRange: Range,
  lemmas: Iterable<string>,
  theme: ReaderStyle['theme']
): { count: number; matches: EncounterPaintedMatch[] } {
  const capable = doc.defaultView as EncounterCapableWindow | null
  const registry = capable?.CSS?.highlights
  const HighlightCtor = capable?.Highlight
  if (!registry || typeof HighlightCtor !== 'function') return { count: 0, matches: [] }

  const { paintRanges, matches } = collectEncounterResults(doc, pageRange, lemmas)
  if (!paintRanges.length) {
    registry.delete(ENCOUNTER_HIGHLIGHT)
    return { count: 0, matches: [] }
  }
  ensureEncounterStyle(doc, theme)
  const entry = new HighlightCtor()
  entry.priority = 1
  for (const range of paintRanges) entry.add?.(range)
  registry.set(ENCOUNTER_HIGHLIGHT, entry)
  return { count: paintRanges.length, matches }
}

/** 兼容入口：只返回画上去的条数 */
export function paintEncounterHint(
  doc: Document,
  pageRange: Range,
  lemmas: Iterable<string>,
  theme: ReaderStyle['theme']
): number {
  return paintEncounterMatches(doc, pageRange, lemmas, theme).count
}

/**
 * 命中测试：判断书页坐标 `(clientX, clientY)` 是否落在某条带下划线的「再遇见」词条上。
 *
 * - 水平方向不外扩（避免点到相邻未划线词的边缘误触发）；
 * - 垂直方向向下放宽 4px（点在虚线下划线本身上也能打开）；
 * - 多条重叠时优先返回词数更多（更具体的多词词组），其次字符更长的那条。
 */
export function findEncounterMatchAtPoint(
  matches: readonly EncounterPaintedMatch[],
  doc: Document,
  clientX: number,
  clientY: number,
  options?: { multiWordOnly?: boolean; within?: Element | null }
): { match: EncounterPaintedMatch; rect: DOMRect } | null {
  if (!matches.length) return null
  const multiWordOnly = options?.multiWordOnly === true
  const within = options?.within ?? null
  let best: { match: EncounterPaintedMatch; rect: DOMRect; len: number } | null = null

  for (const match of matches) {
    if (multiWordOnly && match.wordCount < 2) continue
    try {
      if (match.range.startContainer.ownerDocument !== doc) continue
      if (within && !within.contains(match.range.startContainer)) continue
      const rects = match.range.getClientRects()
      let hitRect: DOMRect | null = null
      for (let i = 0; i < rects.length; i += 1) {
        const rect = rects[i]
        if (rect.width < 0.5 || rect.height < 0.5) continue
        if (
          clientX >= rect.left &&
          clientX <= rect.right &&
          clientY >= rect.top - 2 &&
          clientY <= rect.bottom + 4
        ) {
          hitRect = rect
          break
        }
      }
      if (!hitRect) continue
      const len = match.norm.length
      if (
        !best ||
        match.wordCount > best.match.wordCount ||
        (match.wordCount === best.match.wordCount && len > best.len)
      ) {
        best = { match, rect: hitRect, len }
      }
    } catch {
      // 文档换章 / Range 失效：跳过这一条
    }
  }

  return best ? { match: best.match, rect: best.rect } : null
}

/** 清掉一页文档上的「再遇见」提示（换页 / 关闭开关 / 离开本书） */
export function clearEncounterHint(doc: Document | null | undefined): void {
  if (!doc) return
  const capable = doc.defaultView as EncounterCapableWindow | null
  try {
    capable?.CSS?.highlights?.delete(ENCOUNTER_HIGHLIGHT)
  } catch {
    // 文档已经销毁：没有东西可清
  }
}
