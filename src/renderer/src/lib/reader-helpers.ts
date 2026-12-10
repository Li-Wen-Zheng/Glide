/**
 * 阅读页公共类型定义、常量表与无状态辅助函数。
 *
 * 从 Reader.tsx 拆出以保持页面主文件聚焦编排与状态联结。
 */
import type {
  Bookmark,
  CardCreateInput,
  Highlight,
  PageTurnMode,
  ReaderFont,
  ReaderSpreadMode,
  ReaderStyle,
  ReaderTheme,
  SelectionUnit,
  TtsEngine
} from '@core/types'
import { buildReaderCss } from '@core/epub/style'
import { classifySelectionKind } from '@core/text/cardKind'
import { normalizeWhitespace } from '@core/text/sentence'
import { toArrayBuffer } from '@core/utils'
import type { OccurrencePosition } from './dict-occurrences'
import type { FoliateRenderer, FoliateViewElement, TocItem } from './foliate'
import { tocLabel } from './foliate'
import { latinFontFaceCss } from './reader-fonts'
import type { ReviewJumpTarget } from './review-jump'
import { rangeFromOffsets, setNamedHighlight, stripEntryDecorations } from './selection'

export interface ReaderProps {
  bookId: string
  /** 从书架点击开书时，稍微让出主线程给封面起飞动画，避免首帧掉帧 */
  deferOpenMs?: number
  /** 开书过场即将揭幕时触发阅读页的轻弹落位 */
  entering?: boolean
  /** 已经被合书过场接管（Reader 还在 is-leaving 槽位里等舞台盖住） */
  leaving?: boolean
  fadeOnBack?: boolean
  /** 复习卡片「回书中原位」跳转定位目标（#9） */
  initialJump?: ReviewJumpTarget
  /** 返回按钮文案（默认「书库」，从复习跳转进来时显示「返回复习」） */
  backLabel?: string
  onBack: () => void
  /** 第一页真正排好之后回调：开书过场靠它决定何时退场 */
  onReady?: () => void
}

/** 送给 AI / 翻译面板的内容 */
export interface AiTarget {
  text: string
  word?: string
  mode: 'word' | 'passage' | 'translate'
  cfi: string | null
  before: string
  after: string
}

/** 划词菜单：锚点坐标 + 这次到底选了什么 */
export interface MenuState {
  x: number
  y: number
  unit: SelectionUnit
  /** 送去查词/复制/AI 的文本 */
  text: string
  word: string | null
  /** word 模式下 AI 需要看到的整句 */
  sentence: string
  cfi: string | null
  before: string
  after: string
  /** 高亮 / 笔记要用的精确锚点（起点 / 终点 point CFI + quote + 前后文） */
  anchor: {
    cfiStart: string
    cfiEnd: string
    quote: string
    prefix: string
    suffix: string
    chapterIndex: number
    chapterLabel: string
  } | null
  annotation: Highlight | null
  /** 精确到句末的书签锚点（来自正文划词/右键；AI 面板内为 null） */
  bookmarkAnchor?: {
    cfi: string
    excerpt: string
    chapterIndex: number
    chapterLabel: string
    fraction: number
  } | null
  /** 该句末已存在的书签（有则菜单展示「取消此句书签」） */
  sentenceBookmark?: Bookmark | null
  position?: OccurrencePosition | null
  /** 预先定位好的词条区间（如来自 AI 解释里的变形词/间隔固定搭配） */
  hitStart?: number
  hitEnd?: number
  /** 菜单是否来自 AI 精读面板内右键：查词时保留 AI 面板并始终以悬浮小窗打开 */
  fromAi?: boolean
}

export interface DictTarget {
  word: string
  x: number
  y: number
  sentence?: string
  cfi?: string | null
  before?: string
  after?: string
  position?: OccurrencePosition | null
  /** 由「放置查词」悬停触发：自动固定到右侧且不自动朗读 */
  fromHover?: boolean
  /** 由侧边历史前后切换恢复：静默展示，不重复自动播报发音 */
  fromHistory?: boolean
  /** 强制以悬浮小窗口展示（如在 AI 精读打开期间查词），不抢占右侧停靠分栏也不关闭 AI 精读 */
  floatingOnly?: boolean
}

/** 大屏右侧固定分栏的最小窗口宽度 */
export const PIN_MIN_WIDTH = 1200

/** 哪一个面板停靠在右侧分栏；null = 没有面板停靠 */
export type PinnedPanel = 'dict' | 'ai' | 'notes'

/** 停靠切换后要容忍的 relocate 条数 */
export const PIN_REFLOW_RELOCATES = 2

