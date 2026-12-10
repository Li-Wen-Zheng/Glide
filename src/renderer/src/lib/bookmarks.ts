/**
 * 书签的取摘要 / 树上挂载 / 当前页判定 / 句末锚点与行内 `/` 标记绘制。
 *
 * 书签支持两种粒度（`scope`）：
 *   - `page`：整页书签（CFI 来自 relocate，显示页右上角丝带）；
 *   - `sentence`：句末书签（CFI 为句末标点后的折叠 point CFI，除右上角丝带外，
 *     在书页正文该句末尾画一条书签同色正斜杠 `/`）。
 *
 * 行内 `/` 标记放在挂到 body 末尾的零尺寸绝对定位层里，纯 CSS 伪元素绘斜线：
 * 不插文本节点、不改文档结构、不参与多栏分页，也不会影响既有元素的 EPUB CFI。
 */
import type { Bookmark, SelectionUnit } from '@core/types'
import { findSentenceAt, normalizeWhitespace } from '@core/text/sentence'
import { BLOCK_SELECTOR, offsetOfRangeStart, rangeFromOffsets } from './selection'
import { tocLabel } from './foliate'
import type { FoliateViewElement, TocItem } from './foliate'

/** 摘要长度：面板只有 300 多像素宽，两行就够了 */
const EXCERPT_MAX = 90

/** 书页内句末书签覆盖层的类名（零尺寸、不插文本节点） */
export const BOOKMARK_MARKS_CLASS = 'glide-bookmark-marks'
export const BOOKMARK_MARK_CLASS = 'glide-bookmark-mark'

/** 截断书签摘要：超长时补省略号，便于在目录树里辨认 */
export function formatBookmarkExcerpt(text: string): string {
  const normalized = normalizeWhitespace(text)
  if (normalized.length <= EXCERPT_MAX) return normalized
  return `${normalized.slice(0, EXCERPT_MAX - 1)}…`
}

/**
 * 位置 CFI → 那一页开头所在段落的一小段正文。拿不到就返回空串（不许抛）。
 *
 * 进度 CFI 是 foliate 在 relocate 里用 `getCFI(index, 当前页 Range)` 生成的，
 * 解出来是一个 Range；起点所在块就是这一页开始读的那一段。
 */
export function excerptAtCfi(view: FoliateViewElement, cfi: string): string {
  try {
    const resolved = view.resolveCFI(cfi)
    if (!resolved || !resolved.anchor) return ''
    const contents = view.renderer?.getContents?.() ?? []
    const doc =
      contents.find((entry) => entry.index === resolved.index)?.doc ??
      view.renderer?.document ??
      contents[0]?.doc
    if (!doc) return ''
    const frag = resolved.anchor(doc) as unknown
    if (!frag || typeof frag !== 'object' || !('startContainer' in (frag as object))) return ''
    const range = frag as Range
    const start = range.startContainer
    const element =
      start.nodeType === 3 /* Node.TEXT_NODE */ ? start.parentElement : (start as Element | null)
    if (!element) return ''
    const block = (element.closest(BLOCK_SELECTOR) as HTMLElement | null) ?? element
    return formatBookmarkExcerpt(block.textContent ?? '')
  } catch {
    return ''
  }
}

export interface SentenceBookmarkAnchor {
  /** 句末位置的折叠 point CFI */
  cfi: string
  /** 该句正文摘要（给目录树显示） */
  excerpt: string
  chapterIndex: number
}

/** 计算 Range 终点在块元素里的字符偏移 */
function offsetOfRangeEnd(doc: Document, root: HTMLElement, range: Range): number {
  try {
    const before = doc.createRange()
    before.setStart(root, 0)
    before.setEnd(range.endContainer, range.endOffset)
    return before.toString().length
  } catch {
    return (root.textContent ?? '').length
  }
}

/**
 * 从一个已经确定好的句子 Range 构造句末书签锚点（折叠到句末的 point CFI + 摘要）。
 */
