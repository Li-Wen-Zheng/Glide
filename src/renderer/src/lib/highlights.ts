/**
 * 高亮 / 笔记的锚点与渲染。
 *
 * 定位策略（docs/11 D51）：
 *   1. 存起点 / 终点的 point CFI + 归一化后的 quote + 前后文；
 *   2. 恢复时先按 CFI 解出 Range，再用 quote 校验；
 *   3. 校验失败 → 本章正文里按 quote 模糊搜索（忽略空白 / 标点差异），
 *      用 prefix/suffix 在多个命中里挑最像的；
 *   4. 找回后把新 CFI 回写数据库。
 *
 * 绘制只用 CSS Custom Highlight（`::highlight()`）：不改书页 DOM，所以不会打乱
 * foliate 的分页与 CFI；重叠靠"层级"分组 + priority 决定谁盖在上面。
 * 笔记的显示样式（下划线 / 背景色 / 波浪线 / 虚线）编进 CSS 高亮名，
 * 规则由 core/epub/style.ts 按三档主题预生成。
 */
import type {
  Highlight,
  HighlightColor,
  HighlightKind,
  HighlightPatch,
  HighlightStyle
} from '@core/types'
import { isHighlightStyle } from '@core/types'
import type { FoliateViewElement } from './foliate'
import { normalizeWhitespace } from '@core/text/sentence'

/** 存储高亮的 CSS 名字前缀；hover / sentence 用的是另外的名字，互不干扰 */
export const STORED_HIGHLIGHT_PREFIX = 'glide-hl-'
const HIGHLIGHT_LAYERS = 5

interface HighlightCapableWindow extends Window {
  CSS?: { highlights?: Map<string, HighlightEntry> }
  Highlight?: new (...ranges: Range[]) => HighlightEntry
}

interface HighlightEntry {
  priority: number
  add?: (range: Range) => void
}

/**
 * 一个颜色 + 是否笔记 + 笔记样式 + 一个层级 = 一个 CSS 高亮名
 * （样式在 core/epub/style.ts 里按三档主题预生成）。
 *
 * 纯高亮沿用 `glide-hl-<color>-<layer>`，只铺底纹；笔记把显示样式也编进
 * 名字 `glide-hl-note-<style>-<color>-<layer>`——这样同一条文字上的「下划线」
 * 笔记和「背景色」笔记不会落进同一个 CSS 高亮名互相覆盖。非法 style 回落
 * underline（和数据库迁移的默认值一致）。
 */
export function storedHighlightName(
  color: HighlightColor,
  kind: HighlightKind,
  layer: number,
  style: HighlightStyle
): string {
  const safeLayer = Math.max(0, Math.min(HIGHLIGHT_LAYERS - 1, layer))
  if (kind !== 'note') return `${STORED_HIGHLIGHT_PREFIX}${color}-${safeLayer}`
  const safeStyle = isHighlightStyle(style) ? style : 'underline'
  return `${STORED_HIGHLIGHT_PREFIX}note-${safeStyle}-${color}-${safeLayer}`
}

interface TextNodeIndex {
  nodes: Text[]
  /** 每个节点在拼接文本里的起始偏移 */
  starts: number[]
  text: string
}

/** 把 body 里的文本节点按顺序拼起来（跳过 script/style/隐藏元素） */
function indexText(doc: Document): TextNodeIndex {
  const nodes: Text[] = []
  const starts: number[] = []
  const body = doc.body
  if (!body) return { nodes, starts, text: '' }
  const view = doc.defaultView ?? window
  const walker = doc.createTreeWalker(body, view.NodeFilter.SHOW_TEXT)
  const parts: string[] = []
  let position = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text
    const parent = text.parentElement
    if (!parent) continue
    if (parent.closest('script, style, noscript, template')) continue
    nodes.push(text)
    starts.push(position)
    parts.push(text.data)
    position += text.data.length
  }
  return { nodes, starts, text: parts.join('') }
}