export function locateInContext(
  context: string,
  surface: string
): { start: number; end: number } | null {
  const haystack = context.toLowerCase()
  const candidates = [surface, stripEntryDecorations(surface)]
  for (const candidate of candidates) {
    const needle = normalizeWhitespace(candidate).toLowerCase()
    if (!needle) continue
    const at = haystack.indexOf(needle)
    if (at >= 0) return { start: at, end: at + needle.length }
  }
  return null
}

export function buildReviewCardInput(
  menu: MenuState,
  bookId: string,
  fallbackChapterLabel: string
): CardCreateInput | null {
  const context = normalizeWhitespace(menu.sentence) || normalizeWhitespace(menu.text)
  if (!context) return null

  let kind: CardCreateInput['kind']
  let surface: string
  let lemma: string | null

  if (menu.unit === 'word') {
    const word = stripEntryDecorations(menu.word ?? menu.text)
    if (!word) return null
    kind = classifySelectionKind(word, 'word')
    surface = menu.word ?? menu.text
    lemma = word.toLowerCase()
  } else if (menu.unit === 'sentence') {
    kind = 'sentence'
    surface = menu.text
    lemma = null
  } else {
    const entry = stripEntryDecorations(menu.text)
    kind = classifySelectionKind(menu.text, menu.unit)
    surface = kind === 'sentence' ? menu.text : entry || menu.text
    lemma = kind === 'sentence' ? null : (entry || surface).toLowerCase()
  }

  const hit = kind === 'sentence' ? null : locateInContext(context, surface)
  const fallbackStart = typeof menu.hitStart === 'number' ? menu.hitStart : 0
  const fallbackEnd = typeof menu.hitEnd === 'number' ? menu.hitEnd : 0
  return {
    kind,
    surface,
    lemma,
    context,
    contextBefore: menu.before || null,
    contextAfter: menu.after || null,
    hitStart: hit?.start ?? fallbackStart,
    hitEnd: hit?.end ?? fallbackEnd,
    bookId,
    cfi: menu.cfi,
    chapterLabel: menu.anchor?.chapterLabel || fallbackChapterLabel
  }
}

export const OCCURRENCE_HIGHLIGHT = 'glide-occurrence'

export function ensureOccurrenceHighlightStyle(doc: Document): void {
  try {
    if (doc.getElementById('glide-occurrence-style')) return
    const style = doc.createElement('style')
    style.id = 'glide-occurrence-style'
    style.textContent =
      '::highlight(glide-occurrence){background-color:rgba(232,179,74,0.42);color:inherit;text-decoration-line:underline;text-underline-offset:3px;}'
    ;(doc.head ?? doc.documentElement)?.appendChild(style)
  } catch {
    // 文档已销毁时忽略
  }
}

export function isRangeLike(value: unknown): value is Range {
  return Boolean(
    value &&
      typeof value === 'object' &&
      'startContainer' in value &&
      'getBoundingClientRect' in value
  )
}

export function rangeForCfi(
  view: FoliateViewElement,
  cfi: string
): { doc: Document; range: Range } | null {
  try {
    const resolved = view.resolveCFI(cfi)
    if (!resolved) return null
    const contents = view.renderer?.getContents?.() ?? []
    const doc =
      contents.find((entry) => entry.index === resolved.index)?.doc ??
      view.renderer?.document ??
      contents[0]?.doc ??
      null
    if (!doc) return null
    const anchor = resolved.anchor(doc)
    return isRangeLike(anchor) ? { doc, range: anchor } : null
  } catch {
    return null
  }
}

export function clearOccurrenceHighlight(view: FoliateViewElement | null): void {
  const docs = new Set<Document>()
  if (view?.renderer?.document) docs.add(view.renderer.document)
  for (const entry of view?.renderer?.getContents?.() ?? []) {
    if (entry.doc) docs.add(entry.doc)
  }
  for (const doc of docs) {
    try {
      setNamedHighlight(doc.defaultView, OCCURRENCE_HIGHLIGHT, null)
    } catch {
      // 文档已销毁时忽略
    }
  }
}

export interface ResolvedSelection {
  unit: SelectionUnit
  text: string
  word: string | null
  sentence: string
  range: Range
  block: HTMLElement
}

export interface TtsPlaybackState {
  phase: 'synth' | 'playing' | 'paused'
  wordIndex: number
  wordCount: number
  engine: TtsEngine | null
}

export interface TtsSourceRange {
  doc: Document
  range: Range
}

