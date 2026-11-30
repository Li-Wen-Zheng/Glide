/**
 * 书页 iframe 里的"取词"工具：把点击/悬停坐标换算成文字偏移、把偏移换回 Range、以及高亮。
 *
 * 这些操作都发生在**书页自己的 document** 里，和主窗口的 DOM 完全是两套（跨 realm），
 * 单独成文件避免把这类细节混进组件。
 */

/** 整句精读时高亮的那一句（旧交互保留，用于 AI 面板回看） */
export const SENTENCE_HIGHLIGHT = 'ayreader-sentence'
/** 悬停时高亮的那一个词 */
export const HOVER_WORD_HIGHLIGHT = 'ayreader-hover'
/** 按住修饰键悬停时高亮的整句 */
export const HOVER_RANGE_HIGHLIGHT = 'ayreader-hover-range'

/** 块级元素的边界：整句选择与取词都以它为界 */
export const BLOCK_SELECTOR = 'p, li, blockquote, dd, figcaption, h1, h2, h3, h4, h5, h6'

type HighlightCapableWindow = Window & {
  CSS?: { highlights?: Map<string, unknown> }
  Highlight?: new (range: Range) => unknown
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
export function setNamedHighlight(view: Window | null, name: string, range: Range | null): void {
  const capable = view as HighlightCapableWindow | null
  const highlights = capable?.CSS?.highlights
  if (!highlights) return
  if (!range) {
    highlights.delete(name)
    return
  }
  if (typeof capable?.Highlight !== 'function') return
  highlights.set(name, new capable.Highlight(range))
}

/** 清掉某个文档上的所有划词高亮 */
export function clearAllHighlights(view: Window | null): void {
  setNamedHighlight(view, HOVER_WORD_HIGHLIGHT, null)
  setNamedHighlight(view, HOVER_RANGE_HIGHLIGHT, null)
  setNamedHighlight(view, SENTENCE_HIGHLIGHT, null)
}

/**
 * 高亮一句（旧交互与"回看"用）。
 * 用 CSS Custom Highlight：**不改书页 DOM**，也就不会打乱 EPUB 的 CFI 定位。
 */
export function highlightSentence(
  doc: Document,
  block: HTMLElement,
  span: { start: number; end: number }
): void {
  const range = rangeFromOffsets(doc, block, span.start, span.end)
  setNamedHighlight(doc.defaultView, SENTENCE_HIGHLIGHT, range)
}

/** 清掉高亮（关闭面板、换页时调用） */
export function clearHighlight(view: Window | null): void {
  clearAllHighlights(view)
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

/** 文本里有没有中日韩字符：欧路查词与 AI"词模式"只对英文有意义 */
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
function insideRect(rect: DOMRect, x: number, y: number, pad: number): boolean {
  return x >= rect.left - pad && x <= rect.right + pad && y >= rect.top - pad && y <= rect.bottom + pad
}

/** 两个字符盒子是否在视觉上的同一行（容差半行高，斜体/超链接的 1px 抖动也算同行） */
function sameLine(a: DOMRect, b: DOMRect): boolean {
  const tolerance = Math.max(2, Math.min(a.height, b.height) * 0.5)
  return Math.abs(a.top - b.top) < tolerance
}

/** 点到矩形的距离（在内部时为 0）：两个候选都擦边时挑更近的那个 */
function distanceToRect(rect: DOMRect, x: number, y: number): number {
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
 * 光标位置 → 指针下的那个字与词。
 *
 * 不能直接把 `offsetAtPoint` 的结果丢给 `wordAtOffset`：caretRangeFromPoint 给的是
 * "最近的字符间隙"，不是"鼠标底下的那个字"。于是有两个老毛病：
 *   - 停在词尾右半：间隙落在词后，`wordAtOffset` 向右一找就选到**下一个词**；
 *   - 停在段右侧留白：间隙落在段尾/下一行行首，选到**下一行的词**。
 *
 * 这里用 base-1 / base 两个字格的矩形做命中判定：只有指针落在某个字格里
 * （容差 max(4px, 字高 × 0.4)）才算点在字上；返回的 offset 同时给词和句用。
 */
export function wordAtPoint(doc: Document, block: HTMLElement, x: number, y: number): WordPoint {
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
  // 不要向右找英文词——那会把「第」后面的「3」点亮，还会让欧路以为选到了单词。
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

/** 用户自己拖出来的一段选区（可能跨段、可能是中文），菜单里统一叫"选区" */
export interface SelectionSnapshot {
  /** 归一化空白后的文本，直接给菜单 / AI 用 */
  text: string
  range: Range
  /** 选区正好是一个英文单词时给它，否则 null（中文或短语没法查词典） */
  word: string | null
  /** 选区起点所在的块级元素，用来取上下文 */
  block: HTMLElement | null
}

/** 只有整个选区就是一个英文单词时才允许查词典 */
const SINGLE_WORD = /^[A-Za-z][A-Za-z'\u2019-]*$/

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
  const word = SINGLE_WORD.test(text) && text.length <= 40 ? text : null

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
export const SELECTION_INK_CLASS = 'ayreader-ink'

/** 悬停取词的覆盖层：CSS 高亮不能过渡，淡入淡出只能自己画 */
export const HOVER_INK_CLASS = 'ayreader-hover-ink'

/**
 * 把 Range 的每一行合并成一个矩形。
 *
 * `getClientRects()` 会把一行文字拆成很多小段（斜体、<em>、标点都会断），
 * 直接逐段画会变成一串碎片。这里按 top 分组取并集，一行只留一个盒子。
 *
 * 但"同一 top"不等于"同一行"：双页/双栏排版里左右两栏同一高度的行 top 相同，
 * 只按 top 合并会把两条栏并成一条横跨中缝的宽条（用户截图 4 的"背景重复/条纹"）。
 * 所以合并再加一个水平距离条件——只接上同一栏里被行内元素切开的相邻碎片。
 */
function mergeLineRects(rects: DOMRect[]): DOMRect[] {
  const sorted = rects
    .filter((rect) => rect.width > 0.5 && rect.height > 0.5)
    .sort((a, b) => a.top - b.top || a.left - b.left)

  const lines: DOMRect[] = []
  for (const rect of sorted) {
    const last = lines[lines.length - 1]
    // 同一行的判定放宽到半行高：超链接/斜体造成的 1px 上下抖动也算同一行
    const sameRow = last && Math.abs(rect.top - last.top) < Math.max(2, last.height * 0.5)
    // 行内碎片之间的空隙很小；跨栏的空隙是整条中缝/页边，宽度远大于一个字高
    const nearEnough = last && rect.left - last.right <= Math.max(6, last.height * 0.8)
    if (last && sameRow && nearEnough) {
      const left = Math.min(last.left, rect.left)
      const top = Math.min(last.top, rect.top)
      const right = Math.max(last.right, rect.right)
      const bottom = Math.max(last.bottom, rect.bottom)
      lines[lines.length - 1] = new DOMRect(left, top, right - left, bottom - top)
    } else {
      lines.push(new DOMRect(rect.left, rect.top, rect.width, rect.height))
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
  /**
   * 从哪个范围长出来。按住 Shift 时把"当前这个词"的 Range 传进来，
   * 高亮就会从词的两端向外扩到整句——而不是整句直接糊上来。
   */
  origin?: Range | null
}

/** 每行先亮起的延迟：一行一行推开，像笔扫过去 */
const HOVER_LINE_DELAY = 12
const HOVER_IN_MS = 150
const HOVER_OUT_MS = 130

/** 取一个 Range 每行的矩形（合并碎片），坐标转成文档坐标 */
function lineBoxes(range: Range): Array<{ left: number; top: number; width: number; height: number }> {
  let rects: DOMRect[] = []
  try {
    rects = Array.from(range.getClientRects()) as DOMRect[]
  } catch {
    return []
  }
  const doc = range.startContainer.ownerDocument
  const scrollX = doc?.documentElement?.scrollLeft ?? 0
  const scrollY = doc?.documentElement?.scrollTop ?? 0
  return mergeLineRects(rects).map((rect) => ({
    left: rect.left + scrollX,
    top: rect.top + scrollY,
    width: rect.width,
    height: rect.height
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

/** 正在淡出的旧层：留着让动画播完，播完自己删 */
function retireLayers(doc: Document): void {
  doc.querySelectorAll<HTMLElement>(`.${HOVER_INK_CLASS}[data-live]`).forEach((layer) => {
    layer.removeAttribute('data-live')
    const animation = layer.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: HOVER_OUT_MS,
      easing: 'cubic-bezier(0.4, 0, 1, 1)',
      fill: 'forwards'
    })
    animation.finished
      .then(() => layer.remove())
      .catch(() => layer.remove())
  })
}

/**
 * 在书页里画一层悬停高亮，并让它淡入。
 *
 * 为什么不用 `::highlight()` 直接切换：Custom Highlight 的伪元素不支持 transition，
 * 换词时只能是硬切，鼠标在词与词之间移动会一闪一闪。这里改成书页内的一个
 * 零尺寸覆盖层（和选中墨迹同一套做法），不参与列布局，不影响分页与 CFI。
 */
export function paintHoverInk(doc: Document, range: Range, options: PaintHoverOptions = {}): void {
  const boxes = lineBoxes(range)
  if (!boxes.length) return
  retireLayers(doc)

  const origin = options.origin ? originBox(options.origin) : null
  const layer = doc.createElement('div')
  layer.className = `${HOVER_INK_CLASS} ${HOVER_INK_CLASS}--${options.tone ?? 'word'}`
  layer.setAttribute('data-live', '')
  layer.setAttribute('aria-hidden', 'true')
  // 覆盖层里没有文字，把这次高亮的文本记下来：调试和冒烟测试都要能读出"到底选中了什么"
  layer.setAttribute(
    'data-text',
    range
      .toString()
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 240)
  )

  const originX = origin ? (origin.left + origin.right) / 2 : null
  const originY = origin ? (origin.top + origin.bottom) / 2 : null

  boxes.forEach((box, index) => {
    const line = doc.createElement('span')
    line.className = `${HOVER_INK_CLASS}__line`
    line.style.left = `${box.left}px`
    line.style.top = `${box.top}px`
    line.style.width = `${box.width}px`
    line.style.height = `${box.height}px`
    layer.append(line)

    // 没有原点：整行淡入，逐行错开一点点
    if (!origin || originX === null || originY === null) {
      line.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: HOVER_IN_MS,
        delay: index * HOVER_LINE_DELAY,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'both'
      })
      return
    }

    // 有原点：从词的位置向两侧扩出去
    const lineLeft = box.left
    const lineRight = box.left + box.width
    const onOriginLine = Math.abs(box.top + box.height / 2 - originY) < box.height * 0.6

    let startLeft = 0
    let startRight = 0
    if (onOriginLine) {
      // 词这一行：左右各自留出"还没扩到"的宽度，起始状态正好就是那个词
      startLeft = Math.max(0, Math.min(box.width, origin.left - lineLeft))
      startRight = Math.max(0, Math.min(box.width - startLeft, lineRight - origin.right))
    } else {
      // 别的行：从最靠近词的那个点先挤出一条细缝，再向两端推开
      const x = Math.max(lineLeft + 6, Math.min(lineRight - 6, originX))
      startLeft = x - lineLeft
      startRight = lineRight - x
    }
    const from = `inset(0 ${startRight.toFixed(1)}px 0 ${startLeft.toFixed(1)}px)`
    line.animate([{ clipPath: from, opacity: 0.55 }, { clipPath: 'inset(0 0 0 0)', opacity: 1 }], {
      duration: HOVER_IN_MS + 70,
      delay: index * HOVER_LINE_DELAY,
      easing: 'cubic-bezier(0.33, 0, 0.2, 1)',
      fill: 'both'
    })
  })

  doc.body.append(layer)
}

/** 淡出悬停高亮（换词、移出书页、按住修饰键切换单位时调用） */
export function fadeHoverInk(doc: Document | null): void {
  if (!doc) return
  try {
    retireLayers(doc)
  } catch {
    // 文档已销毁时忽略
  }
}

/** 立刻清掉悬停层（换页、卸载时用，不留淡出尾巴） */
export function clearHoverInk(doc: Document | null): void {
  if (!doc) return
  try {
    doc.querySelectorAll(`.${HOVER_INK_CLASS}`).forEach((node) => node.remove())
  } catch {
    // 文档已销毁时忽略
  }
}