/** 原始偏移 → (文本节点, 节点内偏移) */
function pointAt(index: TextNodeIndex, offset: number): { node: Text; offset: number } | null {
  if (!index.nodes.length) return null
  const clamped = Math.max(0, Math.min(index.text.length, offset))
  let low = 0
  let high = index.nodes.length - 1
  let found = 0
  while (low <= high) {
    const mid = (low + high) >> 1
    if (index.starts[mid] <= clamped) {
      found = mid
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  const node = index.nodes[found]
  return { node, offset: Math.min(node.data.length, clamped - index.starts[found]) }
}

/** 高亮选区前后各截一小段正文，给"同文多处"挑位置用 */
export function captureAnchorText(
  doc: Document,
  range: Range
): { quote: string; prefix: string; suffix: string } {
  const index = indexText(doc)
  const quote = normalizeWhitespace(range.toString())
  let before = ''
  let after = ''
  try {
    const beforeRange = doc.createRange()
    beforeRange.setStart(index.nodes[0] ?? doc.body, 0)
    beforeRange.setEnd(range.startContainer, range.startOffset)
    before = normalizeWhitespace(beforeRange.toString())
  } catch {
    before = ''
  }
  try {
    const afterRange = doc.createRange()
    afterRange.setStart(range.endContainer, range.endOffset)
    afterRange.setEndAfter(index.nodes[index.nodes.length - 1] ?? doc.body)
    after = normalizeWhitespace(afterRange.toString())
  } catch {
    after = ''
  }
  return { quote, prefix: before.slice(-120), suffix: after.slice(0, 120) }
}

/** 用两个 collapsed Range 生成 point CFI（起点 / 终点） */
export function cfiPointsFromRange(
  view: FoliateViewElement,
  doc: Document,
  index: number,
  range: Range
): { start: string; end: string } | null {
  try {
    const startPoint = doc.createRange()
    startPoint.setStart(range.startContainer, range.startOffset)
    startPoint.collapse(true)
    const endPoint = doc.createRange()
    endPoint.setStart(range.endContainer, range.endOffset)
    endPoint.collapse(true)
    return {
      start: view.getCFI(index, startPoint),
      end: view.getCFI(index, endPoint)
    }
  } catch {
    return null
  }
}

interface ResolvedPoint {
  index: number
  range: Range
}

function resolvePoint(
  view: FoliateViewElement,
  doc: Document,
  cfi: string,
  expectedIndex?: number
): ResolvedPoint | null {
  try {
    const resolved = view.resolveCFI(cfi)
    if (!resolved || typeof resolved.index !== 'number' || !resolved.anchor) return null
    if (expectedIndex !== undefined && resolved.index !== expectedIndex) return null
    const frag = resolved.anchor(doc) as unknown
    if (!frag || typeof frag !== 'object') return null
    // toRange 返回书页 doc 里的 Range（跨 realm，不能用 instanceof）
    if (!('startContainer' in (frag as object))) return null
    return { index: resolved.index, range: frag as Range }
  } catch {
    return null
  }
}

/** 按两个 point CFI 在当前 doc 里拼出 Range */
function rangeFromCfi(
  view: FoliateViewElement,
  doc: Document,
  cfiStart: string,
  cfiEnd: string,
  expectedIndex?: number
): { range: Range; index: number } | null {
  const start = resolvePoint(view, doc, cfiStart, expectedIndex)
  if (!start) return null
  const startRange = start.range
  const docRange = doc.createRange()
  try {
    docRange.setStart(startRange.startContainer, startRange.startOffset)
  } catch {
    return null
  }
  if (cfiEnd === cfiStart) {
    docRange.collapse(true)
    return { range: docRange, index: start.index }
  }
  const end = resolvePoint(view, doc, cfiEnd, expectedIndex)
  if (!end) return null
  try {
    docRange.setEnd(end.range.startContainer, end.range.startOffset)
  } catch {
    return null
  }
  return { range: docRange, index: start.index }
}

/** 归一化空白 + 去标点后的"可搜索文本"与回指映射 */
function compactWithMap(source: string): { text: string; map: number[] } {
  const chars: string[] = []
  const map: number[] = []
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]
    if (/[\p{L}\p{N}]/u.test(ch)) {
      chars.push(ch.toLowerCase())
      map.push(i)
    }
  }
  return { text: chars.join(''), map }
}

function normalizeWithMap(source: string): { text: string; map: number[] } {
  const chars: string[] = []
  const map: number[] = []
  let pendingSpace = -1
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]
    if (/\s/.test(ch)) {
      if (pendingSpace < 0) pendingSpace = i
      continue
    }
    if (pendingSpace >= 0 && chars.length) {
      chars.push(' ')
      map.push(pendingSpace)
    }
    pendingSpace = -1
    chars.push(ch)
    map.push(i)
  }
  return { text: chars.join(''), map }
}

function commonSuffixLength(a: string, b: string): number {
  let count = 0
  while (count < a.length && count < b.length && a[a.length - 1 - count] === b[b.length - 1 - count]) {
    count += 1
  }
  return count
}

function commonPrefixLength(a: string, b: string): number {
  let count = 0
  while (count < a.length && count < b.length && a[count] === b[count]) count += 1
  return count
}

/**
 * 在本章正文里找 quote。
 *
 * 先按"空白归一化"找，再按"去标点"找，最后拿 quote 前 16 个有效字符兜底；
 * 多个命中时用 prefix/suffix 的重合长度评分。返回 raw 偏移区间。
 */