export interface HoverPoint {
  doc: Document
  sectionIndex: number
  block: HTMLElement
  x: number
  y: number
  wordRange: Range | null
  wordText: string
  wordStart: number
  sentenceRange: Range | null
  sentenceText: string
  sentenceStart: number
  tone: 'word' | 'range' | 'block'
}

export interface ModifierState {
  shift: boolean
  alt: boolean
  control: boolean
}

export const THEMES: Array<{ key: ReaderTheme; label: string }> = [
  { key: 'light', label: '白纸' },
  { key: 'sepia', label: '米黄' },
  { key: 'dark', label: '夜间' }
]

export const TURN_MODES: Array<{ key: PageTurnMode; label: string; hint: string }> = [
  { key: 'curl', label: '仿真', hint: '拖拽跟手或点击触发，文字随纸面弯曲并带阴影（默认）' },
  { key: 'slide', label: '平滑', hint: '整屏纸页横向推走，新页在下面就位' },
  { key: 'instant', label: '直接', hint: '不播动画，立刻换页（最省资源）' }
]

export const SPREAD_MODES: Array<{ key: ReaderSpreadMode; label: string; hint: string }> = [
  { key: 'auto', label: '自动', hint: '窗口够宽且偏横时摊开两页（默认）' },
  { key: 'single', label: '单页', hint: '一屏只显示一页，笔记本小窗口也能读' },
  { key: 'double', label: '双页', hint: '一屏摊开两页；窗口太窄时自动退回单页' }
]

export function willCrossSection(renderer: FoliateRenderer | undefined, dir: 1 | -1): boolean {
  if (!renderer) return false
  const page = Number(renderer.page)
  const pages = Number(renderer.pages)
  if (Number.isFinite(page) && Number.isFinite(pages) && pages > 0) {
    return dir > 0 ? page >= pages - 2 : page <= 1
  }
  return dir > 0 ? Boolean(renderer.atEnd) : Boolean(renderer.atStart)
}

export function rangeContainsRange(outer: Range, inner: Range): boolean {
  try {
    return (
      outer.compareBoundaryPoints(Range.START_TO_START, inner) <= 0 &&
      outer.compareBoundaryPoints(Range.END_TO_END, inner) >= 0
    )
  } catch {
    return false
  }
}

export function findAnnotationByRange(
  entries: Array<{ item: Highlight; range: Range }>,
  target: Range
): Highlight | null {
  if (!entries.length) return null
  let best: { item: Highlight; range: Range } | null = null
  let bestLength = Number.POSITIVE_INFINITY
  for (const entry of entries) {
    if (!rangeContainsRange(entry.range, target)) continue
    const length = entry.range.toString().length
    if (length < bestLength) {
      bestLength = length
      best = entry
    }
  }
  if (best) return best.item
  for (const entry of entries) {
    if (rangeContainsRange(target, entry.range)) return entry.item
  }
  return null
}

export function readerCssFor(style: ReaderStyle): string {
  return buildReaderCss(style, { fontFaceCss: latinFontFaceCss(style.latinFont) })
}

export function blockTextRange(doc: Document, block: HTMLElement): Range | null {
  const raw = block.textContent ?? ''
  const start = raw.search(/\S/)
  if (start < 0) return null
  return rangeFromOffsets(doc, block, start, raw.trimEnd().length)
}

export function layoutKey(style: ReaderStyle): string {
  return [
    style.fontSize,
    style.lineHeight,
    style.paragraphSpacing,
    style.fontFamily,
    style.latinFont,
    style.theme,
    style.justify,
    style.flow
  ].join('|')
}

export const FONTS: Array<{ key: ReaderFont; label: string }> = [
  { key: 'serif', label: '宋体' },
  { key: 'sans', label: '黑体' },
  { key: 'kai', label: '楷体' },
  { key: 'fangsong', label: '仿宋' },
  { key: 'system', label: '系统' }
]

export const SAVE_DELAY = 700
export const STYLE_SAVE_DELAY = 250
export const PAGE_MEASURE_DELAY = 1200

