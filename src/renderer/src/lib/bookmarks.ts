/**
 * 书签的取摘要 / 树上挂载 / 当前页判定。
 *
 * 书签只存一个位置 CFI（relocate 里那个，和阅读进度同一套），不存 DOM 引用。
 * 这里做三件很轻的事：
 *   1. 建书签那一刻，把 CFI 解成 Range，从所在段落抓一小段正文当摘要——
 *      树上没写备注时显示它，比只显示章节名更容易认出"读到这里"；
 *   2. 把书签按章节标签挂到目录树的节点下（标签来自 foliate 的 tocItem，
 *      和目录树里的 label 是同一份数据，所以能对上）；对不上的归到"其他位置"；
 *   3. 判断哪些书签落在"当前这一页"上，给书页右上角的丝带标识用——
 *      用当前页 Range 做包含判断，不比对 CFI 字符串，重排后依然准。
 */
import type { Bookmark } from '@core/types'
import { normalizeWhitespace } from '@core/text/sentence'
import { BLOCK_SELECTOR } from './selection'
import { tocLabel } from './foliate'
import type { FoliateViewElement, TocItem } from './foliate'

/** 摘要长度：面板只有 300 多像素宽，两行就够了 */
const EXCERPT_MAX = 90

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
    const text = normalizeWhitespace(block.textContent ?? '')
    return text.slice(0, EXCERPT_MAX)
  } catch {
    return ''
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
 * **双页摊开算一屏一页**：书签的位置是"这一屏的起点"，本来就分不出左右栏，
 * 所以标识只按屏出（页面右上角一条丝带），不再按左右页各画一条——
 * 那样会出现"标识跑到另一页 / 两页都出现"。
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