function findQuoteOffsets(
  search: QuoteSearchIndex,
  quote: string,
  prefix: string,
  suffix: string
): { start: number; end: number } | null {
  const { index, normalized, compact } = search
  if (!index.text.trim() || !quote.trim()) return null
  const targetNorm = normalizeWhitespace(quote)
  const targetCompact = compactWithMap(targetNorm)

  const collect = (
    haystack: { text: string; map: number[] },
    needle: string,
    limit: number
  ): Array<{ start: number; end: number }> => {
    if (!needle) return []
    const results: Array<{ start: number; end: number }> = []
    let at = haystack.text.indexOf(needle)
    while (at >= 0 && results.length < limit) {
      const startRaw = haystack.map[at]
      const endChar = at + needle.length - 1
      const endRaw = endChar < haystack.map.length ? haystack.map[endChar] + 1 : index.text.length
      results.push({ start: startRaw, end: endRaw })
      at = haystack.text.indexOf(needle, at + 1)
    }
    return results
  }

  let candidates = collect(normalized, targetNorm, 12)
  if (!candidates.length) candidates = collect(compact, targetCompact.text, 12)
  if (!candidates.length && targetCompact.text.length >= 8) {
    candidates = collect(compact, targetCompact.text.slice(0, 16), 12)
    if (candidates.length) {
      // 兜底匹配只覆盖前 16 个字；把结尾扩到原 quote 长度（不超过本章结尾）
      candidates = candidates.map((item) => ({
        start: item.start,
        end: Math.min(index.text.length, item.start + quote.length)
      }))
    }
  }
  if (!candidates.length) return null

  let best = candidates[0]
  let bestScore = -1
  for (const candidate of candidates) {
    const before = normalizeWhitespace(index.text.slice(Math.max(0, candidate.start - 200), candidate.start))
    const after = normalizeWhitespace(index.text.slice(candidate.end, candidate.end + 200))
    const score =
      commonSuffixLength(before, normalizeWhitespace(prefix)) +
      commonPrefixLength(after, normalizeWhitespace(suffix))
    if (score > bestScore) {
      bestScore = score
      best = candidate
    }
  }
  return best
}

/**
 * 章内模糊搜索的索引：文本节点表 + 两套归一化映射。
 *
 * 这三样都只跟 doc 有关，而一次 applyStoredHighlights 会对本章的每一条漂移高亮
 * 各搜一次——不缓存的话每条都要重走两遍全章 TreeWalker 再加两遍全章正则。
 */
interface QuoteSearchIndex {
  index: TextNodeIndex
  normalized: { text: string; map: number[] }
  compact: { text: string; map: number[] }
}

function buildQuoteSearchIndex(doc: Document): QuoteSearchIndex {
  const index = indexText(doc)
  return {
    index,
    normalized: normalizeWithMap(index.text),
    compact: compactWithMap(index.text)
  }
}

/** 在 doc 里按 quote 找回 Range（找不到返回 null） */
export function searchQuoteInDocument(
  doc: Document,
  quote: string,
  prefix: string,
  suffix: string,
  search: QuoteSearchIndex = buildQuoteSearchIndex(doc)
): Range | null {
  const offsets = findQuoteOffsets(search, quote, prefix, suffix)
  if (!offsets) return null
  const index = search.index
  const start = pointAt(index, offsets.start)
  const end = pointAt(index, offsets.end)
  if (!start || !end) return null
  try {
    const range = doc.createRange()
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)
    return range
  } catch {
    return null
  }
}

/** 清掉当前书页文档里所有"存储高亮"的 Custom Highlight */
export function clearStoredHighlights(doc: Document): void {
  const capable = doc.defaultView as HighlightCapableWindow | null
  const highlights = capable?.CSS?.highlights
  if (!highlights) return
  for (const name of Array.from(highlights.keys())) {
    if (name.startsWith(STORED_HIGHLIGHT_PREFIX)) highlights.delete(name)
  }
}

export interface AppliedHighlightResult {
  rendered: number
  lost: number
  /** 通过章内模糊搜索找回的锚点，调用方负责回写数据库并更新本地状态 */
  repaired: Array<{ id: string; patch: HighlightPatch }>
  /**
   * 这一轮真正画到书页上的条目，按绘制顺序（长的在前）。
   *
   * Range 就是书页文档里的 Range——CFI 漂了的用章内搜索找回后，给的是新 Range；
   * 调用方可以拿它做页面命中判定（例如"点到这条高亮"），只读，别再改 DOM。
   */
  applied: Array<{ item: Highlight; range: Range }>
}