export function isCoarsePointer(): boolean {
  if (typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(hover: none) and (pointer: coarse)').matches
}

export const TAP_PREV_ZONE = 0.3
export const WHEEL_TURN_PX = 36
export const WHEEL_TURN_LOCK_MS = 480
export const WHEEL_CHAIN_GAP_MS = 80
export const WHEEL_IDLE_RESET_MS = 600
export {
  createScrollBoundaryState,
  resetScrollBoundaryState,
  stepScrollBoundary,
  type ScrollBoundaryAction,
  type ScrollBoundaryMetrics,
  type ScrollBoundaryState
} from './scroll-boundary'
export const TOUCH_SELECT_DELAY = 260
export const ALT_HOVER_GLOSS_DELAY = 240
export const HOVER_LOOKUP_DELAY = 250
export const QUICK_ADD_BADGE_MS = 1200
export const HOVER_GLOSS_RENDER_TIMEOUT = 1500

const glossBlockIds = new WeakMap<Element, number>()
let glossBlockIdSeq = 0

export function glossBlockKey(block: HTMLElement, wordStart: number, word: string): string {
  let id = glossBlockIds.get(block)
  if (id === undefined) {
    glossBlockIdSeq += 1
    id = glossBlockIdSeq
    glossBlockIds.set(block, id)
  }
  return `${id}:${wordStart}:${word.toLowerCase()}`
}

export function glossWindowRect(
  doc: Document,
  range: Range,
  rectOverride?: DOMRect | null
): { left: number; top: number; width: number; height: number } | null {
  let rect: DOMRect
  if (rectOverride) {
    rect = rectOverride
  } else {
    try {
      rect = range.getBoundingClientRect()
    } catch {
      return null
    }
  }
  if (!(rect.width > 0.5 && rect.height > 0.5)) return null
  const frame = doc.defaultView?.frameElement as HTMLElement | null
  const frameRect = frame?.getBoundingClientRect()
  return {
    left: (frameRect?.left ?? 0) + rect.left,
    top: (frameRect?.top ?? 0) + rect.top,
    width: rect.width,
    height: rect.height
  }
}

interface ReaderPrefetchEntry {
  bookId: string
  promise: Promise<{
    savedStyle: ReaderStyle
    progress: Awaited<ReturnType<typeof window.api.progress.get>>
    bytes: Uint8Array
  }>
}

let prefetchedReaderOpen: ReaderPrefetchEntry | null = null

export function primeReaderOpen(bookId: string): void {
  if (prefetchedReaderOpen?.bookId === bookId) return
  const promise = Promise.all([
    window.api.settings.getReaderStyle(bookId),
    window.api.progress.get(bookId),
    window.api.books.read(bookId)
  ]).then(([savedStyle, progress, bytes]) => ({ savedStyle, progress, bytes }))
  void promise.catch(() => {})
  prefetchedReaderOpen = { bookId, promise }
}

export function consumeReaderPrefetch(bookId: string): ReaderPrefetchEntry['promise'] | null {
  if (prefetchedReaderOpen?.bookId !== bookId) return null
  const hit = prefetchedReaderOpen.promise
  prefetchedReaderOpen = null
  return hit
}

export function fileFromBookBytes(bytes: Uint8Array, bookId: string): File {
  const part =
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
      ? (bytes as Uint8Array<ArrayBuffer>)
      : toArrayBuffer(bytes)
  return new File([part], `${bookId}.epub`, { type: 'application/epub+zip' })
}

import type { ChapterMarker } from './chapter-markers'
export { chapterAtFraction, visibleSliderTicks, type ChapterMarker } from './chapter-markers'

/**
 * 把 foliate 的 sectionFractions 与目录项合成按进度升序排列的章节标记，
 * 供页脚进度条刻度线与悬停预览使用。
 */
export async function resolveChapterMarkers(
  view: FoliateViewElement
): Promise<ChapterMarker[]> {
  const fractions = view.getSectionFractions?.() ?? []
  if (!fractions.length) return []

  const labelBySection = new Map<number, string>()
  const toc = view.book?.toc ?? []
  const resolveHref = view.book?.resolveHref?.bind(view.book)

  const walk = async (items: TocItem[]): Promise<void> => {
    for (const item of items) {
      if (item.href && resolveHref) {
        try {
          const resolved = await Promise.resolve(resolveHref(item.href))
          const idx = resolved?.index
          if (typeof idx === 'number' && !labelBySection.has(idx)) {
            const label = tocLabel(item.label).trim()
            if (label) labelBySection.set(idx, label)
          }
        } catch {
          // 忽略个别失效目录链接
        }
      }
      if (item.subitems?.length) await walk(item.subitems)
    }
  }
  if (toc.length) await walk(toc)

  const markers: ChapterMarker[] = []
  let lastFrac = -1
  for (let i = 0; i < fractions.length; i += 1) {
    const raw = fractions[i]
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue
    const fraction = Math.max(0, Math.min(1, raw))
    const label = labelBySection.get(i) ?? ''
    if (labelBySection.size > 0 && !label) continue
    if (fraction - lastFrac < 0.002 && markers.length > 0) continue
    markers.push({ fraction, label })
    lastFrac = fraction
  }
  return markers
}