export function sentenceEndAnchorFromRange(
  view: FoliateViewElement,
  doc: Document,
  sectionIndex: number,
  sentenceRange: Range,
  sentenceText?: string
): SentenceBookmarkAnchor | null {
  try {
    const endPoint = doc.createRange()
    endPoint.setStart(sentenceRange.endContainer, sentenceRange.endOffset)
    endPoint.collapse(true)
    const cfi = view.getCFI(sectionIndex, endPoint)
    if (!cfi) return null
    const excerpt = formatBookmarkExcerpt(sentenceText ?? sentenceRange.toString())
    return { cfi, excerpt, chapterIndex: sectionIndex }
  } catch {
    return null
  }
}

/**
 * 从划词/右键选中的词、句、选区或段落，定位其所在句的句末书签锚点。
 *
 * - sentence：直接取该句末尾；
 * - word：取该词所在句末尾；
 * - selection：取选区末尾所落句子的句末（跨段时以终点所在块为准）；
 * - paragraph：取该段最后一句末尾。
 */
export function sentenceEndAnchorForSelection(
  view: FoliateViewElement,
  doc: Document,
  sectionIndex: number,
  block: HTMLElement,
  range: Range,
  unit: SelectionUnit
): SentenceBookmarkAnchor | null {
  try {
    if (unit === 'sentence') {
      return sentenceEndAnchorFromRange(view, doc, sectionIndex, range, range.toString())
    }

    let targetBlock = block
    let probeOffset = 0

    if (unit === 'selection') {
      const endNode = range.endContainer
      const endElement =
        endNode.nodeType === 1 ? (endNode as Element) : (endNode.parentElement as Element | null)
      targetBlock = (endElement?.closest(BLOCK_SELECTOR) as HTMLElement | null) ?? block
      const endOffset = offsetOfRangeEnd(doc, targetBlock, range)
      probeOffset = Math.max(0, endOffset - 1)
    } else if (unit === 'paragraph') {
      const trimmedLen = (targetBlock.textContent ?? '').trimEnd().length
      probeOffset = Math.max(0, trimmedLen - 1)
    } else {
      probeOffset = offsetOfRangeStart(doc, targetBlock, range)
    }

    const raw = targetBlock.textContent ?? ''
    if (!raw.trim()) return null
    const span = findSentenceAt(raw, probeOffset)
    const sentenceRange = rangeFromOffsets(doc, targetBlock, span.start, span.end)
    if (!sentenceRange) return null
    return sentenceEndAnchorFromRange(
      view,
      doc,
      sectionIndex,
      sentenceRange,
      raw.slice(span.start, span.end)
    )
  } catch {
    return null
  }
}

/** 章节标签归一化：foliate 的 label 可能是语言映射对象，空白也可能不同 */
export function normalizeChapterLabel(label: string): string {
  return normalizeWhitespace(label)
}

export interface TocBookmarkIndex {
  /** 章节标签 → 该章的书签（按全书进度从前往后） */
  byLabel: Map<string, Bookmark[]>
  /** 章标签对不上目录树的书签（没有目录的书 / 标签变了的书） */
  orphans: Bookmark[]
}

function byReadingOrder(a: Bookmark, b: Bookmark): number {
  return a.fraction - b.fraction || a.createdAt - b.createdAt
}

/**
 * 把书签分派到目录树的章节节点上。
 *
 * 匹配靠章节标签：relocate 里的 `tocItem.label` 和目录树里的 `label` 来自同一份数据，
 * 所以能对上；同名的多个目录项（少数书有）由渲染层"只挂第一个"兜住。
 */
export function indexBookmarksForToc(items: TocItem[], bookmarks: Bookmark[]): TocBookmarkIndex {
  const labels = new Set<string>()
  const walk = (list: TocItem[]): void => {
    for (const item of list) {
      labels.add(normalizeChapterLabel(tocLabel(item.label)))
      if (item.subitems?.length) walk(item.subitems)
    }
  }
  walk(items)

  const byLabel = new Map<string, Bookmark[]>()
  const orphans: Bookmark[] = []
  for (const bookmark of [...bookmarks].sort(byReadingOrder)) {
    const key = normalizeChapterLabel(bookmark.chapterLabel)
    if (!key || !labels.has(key)) {
      orphans.push(bookmark)
      continue
    }
    const list = byLabel.get(key)
    if (list) list.push(bookmark)
    else byLabel.set(key, [bookmark])
  }
  return { byLabel, orphans }
}

