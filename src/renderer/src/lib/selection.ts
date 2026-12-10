/**
 * 书页 iframe 里的"取词"工具：把点击/悬停坐标换算成文字偏移、把偏移换回 Range、以及高亮。
 *
 * 这些操作都发生在**书页自己的 document** 里，和主窗口的 DOM 完全是两套（跨 realm），
 * 单独成文件避免把这类细节混进组件。
 */

import type { HoverBoldColor, HoverEffect, WordHitMode } from '@core/types'

/** 整句精读时高亮的那一句（旧交互保留，用于 AI 面板回看） */
export const SENTENCE_HIGHLIGHT = 'glide-sentence'
/** 悬停时高亮的那一个词 */
export const HOVER_WORD_HIGHLIGHT = 'glide-hover'
/** 按住修饰键悬停时高亮的整句 */
export const HOVER_RANGE_HIGHLIGHT = 'glide-hover-range'
/** 悬停单词「字体加粗变色」的高亮前缀（后接配色名 amber / contrast / vermilion） */
export const HOVER_BOLD_PREFIX = 'glide-hover-bold-'
/** 悬停整句/整段「字体加粗变色」的高亮前缀 */
export const HOVER_BOLD_RANGE_PREFIX = 'glide-hover-bold-range-'

const HOVER_BOLD_COLORS: readonly HoverBoldColor[] = ['amber', 'contrast', 'vermilion']

/** 块级元素的边界：整句选择与取词都以它为界 */
export const BLOCK_SELECTOR = 'p, li, blockquote, dd, figcaption, h1, h2, h3, h4, h5, h6'

type HighlightEntry = { priority?: number }
type HighlightCapableWindow = Window & {
  CSS?: { highlights?: Map<string, unknown> }
  Highlight?: new (range: Range) => HighlightEntry
}

/** 把点击位置换算成"距离 block 开头多少个字符" */
export function offsetAtPoint(doc: Document, block: HTMLElement, x: number, y: number): number {
  let caret: Range | null = null

  // Chromium 两者都有，优先用返回 Range 的那个，省一次转换。
  // 运行时判断类型：某些内核只实现了其中一种。
  if (typeof doc.caretRangeFromPoint === 'function') {
    caret = doc.caretRangeFromPoint(x, y)
  } else if (typeof doc.caretPositionFromPoint === 'function') {
    const position = doc.caretPositionFromPoint(x, y)
    if (position?.offsetNode) {
      caret = doc.createRange()
      caret.setStart(position.offsetNode, position.offset)
      caret.collapse(true)
    }
  }
  if (!caret) return 0

  try {
    const before = doc.createRange()
    before.setStart(block, 0)
    before.setEnd(caret.startContainer, caret.startOffset)
    return before.toString().length
  } catch {
    // 落点在 block 之外（点在空白处）时 range 不合法，退回句首
    return 0
  }
}

/** 把字符偏移还原成 Range：需要遍历文本节点累加长度 */
export function rangeFromOffsets(
  doc: Document,
  root: HTMLElement,
  start: number,
  end: number
): Range | null {
  const filter = (doc.defaultView ?? window).NodeFilter
  const walker = doc.createTreeWalker(root, filter.SHOW_TEXT)

  let position = 0
  let startNode: Text | null = null
  let startOffset = 0
  let endNode: Text | null = null
  let endOffset = 0

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text
    const length = text.data.length

    if (!startNode && position + length >= start) {
      startNode = text
      startOffset = start - position
    }
    if (position + length >= end) {
      endNode = text
      endOffset = end - position
      break
    }
    position += length
  }

  if (!startNode || !endNode) return null
  const range = doc.createRange()
  range.setStart(startNode, Math.max(0, Math.min(startOffset, startNode.data.length)))
  range.setEnd(endNode, Math.max(0, Math.min(endOffset, endNode.data.length)))
  return range
}

/** 按名字设置/清除高亮。不支持 Custom Highlight 的内核静默跳过。 */
export function setNamedHighlight(
  view: Window | null,
  name: string,
  range: Range | null,
  priority?: number
): void {
  const capable = view as HighlightCapableWindow | null
  const highlights = capable?.CSS?.highlights
  if (!highlights) return
  if (!range) {
    highlights.delete(name)
    return
  }
  if (typeof capable?.Highlight !== 'function') return
  const entry = new capable.Highlight(range)
  if (typeof priority === 'number') entry.priority = priority
  highlights.set(name, entry)
}

/** 清掉某个文档上的所有划词高亮 */
export function clearAllHighlights(view: Window | null): void {
  setNamedHighlight(view, HOVER_WORD_HIGHLIGHT, null)
  setNamedHighlight(view, HOVER_RANGE_HIGHLIGHT, null)
  setNamedHighlight(view, SENTENCE_HIGHLIGHT, null)
  for (const color of HOVER_BOLD_COLORS) {
    setNamedHighlight(view, `${HOVER_BOLD_PREFIX}${color}`, null)
    setNamedHighlight(view, `${HOVER_BOLD_RANGE_PREFIX}${color}`, null)
  }
}

export interface WordSpan {
  start: number
  end: number
  text: string
}

