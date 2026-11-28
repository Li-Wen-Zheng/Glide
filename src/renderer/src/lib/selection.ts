/**
 * 书页 iframe 里的"取词"工具：把点击坐标换算成文字偏移、把偏移换回 Range、以及高亮。
 *
 * 之所以单独成文件：这些操作都发生在**书页自己的 document** 里，
 * 和主窗口的 DOM 完全是两套（跨 realm），混在主组件里很容易写错。
 */

/** 句子的高亮名，配套 CSS 在 core/epub/style.ts 里（::highlight 必须写在文档自己的样式表里） */
export const SENTENCE_HIGHLIGHT = 'ayreader-sentence'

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

/**
 * 高亮一句。
 *
 * 用 CSS Custom Highlight API（Chromium 105+）：**不改书页 DOM**，
 * 也就不会打乱 EPUB 的 CFI 定位；不支持的旧内核退化成原生选区。
 */
export function highlightSentence(
  doc: Document,
  block: HTMLElement,
  span: { start: number; end: number }
): void {
  const range = rangeFromOffsets(doc, block, span.start, span.end)
  if (!range) return

  const view = doc.defaultView as
    | (Window & { CSS?: { highlights?: Map<string, unknown> }; Highlight?: new (range: Range) => unknown })
    | null

  if (view?.CSS?.highlights && typeof view.Highlight === 'function') {
    view.CSS.highlights.set(SENTENCE_HIGHLIGHT, new view.Highlight(range))
    return
  }

  const selection = view?.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

/** 清掉高亮（关闭面板、换页时调用） */
export function clearHighlight(view: Window | null): void {
  const capable = view as (Window & { CSS?: { highlights?: Map<string, unknown> } }) | null
  capable?.CSS?.highlights?.delete(SENTENCE_HIGHLIGHT)
  view?.getSelection()?.removeAllRanges()
}
