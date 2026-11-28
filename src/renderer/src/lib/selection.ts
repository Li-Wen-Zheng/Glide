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
/** 按住修饰键悬停时高亮的整段 */
export const HOVER_BLOCK_HIGHLIGHT = 'ayreader-hover-block'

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
  setNamedHighlight(view, HOVER_BLOCK_HIGHLIGHT, null)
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

/** 词里允许出现的字符：字母、数字、撇号、连字符 */
const WORD_CHAR = /[A-Za-z0-9''-]/

/**
 * 取 offset 所在的那个英文单词。
 * 中文没有分词器，这里会返回 null，调用方退化成"整句"。
 */
export function wordAtOffset(text: string, offset: number): WordSpan | null {
  if (!text || offset < 0 || offset > text.length) return null

  let index = Math.min(offset, text.length - 1)
  if (!WORD_CHAR.test(text[index])) {
    // 光标落在空白/标点上，向右找最近的一个词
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
  while (start < end && /[''-]/.test(text[start])) start += 1
  while (end > start && /[''-]/.test(text[end - 1])) end -= 1
  if (end - start < 1) return null

  return { start, end, text: text.slice(start, end) }
}