/**
 * 当前这一页（这一屏）上有哪些书签。
 *
 * 判定用"书签起点是否落在当前页 Range 里"（`comparePoint`），而不是比 CFI 字符串：
 * 换字号 / 换字体后 CFI 不变、页会变，这样一来标识永远跟着真实的页走。
 * 单条书签解不出来只跳过它，不能让整页的标识一起消失。
 *
 * **双页摊开算一屏一页**：整页书签与句末书签都会把右上角丝带点亮，
 * 快速翻页时先看右上角知道本页有书签，再看正文里的句末 `/` 精准定位。
 */
export function marksOnPage(
  view: FoliateViewElement,
  doc: Document,
  index: number,
  pageRange: Range,
  bookmarks: Bookmark[]
): Bookmark[] {
  const marks: Bookmark[] = []
  for (const item of bookmarks) {
    try {
      const resolved = view.resolveCFI(item.cfi)
      if (!resolved || resolved.index !== index || !resolved.anchor) continue
      const frag = resolved.anchor(doc) as unknown
      if (!frag || typeof frag !== 'object' || !('startContainer' in (frag as object))) continue
      const range = frag as Range
      // -1 在页前 / 0 在页内 / 1 在页后；两个 Range 同文档，不会抛 WRONG_DOCUMENT
      if (pageRange.comparePoint(range.startContainer, range.startOffset) === 0) marks.push(item)
    } catch {
      // 单条解不出来就当它不在这一页
    }
  }
  return marks
}

// ---------------------------------------------------------------- 句末行内 `/` 标记绘制

const SKIP_BOOKMARK_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'])

function shouldSkipSubtree(node: Node): boolean {
  if (node.nodeType !== 1) return false
  const el = node as Element
  if (SKIP_BOOKMARK_TAGS.has(el.tagName)) return true
  return el.classList?.contains(BOOKMARK_MARKS_CLASS) ?? false
}

/** 在某个子树里从后往前找最后一个非空白字符的 1 字符 Range */
function lastNonSpaceCharInNode(doc: Document, node: Node): Range | null {
  if (shouldSkipSubtree(node)) return null
  if (node.nodeType === 3) {
    const text = (node as Text).data
    for (let i = text.length - 1; i >= 0; i -= 1) {
      if (!/\s/.test(text[i])) {
        const range = doc.createRange()
        range.setStart(node, i)
        range.setEnd(node, i + 1)
        return range
      }
    }
    return null
  }
  for (let child = node.lastChild; child; child = child.previousSibling) {
    const found = lastNonSpaceCharInNode(doc, child)
    if (found) return found
  }
  return null
}

/**
 * 找到折叠定位点 (container, offset) 紧前面那一个可见字符的 1 字符 Range。
 *
 * 为什么不直接量折叠 Range 自己的矩形：
 * 当句子刚好在行末/栏末结束时，折叠 Range 的 getBoundingClientRect 可能返回全 0，
 * 或跳到下一行/下一栏的行首；量句末标点字符本身则永远钉在该句真正结束的那一行右侧。
 */
function precedingCharRange(doc: Document, container: Node, offset: number): Range | null {
  if (container.nodeType === 3) {
    const text = (container as Text).data
    for (let i = Math.min(offset, text.length) - 1; i >= 0; i -= 1) {
      if (!/\s/.test(text[i])) {
        const range = doc.createRange()
        range.setStart(container, i)
        range.setEnd(container, i + 1)
        return range
      }
    }
  } else if (container.nodeType === 1 && offset > 0) {
    for (let i = Math.min(offset, container.childNodes.length) - 1; i >= 0; i -= 1) {
      const found = lastNonSpaceCharInNode(doc, container.childNodes[i])
      if (found) return found
    }
  }

  let current: Node | null = container
  while (current && current !== doc.body) {
    for (let prev = current.previousSibling; prev; prev = prev.previousSibling) {
      const found = lastNonSpaceCharInNode(doc, prev)
      if (found) return found
    }
    current = current.parentNode
  }
  return null
}