/** 词里允许出现的字符：字母、数字、撇号（含弯撇号）、连字符 */
const WORD_CHAR = /[A-Za-z0-9'\u2019-]/

/** 中日韩文字：它们不在 WORD_CHAR 里，命中时不能向右去"补"一个英文词 */
const CJK_CHAR = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/

/**
 * 中日韩标点（。、，！？「」等全角标点）。
 * 中文没有分词器，悬停到这些标点上仍应退化成"整句"，和汉字一个待遇。
 */
const CJK_PUNCT = /[\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]/

/**
 * 中文分词器：Chromium 自带 ICU（Electron 45 可用），不需要额外依赖。
 * 初始化失败（极老的运行时）时返回 null，调用方退回"整句"。
 */
let zhSegmenter: Intl.Segmenter | null | undefined

function getZhSegmenter(): Intl.Segmenter | null {
  if (zhSegmenter !== undefined) return zhSegmenter
  try {
    zhSegmenter =
      typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', { granularity: 'word' }) : null
  } catch {
    zhSegmenter = null
  }
  return zhSegmenter
}

/** 文本里有没有中日韩字符：本地查词与 AI"词模式"只对英文有意义 */
export function hasCjk(text: string): boolean {
  return CJK_CHAR.test(text)
}

/**
 * 取 offset 所在的中文/日文/韩文词。
 *
 * 只对 offset 左右各 120 字做分词，悬停时不会把整章重新切一遍。
 * 单字词（"的""了"）不算词：查了没意义，仍然退回整句。
 */
export function cjkWordAtOffset(text: string, offset: number): WordSpan | null {
  const segmenter = getZhSegmenter()
  if (!segmenter || !text) return null
  const index = Math.min(Math.max(offset, 0), text.length - 1)
  if (!CJK_CHAR.test(text[index])) return null

  const windowStart = Math.max(0, index - 120)
  const windowEnd = Math.min(text.length, index + 120)
  for (const part of segmenter.segment(text.slice(windowStart, windowEnd))) {
    if (!part.isWordLike) continue
    const start = windowStart + part.index
    const end = start + part.segment.length
    if (index < start || index >= end) continue
    if (end - start < 2) return null
    return { start, end, text: part.segment }
  }
  return null
}

/**
 * 句末 / 收尾标点：从标点向左找词时跳过它们。
 * 只跳标点、不跳空白——跳过空白就会跨行/跨词，又回到"选到隔壁那个词"的老毛病。
 */
const TRAILING_PUNCT =
  /[.,!?;:'"\u2018\u2019\u201c\u201d\u2014\u2013\u2026\u00b7\u203a\u2039)\]}>\u3001\u3002\uff0c\uff01\uff1f\uff1b\uff1a\uff09\u300d\u300f\u3011\u300b\u3009\u3008]/

/**
 * 取 offset 所在（或紧挨着）的那个英文单词。
 *
 * 光标落在标点上时**先向左找**：人指的是标点前面那个词（`go,` 要的是 go、
 * `parted.` 要的是 parted）。旧实现只会向右扫，行末逗号于是跨过换行选到了
 * 下一行开头那个词（用户截图 3）。向左找不到词时才退回向右找最近的一个词。
 * 中文没有分词器，这里会返回 null，调用方退化成"整句"。
 */
export function wordAtOffset(text: string, offset: number): WordSpan | null {
  if (!text || offset < 0 || offset > text.length) return null

  let index = Math.min(offset, text.length - 1)
  if (!WORD_CHAR.test(text[index])) {
    // 标点：先向左跳过句末/收尾标点，找紧挨着的那个词
    let left = index
    while (left >= 0 && TRAILING_PUNCT.test(text[left])) left -= 1
    if (left >= 0 && WORD_CHAR.test(text[left])) {
      let start = left
      let end = left + 1
      while (start > 0 && WORD_CHAR.test(text[start - 1])) start -= 1
      while (end < text.length && WORD_CHAR.test(text[end])) end += 1
      while (start < end && /['\u2018\u2019-]/.test(text[start])) start += 1
      while (end > start && /['\u2018\u2019-]/.test(text[end - 1])) end -= 1
      if (end > start) return { start, end, text: text.slice(start, end) }
    }
    // 向左没有词（行首标点、括号等）→ 退回向右找最近的一个词
    let j = index
    while (j < text.length && !WORD_CHAR.test(text[j])) j++
    if (j >= text.length) return null
    index = j
  }

  let start = index
  while (start > 0 && WORD_CHAR.test(text[start - 1])) start -= 1
  let end = index
  while (end < text.length && WORD_CHAR.test(text[end])) end += 1

  // 去掉首尾的连字符/撇号（"—that" 之类）
  while (start < end && /['\u2018\u2019-]/.test(text[start])) start += 1
  while (end > start && /['\u2018\u2019-]/.test(text[end - 1])) end -= 1
  if (end - start < 1) return null

  return { start, end, text: text.slice(start, end) }
}

/** 字格命中判定的容差：至少 4px；字大时按字高比例放大，免得行距大的排版里点空 */
const HIT_PAD_MIN = 4
const HIT_PAD_RATIO = 0.4

/** 单个字符的矩形；空白/换行等拿不到盒子的字返回 null */
function charRectAt(doc: Document, block: HTMLElement, index: number): DOMRect | null {
  const range = rangeFromOffsets(doc, block, index, index + 1)
  if (!range) return null
  try {
    const rect = range.getBoundingClientRect()
    return rect.width > 0.5 && rect.height > 0.5 ? rect : null
  } catch {
    return null
  }
}

/** 点在矩形内（pad 为向外放宽的容差） */
function insideRect(rect: RectLike, x: number, y: number, pad: number): boolean {
  return x >= rect.left - pad && x <= rect.right + pad && y >= rect.top - pad && y <= rect.bottom + pad
}

/** 两个字符盒子是否在视觉上的同一行（容差半行高，斜体/超链接的 1px 抖动也算同行） */
function sameLine(a: RectLike, b: RectLike): boolean {
  const tolerance = Math.max(2, Math.min(a.height, b.height) * 0.5)
  return Math.abs(a.top - b.top) < tolerance
}

/** 点到矩形的距离（在内部时为 0）：两个候选都擦边时挑更近的那个 */
function distanceToRect(rect: RectLike, x: number, y: number): number {
  const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0
  const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0
  return Math.hypot(dx, dy)
}

/**
 * 命中的是什么。
 * - word：字格里的字母/数字（正常取词）
 * - space：空白字符（只可能落到"取后面那个词"或空白两种结果）
 * - punct：英文标点（向左取词；取不到就当空白）
 * - cjk：汉字 / 假名 / 谚文 / 中文标点（没有分词器，调用方退化成整句）
 * - blank：指针下没有字（段右侧留白、行间空隙）
 */
export type WordPointKind = 'word' | 'space' | 'punct' | 'cjk' | 'blank'

/** 指针下命中的那一处 */
export interface WordPoint {
  /** 命中字符的偏移：词与整句都从这个 offset 取，保证两者指向同一处 */
  offset: number
  /** 该位置的英文单词；中文没有分词器时是 null（调用方退化成句子） */
  word: WordSpan | null
  /** 指针是否真的落在字格里；false = 停在段右侧留白/行间空隙，不该取词 */
  onText: boolean
  /** 命中的字符类别：悬停/点击据此决定"选词、退化成整句、还是当空白" */
  kind: WordPointKind
  /** 命中的那个字符（调试与测试用） */
  char: string
}

/**
 * 精准取词：只有指针真正落在单词自身字符矩形内才返回词，
 * 去掉外扩热区、空格吸附和标点向左吸附。
 */
function wordAtPointStrict(
  doc: Document,
  block: HTMLElement,
  text: string,
  base: number,
  candidates: Array<{ offset: number; rect: DOMRect }>,
  x: number,
  y: number
): WordPoint {
  const exact = candidates.find((item) => insideRect(item.rect, x, y, 0))
  if (exact) {
    const char = text[exact.offset] ?? ''
    if (CJK_CHAR.test(char)) {
      const word = cjkWordAtOffset(text, exact.offset)
      return { offset: exact.offset, word, onText: true, kind: 'cjk', char }
    }
    if (CJK_PUNCT.test(char)) {
      return { offset: exact.offset, word: null, onText: true, kind: 'punct', char }
    }
    if (WORD_CHAR.test(char)) {
      const word = wordAtOffset(text, exact.offset)
      // 剥除首尾撇号/连字符后，指针所在字符必须在词的真实起止内（点在引号/破折号上不算单词）
      if (word && exact.offset >= word.start && exact.offset < word.end) {
        return { offset: exact.offset, word, onText: true, kind: 'word', char }
      }
      return { offset: exact.offset, word: null, onText: true, kind: 'punct', char }
    }
    if (/\s/.test(char)) {
      return { offset: exact.offset, word: null, onText: true, kind: 'space', char }
    }
    return { offset: exact.offset, word: null, onText: true, kind: 'punct', char }
  }

  // 零容差下单词内部字距微调可能留下 <1px 缝隙：用整词矩形（pad=0）兜底，不跨出词外
  for (const candidate of candidates) {
    const ch = text[candidate.offset] ?? ''
    if (!WORD_CHAR.test(ch)) continue
    const word = wordAtOffset(text, candidate.offset)
    if (!word || candidate.offset < word.start || candidate.offset >= word.end) continue
    const wordRange = rangeFromOffsets(doc, block, word.start, word.end)
    if (!wordRange) continue
    try {
      const rects = Array.from(wordRange.getClientRects())
      if (rects.some((r) => r.width > 0.5 && r.height > 0.5 && insideRect(r, x, y, 0))) {
        return { offset: candidate.offset, word, onText: true, kind: 'word', char: ch }
      }
    } catch {
      // 忽略失效 Range
    }
  }

  return { offset: base, word: null, onText: false, kind: 'blank', char: '' }
}

/**
 * 光标位置 → 指针下的那个字与词。
 *
 * 不能直接把 `offsetAtPoint` 的结果丢给 `wordAtOffset`：caretRangeFromPoint 给的是
 * "最近的字符间隙"，不是"鼠标底下的那个字"。于是有两个老毛病：
 *   - 停在词尾右半：间隙落在词后，`wordAtOffset` 向右一找就选到**下一个词**；
 *   - 停在段右侧留白：间隙落在段尾/下一行行首，选到**下一行的词**。
 *
 * hitMode:
 *   - 'relaxed'（默认）：字格容差 max(4px, 字高 × 0.4)，标点向左找词、空格就近吸附；
 *   - 'strict'（精准）：零外扩容差，必须指针真正落在单词字符矩形内才选词，标点与空格不取词。
 */
export function wordAtPoint(
  doc: Document,
  block: HTMLElement,
  x: number,
  y: number,
  hitMode: WordHitMode = 'relaxed'
): WordPoint {
  const text = block.textContent ?? ''
  const base = offsetAtPoint(doc, block, x, y)
  const candidates: Array<{ offset: number; rect: DOMRect }> = []
  // 指针在间隙上时，真正关心的只有它左右两个字
  for (const offset of [base - 1, base]) {
    if (offset < 0 || offset >= text.length) continue
    const rect = charRectAt(doc, block, offset)
    if (rect) candidates.push({ offset, rect })
  }
  if (!candidates.length) {
    return { offset: base, word: null, onText: false, kind: 'blank', char: '' }
  }

  if (hitMode === 'strict') {
    return wordAtPointStrict(doc, block, text, base, candidates, x, y)
  }

  // 先判"正落在字格里"；都不在时再用容差，取离指针最近的那个
  const exact = candidates.find((item) => insideRect(item.rect, x, y, 0))
  const height = Math.max(...candidates.map((item) => item.rect.height))
  const pad = Math.max(HIT_PAD_MIN, height * HIT_PAD_RATIO)
  const hit =
    exact ??
    candidates
      .filter((item) => insideRect(item.rect, x, y, pad))
      .sort((a, b) => distanceToRect(a.rect, x, y) - distanceToRect(b.rect, x, y))[0]
  if (!hit) return { offset: base, word: null, onText: false, kind: 'blank', char: '' }

  const char = text[hit.offset] ?? ''
  // 中文：ICU 能切出词就选词（≥2 字），切不出（标点、单字）仍退回"整句"，
  // 不要向右找英文词——那会把「第」后面的「3」点亮，还会被当成英文词去查。
  if (CJK_CHAR.test(char) || CJK_PUNCT.test(char)) {
    const word = CJK_CHAR.test(char) ? cjkWordAtOffset(text, hit.offset) : null
    return { offset: hit.offset, word, onText: true, kind: 'cjk', char }
  }

  const word = wordAtOffset(text, hit.offset)
  if (word) {
    // 标点/空白上取到的词必须和指针命中的那个字在**同一视觉行**：
    // 行末逗号向右找词会跨过换行，点亮下一行开头那个词（用户截图 3）。
    if (!WORD_CHAR.test(char)) {
      const anchorIndex = Math.min(Math.max(hit.offset, word.start), word.end - 1)
      const anchorRect = charRectAt(doc, block, anchorIndex)
      if (anchorRect && !sameLine(anchorRect, hit.rect)) {
        return { offset: hit.offset, word: null, onText: false, kind: 'blank', char }
      }
    }
    const kind: WordPointKind = WORD_CHAR.test(char)
      ? 'word'
      : /\s/.test(char)
        ? 'space'
        : 'punct'
    return { offset: hit.offset, word, onText: true, kind, char }
  }

  // 取不到词：空白当点空（不取词）；标点标成 punct，让点击仍能退化成"整句"
  if (!char || /\s/.test(char)) {
    return { offset: hit.offset, word: null, onText: false, kind: 'blank', char }
  }
  return { offset: hit.offset, word: null, onText: true, kind: 'punct', char }
}

/** 字符偏移与它的视觉矩形（DOMRect 或测试用普通矩形对象） */
export interface CharBox {
  offset: number
  rect: RectLike
}

/** 扫描光标两侧可见字符的最大字符步数（跳过折叠换行、连续空格、零宽字符） */
const SENTENCE_GAP_SCAN_LIMIT = 32
/** 同行词间空隙的最大合理宽度：允许两端对齐拉宽的空格，同时防退化单行跨栏误连 */
const SENTENCE_GAP_MAX_PX = 120
const SENTENCE_GAP_MAX_RATIO = 6

/**
 * 整句快捷键模式的命中判定（纯几何逻辑，供 `sentenceOffsetAtPoint` 与单测共用）。
 *
 * 按住整句修饰键时用户选的是「整句话」而非单个词：光标落在词间空格、
 * 两端对齐拉宽的缝隙、HTML 折叠空白或行间轻度空隙上都应该稳定选中该句；
 * 只有落在段落右侧大块留白或行外空白时才返回 null。
 */
export function resolveSentenceHitOffset(params: {
  x: number
  y: number
  adjacent: CharBox[]
  left: CharBox | null
  right: CharBox | null
  /** `x > right.rect.right` 时向右再探一个可见字符，防 caret 贴边偏一格 */
  nextRight?: CharBox | null
  /** `x < left.rect.left` 时向左再探一个可见字符，防 caret 贴边偏一格 */
  prevLeft?: CharBox | null
}): number | null {
  const { x, y, adjacent, left, right, nextRight = null, prevLeft = null } = params

  // 1. 直接落在相邻字符（含可见空格）矩形内：优先命中
  const exact = adjacent.find((item) => insideRect(item.rect, x, y, 0))
  if (exact) return exact.offset

  // 2. 落在同一视觉行相邻两可见字符之间的空隙（词间空格、两端对齐拉宽空隙、折叠空白、行内轻度上下偏离）
  const tryGap = (a: CharBox | null, b: CharBox | null): number | null => {
    if (!a || !b) return null
    if (!sameLine(a.rect, b.rect)) return null
    const minLeft = Math.min(a.rect.left, b.rect.left)
    const maxRight = Math.max(a.rect.right, b.rect.right)
    const lineHeight = Math.max(a.rect.height, b.rect.height)
    const innerGap = Math.max(0, Math.max(b.rect.left - a.rect.right, a.rect.left - b.rect.right))
    if (innerGap > Math.max(SENTENCE_GAP_MAX_PX, lineHeight * SENTENCE_GAP_MAX_RATIO)) {
      return null
    }
    const padY = Math.max(HIT_PAD_MIN, lineHeight * HIT_PAD_RATIO)
    const minTop = Math.min(a.rect.top, b.rect.top)
    const maxBottom = Math.max(a.rect.bottom, b.rect.bottom)
    if (x < minLeft || x > maxRight) return null
    if (y < minTop - padY || y > maxBottom + padY) return null
    return distanceToRect(a.rect, x, y) <= distanceToRect(b.rect, x, y) ? a.offset : b.offset
  }

  const gapHit =
    tryGap(left, right) ??
    (right && nextRight ? tryGap(right, nextRight) : null) ??
    (prevLeft && left ? tryGap(prevLeft, left) : null)
  if (gapHit !== null) return gapHit

  // 3. 退回字符周边热区容差（行首/行尾标点边缘、词上下轻度空隙）；段落右侧大块留白仍返回 null
  const seen = new Set<number>()
  const pool: CharBox[] = []
  for (const item of [...adjacent, left, right, prevLeft, nextRight]) {
    if (!item || seen.has(item.offset)) continue
    seen.add(item.offset)
    pool.push(item)
  }
  if (!pool.length) return null

  const height = Math.max(...pool.map((item) => item.rect.height))
  const pad = Math.max(HIT_PAD_MIN, height * HIT_PAD_RATIO)
  const near = pool
    .filter((item) => insideRect(item.rect, x, y, pad))
    .sort((a, b) => distanceToRect(a.rect, x, y) - distanceToRect(b.rect, x, y))[0]
  return near ? near.offset : null
}

function findNearestVisibleChar(
  doc: Document,
  block: HTMLElement,
  text: string,
  from: number,
  step: -1 | 1
): CharBox | null {
  for (
    let steps = 0, i = from;
    steps < SENTENCE_GAP_SCAN_LIMIT && i >= 0 && i < text.length;
    steps += 1, i += step
  ) {
    if (/\s/.test(text[i])) continue
    const rect = charRectAt(doc, block, i)
    if (rect) return { offset: i, rect }
  }
  return null
}

/**
 * 整句快捷键模式下的落点偏移解析：
 * 允许光标落在词间空格、两端对齐拉宽的缝隙、EPUB 折叠空白或行间轻度空隙里，
 * 而不受「精准取词」零容差或单空格矩形宽度不足的影响；段落右侧留白仍返回 null。
 */
export function sentenceOffsetAtPoint(
  doc: Document,
  block: HTMLElement,
  x: number,
  y: number
): number | null {
  const text = block.textContent ?? ''
  if (!text.trim()) return null

  const base = offsetAtPoint(doc, block, x, y)
  const adjacent: CharBox[] = []
  for (const offset of [base - 1, base]) {
    if (offset < 0 || offset >= text.length) continue
    const rect = charRectAt(doc, block, offset)
    if (rect) adjacent.push({ offset, rect })
  }

  const left = findNearestVisibleChar(doc, block, text, Math.min(base - 1, text.length - 1), -1)
  const right = findNearestVisibleChar(doc, block, text, Math.max(base, 0), 1)
  const nextRight =
    right && x > right.rect.right
      ? findNearestVisibleChar(doc, block, text, right.offset + 1, 1)
      : null
  const prevLeft =
    left && x < left.rect.left
      ? findNearestVisibleChar(doc, block, text, left.offset - 1, -1)
      : null

  return resolveSentenceHitOffset({ x, y, adjacent, left, right, nextRight, prevLeft })
}

/** 用户自己拖出来的一段选区（可能跨段、可能是中文），菜单里统一叫"选区" */
export interface SelectionSnapshot {
  /** 归一化空白后的文本，直接给菜单 / AI 用 */
  text: string
  range: Range
  /** 选区正好是一个英文词或词组时给它，否则 null（中文或整句没法查词典） */
  word: string | null
  /** 选区起点所在的块级元素，用来取上下文 */
  block: HTMLElement | null
}

/** 词条里每个词能长什么样：字母开头，允许撇号（含弯撇号）与连字符 */
const WORD_PART = "[A-Za-z][A-Za-z'\\u2019-]*"

/**
 * 允许当词条查本地词典 / 加入复习的东西：1~6 个英文词。
 *
 * 为什么从"单个单词"放开到词组：书里真正值得收进生词本的多是短语
 * （`take for granted`、`in the long run`），只认单词等于把书里大半短语挡在查词之外。
 * 上限 6 词是为了挡住"拖了一整句"的情况——词库是词表，整句塞进去
 * 语义与复习体验都不对，整句仍走 AI 精读。
 */
const ENTRY = new RegExp(`^${WORD_PART}(?: ${WORD_PART}){0,5}$`)

/**
 * 去掉首尾的标点 / 引号 / 括号，并把连续空白压成一个空格。
 *
 * 为什么必须做：笔记第二行由 highlightWord 用 `\b词条\b` 在原句里定位加粗，
 * 词条里带一个句末逗号（`go,`）或首尾引号（`"well"`）就匹配不到，
 * 整句都不会加粗——用户看到的是一段没有重点的句子。
 * 只用于算 word，不改 Snapshot.text：菜单显示与 AI 仍要用用户真正拖选的原文。
 *
 * 收尾集合与下面的 TRAILING_PUNCT 保持一致：拖选很容易把破折号、省略号、
 * 法文/俄式引号（`give—`、`well…`、`«give up»`）一起带进来，不收就会让
 * ENTRY 直接判不通过、加词按钮变灰——用户看着明明选的是个词。
 */
export function stripEntryDecorations(text: string): string {
  return (text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(
      /^["'\u2018\u2019\u201c\u201d\u00ab\u2039(\[\u300c\u300e\u300a]+/,
      ''
    )
    .replace(
      /[.,!?;:"'\u2018\u2019\u201c\u201d\u00ab\u00bb\u2039\u203a)\]}\u2014\u2013\u2026\u00b7\u3002\uff0c\uff01\uff1f\uff1b\uff1a\u300d\u300f\u300b]+$/,
      ''
    )
    .trim()
}

/**
 * Range 起点在 block 里的字符偏移。
 *
 * 拖选只有文本，没有"它属于哪一句"；要拿所在句当语境，
 * 得像 offsetAtPoint 一样，用一个从 block 开头到选区起点的 Range 量一次。
 */
export function offsetOfRangeStart(doc: Document, root: HTMLElement, range: Range): number {
  try {
    const before = doc.createRange()
    before.setStart(root, 0)
    before.setEnd(range.startContainer, range.startOffset)
    return before.toString().length
  } catch {
    // 落点不在这个 block 里（跨段选区的终点、已销毁的节点）时退回段首
    return 0
  }
}

/**
 * 读当前原生选区。
 *
 * 拖选是浏览器自己产生 Selection 的，我们不去拦它（拦了就没法一眼看清选中了什么），
 * 而是在 mouseup 时把结果读出来交给菜单。跨段选区的 block 取起点所在的那个。
 */
export function snapshotSelection(doc: Document): SelectionSnapshot | null {
  let selection: Selection | null = null
  try {
    selection = doc.getSelection()
  } catch {
    return null
  }
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null

  const range = selection.getRangeAt(0)
  const raw = range.toString()
  const text = raw.replace(/\s+/g, ' ').trim()
  if (!text) return null

  const node = range.startContainer
  const element =
    node.nodeType === 1 ? (node as Element) : (node.parentElement as Element | null)
  const block = (element?.closest(BLOCK_SELECTOR) as HTMLElement | null) ?? null
  // 用"去掉首尾标点"的版本来判定词条，但 text 保持原样：拖选常把句号一起带进来
  const entry = stripEntryDecorations(text)
  const word = ENTRY.test(entry) && entry.length <= 40 ? entry : null

  return { text, range, word, block }
}

/** 清掉浏览器原生选区（换页、关菜单、发完 AI 之后调用） */
export function clearSelection(doc: Document | null): void {
  try {
    doc?.getSelection()?.removeAllRanges()
  } catch {
    // 文档已销毁时忽略
  }
}

// ---------------------------------------------------------------- 墨迹选中动画

/** 墨迹层的类名：测试和清理由它定位，不依赖具体行数 */
export const SELECTION_INK_CLASS = 'glide-ink'

/** 悬停取词的覆盖层：CSS 高亮不能过渡，淡入淡出只能自己画 */
export const HOVER_INK_CLASS = 'glide-hover-ink'

/** 一行合并后的矩形。普通对象，不是 DOMRect：这个函数是纯函数，Node 冒烟测试直接 import */
export interface LineBox {
  left: number
  top: number
  width: number
  height: number
  right: number
  bottom: number
  /** 在原始 getClientRects() 里的文本顺序（合并后取组内最靠前的那个） */
  order: number
}

/** mergeLineRects 能接受的矩形：DOMRect 结构上满足它，纯测试用普通对象即可 */
export type RectLike = Pick<LineBox, 'left' | 'top' | 'width' | 'height' | 'right' | 'bottom'> & {
  /** 原始文本顺序；缺省按数组下标补 */
  order?: number
}

/** 同行判定：top 差不超过这个容差（封顶 6px，不随行高无限放大） */
const SAME_LINE_TOP_MIN = 2
const SAME_LINE_TOP_MAX = 6
/** 行内碎片的水平间距只允许 [-4, 8]：更宽是跨栏中缝/页边，负太多是跨行回扫 */
const LINE_GAP_MIN = -4
const LINE_GAP_MAX = 8

/** 两个矩形在视觉上是不是同一行：容差固定，且跟着较矮的那个走 */
function sameLineTop(a: RectLike, b: RectLike): boolean {
  const tolerance = Math.min(
    SAME_LINE_TOP_MAX,
    Math.max(SAME_LINE_TOP_MIN, Math.min(a.height, b.height) * 0.2)
  )
  return Math.abs(a.top - b.top) <= tolerance
}

/** 水平方向是否挨得够近：只接同一栏里被行内元素切开的碎片，不跨栏/跨页 */
function nearLineHorizontally(last: LineBox, next: RectLike): boolean {
  const gap = next.left - last.right
  return gap >= LINE_GAP_MIN && gap <= LINE_GAP_MAX
}

/**
 * 把 Range 的每一行合并成一个矩形。
 *
 * `getClientRects()` 会把一行文字拆成很多小段（斜体、<em>、标点都会断），
 * 直接逐段画会变成一串碎片。这里按 top 分组取并集，一行只留一个盒子。
 *
 * 但"同一 top"不等于"同一行"：双页/双栏排版里左右两栏同一高度的行 top 相同，
 * 只按 top 合并会把两条栏并成一条横跨中缝的宽条（用户截图 4 的"背景重复/条纹"）。
 * 所以合并再加两个条件：
 *   - 同行容差固定封顶（min(6, max(2, 较矮行高 × 0.2))）：91px 高的行内元素
 *     不能把上下相邻的两行串成一条；
 *   - 水平间距只允许 [-4, 8]：只接同一栏里被行内元素切开的碎片，跨栏的中缝
 *     （几十 px）和跨行回扫（负得太多）一律断开。
 *
 * 返回带 order 的普通对象：paintHoverInk 按 order 的文本顺序算逐行延迟，
 * 双栏排版里"视觉上的上一行"和"文本里的上一句"不是一回事。
 */
export function mergeLineRects(rects: RectLike[]): LineBox[] {
  const sorted = rects
    .map((rect, index) => ({ rect, order: rect.order ?? index }))
    .filter(({ rect }) => rect.width > 0.5 && rect.height > 0.5)
    .sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left || a.order - b.order)

  const lines: LineBox[] = []
  for (const { rect, order } of sorted) {
    const last = lines[lines.length - 1]
    if (last && sameLineTop(last, rect) && nearLineHorizontally(last, rect)) {
      const right = Math.max(last.right, rect.right)
      const bottom = Math.max(last.bottom, rect.bottom)
      last.left = Math.min(last.left, rect.left)
      last.top = Math.min(last.top, rect.top)
      last.right = right
      last.bottom = bottom
      last.width = right - last.left
      last.height = bottom - last.top
      // 合并后的行保留组内最早出现的那一块的文本顺序（逐行延迟按它算）
      last.order = Math.min(last.order, order)
    } else {
      lines.push({
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        right: rect.right,
        bottom: rect.bottom,
        order
      })
    }
  }
  return lines
}

/**
 * 在书页里画一层「马克笔扫过」的墨迹。
 *
 * 为什么不用 ::highlight 的 CSS 过渡：Custom Highlight 的伪元素不支持
 * transition，只能硬切。这里往书页 DOM 里插一个零尺寸、不参与排版的覆盖层，
 * 每行一个绝对定位的 span，用 clip-path 从左到右扫开。
 *
 * 注意：坐标是 iframe 文档坐标；分页模式下 iframe 自身不滚动（外层容器滚），
 * 滚动模式下把 scrollX/scrollY 加回去，高亮才会跟着正文一起动。
 */
export function paintSelectionInk(doc: Document, range: Range): void {
  clearSelectionInk(doc)
  let rects: DOMRect[] = []
  try {
    rects = Array.from(range.getClientRects()) as DOMRect[]
  } catch {
    return
  }
  const lines = mergeLineRects(rects)
  if (!lines.length) return

  const scrollX = doc.documentElement?.scrollLeft ?? 0
  const scrollY = doc.documentElement?.scrollTop ?? 0
  const layer = doc.createElement('div')
  layer.className = SELECTION_INK_CLASS
  layer.setAttribute('aria-hidden', 'true')

  lines.forEach((rect, index) => {
    const line = doc.createElement('span')
    line.style.left = `${rect.left + scrollX}px`
    line.style.top = `${rect.top + scrollY}px`
    line.style.width = `${rect.width}px`
    line.style.height = `${rect.height}px`
    line.style.setProperty('--i', String(index))
    layer.append(line)
  })

  doc.body.append(layer)
}

/** 清掉墨迹层；换页、关菜单、关 AI、卸载时都要调 */
export function clearSelectionInk(doc: Document | null): void {
  if (!doc) return
  try {
    doc.querySelectorAll(`.${SELECTION_INK_CLASS}`).forEach((node) => node.remove())
  } catch {
    // 文档已销毁时忽略
  }
}

// ---------------------------------------------------------------- 悬停取词的淡入淡出

/** 悬停高亮的两种语气：单词重一点，整句淡一点（提示范围，不抢视线） */
export type HoverTone = 'word' | 'range'

export interface PaintHoverOptions {
  tone?: HoverTone
  /** 单词悬停的视觉风格：ink 荧光底色 | bold 字体加粗变色 | spotlight 柔光聚光灯 */
  effect?: HoverEffect
  /** bold 效果的配色预设 */
  boldColor?: HoverBoldColor
  /**
   * 从哪个范围长出来。按住 Shift 时把"当前这个词"的 Range 传进来，
   * 高亮就会从词的两端向外扩到整句——而不是整句直接糊上来。
   */
  origin?: Range | null
  /**
   * 旧层淡出时长，毫秒。缺省 130ms；传 0 表示旧层立刻撤掉（范围互换时用）。
   * reduced-motion 下这个值被忽略：旧层直接移除，新层直接画成最终态。
   */
  fadeOldMs?: number
  /**
   * 把覆盖层插到"当前 live 的 word 层"前面：word 层（强色）在渐隐时仍盖在新层上面，
   * 于是词先保持强色、再淡出，范围层在它下面长出来。没有 word 层时追加到 body 末尾。
   * 坐标仍然相对 body，不换包含块，不影响分页与 CFI。
   */
  insertBehindWord?: boolean
}

const boldRetireTimers = new WeakMap<Document, number>()

function cancelBoldRetire(doc: Document): void {
  const timer = boldRetireTimers.get(doc)
  if (timer !== undefined) {
    const view = doc.defaultView ?? window
    view.clearTimeout(timer)
    boldRetireTimers.delete(doc)
  }
}

function hasActiveHoverWordBold(doc: Document): boolean {
  const capable = doc.defaultView as HighlightCapableWindow | null
  const highlights = capable?.CSS?.highlights
  if (!highlights) return false
  return HOVER_BOLD_COLORS.some((color) => highlights.has(`${HOVER_BOLD_PREFIX}${color}`))
}

function clearHoverBoldPrefix(doc: Document, prefix: string): void {
  const view = doc.defaultView
  for (const color of HOVER_BOLD_COLORS) {
    setNamedHighlight(view, `${prefix}${color}`, null)
  }
}

function clearHoverBold(doc: Document | null): void {
  if (!doc) return
  cancelBoldRetire(doc)
  clearHoverBoldPrefix(doc, HOVER_BOLD_PREFIX)
  clearHoverBoldPrefix(doc, HOVER_BOLD_RANGE_PREFIX)
}

function setHoverBold(
  doc: Document,
  range: Range,
  color: HoverBoldColor,
  tone: HoverTone = 'word',
  keepWordMs = 0
): void {
  cancelBoldRetire(doc)
  if (tone === 'word') {
    clearHoverBoldPrefix(doc, HOVER_BOLD_PREFIX)
    clearHoverBoldPrefix(doc, HOVER_BOLD_RANGE_PREFIX)
    // priority=21：高于存储高亮（2~6）、TTS 朗读（10）与整句层（20），词重点始终醒目
    setNamedHighlight(doc.defaultView, `${HOVER_BOLD_PREFIX}${color}`, range, 21)
    return
  }

  clearHoverBoldPrefix(doc, HOVER_BOLD_RANGE_PREFIX)
  setNamedHighlight(doc.defaultView, `${HOVER_BOLD_RANGE_PREFIX}${color}`, range, 20)
  if (keepWordMs > 0 && !prefersReducedMotion(doc) && hasActiveHoverWordBold(doc)) {
    const view = doc.defaultView ?? window
    const timer = view.setTimeout(() => {
      boldRetireTimers.delete(doc)
      clearHoverBoldPrefix(doc, HOVER_BOLD_PREFIX)
    }, keepWordMs)
    boldRetireTimers.set(doc, timer)
  } else {
    clearHoverBoldPrefix(doc, HOVER_BOLD_PREFIX)
  }
}

function retireHoverBold(doc: Document, delayMs: number): void {
  if (delayMs <= 0 || prefersReducedMotion(doc)) {
    clearHoverBold(doc)
    return
  }
  cancelBoldRetire(doc)
  const view = doc.defaultView ?? window
  const timer = view.setTimeout(() => {
    boldRetireTimers.delete(doc)
    clearHoverBold(doc)
  }, delayMs)
  boldRetireTimers.set(doc, timer)
}

function removeHoverInkDom(doc: Document): void {
  doc.querySelectorAll(`.${HOVER_INK_CLASS}`).forEach((node) => node.remove())
}

/** 每行先亮起的延迟：一行一行推开，像笔扫过去 */
const HOVER_LINE_DELAY = 12
/** 逐行延迟最多算 10 步（120ms）：句尾再远也不等了 */
const HOVER_LINE_DELAY_MAX_STEPS = 10
const HOVER_IN_MS = 150
const HOVER_OUT_MS = 130
/** 松键回缩：每行向词/原点收拢的时长 */
const HOVER_COLLAPSE_MS = 180

/** 系统是否要求减少动效（书页 iframe 有自己的 matchMedia） */
function prefersReducedMotion(doc: Document): boolean {
  try {
    const view = doc.defaultView
    if (!view || typeof view.matchMedia !== 'function') return false
    return view.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

/** 取一个 Range 每行的矩形（合并碎片），坐标转成文档坐标 */
function lineBoxes(range: Range): LineBox[] {
  let rects: DOMRect[] = []
  try {
    rects = Array.from(range.getClientRects()) as DOMRect[]
  } catch {
    return []
  }
  const doc = range.startContainer.ownerDocument
  const scrollX = doc?.documentElement?.scrollLeft ?? 0
  const scrollY = doc?.documentElement?.scrollTop ?? 0
  return mergeLineRects(rects).map((box) => ({
    ...box,
    left: box.left + scrollX,
    top: box.top + scrollY,
    right: box.right + scrollX,
    bottom: box.bottom + scrollY
  }))
}

/** 词的矩形（文档坐标）：用来当"从这里长出去"的原点 */
function originBox(range: Range): { left: number; right: number; top: number; bottom: number } | null {
  const doc = range.startContainer.ownerDocument
  const scrollX = doc?.documentElement?.scrollLeft ?? 0
  const scrollY = doc?.documentElement?.scrollTop ?? 0
  try {
    const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0.5)
    if (!rects.length) return null
    const union = rects.reduce(
      (acc, rect) => ({
        left: Math.min(acc.left, rect.left),
        right: Math.max(acc.right, rect.right),
        top: Math.min(acc.top, rect.top),
        bottom: Math.max(acc.bottom, rect.bottom)
      }),
      { left: Number.POSITIVE_INFINITY, right: Number.NEGATIVE_INFINITY, top: Number.POSITIVE_INFINITY, bottom: Number.NEGATIVE_INFINITY }
    )
    return {
      left: union.left + scrollX,
      right: union.right + scrollX,
      top: union.top + scrollY,
      bottom: union.bottom + scrollY
    }
  } catch {
    return null
  }
}

/**
 * 把正在淡出的旧层标成"非 live"，让动画播完自己删。
 * fadeOldMs 可覆盖默认 130ms；reduced-motion（或传 0）时旧层立即移除，不建动画。
 */
function retireLayers(doc: Document, fadeOldMs = HOVER_OUT_MS): void {
  const live = Array.from(doc.querySelectorAll<HTMLElement>(`.${HOVER_INK_CLASS}[data-live]`))
  if (!live.length) return
  live.forEach((layer) => layer.removeAttribute('data-live'))
  if (fadeOldMs <= 0 || prefersReducedMotion(doc)) {
    live.forEach((layer) => layer.remove())
    return
  }
  live.forEach((layer) => {
    // bold 占位层没有可见线条，无需走透明渐隐
    if (layer.classList.contains(`${HOVER_INK_CLASS}--bold`)) {
      layer.remove()
      return
    }
    const animation = layer.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: fadeOldMs,
      easing: 'cubic-bezier(0.4, 0, 1, 1)',
      fill: 'forwards'
    })
    animation.finished
      .then(() => layer.remove())
      .catch(() => layer.remove())
  })
}

/**
 * origin 的词落在哪一行：竖直方向是主判据（同一行的行高相同），
 * 双栏排版里两栏同高时再用横向距离选对那一栏。
 */
function findOriginLineIndex(
  boxes: LineBox[],
  origin: { left: number; right: number; top: number; bottom: number }
): number {
  const centerX = (origin.left + origin.right) / 2
  const centerY = (origin.top + origin.bottom) / 2
  let best = 0
  let bestScore = Number.POSITIVE_INFINITY
  boxes.forEach((box, index) => {
    const boxCenterY = box.top + box.height / 2
    const dx = centerX < box.left ? box.left - centerX : centerX > box.right ? centerX - box.right : 0
    // 竖直误差 ×4：保证"同一条线上的行"永远比"上下相邻的行"优先
    const score = Math.abs(boxCenterY - centerY) * 4 + dx
    if (score < bestScore) {
      bestScore = score
      best = index
    }
  })
  return best
}

/** 当前 live 的"词"层（强色那一层）：insertBehindWord 要插在它前面 */
function findLiveWordLayer(doc: Document): HTMLElement | null {
  for (const layer of doc.querySelectorAll<HTMLElement>(`.${HOVER_INK_CLASS}[data-live]`)) {
    // data-tone 是本轮新加的；兼容没有它的旧层，类名后缀也能认
    if (
      layer.getAttribute('data-tone') === 'word' ||
      layer.classList.contains(`${HOVER_INK_CLASS}--word`)
    ) {
      return layer
    }
  }
  return null
}

/**
 * 在书页里画一层悬停高亮，并让它淡入。
 *
 * 为什么不用 `::highlight()` 直接切换：Custom Highlight 的伪元素不支持 transition，
 * 换词时只能是硬切，鼠标在词与词之间移动会一闪一闪。这里改成书页内的一个
 * 零尺寸覆盖层（和选中墨迹同一套做法），不参与列布局，不影响分页与 CFI。
 *
 * 逐行延迟按 `order`（文本顺序）算，而不是按视觉上的行序：双栏排版里
 * "视觉第 2 行"可能是正文第 8 行，按视觉顺序推开会在两栏之间来回跳。
 * origin 行优先亮；origin 之前/之后的行各按文本距离递增，最远 10 步（120ms）。
 *
 * 返回这一层 DOM，便于调用方在需要时（例如范围互换）对同一层再做动画。
 * reduced-motion 下不创建任何 WAAPI 动画：旧层立即移除，新层直接是最终态。
 */
export function paintHoverInk(
  doc: Document,
  range: Range,
  options: PaintHoverOptions = {}
): HTMLElement | null {
  const tone = options.tone ?? 'word'
  const effect: HoverEffect = options.effect ?? 'ink'
  const boldColor: HoverBoldColor = options.boldColor ?? 'contrast'
  const reduced = prefersReducedMotion(doc)
  const textSnapshot = range
    .toString()
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240)

  // bold 效果（单词与整句/整段同步）走 CSS Custom Highlight，另插零尺寸标记供追踪与过渡
  if (effect === 'bold') {
    if (reduced) removeHoverInkDom(doc)
    else retireLayers(doc, options.fadeOldMs)
    const keepWordMs =
      tone === 'range' && options.insertBehindWord ? (options.fadeOldMs ?? HOVER_OUT_MS) : 0
    setHoverBold(doc, range, boldColor, tone, keepWordMs)
    const layer = doc.createElement('div')
    layer.className = `${HOVER_INK_CLASS} ${HOVER_INK_CLASS}--${tone} ${HOVER_INK_CLASS}--bold`
    layer.setAttribute('data-tone', tone)
    layer.setAttribute('data-effect', 'bold')
    layer.setAttribute('data-live', '')
    layer.setAttribute('aria-hidden', 'true')
    layer.setAttribute('data-text', textSnapshot)
    doc.body.append(layer)
    return layer
  }

  const boxes = lineBoxes(range)
  if (!boxes.length) return null
  // insertBehindWord：退休前先把 live 的 word 层抓在手里（退休后只是去掉 data-live，
  // 淡出期间它还在 DOM 里，插到它前面就能让强色词层一直盖在新范围层上面）
  const behindWordLayer = options.insertBehindWord ? findLiveWordLayer(doc) : null
  // 先处理残留的 bold 高亮：word→range 扩选时延迟退休保留词重点，其余情况立即清除
  if (tone === 'range' && options.insertBehindWord && hasActiveHoverWordBold(doc)) {
    retireHoverBold(doc, options.fadeOldMs ?? HOVER_OUT_MS)
  } else {
    clearHoverBold(doc)
  }
  // 先退休旧层：fadeOldMs 可调；reduced-motion 时连淡出尾巴都不要，直接全部撤掉
  if (reduced) removeHoverInkDom(doc)
  else retireLayers(doc, options.fadeOldMs)

  const origin = options.origin ? originBox(options.origin) : null
  const layer = doc.createElement('div')
  const effectClass = effect === 'spotlight' ? ` ${HOVER_INK_CLASS}--spotlight` : ''
  layer.className = `${HOVER_INK_CLASS} ${HOVER_INK_CLASS}--${tone}${effectClass}`
  layer.setAttribute('data-tone', tone)
  layer.setAttribute('data-effect', effect)
  layer.setAttribute('data-live', '')
  layer.setAttribute('aria-hidden', 'true')
  // 覆盖层里没有文字，把这次高亮的文本记下来：调试和冒烟测试都要能读出"到底选中了什么"
  layer.setAttribute('data-text', textSnapshot)

  const originIndex = origin ? findOriginLineIndex(boxes, origin) : -1
  // order → 文本顺序里的排名：逐行延迟用它和 origin 行做差
  const ranked = [...boxes].sort((a, b) => a.order - b.order)
  const rankOf = new Map<LineBox, number>()
  ranked.forEach((box, index) => rankOf.set(box, index))
  const originRank = originIndex >= 0 ? (rankOf.get(boxes[originIndex]) ?? originIndex) : 0

  boxes.forEach((box, index) => {
    const line = doc.createElement('span')
    line.className = `${HOVER_INK_CLASS}__line`
    line.style.left = `${box.left}px`
    line.style.top = `${box.top}px`
    line.style.width = `${box.width}px`
    line.style.height = `${box.height}px`
    layer.append(line)

    // 减少动效：直接最终态（没有动画 → 默认 opacity 1 / 不裁切）
    if (reduced) return

    // 没有原点：单词根据效果用轻柔缩放渐入；range 保持行内淡入
    if (!origin || originIndex < 0) {
      if (tone === 'word' && effect === 'spotlight') {
        line.animate(
          [
            { opacity: 0, transform: 'scale(0.84, 0.88)' },
            { opacity: 1, transform: 'scale(1, 1)' }
          ],
          {
            duration: 185,
            delay: index * HOVER_LINE_DELAY,
            easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
            fill: 'both'
          }
        )
      } else if (tone === 'word') {
        line.animate(
          [
            { opacity: 0, transform: 'scale(0.97, 0.94)' },
            { opacity: 1, transform: 'scale(1, 1)' }
          ],
          {
            duration: HOVER_IN_MS + 10,
            delay: index * HOVER_LINE_DELAY,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            fill: 'both'
          }
        )
      } else {
        line.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: HOVER_IN_MS,
          delay: index * HOVER_LINE_DELAY,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          fill: 'both'
        })
      }
      return
    }

    // 有原点：按文本顺序相对 origin 行的方向展开
    const rank = rankOf.get(box) ?? index
    const delay =
      Math.min(Math.abs(rank - originRank), HOVER_LINE_DELAY_MAX_STEPS) * HOVER_LINE_DELAY

    let from: string
    if (index === originIndex) {
      // 词这一行：左右各自留出"还没扩到"的宽度，起始状态正好就是那个词
      const lineLeft = box.left
      const lineRight = box.left + box.width
      const startLeft = Math.max(0, Math.min(box.width, origin.left - lineLeft))
      const startRight = Math.max(0, Math.min(box.width - startLeft, lineRight - origin.right))
      from = `inset(0 ${startRight.toFixed(1)}px 0 ${startLeft.toFixed(1)}px)`
    } else if (rank < originRank) {
      // origin 之前的行（文本顺序在前）：从右缘开始，向左展开
      from = 'inset(0 0 0 100%)'
    } else {
      // origin 之后的行：从左缘开始，向右展开
      from = 'inset(0 100% 0 0)'
    }
    line.animate([{ clipPath: from, opacity: 0.55 }, { clipPath: 'inset(0 0 0 0)', opacity: 1 }], {
      duration: HOVER_IN_MS + 70,
      delay,
      easing: 'cubic-bezier(0.33, 0, 0.2, 1)',
      fill: 'both'
    })
  })

  // insertBehindWord：插到渐隐中的 word 层前面，强色词层盖在新范围层上面；
  // 没有 word 层（或被 reduced-motion 清掉）时追加到末尾
  const behindParent = behindWordLayer?.parentNode
  if (behindParent && behindWordLayer) behindParent.insertBefore(layer, behindWordLayer)
  else doc.body.append(layer)
  return layer
}

/** 淡出悬停高亮（换词、移出书页、按住修饰键切换单位时调用） */
export function fadeHoverInk(doc: Document | null): void {
  if (!doc) return
  try {
    clearHoverBold(doc)
    retireLayers(doc)
  } catch {
    // 文档已销毁时忽略
  }
}

/** 立刻清掉悬停层（换页、卸载时用，不留淡出尾巴） */
export function clearHoverInk(doc: Document | null): void {
  if (!doc) return
  try {
    clearHoverBold(doc)
    removeHoverInkDom(doc)
  } catch {
    // 文档已销毁时忽略
  }
}

// ---------------------------------------------------------------- 松键回缩

/** 收拢目标：一个 Range（通常是词），或一个文档坐标点 */
export interface CollapseHoverOptions {
  /**
   * 收拢到的目标（通常是当前这个词的 Range）。anchor 是单词 Range 时，
   * origin 行优先向 anchor 的单词矩形收；`to` 在缺 anchor 时兼作目标。
   */
  to?: Range | null
  /**
   * 旧层的原点：上一次展开的那个词 Range（它的单词矩形决定 origin 行）
   * 或文档坐标点（决定细缝的 x）。松键后指针没动时和 `to` 是同一个词。
   */
  anchor?: Range | { x: number; y: number } | null
}

/**
 * 判断是不是 Range。不能用 instanceof：书页 iframe 和主窗口是两个 realm，
 * iframe 里 createRange() 出来的对象 instanceof 主窗口的 Range 是 false。
 */
function isRangeLike(value: unknown): value is Range {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<Range>
  return typeof candidate.getClientRects === 'function' && 'startContainer' in candidate
}

/** 一组行盒子的并集（文档坐标） */
function unionBox(boxes: LineBox[]): { left: number; right: number; top: number; bottom: number } {
  return boxes.reduce(
    (acc, box) => ({
      left: Math.min(acc.left, box.left),
      right: Math.max(acc.right, box.right),
      top: Math.min(acc.top, box.top),
      bottom: Math.max(acc.bottom, box.bottom)
    }),
    {
      left: Number.POSITIVE_INFINITY,
      right: Number.NEGATIVE_INFINITY,
      top: Number.POSITIVE_INFINITY,
      bottom: Number.NEGATIVE_INFINITY
    }
  )
}

/** 把 Range / 点统一成文档坐标矩形（点退化成零宽矩形） */
function anchorBoxOf(
  anchor: Range | { x: number; y: number } | null | undefined
): { left: number; right: number; top: number; bottom: number } | null {
  if (!anchor) return null
  if (isRangeLike(anchor)) {
    const boxes = lineBoxes(anchor)
    return boxes.length ? unionBox(boxes) : null
  }
  const point = anchor as { x?: number; y?: number }
  if (typeof point.x === 'number' && typeof point.y === 'number') {
    return { left: point.x, right: point.x, top: point.y, bottom: point.y }
  }
  return null
}

/** 覆盖层每行 span 的盒子：画的时候把文档坐标写进了 inline style，读回来即可 */
function lineBoxFromElement(line: HTMLElement): LineBox {
  const left = Number.parseFloat(line.style.left) || 0
  const top = Number.parseFloat(line.style.top) || 0
  const width = Number.parseFloat(line.style.width) || 0
  const height = Number.parseFloat(line.style.height) || 0
  return { left, top, width, height, right: left + width, bottom: top + height, order: 0 }
}

/** origin 落在哪一行：按竖直中心取最近，双栏同高时再用横向距离区分 */
function nearestLineIndex(boxes: LineBox[], x: number, y: number): number {
  let best = 0
  let bestScore = Number.POSITIVE_INFINITY
  boxes.forEach((box, index) => {
    const centerY = box.top + box.height / 2
    const dx = x < box.left ? box.left - x : x > box.right ? x - box.right : 0
    const score = Math.abs(centerY - y) * 4 + dx
    if (score < bestScore) {
      bestScore = score
      best = index
    }
  })
  return best
}

/** origin 行：左右各缩到目标矩形覆盖的范围内 */
function targetInset(box: LineBox, target: { left: number; right: number }): string {
  const left = Math.max(0, Math.min(box.width, target.left - box.left))
  const right = Math.max(0, Math.min(box.width - left, box.right - target.right))
  return `inset(0 ${right.toFixed(1)}px 0 ${left.toFixed(1)}px)`
}

/** 其余行：横向收到 origin x 附近的一条零宽竖缝，看起来像被词吸回去 */
function slitInset(box: LineBox, originX: number): string {
  const x =
    box.width <= 4
      ? box.left + box.width / 2
      : Math.max(box.left + 2, Math.min(box.right - 2, originX))
  const left = Math.max(0, Math.min(box.width, x - box.left))
  return `inset(0 ${(box.width - left).toFixed(1)}px 0 ${left.toFixed(1)}px)`
}

/**
 * 让正在显示的悬停范围层按行收拢：origin 行向目标词矩形收，其余行向 origin x
 * 附近的一条细缝收，约 180ms 后整层移除（松键从整句缩回单词时用）。
 *
 * 收拢的是**已经画在书页里的 live 层**，不会自己新画一层；调用方随后照常
 * `paintHoverInk` 画新的单词层即可，两者动画互不阻塞。
 * reduced-motion 下没有回缩动画：立即整层移除。
 */
export function collapseHoverInk(doc: Document | null, options: CollapseHoverOptions = {}): void {
  if (!doc) return
  let layers: HTMLElement[] = []
  try {
    layers = Array.from(doc.querySelectorAll<HTMLElement>(`.${HOVER_INK_CLASS}[data-live]`))
  } catch {
    return
  }
  if (!layers.length) return
  // 先摘掉 data-live：收拢过程中的层不再是"当前层"，再 paint 也不会被重复退休
  layers.forEach((layer) => layer.removeAttribute('data-live'))

  if (prefersReducedMotion(doc)) {
    // 连之前可能在淡出的旧层一起清掉：reduced-motion 下不留任何动画尾巴
    clearHoverInk(doc)
    return
  }

  const toBoxes = options.to ? lineBoxes(options.to) : []
  const toBox = toBoxes.length ? unionBox(toBoxes) : null
  const anchor = anchorBoxOf(options.anchor)
  // origin 行的目标优先用 anchor 的单词矩形；没有 anchor 时退回 to（当前词）
  const targetBox = anchor && isRangeLike(options.anchor) ? anchor : (toBox ?? anchor)
  // 既没有目标也没有原点：按普通淡出收尾，保证不残留
  if (!targetBox) {
    layers.forEach((layer) => {
      const animation = layer.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: HOVER_COLLAPSE_MS,
        easing: 'cubic-bezier(0.4, 0, 1, 1)',
        fill: 'forwards'
      })
      animation.finished
        .then(() => layer.remove())
        .catch(() => layer.remove())
    })
    return
  }

  // origin 行/细缝位置也优先用 anchor：松键时指针未必动过，它才代表"从哪长出来的"
  const origin = anchor ?? targetBox
  const originX = (origin.left + origin.right) / 2
  const originY = (origin.top + origin.bottom) / 2

  const pending: Promise<unknown>[] = []
  layers.forEach((layer) => {
    const lines = Array.from(layer.querySelectorAll<HTMLElement>(`.${HOVER_INK_CLASS}__line`))
    const boxes = lines.map(lineBoxFromElement)
    const originIndex = boxes.length ? nearestLineIndex(boxes, originX, originY) : -1
    const view = doc.defaultView
    lines.forEach((line, index) => {
      const box = boxes[index]
      const final =
        index === originIndex ? targetInset(box, targetBox) : slitInset(box, originX)
      try {
        const current = view?.getComputedStyle(line).clipPath
        const from = current && current !== 'none' ? current : 'inset(0 0 0 0)'
        const animation = line.animate([{ clipPath: from }, { clipPath: final }], {
          duration: HOVER_COLLAPSE_MS,
          easing: 'cubic-bezier(0.4, 0, 0.2, 1)',
          fill: 'forwards'
        })
        pending.push(animation.finished.catch(() => undefined))
      } catch {
        // 老内核 / 文档已销毁：跳过动画，下面统一移除
      }
    })
  })

  const remove = (): void => {
    layers.forEach((layer) => layer.remove())
  }
  if (!pending.length) {
    remove()
    return
  }
  Promise.all(pending).then(remove, remove)
}