/**
 * 把一本书的高亮画到当前书页文档上。
 *
 * - 只画落在本章（currentIndex）里的；
 * - CFI 解不出或 quote 校验不过 → 章内模糊搜索找回 + 回写；
 * - 同一颜色 / 类型 / 笔记样式的 range 分到同一个 CSS 高亮名里，重叠用层号 + priority
 *   排序：越长的先放（层低），越短/越新的后放（层高，盖在上面）；
 * - 画上去的条目连同它们的书页 Range 一起通过 applied 返回，调用方用来做命中判定，
 *   不需要再自己 resolve 一遍 CFI。
 */
export function applyStoredHighlights(
  doc: Document,
  view: FoliateViewElement,
  currentIndex: number,
  items: Highlight[]
): AppliedHighlightResult {
  clearStoredHighlights(doc)
  const capable = doc.defaultView as HighlightCapableWindow | null
  const registry = capable?.CSS?.highlights
  const HighlightCtor = capable?.Highlight
  if (!registry || typeof HighlightCtor !== 'function') {
    return { rendered: 0, lost: 0, repaired: [], applied: [] }
  }

  interface Candidate {
    item: Highlight
    range: Range
    order: number
  }
  const candidates: Candidate[] = []
  const repaired: Array<{ id: string; patch: HighlightPatch }> = []
  let lost = 0
  let search: QuoteSearchIndex | null = null

  items.forEach((item, order) => {
    const resolved = rangeFromCfi(view, doc, item.cfiStart, item.cfiEnd, currentIndex)
    const expected = normalizeWhitespace(item.quote)
    let range: Range | null = null
    let anchorIndex = resolved?.index ?? item.chapterIndex

    if (resolved && normalizeWhitespace(resolved.range.toString()) === expected) {
      range = resolved.range
      anchorIndex = resolved.index
    }

    if (!range) {
      // CFI 解不出、或解出来的文字对不上：只在"本该在本章"时做章内模糊搜索
      if (item.chapterIndex !== currentIndex && anchorIndex !== currentIndex) {
        return
      }
      const found = searchQuoteInDocument(
        doc,
        item.quote,
        item.prefix,
        item.suffix,
        (search ??= buildQuoteSearchIndex(doc))
      )
      if (!found) {
        lost += 1
        return
      }
      range = found
      anchorIndex = currentIndex
      const points = cfiPointsFromRange(view, doc, currentIndex, found)
      if (points) {
        repaired.push({
          id: item.id,
          patch: {
            cfiStart: points.start,
            cfiEnd: points.end,
            chapterIndex: currentIndex,
            chapterLabel: item.chapterLabel
          }
        })
      }
    }

    if (anchorIndex !== currentIndex) return
    candidates.push({ item, range, order })
  })

  // 长的先放 → 短的后放（层高），这样句内高亮盖在整段高亮上
  candidates.sort((a, b) => {
    const lengthA = a.range.toString().length
    const lengthB = b.range.toString().length
    if (lengthA !== lengthB) return lengthB - lengthA
    return a.order - b.order
  })

  const layers = new Map<string, HighlightEntry>()
  const getLayerEntry = (name: string, priority: number): HighlightEntry => {
    let entry = layers.get(name)
    if (!entry) {
      entry = new HighlightCtor()
      entry.priority = priority
      layers.set(name, entry)
      registry.set(name, entry)
    }
    return entry
  }

  const placed: Array<{ range: Range; layer: number }> = []
  const applied: Array<{ item: Highlight; range: Range }> = []
  for (const candidate of candidates) {
    // 层号 = 已经放在纸上、且和它重叠的条数（重叠越多越靠上），封顶
    let layer = 0
    for (const other of placed) {
      if (layer >= HIGHLIGHT_LAYERS - 1) break
      if (rangesOverlap(candidate.range, other.range)) layer = Math.max(layer, other.layer + 1)
    }
    layer = Math.min(HIGHLIGHT_LAYERS - 1, layer)
    placed.push({ range: candidate.range, layer })
    const name = storedHighlightName(
      candidate.item.color,
      candidate.item.kind,
      layer,
      candidate.item.style
    )
    const entry = getLayerEntry(name, 2 + layer)
    if (typeof entry.add === 'function') {
      entry.add(candidate.range)
      // 真正进了 CSS.highlights 才算画上去；Range 原样返回（CFI 修复过就是新 Range）
      applied.push({ item: candidate.item, range: candidate.range })
    }
  }

  return { rendered: candidates.length, lost, repaired, applied }
}

function rangesOverlap(a: Range, b: Range): boolean {
  try {
    const afterStart = a.comparePoint(b.startContainer, b.startOffset) <= 0
    const beforeEnd = a.comparePoint(b.endContainer, b.endOffset) >= 0
    return afterStart && beforeEnd
  } catch {
    return false
  }
}