/** 量取句末书签折叠定位点对应的视觉锚点矩形（右边缘 + 行顶 + 行高） */
function resolveBookmarkCaretRect(doc: Document, range: Range): DOMRect | null {
  const charRange = precedingCharRange(doc, range.startContainer, range.startOffset)
  if (charRange) {
    try {
      const rects = Array.from(charRange.getClientRects()).filter(
        (rect) => rect.width > 0.25 && rect.height > 0.5
      )
      if (rects.length) return rects[rects.length - 1]
    } catch {
      // 退回折叠 Range
    }
  }
  try {
    const rects = Array.from(range.getClientRects()).filter((rect) => rect.height > 0.5)
    if (rects.length) return rects[rects.length - 1]
    const fallback = range.getBoundingClientRect()
    return fallback.height > 0.5 ? fallback : null
  } catch {
    return null
  }
}

/** 清除单个书页文档里的句末 `/` 书签覆盖层 */
export function clearSentenceBookmarks(doc: Document | null): void {
  if (!doc) return
  try {
    doc.querySelectorAll(`.${BOOKMARK_MARKS_CLASS}`).forEach((node) => node.remove())
  } catch {
    // 文档已销毁时忽略
  }
}

/**
 * 把落在本章的句末书签画到当前书页文档上（每条一个同色 `/`）。
 *
 * 坐标用 `charRect - layer.getBoundingClientRect()` 计算，
 * 对多栏分页、连续滚动、以及自带 `body { position: relative }` 的 EPUB 全部精确对齐。
 */
export function paintSentenceBookmarks(
  doc: Document,
  view: FoliateViewElement,
  sectionIndex: number,
  bookmarks: Bookmark[],
  pulseBookmarkId?: string | null
): number {
  clearSentenceBookmarks(doc)
  if (!doc.body) return 0

  const candidates = bookmarks.filter((item) => item.scope === 'sentence')
  if (!candidates.length) return 0

  const resolvedMarks: Array<{ item: Bookmark; rect: DOMRect }> = []
  for (const item of candidates) {
    try {
      const resolved = view.resolveCFI(item.cfi)
      if (!resolved || resolved.index !== sectionIndex || !resolved.anchor) continue
      const frag = resolved.anchor(doc) as unknown
      if (!frag || typeof frag !== 'object' || !('startContainer' in (frag as object))) continue
      const rect = resolveBookmarkCaretRect(doc, frag as Range)
      if (!rect) continue
      resolvedMarks.push({ item, rect })
    } catch {
      // 单条解不出来只跳过它
    }
  }

  if (!resolvedMarks.length) return 0

  const layer = doc.createElement('div')
  layer.className = BOOKMARK_MARKS_CLASS
  layer.setAttribute('aria-hidden', 'true')
  doc.body.append(layer)

  const origin = layer.getBoundingClientRect()
  for (const { item, rect } of resolvedMarks) {
    const mark = doc.createElement('span')
    const pulseClass = pulseBookmarkId && item.id === pulseBookmarkId ? ` ${BOOKMARK_MARK_CLASS}--pulse` : ''
    mark.className = `${BOOKMARK_MARK_CLASS} ${BOOKMARK_MARK_CLASS}--${item.color}${pulseClass}`
    mark.setAttribute('data-bookmark-id', item.id)
    mark.style.left = `${rect.right - origin.left}px`
    mark.style.top = `${rect.top - origin.top}px`
    mark.style.height = `${rect.height}px`
    layer.append(mark)
  }

  return resolvedMarks.length
}

/**
 * 把句末书签画到当前已挂载的全部章节文档上（同时覆盖分页模式与连续滚动多章窗口）。
 */
export function paintSentenceBookmarksForView(
  view: FoliateViewElement,
  bookmarks: Bookmark[],
  fallbackIndex: number,
  pulseBookmarkId?: string | null
): number {
  const contents = view.renderer?.getContents?.() ?? []
  if (contents.length) {
    let total = 0
    for (const entry of contents) {
      if (!entry.doc) continue
      const idx = typeof entry.index === 'number' ? entry.index : fallbackIndex
      total += paintSentenceBookmarks(entry.doc, view, idx, bookmarks, pulseBookmarkId)
    }
    return total
  }
  const doc = view.renderer?.document
  if (!doc) return 0
  return paintSentenceBookmarks(doc, view, fallbackIndex, bookmarks, pulseBookmarkId)
}
