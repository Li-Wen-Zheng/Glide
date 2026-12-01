import { useCallback, useEffect, useRef, useState } from 'react'
import { DEFAULT_INTERACTION, DEFAULT_READER_STYLE } from '@core/types'
import type {
  Bookmark,
  BookmarkPatch,
  Highlight,
  HighlightColor,
  HighlightPatch,
  HighlightStyle,
  InteractionSettings,
  PageTurnMode,
  ReaderFont,
  ReaderSpreadMode,
  ReaderStyle,
  ReaderTheme,
  SelectionUnit,
  TtsEngine
} from '@core/types'
import { buildReaderCss } from '@core/epub/style'
import { LATIN_FONT_OPTIONS, latinFontFaceCss } from '../lib/reader-fonts'
import { getAppearanceSnapshot, setAppearanceTheme, useAppearance } from '../lib/appearance'
import { createFoliateView, guardRendererAgainstEarlyRender, textOf, toArrayBuffer, tocLabel } from '../lib/foliate'
import type { FoliateRenderer, FoliateViewElement, RelocateDetail, TocItem } from '../lib/foliate'
import { excerptAtCfi, marksOnPage } from '../lib/bookmarks'
import { DEFAULT_SHORTCUTS, formatBinding, matchShortcut } from '@core/shortcuts'
import type { ShortcutAction, ShortcutMap } from '@core/shortcuts'
import {
  applyStoredHighlights,
  captureAnchorText,
  cfiPointsFromRange,
  clearStoredHighlights
} from '../lib/highlights'
import {
  BLOCK_SELECTOR,
  clearAllHighlights,
  clearHoverInk,
  clearSelection,
  clearSelectionInk,
  collapseHoverInk,
  fadeHoverInk,
  hasCjk,
  paintHoverInk,
  paintSelectionInk,
  rangeFromOffsets,
  snapshotSelection,
  wordAtPoint
} from '../lib/selection'
import type { SelectionSnapshot } from '../lib/selection'
import {
  applySpreadConfig,
  measureSpread,
  pagePairFor,
  spreadColumnsFor,
  spreadConfigFor
} from '../lib/page-spread'
import type { SpreadConfig, SpreadGeometry } from '../lib/page-spread'
import {
  cachedPageMap,
  measureBookPages,
  pageCacheKey,
  rememberPageMap
} from '../lib/book-pages'
import type { PageMap } from '../lib/book-pages'
import { findSentenceAt, normalizeWhitespace } from '@core/text/sentence'
import { PageTurnPlayer, captureStage, holdPageButtonsHidden, prefersReducedMotion } from '../lib/page-turn'
import type { TurnSnapshot } from '../lib/page-turn'
import AiPanel from '../components/AiPanel'
import SearchPanel from '../components/SearchPanel'
import NotesPanel from '../components/NotesPanel'
import TocTree from '../components/TocTree'
import type { AiWordHit } from '../components/AiPanel'
import SelectionMenu from '../components/SelectionMenu'
import SettingsDialog from '../components/SettingsDialog'
import type { SettingsTab } from '../components/SettingsDialog'
import Toast from '../components/Toast'
import type { ToastKind, ToastState } from '../components/Toast'
import { TtsBar } from '../components/TtsBar'
import {
  alignTtsWords,
  clearTtsHighlight,
  collectTtsTokens,
  indexAtTime,
  setTtsHighlight
} from '../lib/tts-highlight'
import type { TtsWordSpan } from '../lib/tts-highlight'
import { Icon } from '../components/Icon'
import { BrandMark } from '../components/Brand'
import '../styles/reader.css'
import '../styles/ai.css'
import '../styles/menu.css'
import '../styles/toast.css'

interface ReaderProps {
  bookId: string
  /** 从书架点击开书时，稍微让出主线程给封面起飞动画，避免首帧掉帧 */
  deferOpenMs?: number
  /** 开书过场即将揭幕时触发阅读页的轻弹落位 */
  entering?: boolean
  /** 已经被合书过场接管（Reader 还在 is-leaving 槽位里等舞台盖住） */
  leaving?: boolean
  /**
   * 返回时要不要自己做 95ms 微缩淡出（`reader--leaving`）。
   * paper 为 true：它的 readerCoverMs=95 就是按这个淡出调的；
   * 新样式为 false：阅读页保持可见，等合书舞台一点点盖住后由 onCovered 卸载。
   */
  fadeOnBack?: boolean
  onBack: () => void
  /** 第一页真正排好之后回调：开书过场靠它决定何时退场 */
  onReady?: () => void
}

/** 送给 AI 面板的内容 */
interface AiTarget {
  text: string
  word?: string
  mode: 'word' | 'passage'
  cfi: string | null
  before: string
  after: string
}

/** 划词菜单：锚点坐标 + 这次到底选了什么 */
interface MenuState {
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
  /**
   * 这次点 / 选中的位置落在已有的笔记或高亮上时带出那一条：
   * 菜单里多一个「笔记 ▸ / 高亮 ▸」子菜单，可以直接改样式、颜色或删除。
   */
  annotation: Highlight | null
}

/** 一次划词解析的结果，同时带着用于高亮的 Range */
interface ResolvedSelection {
  unit: SelectionUnit
  text: string
  word: string | null
  sentence: string
  range: Range
  block: HTMLElement
}

/** 朗读播放状态（TtsBar 只认这三态；空闲时整个 bar 不挂载） */
interface TtsPlaybackState {
  phase: 'synth' | 'playing' | 'paused'
  /** 当前词下标；-1 = 还没到第一个词 / 没有逐词时间轴 */
  wordIndex: number
  /** 词边界条数；0 = 整句档（Azure 或对齐失败） */
  wordCount: number
  engine: TtsEngine | null
}

/** 这次朗读对应的书页 Range：用于把词边界对齐回活文档并画 Custom Highlight */
interface TtsSourceRange {
  doc: Document
  range: Range
}

/** 光标下最后停过的那个词：按住/松开修饰键时从这里重新展开 */
interface HoverPoint {
  doc: Document
  block: HTMLElement
  x: number
  y: number
  /** 当前词的范围与文字 */
  wordRange: Range | null
  wordText: string
  /** 这个词在块文本里的起始偏移：同一段里出现两次同一个词（the…the）时靠它区分 */
  wordStart: number
  /** 当前词所在整句的范围与文字 */
  sentenceRange: Range | null
  sentenceText: string
  /** 整句在块文本里的起始偏移，同样用来区分"文字相同、位置不同"的两处 */
  sentenceStart: number
  /** 现在画的是词 / 整句 / 整段（Ctrl+Shift） */
  tone: 'word' | 'range' | 'block'
}

/** 修饰键的按住状态：鼠标事件里没有"只按键不动鼠标"的时刻，只能自己记 */
interface ModifierState {
  shift: boolean
  alt: boolean
  control: boolean
}

const THEMES: Array<{ key: ReaderTheme; label: string }> = [
  { key: 'light', label: '白纸' },
  { key: 'sepia', label: '米黄' },
  { key: 'dark', label: '夜间' }
]

/** 翻页动画：两档，默认"直接"（最省，什么都翻得动） */
const TURN_MODES: Array<{ key: PageTurnMode; label: string; hint: string }> = [
  { key: 'instant', label: '直接', hint: '不播动画，立刻换页（默认）' },
  { key: 'slide', label: '平滑', hint: '整屏纸页横向推走，新页在下面就位' }
]

/**
 * 双页显示三档。auto 跟窗口尺寸走（默认），single/double 是用户强制指定——
 * 窄窗口下 double 会自己退回单页，不然两栏会挤成一根细条（见 lib/page-spread.ts）。
 */
const SPREAD_MODES: Array<{ key: ReaderSpreadMode; label: string; hint: string }> = [
  { key: 'auto', label: '自动', hint: '窗口够宽且偏横时摊开两页（默认）' },
  { key: 'single', label: '单页', hint: '一屏只显示一页，笔记本小窗口也能读' },
  { key: 'double', label: '双页', hint: '一屏摊开两页；窗口太窄时自动退回单页' }
]

/**
 * 翻这一下会不会跨章。
 *
 * 不能用 renderer.atEnd / atStart：foliate 的这两个 getter 是「整本书的第一屏 / 最后一屏」，
 * 章节边界恒为 false。平滑在章节边界会拿半页纸去盖整章切换，另一半露空白/新章。
 * 分页器首尾各留一个虚拟页，本章正文页索引是 1..pages-2（见 lib/foliate.ts 的 FoliateRenderer.pages）；
 * 从最后一屏再往后、第一屏再往前，才会切到相邻章节。
 */
function willCrossSection(renderer: FoliateRenderer | undefined, dir: 1 | -1): boolean {
  if (!renderer) return false
  const page = Number(renderer.page)
  const pages = Number(renderer.pages)
  if (Number.isFinite(page) && Number.isFinite(pages) && pages > 0) {
    return dir > 0 ? page >= pages - 2 : page <= 1
  }
  // 分页器还没量出来时退回 foliate 自己的判断：至少书首/书末是准的
  return dir > 0 ? Boolean(renderer.atEnd) : Boolean(renderer.atStart)
}

/** outer 是否完整包住 inner（跨 iframe realm 的 Range 不能 instanceof，只能调方法） */
function rangeContainsRange(outer: Range, inner: Range): boolean {
  try {
    return (
      outer.compareBoundaryPoints(Range.START_TO_START, inner) <= 0 &&
      outer.compareBoundaryPoints(Range.END_TO_END, inner) >= 0
    )
  } catch {
    return false
  }
}

/**
 * 从本章已画出的高亮里找出和这次点 / 选中的 Range 对应的那一条。
 *
 * 先看"整条笔记是否包住这次选区"（点在笔记中间 / 点中笔记里的一个词），
 * 再反向看"这次选区是否包住整条笔记"（从外面拖选把笔记整个圈进去）。
 */
function findAnnotationByRange(
  entries: Array<{ item: Highlight; range: Range }>,
  target: Range
): Highlight | null {
  if (!entries.length) return null
  // 优先取"最短的那条被包含项"：句子上有一条笔记、句子里的词上又有一条词笔记时，
  // 右键这个词应该编辑词笔记，而不是外层整句笔记。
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

/** 书页 CSS + Literata 的 @font-face；测量页数时必须用同一份，否则列数会对不上 */
function readerCssFor(style: ReaderStyle): string {
  return buildReaderCss(style, { fontFaceCss: latinFontFaceCss(style.latinFont) })
}

/**
 * 整块的纯文本 Range：首尾空白不圈进来。
 *
 * 不用 `range.selectNodeContents(block)`：那个 Range 起于元素边界，会把块外的
 * 空白/换行一起算进高亮和 CFI。两个"整段"入口（悬停绘制、点击解析）都用这一份，
 * 保证画出来的底色和存下去的高亮锚点是同一段文字。
 */
function blockTextRange(doc: Document, block: HTMLElement): Range | null {
  const raw = block.textContent ?? ''
  const start = raw.search(/\S/)
  if (start < 0) return null
  return rangeFromOffsets(doc, block, start, raw.trimEnd().length)
}

/**
 * 排版的"指纹"：只有这些字段会改变书页里的文字排布。
 *
 * `ReaderStyle` 里还住着两件跟书页排版无关的偏好——左右翻页键、AI 弹窗字号。
 * 它们和字号存在一起是为了"按书保存"（见 docs/11 D21），但改了它们不该让
 * foliate 重新分页：那会在读到一半时把当前页抖一下，还要重测全书页码。
 */
function layoutKey(style: ReaderStyle): string {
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

/** 中文字体只用系统自带的，不打包；英文字体另有 latinFont（Literata 随包） */
const FONTS: Array<{ key: ReaderFont; label: string }> = [
  { key: 'serif', label: '宋体' },
  { key: 'sans', label: '黑体' },
  { key: 'kai', label: '楷体' },
  { key: 'fangsong', label: '仿宋' },
  { key: 'system', label: '系统' }
]

/** 进度保存的节流窗口：翻页很频繁，不能每页都写盘 */
const SAVE_DELAY = 700

/** 排版设置的写库节流：连点字号按钮时不要每次都写两次库 */
const STYLE_SAVE_DELAY = 250

/** 打开书后等一会儿再量页数，别跟首屏渲染抢主线程 */
const PAGE_MEASURE_DELAY = 1200

/**
 * 是不是"没有鼠标"的设备（iPhone / iPad 触屏、安卓触屏）。
 *
 * 用 CSS 媒体查询而不是 UA：UA 在 iPadOS 上会伪装成 Mac，
 * 而 (hover: none) 是浏览器对输入能力的真实回答。
 * 影响三件事：不挂悬停高亮、改听 selectionchange、点击分成"翻页区"和"正文区"。
 */
function isCoarsePointer(): boolean {
  if (typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(hover: none) and (pointer: coarse)').matches
}

/**
 * 触屏上点这一条左侧就是"上一页"，其余区域是"下一页"——
 * 和 Kindle 一致：拇指落在屏幕偏右的位置也能翻页，不用去够边缘。
 */
const TAP_PREV_ZONE = 0.3

/**
 * 触控板两指滑动的翻页阈值：横向、纵向各自累计到这么多像素才算一次。
 *
 * 横向沿用纵向的 36px，两种姿势手感一致；触控板会连发很多小事件，
 * 累计到阈值再翻，避免"轻轻蹭一下"就跳页。
 */
const WHEEL_TURN_PX = 36
/** 翻完锁 480ms：惯性还会继续发一串 wheel，一滑不能翻好几页 */
const WHEEL_TURN_LOCK_MS = 480
/** 两段滑动之间静了这么久就清零：慢慢蹭几次不该在几秒后突然翻页 */
const WHEEL_IDLE_RESET_MS = 600

/** 触屏选区稳定多久之后才弹菜单：系统拖手柄时会连续触发 selectionchange */
const TOUCH_SELECT_DELAY = 260

export default function Reader({
  bookId,
  deferOpenMs = 0,
  entering = false,
  leaving = false,
  fadeOnBack = true,
  onBack,
  onReady
}: ReaderProps): React.JSX.Element {
  /** 全局外观：主题的唯一真源在 appearance store（书库/设置/阅读器共用） */
  const appearance = useAppearance()
  const hostRef = useRef<HTMLDivElement | null>(null)
  const deferOpenRef = useRef(deferOpenMs)
  deferOpenRef.current = deferOpenMs
  const viewRef = useRef<FoliateViewElement | null>(null)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingRef = useRef<{ cfi: string | null; fraction: number } | null>(null)

  const [title, setTitle] = useState('')
  const [chapter, setChapter] = useState('')
  const [toc, setToc] = useState<TocItem[]>([])
  const [style, setStyle] = useState<ReaderStyle>(DEFAULT_READER_STYLE)
  const [fraction, setFraction] = useState(0)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showToc, setShowToc] = useState(false)
  const [showSearch, setShowSearch] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [showAiSettings, setShowAiSettings] = useState(false)
  // ---- 高亮 / 笔记 ----
  const [showNotes, setShowNotes] = useState(false)
  const [highlights, setHighlights] = useState<Highlight[]>([])
  /**
   * 当前章节已经画到书页上的高亮 Range（applyStoredHighlights 的返回值）。
   * 划词菜单要用 Range 包含关系判断这次点 / 选中的位置落在哪条笔记或高亮上。
   */
  const annotationRangesRef = useRef<Array<{ item: Highlight; range: Range }>>([])
  /** 本书的书签：嵌在目录树的章节节点下面 */
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([])
  /** 刚加的那条书签：目录树里滚到它并闪一下，让人看见"加上了" */
  const [lastAddedBookmarkId, setLastAddedBookmarkId] = useState<string | null>(null)
  /**
   * 最近一次 relocate 的定位（CFI / 章节 / 全书进度）。
   * 放 ref 而不是 state：iframe 的 relocate 监听器和键盘监听都读不到最新 state，
   * 加书签时要从这里取"当前位置"。
   */
  const locationRef = useRef<{
    cfi: string | null
    chapterIndex: number
    chapterLabel: string
    fraction: number
  }>({ cfi: null, chapterIndex: 0, chapterLabel: '', fraction: 0 })
  /** 给稳定的键盘监听用的"书签切换"入口：有书签=取消，没有=加 */
  const toggleBookmarkRef = useRef<() => void>(() => {})
  /** 快捷键表：键位在设置里改，默认值见 core/shortcuts.ts */
  const [shortcuts, setShortcuts] = useState<ShortcutMap>(DEFAULT_SHORTCUTS)
  const shortcutsRef = useRef(shortcuts)
  useEffect(() => {
    shortcutsRef.current = shortcuts
  }, [shortcuts])
  useEffect(() => {
    window.api.settings
      .getShortcuts()
      .then(setShortcuts)
      .catch(() => setShortcuts(DEFAULT_SHORTCUTS))
  }, [])
  /** 设置弹窗关掉后重读：键位可能刚被改过 */
  const refreshShortcuts = useCallback(() => {
    window.api.settings
      .getShortcuts()
      .then(setShortcuts)
      .catch(() => {})
  }, [])

  /** 按钮 title 里的键位提示：跟随设置走，键位改了提示也改 */
  const withKey = (text: string, action: ShortcutAction): string => {
    const binding = shortcuts[action]
    return binding ? `${text}（${formatBinding(binding)}）` : text
  }
  /** 当前这一页上的书签：给页右上角的丝带标识 + 书签键的切换逻辑用 */
  const [pageMarks, setPageMarks] = useState<Bookmark[]>([])
  /** 当前页 Range（relocate 给的）与书签列表放 ref：稳定回调要读最新值 */
  const pageRangeRef = useRef<{ index: number; doc: Document; range: Range } | null>(null)
  const bookmarksRef = useRef<Bookmark[]>([])
  const refreshPageMarksRef = useRef<() => void>(() => {})
  /** 新建笔记后要直接进入编辑态的那一条 */
  const [notesFocusId, setNotesFocusId] = useState<string | null>(null)
  /** 当前章节在 spine 里的下标（高亮只画当前章） */
  const [locationIndex, setLocationIndex] = useState(0)
  /** +1 时重画一次高亮（换章 / 文档重载 / 新建后） */
  const [highlightTick, setHighlightTick] = useState(0)
  /** 打开设置弹窗时停在哪个分类：默认「界面」；加词缺授权码时直接落到「词典配置」 */
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('appearance')
  const [aiTarget, setAiTarget] = useState<AiTarget | null>(null)
  /** 墨迹选中层所在的书页 document；关闭菜单/换页时要清掉 */
  const inkDocRef = useRef<Document | null>(null)
  /** 修饰键按住状态（Shift/Alt/Ctrl 三份：设置里可以换用哪个键） */
  const modifierDownRef = useRef<ModifierState>({ shift: false, alt: false, control: false })
  /** 上一次已经应用到书页的样式，用来区分"首次挂载"和"用户真的改了设置" */
  const appliedStyleRef = useRef<ReaderStyle | null>(null)
  /** 排版写库的节流计时器，以及"还没写下去的那一份"（卸载时要补写） */
  const styleSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingStyleRef = useRef<{ style: ReaderStyle; bookId: string } | null>(null)
  /** 当前章节标题：划词/高亮建锚点时用（relocate 里更新，避免闭包读到旧 chapter state） */
  const chapterLabelRef = useRef('')
  /** 让"书页文档就绪 / 换章完成"之后重画一次高亮（open effect 里的监听器只能通过 ref 触发） */
  const highlightTickRef = useRef<() => void>(() => {})

  /** 给稳定的键盘 / 滚轮监听读最新值，避免把它们重新挂一遍（重挂会重开书） */
  const styleRef = useRef(style)
  const overlayRef = useRef(false)
  const turningRef = useRef(false)
  const turnTimerRef = useRef<number | null>(null)
  /** 真实截图翻页的覆盖层与播放器；web/iOS 下 layer 存在但 player 不会拿到截图 */
  const turnLayerRef = useRef<HTMLDivElement | null>(null)
  const turnPlayerRef = useRef<PageTurnPlayer | null>(null)
  const snapshotRef = useRef<TurnSnapshot | null>(null)
  const snapshotTimerRef = useRef<number | null>(null)
  const snapshotRequestRef = useRef(0)
  const snapshotSchedulerRef = useRef<() => void>(() => {})
  /** 返回只走一次：短淡出由 App 按合书样式的 fadeOnBack 决定，这里只防重复点击 */
  const leavingRef = useRef(false)
  const onReadyRef = useRef(onReady)
  onReadyRef.current = onReady

  useEffect(() => {
    styleRef.current = style
  }, [style])

  /**
   * 全局主题是唯一真源：设置里切主题后，阅读页只是"镜像"一份到排版里
   * （书页 data-theme 与页内 CSS 都按 style.theme 走），不反向写回外观 store。
   * 相等时返回原对象，避免 effect → setStyle → effect 的死循环。
   */
  useEffect(() => {
    setStyle((s) => (s.theme === appearance.theme ? s : { ...s, theme: appearance.theme }))
  }, [appearance.theme])

  useEffect(() => {
    if (ready) {
      onReadyRef.current?.()
      snapshotSchedulerRef.current()
    }
  }, [ready])

  useEffect(
    () => () => {
      if (turnTimerRef.current) window.clearTimeout(turnTimerRef.current)
      turnPlayerRef.current?.dispose()
      turnPlayerRef.current = null
      if (snapshotTimerRef.current) window.clearTimeout(snapshotTimerRef.current)
      snapshotTimerRef.current = null
      snapshotRequestRef.current += 1
      snapshotRef.current?.bitmap.close()
      snapshotRef.current = null
    },
    []
  )

  // ---- 全书页码：foliate 只知道自己这一章有几页，全书要另外量（见 lib/book-pages.ts） ----
  const pageMapRef = useRef<PageMap | null>(null)
  const pageLocRef = useRef<{ index: number; page: number }>({ index: 0, page: 1 })
  const [pageState, setPageState] = useState<{
    /** 左页页码（单页模式下就是当前页） */
    left: number
    /** 右页页码；单页模式下与 left 相同 */
    right: number
    total: number | null
    measuring: boolean
  }>({ left: 1, right: 2, total: null, measuring: false })

  // ---- 双页摊开：版心几何 + 分页器配置 ----
  const [spread, setSpread] = useState<SpreadGeometry | null>(null)
  const spreadRef = useRef<SpreadGeometry | null>(null)
  const spreadConfigRef = useRef<SpreadConfig>(spreadConfigFor(2))
  /** 上一次实际用到的栏数：切单页/双页、窗口跨阈值时用它判断全书页数要不要重测 */
  const spreadColumnsRef = useRef<1 | 2 | null>(null)
  /** 栏数变化时 +1：显式触发"重测全书页数"（和窗口尺寸变化是两条独立的路） */
  const [spreadTick, setSpreadTick] = useState(0)

  // ---- 轻提示：复制 / 欧路词典失败 ----
  const [toast, setToast] = useState<ToastState | null>(null)
  const toastIdRef = useRef(0)
  const showToast = useCallback((text: string, kind: ToastKind = 'ok') => {
    // 每次换 id：同一条提示连点两次也能重新计时
    toastIdRef.current += 1
    setToast({ id: toastIdRef.current, kind, text })
  }, [])
  const closeToast = useCallback(() => setToast(null), [])

  // ---- 朗读播放状态：音频元素、逐词高亮、暂停/继续/停止 ----
  const [ttsPlayback, setTtsPlayback] = useState<TtsPlaybackState | null>(null)
  /** 朗读音频：只保留一个 <audio>，新的一次朗读先停掉旧的 */
  const ttsAudioRef = useRef<HTMLAudioElement | null>(null)
  /**
   * 播放状态、请求序号、词表、rAF 句柄都放 ref：
   * rAF 循环、audio 事件、iframe 里的键盘监听读不到最新的 React state。
   */
  const ttsPhaseRef = useRef<'idle' | TtsPlaybackState['phase']>('idle')
  const ttsRequestIdRef = useRef(0)
  const ttsIndexRef = useRef(-1)
  const ttsSpansRef = useRef<TtsWordSpan[] | null>(null)
  const ttsRafRef = useRef<number | null>(null)
  const ttsDocRef = useRef<Document | null>(null)
  /** 这次朗读对应的书页 Range，在划词菜单打开时记下 */
  const ttsSourceRef = useRef<TtsSourceRange | null>(null)
  /** 停止函数也放 ref：useCallback([]) 的键盘/翻页监听需要稳定入口 */
  const stopTtsRef = useRef<() => void>(() => {})
  /** 上一次 relocate 的章节下标：翻页不停朗读，只有换章才停 */
  const lastSectionRef = useRef<number | null>(null)

  useEffect(
    () => () => {
      // 卸载（回书库）一定停：合书动画期间 Reader 还挂着，声音不能飘到书库
      stopTtsRef.current()
    },
    []
  )


  /**
   * 返回书库：把主题交给 App 去开合书层。
   * 阅读页要不要淡出由 App 按当前合书样式的 fadeOnBack 决定（paper 淡、新样式保持
   * 可见到被盖住），所以这里不再自己 setState；leavingRef 只负责防重复点击。
   */
  const requestBack = useCallback(() => {
    if (leavingRef.current) return
    leavingRef.current = true
    // 回书库：先停朗读并清掉书页上的逐词高亮，合书动画期间不能还有声音
    stopTtsRef.current()
    onBack()
  }, [onBack])

  /** Esc 的键盘监听只建一次（窗口 + 每个书页文档），回书库要经 ref 拿最新的 onBack */
  const requestBackRef = useRef(requestBack)
  requestBackRef.current = requestBack

  /**
   * 本章起点之前的页数 + 本章当前页 = 全书第几页。
   * 摊开时一屏两页，页码成对出现（左页 / 右页），所以按屏换算。
   */
  const recomputePage = useCallback(() => {
    const map = pageMapRef.current
    const { index, page } = pageLocRef.current
    const columns = spreadRef.current?.columns ?? spreadConfigRef.current.columns
    const pair = pagePairFor(map, index, page, columns)
    setPageState((prev) => ({
      left: pair.left,
      right: pair.right,
      total: pair.total ?? (map ? prev.total : null),
      measuring: prev.measuring
    }))
  }, [])

  /** 键盘、滚轮、页脚按钮共用同一套翻页入口；通过 ref 保持监听稳定 */
  const turnPageRef = useRef<(dir: 1 | -1) => void>(() => {})
  const jumpToRef = useRef<(fractionValue: number) => void>(() => {})
  const closeOverlaysRef = useRef<() => void>(() => {})

  /**
   * 滚轮累计量。横、竖各记一份：触控板"两指左右滑"只发 deltaX，
   * 早先只累加 deltaY，横向滑永远到不了阈值——书页纹丝不动，看着就像翻页坏了。
   */
  const wheelRef = useRef({ x: 0, y: 0, lockedUntil: 0, lastAt: 0 })

  /**
   * 触控板两指滑动 / 滚轮 → 翻页。书页 iframe 和舞台外壳共用这一套判定。
   *
   * 返回 true 表示这次滚轮已经被翻页消费（调用方不必再管）。
   * 横向为主的方向要按"自然滚动"理解：两指左滑（deltaX > 0）= 下一页。
   */
  const handleWheel = useCallback((event: WheelEvent): boolean => {
    // 捏合缩放（Ctrl/⌘+滚轮）与浮层滚动的优先级高于翻页
    if (event.ctrlKey || overlayRef.current) return false
    if (styleRef.current.flow !== 'paginated') return false
    const state = wheelRef.current
    const now = Date.now()
    if (now < state.lockedUntil) {
      // 上一次翻页的惯性还在：吞掉，别一滑好几页
      event.preventDefault()
      return true
    }
    // 停顿一会儿再来的一小截滑动，不接上一段
    if (now - state.lastAt > WHEEL_IDLE_RESET_MS) {
      state.x = 0
      state.y = 0
    }
    state.lastAt = now
    state.x += event.deltaX
    state.y += event.deltaY
    // 取累计更大的轴：斜着滑的时候不会在两轴之间来回抖
    const amount = Math.abs(state.x) > Math.abs(state.y) ? state.x : state.y
    if (Math.abs(amount) < WHEEL_TURN_PX) return false
    event.preventDefault()
    state.x = 0
    state.y = 0
    state.lockedUntil = now + WHEEL_TURN_LOCK_MS
    turnPageRef.current(amount > 0 ? 1 : -1)
    return true
  }, [])

  /** 书页在 iframe 里，键盘事件不会冒泡到窗口，需要同时挂到窗口和每个书页文档上 */
  const onKeydown = useCallback((event: Event) => {
    if ((event as KeyboardEvent).defaultPrevented) return
    // 设置弹窗打开时，键盘只归弹窗；否则空格会在背后翻页
    if (document.querySelector('.modal-backdrop')) return
    const target = event.target as HTMLElement | null
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'BUTTON' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return
    }
    // 键位全部来自设置（core/shortcuts.ts）：这里只认动作，不写死具体键
    const action = matchShortcut(shortcutsRef.current, event as KeyboardEvent)
    if (!action) return

    if (action === 'escape') {
      // 有朗读时 Esc 先停朗读（再按一次才收浮层）
      if (ttsPhaseRef.current !== 'idle') {
        event.preventDefault()
        stopTtsRef.current()
        return
      }
      // Esc 逐层往回退：先收浮层，浮层都收完了再回书库。
      // 浮层开着就直接走人，等于把"关面板"这一步吞掉了，用户会以为 Esc 失灵。
      event.preventDefault()
      if (overlayRef.current) {
        closeOverlaysRef.current()
        return
      }
      requestBackRef.current()
      return
    }

    event.preventDefault()
    switch (action) {
      case 'prev':
      case 'prevJump':
      case 'prevSpace':
        turnPageRef.current(-1)
        break
      case 'next':
      case 'nextJump':
      case 'nextSpace':
        turnPageRef.current(1)
        break
      case 'first':
        jumpToRef.current(0)
        break
      case 'last':
        jumpToRef.current(1)
        break
      case 'search':
        setShowSearch((v) => !v)
        setShowToc(false)
        setShowSettings(false)
        break
      case 'bookmark':
        // 有书签 = 取消，没有 = 加（书签键是切换键）
        toggleBookmarkRef.current()
        break
    }
  }, [])

  // ---- 划词交互：悬停高亮、修饰键、菜单 ----
  const [interaction, setInteraction] = useState<InteractionSettings>(DEFAULT_INTERACTION)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const interactionRef = useRef(interaction)
  /** 菜单打开时所在的书页文档：关闭菜单要把原生选区一起清掉 */
  const menuDocRef = useRef<Document | null>(null)
  /**
   * 菜单是否打开。iframe 里的事件处理器只在每章加载时建一次，
   * 直接闭包读 menu 会拿到旧值，所以用 ref 同步一份给事件用。
   */
  const menuOpenRef = useRef(false)
  useEffect(() => {
    menuOpenRef.current = Boolean(menu)
  }, [menu])

  /** 有浮层时滚轮只给浮层用，别在背后悄悄翻页 */
  useEffect(() => {
    overlayRef.current =
      showToc ||
      showSearch ||
      showSettings ||
      showAiSettings ||
      showNotes ||
      Boolean(aiTarget) ||
      Boolean(menu)
  }, [showToc, showSearch, showSettings, showAiSettings, showNotes, aiTarget, menu])

  useEffect(() => {
    window.api.settings
      .getInteraction()
      .then(setInteraction)
      .catch(() => setInteraction(DEFAULT_INTERACTION))
  }, [])

  /** 设置关掉后重读一次：修饰键可能刚被改过 */
  const refreshInteraction = useCallback(() => {
    window.api.settings
      .getInteraction()
      .then(setInteraction)
      .catch(() => setInteraction(DEFAULT_INTERACTION))
  }, [])

  useEffect(() => {
    interactionRef.current = interaction
  }, [interaction])

  /**
   * 光标下最后停过的那个词：按住/松开修饰键时从这里重新展开。
   *
   * 放在组件作用域而不是每"iframe"文档的监听器里——关菜单、翻页、截屏前
   * 都要能把悬停层撤掉，那些地方拿不到"iframe"里的闭包。
   */
  const hoverRef = useRef<HoverPoint | null>(null)
  /**
   * 这一处现在是否真的画着一层 live 高亮（值为对应那层的 HoverPoint）。
   *
   * 悬停开关关掉、或者 paintHoverInk 没画出来（文档还没排好）时是 null；
   * 按住修饰键重画时据此强制补画——否则同一处会被 sameHoverSpot 短路，
   * 出现"关着开关悬停中文，按住 Shift 没反应"这类问题。
   */
  const hoverPaintedRef = useRef<HoverPoint | null>(null)

  /** 悬停层的淡出：换词、移出、按住修饰键切换单位都走这里 */
  const clearHover = useCallback(() => {
    const hover = hoverRef.current
    hoverRef.current = null
    hoverPaintedRef.current = null
    if (hover) fadeHoverInk(hover.doc)
  }, [])

  /** 立刻清掉悬停层（换页、截屏、卸载时用，不留淡出尾巴） */
  const dropHover = useCallback(() => {
    const hover = hoverRef.current
    hoverRef.current = null
    hoverPaintedRef.current = null
    if (hover) clearHoverInk(hover.doc)
  }, [])

  /**
   * 同一个词、同一种语气就不用重画：否则鼠标在词内移动会不停重新淡入。
   *
   * 但**词要比位置**：同一段里 the…the 这种重复词，只比文字会让高亮停在旧的那一处。
   * 整句不比词的位置——按住 Shift 在句子里换词时，整句底衬应当保持稳定，
   * 不能每换一个词就重新从词向两端长一次。整段同理：同一块里移动不重画。
   */
  const sameHoverSpot = (a: HoverPoint | null, b: HoverPoint | null): boolean => {
    if (!a || !b) return false
    if (a.block !== b.block || a.tone !== b.tone) return false
    if (b.tone === 'word') return a.wordStart === b.wordStart && b.wordText.length > 0
    if (b.tone === 'block') return true
    return a.sentenceStart === b.sentenceStart && b.sentenceText.length > 0
  }

  /**
   * 光标位置 → 高亮。
   *
   * - 按住 Ctrl+Shift（且设置里开着「选整段」）→ 整段底色，悬停在段末标点/留白上也亮；
   * - 按住整句修饰键 → 整句底色（中文 / 标点也照旧退化成整句）；
   * - 不按键 → 只亮指针下那个词；停在标点上时亮它左边那个词；
   *   停在留白 / 行间空隙上则清掉高亮，**不**退化成整句或整段（用户截图 2/3/4）。
   *
   * `sentence` / `paragraph` 由调用方给，而不是从事件里读：键盘按下/松开修饰键时
   * 也要重画，那种时刻没有鼠标事件。
   */
  const updateHover = useCallback(
    (
      doc: Document,
      target: EventTarget | null,
      x: number,
      y: number,
      sentence: boolean,
      paragraph: boolean,
      force = false
    ): void => {
      const block = (target as Element | null)?.closest(BLOCK_SELECTOR) as HTMLElement | null
      const raw = block?.textContent ?? ''
      if (!block || !raw.trim()) {
        clearHover()
        return
      }

      // 上一帧画的是什么：决定这一帧是"从词长出去"还是"从范围缩回词"
      const previous = hoverRef.current
      const point = wordAtPoint(doc, block, x, y)
      const word = point.word
      const wordRange = word ? rangeFromOffsets(doc, block, word.start, word.end) : null
      const span = findSentenceAt(raw, point.offset)
      const sentenceRange = rangeFromOffsets(doc, block, span.start, span.end)
      const sentenceText = normalizeWhitespace(raw.slice(span.start, span.end))
      // 扩选的原点：词优先；命中标点/段内留白/中文单字取不到词时退化成当前字符的 Range
      const originRange =
        wordRange ??
        rangeFromOffsets(doc, block, point.offset, Math.min(point.offset + 1, raw.length))

      // 整段手势：只要落在这一段上就亮整段（包括段末标点、段内留白）
      if (paragraph) {
        const blockRange = blockTextRange(doc, block)
        const next: HoverPoint = {
          doc,
          block,
          x,
          y,
          wordRange,
          wordText: word?.text ?? '',
          wordStart: word?.start ?? -1,
          sentenceRange,
          sentenceText,
          sentenceStart: span.start,
          tone: 'block'
        }
        if (!force && sameHoverSpot(previous, next)) {
          hoverRef.current = next
          return
        }
        hoverRef.current = next
        if (!blockRange) {
          hoverPaintedRef.current = null
          fadeHoverInk(doc)
          return
        }
        // 整段也要从词/字符长出去。旧代码不传 origin，整块直接糊上来，和整句手感不一致。
        const fromWord = previous?.tone === 'word'
        const layer = paintHoverInk(doc, blockRange, {
          tone: 'range',
          origin: originRange,
          fadeOldMs: fromWord ? 200 : 130,
          insertBehindWord: fromWord
        })
        hoverPaintedRef.current = layer ? next : null
        return
      }

      if (!point.onText) {
        clearHover()
        return
      }

      // 整句修饰键：不管命中词/标点/中文，都按整句画；
      // 不按键时中文能切出词就亮词（ICU 分词），切不出才退化成整句。
      const sentenceHighlight = sentence || (point.kind === 'cjk' && !word)
      const tone: 'word' | 'range' = sentenceHighlight && sentenceRange ? 'range' : 'word'

      const next: HoverPoint = {
        doc,
        block,
        x,
        y,
        wordRange,
        wordText: word?.text ?? '',
        wordStart: word?.start ?? -1,
        sentenceRange,
        sentenceText,
        sentenceStart: span.start,
        tone
      }

      if (tone === 'word' && !wordRange) {
        // 命中标点但左右都取不到词（例如只有一个破折号）：别退化成整句，直接不亮
        clearHover()
        return
      }

      if (!force && sameHoverSpot(previous, next)) {
        hoverRef.current = next
        return
      }
      hoverRef.current = next

      // 悬停底色关掉：只跳过绘制，位置照样记着——按住修饰键时能立刻从这一处扩开
      if (!sentence && !paragraph && !interactionRef.current.hoverInk) {
        hoverPaintedRef.current = null
        fadeHoverInk(doc)
        return
      }

      if (tone === 'range' && sentenceRange) {
        // 从当前词/字符的位置向两端长出去；上一帧是词时让强色词层多留 200ms
        const fromWord = previous?.tone === 'word'
        const layer = paintHoverInk(doc, sentenceRange, {
          tone: 'range',
          origin: originRange,
          fadeOldMs: fromWord ? 200 : 130,
          insertBehindWord: fromWord
        })
        hoverPaintedRef.current = layer ? next : null
      } else if (wordRange) {
        // 回缩：先把旧的范围层向词收拢，再画词层。顺序不能反——先画词层会把旧范围层
        // retire 掉，collapseHoverInk 就找不到 live 层可以收拢了。
        if (previous?.tone === 'range' || previous?.tone === 'block') {
          collapseHoverInk(doc, {
            to: wordRange,
            anchor: previous.wordRange ?? hoverRef.current?.wordRange ?? { x, y }
          })
        }
        const layer = paintHoverInk(doc, wordRange, { tone: 'word' })
        hoverPaintedRef.current = layer ? next : null
      } else {
        hoverRef.current = null
        hoverPaintedRef.current = null
        fadeHoverInk(doc)
      }
    },
    [clearHover]
  )

  /** 按住/松开修饰键：用最后一次的指针位置重画，不等鼠标动。force 用于设置开关切换后补画 */
  const refreshHoverTone = useCallback(
    (force = false) => {
      const hover = hoverRef.current
      if (!hover) return
      if (menuOpenRef.current || inkDocRef.current) return
      const modifier = interactionRef.current.sentenceModifier
      const held =
        modifier === 'Shift'
          ? modifierDownRef.current.shift
          : modifier === 'Alt'
            ? modifierDownRef.current.alt
            : modifierDownRef.current.control
      // Ctrl+Shift 选整段优先于整句修饰键（用户把整句键设成 Ctrl 时两者会重叠）
      const paragraph =
        interactionRef.current.paragraphSelection &&
        modifierDownRef.current.control &&
        modifierDownRef.current.shift
      // 当前这一处没有 live 层（开关关着 / 上次没画出来）时强制补画，别被"同一处不重画"挡住
      updateHover(hover.doc, hover.block, hover.x, hover.y, held, paragraph, force || !hoverPaintedRef.current)
    },
    [updateHover]
  )

  /**
   * 悬停开关切换（设置里关掉/打开「悬停单词显示底色」）：立刻重画一次。
   * force 跳过"同一处不重画"——开关打开时指针位置没变，不 force 就补不回来。
   */
  const hoverInkSettingRef = useRef(interaction.hoverInk)
  useEffect(() => {
    if (hoverInkSettingRef.current === interaction.hoverInk) return
    hoverInkSettingRef.current = interaction.hoverInk
    refreshHoverTone(true)
  }, [interaction.hoverInk, refreshHoverTone])

  /** 焦点可能不在书页 iframe 里（比如刚点过顶栏）：主窗口也听一遍修饰键 */
  useEffect(() => {
    const onModifier = (event: KeyboardEvent, down: boolean): void => {
      if (event.key !== 'Shift' && event.key !== 'Alt' && event.key !== 'Control') return
      if (event.key === 'Shift') modifierDownRef.current.shift = down
      else if (event.key === 'Alt') modifierDownRef.current.alt = down
      else modifierDownRef.current.control = down
      refreshHoverTone()
    }
    const onDown = (event: KeyboardEvent): void => onModifier(event, true)
    const onUp = (event: KeyboardEvent): void => onModifier(event, false)
    const onBlur = (): void => {
      modifierDownRef.current = { shift: false, alt: false, control: false }
      refreshHoverTone()
    }
    window.addEventListener('keydown', onDown)
    window.addEventListener('keyup', onUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onDown)
      window.removeEventListener('keyup', onUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [refreshHoverTone])

  const closeMenu = useCallback(() => {
    setMenu(null)
    dropHover()
    const doc = menuDocRef.current
    menuDocRef.current = null
    const inkDoc = inkDocRef.current
    inkDocRef.current = null
    clearSelectionInk(doc)
    clearSelectionInk(inkDoc)
    if (!doc) return
    clearAllHighlights(doc.defaultView)
    clearSelection(doc)
  }, [dropHover])

  /** 书页文档换章 / 重载后延迟一拍再画高亮：文档刚就绪时文本节点可能还没排完 */
  const scheduleHighlightTick = useCallback(() => {
    window.setTimeout(() => setHighlightTick((tick) => tick + 1), 120)
  }, [])
  highlightTickRef.current = scheduleHighlightTick

  // 本书的高亮 / 笔记：换书时重新读
  useEffect(() => {
    let cancelled = false
    setHighlights([])
    window.api.highlights
      .list(bookId)
      .then((items) => {
        if (!cancelled) setHighlights(items)
      })
      .catch(() => {
        if (!cancelled) setHighlights([])
      })
    return () => {
      cancelled = true
    }
  }, [bookId])

  // 本书的书签：换书时重新读，上一本书的定位也要清掉（别把书签加错书）
  useEffect(() => {
    let cancelled = false
    setBookmarks([])
    locationRef.current = { cfi: null, chapterIndex: 0, chapterLabel: '', fraction: 0 }
    pageRangeRef.current = null
    window.api.bookmarks
      .list(bookId)
      .then((items) => {
        if (!cancelled) setBookmarks(items)
      })
      .catch(() => {
        if (!cancelled) setBookmarks([])
      })
    return () => {
      cancelled = true
    }
  }, [bookId])

  /**
   * 重算"当前这一页上有哪些书签"。
   *
   * 用当前页 Range 做包含判断（`marksOnPage`），换字号/换字体后页变了也能跟上；
   * 固定版式书（FXL）和"刚打开还没拿到页 Range"时没有 pageRange，退化成
   * "位置 CFI 完全一致"——否则这类书永远没有丝带、按钮也永远显示「书签」。
   * 结果没变就返回原数组，避免每次 relocate 都让 React 重渲染一遍。
   */
  const refreshPageMarks = useCallback(() => {
    const view = viewRef.current
    const snapshot = pageRangeRef.current
    const next =
      view && snapshot
        ? marksOnPage(view, snapshot.doc, snapshot.index, snapshot.range, bookmarksRef.current)
        : (() => {
            const loc = locationRef.current
            return loc.cfi
              ? bookmarksRef.current.filter((item) => item.cfi === loc.cfi)
              : []
          })()
    setPageMarks((prev) => {
      if (prev.length === next.length && prev.every((mark, i) => mark.id === next[i].id)) {
        return prev
      }
      return next
    })
  }, [])
  refreshPageMarksRef.current = refreshPageMarks

  /** 当前页（这一屏）上的书签：书签键的切换、面板按钮文案都读它 */
  const currentPageMarks = useCallback((): Bookmark[] => {
    const view = viewRef.current
    const snapshot = pageRangeRef.current
    if (view && snapshot) {
      return marksOnPage(view, snapshot.doc, snapshot.index, snapshot.range, bookmarksRef.current)
    }
    // 还没拿到页 Range（刚打开书）：退化成"位置 CFI 完全一致"
    const loc = locationRef.current
    return loc.cfi ? bookmarksRef.current.filter((item) => item.cfi === loc.cfi) : []
  }, [])

  // 书签增删改之后立刻重算一次：在"当前页加的/删的"要马上反映到丝带标识上
  useEffect(() => {
    bookmarksRef.current = bookmarks
    refreshPageMarksRef.current()
  }, [bookmarks])

  /**
   * 把高亮画到当前章节。
   * 高亮只影响"画"，不改 DOM；CFI 漂了的会用 quote 在章内模糊找回并把新 CFI 回写。
   */
  useEffect(() => {
    if (!ready) return
    const view = viewRef.current
    if (!view) return
    const doc = view.renderer?.document ?? view.renderer?.getContents?.()[0]?.doc
    if (!doc) return
    const result = applyStoredHighlights(doc, view, locationIndex, highlights)
    // 记下这一章实际画到纸上的 Range：划词菜单要用它反查"点中的是哪条笔记 / 高亮"
    annotationRangesRef.current = result.applied
    if (!result.repaired.length) return
    setHighlights((list) =>
      list.map((item) => {
        const repair = result.repaired.find((entry) => entry.id === item.id)
        return repair ? { ...item, ...repair.patch } : item
      })
    )
    for (const repair of result.repaired) {
      void window.api.highlights.update(repair.id, repair.patch).catch(() => {})
    }
  }, [ready, highlights, locationIndex, highlightTick])

  // ---- 打开书、恢复进度 ----
  useEffect(() => {
    let cancelled = false
    const host = hostRef.current
    if (!host) return

    const flush = (): void => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      const pending = pendingRef.current
      pendingRef.current = null
      if (pending) void window.api.progress.save(bookId, pending.cfi, pending.fraction)
    }

    const scheduleSave = (cfi: string | null, frac: number): void => {
      pendingRef.current = { cfi, fraction: frac }
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null
        const pending = pendingRef.current
        pendingRef.current = null
        if (pending) void window.api.progress.save(bookId, pending.cfi, pending.fraction)
      }, SAVE_DELAY)
    }

    const run = async (): Promise<void> => {
      try {
        const startedAt = performance.now()
        const [bytes, savedStyle, progress] = await Promise.all([
          window.api.books.read(bookId),
          // 每本书各自一套排版；这本书没有记录时回落到全局（最近一次使用）
          window.api.settings.getReaderStyle(bookId),
          window.api.progress.get(bookId)
        ])
        if (cancelled) return
        // 全局主题是唯一真源：这本书存的主题只当排版快照，打开时一律跟全局走
        const initialStyle: ReaderStyle = { ...savedStyle, theme: getAppearanceSnapshot().theme }
        setStyle(initialStyle)

        // 把重型解压和 DOM 排版错峰到封面起飞动画之后，确保开书前几帧 60fps 不卡顿
        const waitOpen = Math.max(0, deferOpenRef.current - (performance.now() - startedAt))
        if (waitOpen > 0) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, waitOpen))
          if (cancelled) return
        }

        const file = new File([toArrayBuffer(bytes)], `${bookId}.epub`, {
          type: 'application/epub+zip'
        })
        const view = createFoliateView()
        viewRef.current = view
        host.append(view)

        await view.open(file)
        if (cancelled) {
          view.close()
          view.remove()
          return
        }

        // 必须在任何重排发生之前装上：换章时 ResizeObserver 会抢在文档就绪前触发
        if (view.renderer) guardRendererAgainstEarlyRender(view)

        view.renderer?.setStyles?.(readerCssFor(initialStyle))

        view.addEventListener('relocate', (event: Event) => {
          const detail = (event as CustomEvent<RelocateDetail>).detail ?? {}
          const frac = typeof detail.fraction === 'number' ? detail.fraction : 0
          setFraction(frac)
          // 重排/换主题时 foliate 不一定再给出 tocItem，不能把已有章节名清空
          const chapterLabel = detail.tocItem?.label ? tocLabel(detail.tocItem.label) : ''
          if (chapterLabel) {
            setChapter(chapterLabel)
            chapterLabelRef.current = chapterLabel
          }
          const sectionIndex = detail.section?.current ?? detail.index ?? 0
          setLocationIndex(sectionIndex)
          // 加书签要用"当前位置"：CFI 跟进度存的是同一个。
          // chapterLabel 只在同章重排（relocate 没带 tocItem）时沿用旧值；
          // 真正换到一章却没有 tocItem（封面/前言）时存空串，书签归「其他位置」，
          // 不能把上一章的目录名挂到这一章的书签上。
          const sameSection = lastSectionRef.current === sectionIndex
          locationRef.current = {
            cfi: typeof detail.cfi === 'string' && detail.cfi ? detail.cfi : null,
            chapterIndex: sectionIndex,
            chapterLabel: chapterLabel || (sameSection ? chapterLabelRef.current : ''),
            fraction: frac
          }
          // 页右上角的书签丝带：记下当前页 Range，再按"书签是否落在这一页"重算
          if (detail.range) {
            const pageDoc =
              detail.range.startContainer.ownerDocument ?? view.renderer?.document ?? null
            pageRangeRef.current = pageDoc
              ? { index: sectionIndex, doc: pageDoc, range: detail.range }
              : null
          } else {
            pageRangeRef.current = null
          }
          refreshPageMarksRef.current()
          // 换章必须停朗读并清高亮（旧 doc 已销毁，Range 失效）；同一章翻页继续放
          if (lastSectionRef.current !== null && lastSectionRef.current !== sectionIndex) {
            stopTtsRef.current()
          }
          lastSectionRef.current = sectionIndex
          scheduleSave(detail.cfi ?? null, frac)
          // 页码：本章序号 + 本章当前页；全书页数来自后台测量
          pageLocRef.current = {
            index: sectionIndex,
            page: Number(view.renderer.page) || 1
          }
          recomputePage()
          // 新页停稳后预取一张截图，供下一次翻页做真实纸页
          snapshotSchedulerRef.current()
          // 换页/换章后旧的文档已销毁，菜单与高亮都要清掉
          setMenu(null)
          dropHover()
          clearSelectionInk(inkDocRef.current)
          inkDocRef.current = null
          menuDocRef.current = null
          // 新章节文档就绪后再把这一章的高亮画上去
          highlightTickRef.current()
        })

        // ---- 划词：解析 → 高亮 → 菜单 / 直接问 AI ----

        /** 修饰键是否按住：按住时选中的是"整句"（键可在设置里改，默认 Shift） */
        const isSentenceMode = (event: MouseEvent): boolean => {
          const modifier = interactionRef.current.sentenceModifier
          if (modifier === 'Shift') return event.shiftKey
          if (modifier === 'Alt') return event.altKey
          return event.ctrlKey
        }

        /**
         * 按住 Ctrl+Shift 选整段（设置里可关，默认开）。
         * 整段优先于整句：用户的整句键可能是 Ctrl，Ctrl+Shift 会同时命中两者。
         */
        const isParagraphMode = (event: MouseEvent): boolean =>
          interactionRef.current.paragraphSelection && event.ctrlKey && event.shiftKey

        /** 光标位置 → 词 / 整句 / 整段；菜单 / AI / 右键都从这一个入口取内容 */
        const resolveAt = (doc: Document, event: MouseEvent): ResolvedSelection | null => {
          const block = (event.target as Element | null)?.closest(BLOCK_SELECTOR) as HTMLElement | null
          if (!block) return null
          const raw = block.textContent ?? ''
          if (!raw.trim()) return null

          // Ctrl+Shift：整段。不要求准点在某字上——段末标点、段内留白都算这一段
          if (isParagraphMode(event)) {
            const text = normalizeWhitespace(raw)
            if (!text) return null
            // 纯文本 Range（不含块边界空白）：同一份也用于存高亮锚点，画的和存的是同一段
            const range = blockTextRange(doc, block)
            if (!range) return null
            return { unit: 'paragraph', text, word: null, sentence: text, range, block }
          }

          // 先做字格命中判定：点在段右侧留白/行间空隙时直接返回 null，不当成"选了下一句"
          const point = wordAtPoint(doc, block, event.clientX, event.clientY)
          if (!point.onText) return null
          const offset = point.offset

          if (!isSentenceMode(event)) {
            const word = point.word
            // 标点上取到的 word 是"左边那个词"（悬停时亮它）；点击标点仍然应该给整句菜单，
            // 只有真点在词/词间空隙上才按单词处理。
            if (word && point.kind !== 'punct') {
              const range = rangeFromOffsets(doc, block, word.start, word.end)
              if (range) {
                const sentenceSpan = findSentenceAt(raw, offset)
                return {
                  unit: 'word',
                  text: word.text,
                  word: word.text,
                  sentence: normalizeWhitespace(raw.slice(sentenceSpan.start, sentenceSpan.end)),
                  range,
                  block
                }
              }
            }
          }

          const span = findSentenceAt(raw, offset)
          const range = rangeFromOffsets(doc, block, span.start, span.end)
          const text = normalizeWhitespace(raw.slice(span.start, span.end))
          if (!range || !text) return null
          return { unit: 'sentence', text, word: null, sentence: text, range, block }
        }

        /** 拖出来的原生选区也归一成同一种结构，菜单 / AI 不用区分来源 */
        const resolveFromSelection = (snapshot: SelectionSnapshot): ResolvedSelection | null => {
          if (!snapshot.block || !snapshot.text) return null
          return {
            unit: 'selection',
            text: snapshot.text,
            word: snapshot.word,
            sentence: snapshot.text,
            range: snapshot.range,
            block: snapshot.block
          }
        }

        /**
         * 取 CFI 与上下文。
         * 单词/整句按整块记位置（AI 缓存的 key 用它，落在段首比句中间更稳定），
         * 拖选取选区本身，记下的就是用户真正选过的那一段。
         */
        const buildTarget = (
          doc: Document,
          index: number,
          resolved: ResolvedSelection
        ): { cfi: string | null; before: string; after: string } => {
          let cfi: string | null = null
          try {
            if (resolved.unit === 'selection') {
              cfi = viewRef.current?.getCFI(index, resolved.range) ?? null
            } else {
              const range = doc.createRange()
              range.selectNodeContents(resolved.block)
              cfi = viewRef.current?.getCFI(index, range) ?? null
            }
          } catch {
            cfi = null
          }

          const before = (resolved.block.previousElementSibling?.textContent ?? '')
            .trim()
            .replace(/\s+/g, ' ')
            .slice(-160)
          const after = (resolved.block.nextElementSibling?.textContent ?? '')
            .trim()
            .replace(/\s+/g, ' ')
            .slice(0, 160)
          return { cfi, before, after }
        }

        /** 菜单渲染在主窗口里，坐标要从 iframe 坐标系换算成窗口坐标系 */
        const toWindowPoint = (doc: Document, event: MouseEvent): { x: number; y: number } => {
          const frame = doc.defaultView?.frameElement as HTMLElement | null
          const rect = frame?.getBoundingClientRect()
          return { x: (rect?.left ?? 0) + event.clientX, y: (rect?.top ?? 0) + event.clientY }
        }

        /** 锁定选区后画墨迹；调用方随后会清掉原生选区，避免双层高亮 */
        const lockSelectionInk = (doc: Document, range: Range): void => {
          inkDocRef.current = doc
          paintSelectionInk(doc, range)
        }

        /** 修饰键 + 左键：直接把这一句发给 AI，不经过菜单 */
        const askAiDirect = (doc: Document, index: number, resolved: ResolvedSelection): void => {
          const target = buildTarget(doc, index, resolved)
          clearHover()
          lockSelectionInk(doc, resolved.range)
          clearSelection(doc)
          // 中文词不走"词模式"：那套模板是给英文词准备的（词性/搭配/例句）
          const wordMode = resolved.unit === 'word' && !!resolved.word && !hasCjk(resolved.word)
          setAiTarget({
            text: resolved.text.slice(0, 3000),
            word: wordMode ? (resolved.word ?? undefined) : undefined,
            mode: wordMode ? 'word' : 'passage',
            cfi: target.cfi,
            before: target.before,
            after: target.after
          })
          // 这里只清菜单状态，别换成 closeMenu()：它刚画好墨迹，closeMenu 会把墨迹一起清掉
          setMenu(null)
          setShowNotes(false)
        }

        const openMenuFor = (
          doc: Document,
          index: number,
          resolved: ResolvedSelection,
          point: { x: number; y: number }
        ): void => {
          // 打开菜单时清掉悬停高亮：否则整句的底色会残留在菜单旁边，看起来像选错了范围
          clearHover()
          lockSelectionInk(doc, resolved.range)
          // 墨迹层已经代表选区，原生选区再留着会叠一层更深的底色
          clearSelection(doc)
          const target = buildTarget(doc, index, resolved)
          // 高亮 / 笔记的精确锚点：起点、终点各一个 point CFI + 文字与前后文
          let anchor: MenuState['anchor'] = null
          const currentView = viewRef.current
          if (currentView) {
            try {
              const points = cfiPointsFromRange(currentView, doc, index, resolved.range)
              const captured = captureAnchorText(doc, resolved.range)
              if (points && captured.quote) {
                anchor = {
                  cfiStart: points.start,
                  cfiEnd: points.end,
                  quote: captured.quote,
                  prefix: captured.prefix,
                  suffix: captured.suffix,
                  chapterIndex: index,
                  chapterLabel: chapterLabelRef.current
                }
              }
            } catch {
              anchor = null
            }
          }
          menuDocRef.current = doc
          // 朗读逐词高亮要把服务端词边界对齐回这个 Range；克隆一份，避免后续选区操作影响
          ttsSourceRef.current = { doc, range: resolved.range.cloneRange() }
          // 这次点 / 选中的位置落在已有笔记或高亮上吗？在的话菜单里多一个子菜单
          const annotation = findAnnotationByRange(annotationRangesRef.current, resolved.range)
          setMenu({
            x: point.x,
            y: point.y,
            unit: resolved.unit,
            text: resolved.text.slice(0, 3000),
            word: resolved.word,
            sentence: resolved.sentence.slice(0, 3000),
            cfi: target.cfi,
            before: target.before,
            after: target.after,
            anchor,
            annotation
          })
          // 菜单一弹出就预取：用户从菜单移到「朗读」再点下去通常要 300~600ms，
          // 这段时间足够把音频合成好，点下去基本是瞬发；就算不点，也只是多一条缓存。
          void window.api.tts?.prepare?.(resolved.text, resolved.unit)
          setShowToc(false)
          setShowSearch(false)
          setShowSettings(false)
          setShowNotes(false)
        }

        view.addEventListener('load', (event: Event) => {
          const detail = (event as CustomEvent<{ doc?: Document; index?: number }>).detail
          const doc = detail?.doc
          if (!doc) return
          const index = detail?.index ?? 0
          doc.addEventListener('keydown', onKeydown)
          highlightTickRef.current()

          // 左键按下即进入"可能拖选"的状态；这期间不自动选词
          let pointerDown = false
          let suppressClick = false
          let downAt: { x: number; y: number } | null = null

          const hasNativeSelection = (): boolean => {
            try {
              const selection = doc.getSelection()
              return Boolean(selection && !selection.isCollapsed)
            } catch {
              return false
            }
          }

          // 悬停：用 rAF 节流，避免每个 mousemove 都重设一次高亮
          let pending: MouseEvent | null = null
          let frame = 0
          doc.addEventListener('mousemove', (e) => {
            pending = e as MouseEvent
            if (frame) return
            frame = requestAnimationFrame(() => {
              frame = 0
              const mouse = pending
              pending = null
              if (!mouse) return
              // 拖选过程中、或者已经有拖出来的选区时，不做自动选词
              if (pointerDown || hasNativeSelection()) {
                dropHover()
                return
              }
              // 菜单开着的时候不在底下继续点亮：否则菜单旁边会有一块跟着鼠标跑的高亮
              if (menuOpenRef.current || inkDocRef.current) {
                dropHover()
                return
              }
              // 鼠标事件自带修饰键状态：从别处按着 Shift 移进来也能立刻对上
              modifierDownRef.current.shift = mouse.shiftKey
              modifierDownRef.current.alt = mouse.altKey
              modifierDownRef.current.control = mouse.ctrlKey
              updateHover(
                doc,
                mouse.target,
                mouse.clientX,
                mouse.clientY,
                isSentenceMode(mouse),
                isParagraphMode(mouse)
              )
            })
          })

          doc.addEventListener('mouseleave', () => {
            clearHover()
          })

          /*
           * 只按下修饰键、鼠标不动：keydown 里立刻把当前词扩成整句。
           * 旧版要等下一次 mousemove，于是按住 Shift 没反应，非得挪到下一个词"。
           */
          const modifierKey = (event: Event, down: boolean): void => {
            const key = (event as KeyboardEvent).key
            if (key !== 'Shift' && key !== 'Alt' && key !== 'Control') return
            if (key === 'Shift') modifierDownRef.current.shift = down
            else if (key === 'Alt') modifierDownRef.current.alt = down
            else modifierDownRef.current.control = down
            refreshHoverTone()
          }
          doc.addEventListener('keydown', (event) => modifierKey(event, true))
          doc.addEventListener('keyup', (event) => modifierKey(event, false))
          // 窗口失焦后按键状态会失真（比如按着 Shift 切走再切回来）
          doc.defaultView?.addEventListener('blur', () => {
            modifierDownRef.current = { shift: false, alt: false, control: false }
            refreshHoverTone()
          })

          // 翻页模式下滚轮 / 触控板两指滑动 = 上一页 / 下一页。
          // 横向、纵向都认（两指左右滑只发 deltaX），累计与上锁都在 handleWheel 里。
          doc.addEventListener(
            'wheel',
            (event) => {
              // 正在拖选：滚轮不翻页，免得选区被换页打断
              if (pointerDown || hasNativeSelection()) return
              handleWheel(event as WheelEvent)
            },
            { passive: false }
          )

          doc.addEventListener('mousedown', (e) => {
            const mouse = e as MouseEvent
            if (mouse.button !== 0) return
            // 菜单开着时在书页空白处按下就先收起：SelectionMenu 只听主窗口的 mousedown，
            // iframe 里的点击它收不到；不在这里关，菜单会一直挂在书页上
            if (menuOpenRef.current && !(mouse.target as Element | null)?.closest(BLOCK_SELECTOR)) {
              closeMenu()
            }
            pointerDown = true
            // 每次按下都重置：上一次拖选留下的标记不能吞掉这一次的点击
            suppressClick = false
            downAt = { x: mouse.clientX, y: mouse.clientY }
            // 一开始拖就撤掉"自动选词"的颜色，让原生选区看得清
            clearHover()
          })

          // 拖选松手 → 弹菜单（问 AI / 查词典 / 复制 / 朗读）
          doc.addEventListener('mouseup', (e) => {
            const mouse = e as MouseEvent
            if (mouse.button !== 0) return
            pointerDown = false
            // 位移太小算单击，交给 click 处理；只有真的拖过才按选区开菜单
            const dragged = downAt
              ? Math.hypot(mouse.clientX - downAt.x, mouse.clientY - downAt.y) > 4
              : false
            if (!dragged) return
            const snapshot = snapshotSelection(doc)
            if (!snapshot) return
            const resolved = resolveFromSelection(snapshot)
            if (!resolved) return
            mouse.preventDefault()
            mouse.stopPropagation()
            suppressClick = true
            openMenuFor(doc, index, resolved, toWindowPoint(doc, mouse))
          })

          doc.addEventListener('click', (e) => {
            const mouse = e as MouseEvent
            if (mouse.button !== 0) return
            if (suppressClick) {
              suppressClick = false
              return
            }
            // 拖动超过 4px 是拖选，不弹菜单
            if (downAt && Math.hypot(mouse.clientX - downAt.x, mouse.clientY - downAt.y) > 4) return
            const target = mouse.target as Element | null
            // 书内链接照常跳转，不抢它的点击
            if (target?.closest('a[href]')) return

            /*
             * 触屏改一套规矩：
             *   1. 已经有菜单或选区时，点正文 = 取消（否则一按就又弹一次菜单）
             *   2. 左侧一条翻上一页，其余翻下一页（拇指友好）
             *   3. 不在这里做"点词弹菜单"——手机上那会跟长按选词打架
             */
            if (isCoarsePointer()) {
              if (menuOpenRef.current || hasNativeSelection()) {
                mouse.preventDefault()
                clearSelection(doc)
                closeMenu()
                return
              }
              const width = doc.documentElement?.clientWidth || doc.body?.clientWidth || 1
              mouse.preventDefault()
              turnPageRef.current(mouse.clientX / width < TAP_PREV_ZONE ? -1 : 1)
              return
            }

            /*
             * 点空白（块外留白 / 光标下没字）：菜单收起来，AI 精读、目录、排版三个浮层也一起关，
             * 和主窗口的「点浮层外」保持同一套行为。
             *
             * iframe 的事件处理器只在每章加载时建一次，闭包里读到的 showToc / aiTarget 都是旧值，
             * 所以统一走 closeOverlaysRef。墨迹也要清（Shift+点击直发 AI 时那层是选区锚点），
             * 否则浮层关了书页上还留着一块底色。
             */
            if (!target?.closest(BLOCK_SELECTOR)) {
              if (menuOpenRef.current) closeMenu()
              closeOverlaysRef.current()
              return
            }
            const resolved = resolveAt(doc, mouse)
            if (!resolved) {
              // 光标下没有字（段右侧留白）：同样按「点空白」处理
              if (menuOpenRef.current) closeMenu()
              closeOverlaysRef.current()
              return
            }
            mouse.preventDefault()
            mouse.stopPropagation()
            // 按住修饰键点左键 = 直接把这一句（Ctrl+Shift 时是整段）发给 AI
            if (isParagraphMode(mouse) || isSentenceMode(mouse)) {
              askAiDirect(doc, index, resolved)
              return
            }
            openMenuFor(doc, index, resolved, toWindowPoint(doc, mouse))
          })

          doc.addEventListener('contextmenu', (e) => {
            const mouse = e as MouseEvent
            if (!(mouse.target as Element | null)?.closest(BLOCK_SELECTOR)) return
            mouse.preventDefault()
            mouse.stopPropagation()
            // 已经有拖出来的选区时，右键也针对选区操作
            const snapshot = snapshotSelection(doc)
            const fromSelection = snapshot ? resolveFromSelection(snapshot) : null
            const resolved = fromSelection ?? resolveAt(doc, mouse)
            if (!resolved) {
              closeMenu()
              return
            }
            openMenuFor(doc, index, resolved, toWindowPoint(doc, mouse))
          })

          /*
           * ---- 触屏：系统选中文本时不会派发 mouseup ----
           * iOS 的长按选词、拖手柄扩选全是系统行为，应用只能监听 selectionchange，
           * 等选区稳定（系统拖手柄时会连发很多次）之后再把自己的菜单弹出来。
           */
          if (isCoarsePointer()) {
            let touchTimer = 0
            doc.addEventListener('selectionchange', () => {
              window.clearTimeout(touchTimer)
              touchTimer = window.setTimeout(() => {
                const snapshot = snapshotSelection(doc)
                if (!snapshot) return
                const resolved = resolveFromSelection(snapshot)
                if (!resolved) return
                const rect = snapshot.range.getBoundingClientRect()
                if (!rect.width && !rect.height) return
                const frame = doc.defaultView?.frameElement as HTMLElement | null
                const frameRect = frame?.getBoundingClientRect()
                // 选区在 iframe 里，坐标要加上 iframe 在窗口中的偏移
                openMenuFor(doc, index, resolved, {
                  x: (frameRect?.left ?? 0) + rect.left + rect.width / 2,
                  y: (frameRect?.top ?? 0) + rect.bottom
                })
              }, TOUCH_SELECT_DELAY)
            })
          }
        })

        setTitle(textOf(view.book.metadata?.title))
        setToc(view.book.toc ?? [])

        // init 内部会处理「有进度就跳过去，没有就从正文开头」，比手写 goTo 可靠
        const lastLocation = progress?.cfi ?? undefined
        try {
          await view.init({ lastLocation, showTextStart: true })
        } catch {
          // CFI 失效（比如书被替换过）时退回从头读，不要让整页挂掉
          await view.init({ showTextStart: true })
        }
        if (cancelled) return

        // 首次打开时 Literata 才刚开始加载：等它就绪再排一次，避免按 Georgia 的宽度分页
        const renderer = view.renderer
        const fontDoc = renderer?.document
        if (renderer && fontDoc?.fonts) {
          await Promise.race([
            fontDoc.fonts.ready,
            new Promise<void>((resolve) => window.setTimeout(resolve, 800))
          ])
          if (cancelled) return
          try {
            renderer.render?.()
          } catch {
            // 文档刚销毁/正在换章时忽略
          }
        }

        setReady(true)
        void window.api.books.touch(bookId)
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e))
          // 让开书过场尽快退场，把“打不开”的原因直接亮出来
          onReadyRef.current?.()
        }
      }
    }

    void run()

    return () => {
      cancelled = true
      // 换书 / 读取出错重建视图前也停朗读（正常卸载由组件顶部的 effect 兜底）
      stopTtsRef.current()
      flush()
      clearSelectionInk(inkDocRef.current)
      inkDocRef.current = null
      // vendor 的 Paginator.destroy 在“还没建好 renderer”时会读 undefined；
      // 这是库内部边界，阅读器不能被它带崩
      try {
        viewRef.current?.close()
      } catch (e) {
        console.warn('关闭阅读视图失败', e)
      }
      try {
        viewRef.current?.remove()
      } catch {
        // 元素已经移除时忽略
      }
      viewRef.current = null
    }
  }, [bookId, onKeydown, recomputePage])

  /**
   * 双页摊开：把版式配置写到分页器上，再量出版心几何给中缝和页码用。
   *
   * 窗口宽度跨过阈值、从分页切到滚动、或者用户在排版面板里改了「双页显示」，
   * 栏数都会变——这时必须重新量，而且要在"全书页数"开始测量之前把配置定下来，
   * 否则页码会按旧栏数算。
   */
  useEffect(() => {
    if (!ready) return
    const view = viewRef.current
    const host = hostRef.current
    if (!view || !host) return
    let frame = 0
    let last = ''
    const apply = (): void => {
      frame = 0
      const current = viewRef.current
      if (!current) return
      const rect = host.getBoundingClientRect()
      const flow = styleRef.current.flow
      const mode = styleRef.current.spread
      const columns: 1 | 2 =
        flow === 'scrolled' ? 1 : spreadColumnsFor({ width: rect.width, height: rect.height }, mode)
      const config = spreadConfigFor(columns)
      spreadConfigRef.current = config
      const renderer = current.renderer as FoliateRenderer | undefined
      if (renderer && flow !== 'scrolled') {
        try {
          applySpreadConfig(renderer, config)
        } catch (e) {
          console.warn('双页配置失败', e)
        }
      }
      // 滚动模式没有"栏"，量不到真实列宽时别按双页去猜（否则会在滚动模式里误判成两栏）
      const geometry = measureSpread(renderer, flow === 'scrolled' ? 'single' : mode)
      const previous = spreadRef.current
      spreadRef.current = geometry
      // 拖窗口时每帧都会量一次；尺寸没变就别让 React 重渲染
      const unchanged =
        Boolean(previous) &&
        Boolean(geometry) &&
        previous!.columns === geometry!.columns &&
        Math.round(previous!.spreadWidth) === Math.round(geometry!.spreadWidth) &&
        Math.round(previous!.pageWidth) === Math.round(geometry!.pageWidth) &&
        Math.round(previous!.height) === Math.round(geometry!.height) &&
        Math.round(previous!.top) === Math.round(geometry!.top)
      if (!unchanged) setSpread(geometry)
      /*
       * 栏数变了（用户切单页/双页、窗口跨过 880px 阈值、竖屏降级）：
       * 旧的全书页数是按另一套栏数量的，立刻作废并触发重测，否则页码/总页数会按旧栏数换算。
       * 触发用独立的 spreadTick，不复用窗口尺寸的 viewportTick（那个要停手 800ms 才动）。
       */
      const columnsNow = geometry?.columns ?? columns
      if (spreadColumnsRef.current === null) {
        spreadColumnsRef.current = columnsNow
      } else if (spreadColumnsRef.current !== columnsNow) {
        spreadColumnsRef.current = columnsNow
        pageMapRef.current = null
        setSpreadTick((tick) => tick + 1)
        last = ''
      }
      const signature = geometry
        ? `${geometry.columns}:${Math.round(geometry.spreadWidth)}:${Math.round(geometry.height)}`
        : ''
      if (signature !== last) {
        last = signature
        recomputePage()
        snapshotSchedulerRef.current()
      }
    }
    const observer = new ResizeObserver(() => {
      if (frame) return
      frame = window.requestAnimationFrame(apply)
    })
    observer.observe(host)
    apply()
    return () => {
      observer.disconnect()
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [ready, style.flow, style.spread, recomputePage])

  // ---- 样式与排版方式热更新：改字号/行距/段距/字体/主题/翻页方式都不需要重开书 ----
  useEffect(() => {
    const view = viewRef.current
    if (!view || !ready) return
    // StrictMode 双挂载 / 换书过渡时 renderer 可能还没建好；不能在这里崩掉
    const renderer = view.renderer
    if (!renderer) return
    const previous = appliedStyleRef.current
    appliedStyleRef.current = style
    // 只改了翻页键开关 / AI 弹窗字号：不重排书页，照样把设置存下去
    const relayout = !previous || layoutKey(previous) !== layoutKey(style)

    try {
      if (relayout) {
        // flow 切换会让 paginator 自己重排，先设属性再注入样式
        renderer.setAttribute('flow', style.flow)
        renderer.setStyles?.(readerCssFor(style))
        // 首次挂载时不要额外重排：init() 已经排好版，此时再排会和书页加载抢时序
        // （foliate-js 在文档 body 还没解析完时被重排会抛 TypeError）
        if (previous) renderer.render?.()
      }
    } catch (e) {
      console.warn('重新排版失败', e)
    }

    // Literata 是异步加载的：字体就绪后再排一次，否则第一次会按 Georgia 的宽度分页
    let cancelled = false
    const fontDoc = relayout ? renderer.document : undefined
    if (fontDoc?.fonts) {
      void fontDoc.fonts.ready.then(() => {
        if (cancelled) return
        try {
          renderer.render?.()
        } catch {
          // 文档已换章/销毁时忽略
        }
      })
    }

    // 连点字号时不要每次都写两次库（本书 + 全局）
    pendingStyleRef.current = { style, bookId }
    if (styleSaveTimerRef.current) clearTimeout(styleSaveTimerRef.current)
    styleSaveTimerRef.current = setTimeout(() => {
      styleSaveTimerRef.current = null
      const pending = pendingStyleRef.current
      pendingStyleRef.current = null
      if (pending) void window.api.settings.saveReaderStyle(pending.style, pending.bookId)
    }, STYLE_SAVE_DELAY)

    snapshotSchedulerRef.current()
    return () => {
      cancelled = true
    }
  }, [style, ready, bookId])

  // 卸载前把还在节流里的排版补写掉，否则改完字号立刻回书库会丢
  useEffect(
    () => () => {
      if (styleSaveTimerRef.current) {
        clearTimeout(styleSaveTimerRef.current)
        styleSaveTimerRef.current = null
      }
      const pending = pendingStyleRef.current
      pendingStyleRef.current = null
      if (pending) void window.api.settings.saveReaderStyle(pending.style, pending.bookId)
    },
    []
  )

  // ---- 全书页码：排版或视口变了就重测（延迟起测，不跟首屏抢主线程） ----
  const [viewportTick, setViewportTick] = useState(0)

  useEffect(() => {
    const view = viewRef.current
    if (!view || !ready) return
    const renderer = view.renderer as FoliateRenderer
    let timer: ReturnType<typeof setTimeout> | null = null
    // ResizeObserver 注册后会立刻回调一次；先记住当前尺寸，避免白测一轮
    const initial = renderer.getBoundingClientRect()
    let lastSize = `${Math.round(initial.width)}x${Math.round(initial.height)}`
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      const size = rect ? `${Math.round(rect.width)}x${Math.round(rect.height)}` : ''
      if (!size || size === lastSize) return
      lastSize = size
      if (timer) clearTimeout(timer)
      // 窗口拖动会把尺寸连续改很多次，停手 800ms 再重测
      timer = setTimeout(() => setViewportTick((tick) => tick + 1), 800)
    })
    observer.observe(renderer)
    return () => {
      observer.disconnect()
      if (timer) clearTimeout(timer)
    }
  }, [ready])

  useEffect(() => {
    if (!ready) return
    // 视口尺寸变了：重新预取；旧图靠 key 不匹配自然失效，不必主动清掉
    snapshotSchedulerRef.current()
  }, [ready, viewportTick])

  useEffect(() => {
    if (!ready) return
    const view = viewRef.current
    if (!view) return
    // 滚动模式没有"页"，不必测量
    if (style.flow === 'scrolled') {
      setPageState((prev) => ({ ...prev, measuring: false }))
      return
    }

    const renderer = view.renderer as FoliateRenderer
    const rect = renderer.getBoundingClientRect()
    if (rect.width < 100 || rect.height < 100) return

    // 栏数也是排版的一部分：单页和双页量出来的页数完全不同，必须进 key
    const columns = spreadConfigRef.current.columns
    const signature = `${style.fontSize}|${style.lineHeight}|${style.paragraphSpacing}|${style.fontFamily}|${style.latinFont}|${style.justify}|c${columns}`
    const key = pageCacheKey(bookId, signature, rect.width, rect.height)
    const cached = cachedPageMap(key)
    if (cached) {
      pageMapRef.current = cached
      setPageState((prev) => ({ ...prev, total: cached.total, measuring: false }))
      recomputePage()
      return
    }

    const controller = new AbortController()
    // 排版变了，旧页数立刻作废：否则重测的这两秒里会显示上一套排版的总页数
    pageMapRef.current = null
    setPageState((prev) => ({ ...prev, total: null, measuring: true }))
    const timer = setTimeout(() => {
      void (async () => {
        // 先问持久化缓存：同一本书 + 同一套排版，第二次打开应该瞬间出页码
        let measured: PageMap | null = null
        try {
          const persisted = await window.api.settings.getPageMap(bookId)
          if (persisted?.key === key) measured = persisted
        } catch {
          measured = null
        }

        if (!measured) {
          measured = await measureBookPages({
            key,
            book: view.book,
            css: readerCssFor(style),
            width: rect.width,
            height: rect.height,
            signal: controller.signal,
            spread: spreadConfigRef.current
          })
          if (measured) void window.api.settings.savePageMap(bookId, measured)
        }

        if (controller.signal.aborted) {
          setPageState((prev) => ({ ...prev, measuring: false }))
          return
        }
        if (!measured) {
          // 量不出来（老旧内核 / 某章卡住）就只显示当前页，不挡住阅读
          setPageState((prev) => ({ ...prev, measuring: false }))
          return
        }
        rememberPageMap(key, measured)
        pageMapRef.current = measured
        setPageState((prev) => ({ ...prev, total: measured.total, measuring: false }))
        recomputePage()
      })()
    }, PAGE_MEASURE_DELAY)

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [
    ready,
    bookId,
    viewportTick,
    style.flow,
    // 切换单页/双页会改栏数，全书页数必须重测：同一个 key 只对应一套栏数
    style.spread,
    // 栏数真的变了（含窗口跨阈值导致的降级）：立刻重测，不等窗口尺寸那 800ms 防抖
    spreadTick,
    style.fontSize,
    style.lineHeight,
    style.paragraphSpacing,
    style.fontFamily,
    style.latinFont,
    style.justify,
    recomputePage
  ])

  useEffect(() => {
    window.addEventListener('keydown', onKeydown)
    return () => window.removeEventListener('keydown', onKeydown)
  }, [onKeydown])

  /**
   * 书页四周的留白在 foliate 的 shadow DOM 里，不在 iframe 内：那里的滚轮事件到不了
   * 书页文档，只挂 iframe 的话光标停在纸边两指怎么滑都不翻页。挂在书页宿主上兜住。
   * （iframe 里的事件不会冒泡到这里，两条路不会重复计数，累计量也共用一份。）
   */
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const onWheel = (event: Event): void => {
      handleWheel(event as WheelEvent)
    }
    host.addEventListener('wheel', onWheel, { passive: false })
    return () => host.removeEventListener('wheel', onWheel)
  }, [handleWheel])

    /** 结束一次翻页：清计时器、解锁、撤掉覆盖层与临时合成层 */
  const releaseTurn = useCallback(() => {
    if (turnTimerRef.current) {
      window.clearTimeout(turnTimerRef.current)
      turnTimerRef.current = null
    }
    turningRef.current = false
    hostRef.current?.classList.remove('reader__host--turning')
  }, [])

  /**
   * 当前页截图的 key：书 + 章节 + 页 + 排版 + 主题 + 视口 + 栏数。
   * 任何一项变了都不复用——尤其栏数：同页码下单页/双页的截图内容完全不同。
   */
  const pageTurnKey = useCallback((): string => {
    const view = viewRef.current
    const host = hostRef.current
    if (!view || !host) return ''
    const renderer = view.renderer
    if (!renderer) return ''
    const rect = host.getBoundingClientRect()
    const s = styleRef.current
    const page = Number(renderer.page) || 1
    // 用实际量到的栏数（竖屏窗口会把强制双页降成一栏），截图和真实布局才对得上
    const columns = spreadRef.current?.columns ?? spreadConfigRef.current.columns
    return [
      bookId,
      pageLocRef.current.index,
      page,
      s.fontSize,
      s.lineHeight,
      s.paragraphSpacing,
      s.fontFamily,
      s.latinFont,
      s.justify,
      s.theme,
      s.flow,
      `c${columns}`,
      Math.round(rect.width),
      Math.round(rect.height)
    ].join('|')
  }, [bookId])

  /** 这一页需不需要预取截图：只有「平滑」要用，直接翻页完全不截图 */
  const snapshotWanted = useCallback((): boolean => {
    const s = styleRef.current
    return s.flow === 'paginated' && s.pageTurn !== 'instant' && Boolean(window.api.reader?.capturePage)
  }, [])

  /**
   * 页面停稳后预取一张截图。
   *
   * 不能每页都截：只留最近一页，条件不满足（面板打开、正在翻页、窗口不可见）
   * 就跳过。首翻没有截图时会现截一张，或者退回纸色扫过，翻页永不卡住。
   */
  const scheduleSnapshot = useCallback(() => {
    if (snapshotTimerRef.current) window.clearTimeout(snapshotTimerRef.current)
    if (!snapshotWanted()) return
    snapshotTimerRef.current = window.setTimeout(() => {
      snapshotTimerRef.current = null
      void (async () => {
        const view = viewRef.current
        const host = hostRef.current
        if (!view || !host) return
        if (!window.api.reader?.capturePage) return
        if (styleRef.current.flow !== 'paginated' || turningRef.current) return
        if (overlayRef.current || menuOpenRef.current) return
        if (document.visibilityState !== 'visible') return
        // 开书过场还盖在书页上：现在截会把“正在打开”截进上一页
        if (document.querySelector('.book-stage')) {
          // 已经截到的也可能是过场画面，作废后等它退场再重截
          snapshotRef.current?.bitmap.close()
          snapshotRef.current = null
          snapshotSchedulerRef.current()
          return
        }
        if (inkDocRef.current) return
        const liveDoc = view.renderer?.getContents?.()[0]?.doc
        const liveSelection = liveDoc?.getSelection()
        if (liveSelection && !liveSelection.isCollapsed) return
        const key = pageTurnKey()
        if (!key || snapshotRef.current?.key === key) return

        // 悬停高亮只是一时的提示，不能被截进“这一页”里；下一次 mousemove 会重新点亮
        dropHover()

        const request = ++snapshotRequestRef.current
        const bitmap = await captureStage(host)
        if (!bitmap) return
        if (request !== snapshotRequestRef.current) {
          bitmap.close()
          return
        }
        snapshotRef.current?.bitmap.close()
        snapshotRef.current = { key, bitmap }
      })()
    }, 420)
  }, [dropHover, pageTurnKey, snapshotWanted])

  useEffect(() => {
    snapshotSchedulerRef.current = scheduleSnapshot
  }, [scheduleSnapshot])

  /**
   * 翻页。
   *
   *   直接：调用 goRight/goLeft，不播任何动画（默认；不截图、不耗合成层）
   *   平滑：整屏纸页推走（截图贴在上面滑出去）
   *
   * 跨章时（本章到头）整屏都会变，等新章节排好，改用"纸幕"过渡。
   * 没有截图（web/iOS、窗口不可见、首翻截失败）时退回一层纸色扫过——
   * 只动 transform/opacity，任何机器都翻得动。
   */
  const turnPage = useCallback(
    (dir: 1 | -1) => {
      const view = viewRef.current
      if (!view) return
      const mode = styleRef.current.pageTurn
      const nav = (): Promise<void> => (dir > 0 ? view.goRight() : view.goLeft())

      if (styleRef.current.flow !== 'paginated' || prefersReducedMotion()) {
        void nav().catch(() => undefined)
        return
      }
      // 直接翻页：不锁、不截图，立刻换页
      if (mode === 'instant') {
        dropHover()
        void nav().catch(() => undefined)
        snapshotSchedulerRef.current()
        return
      }
      if (turningRef.current) return
      turningRef.current = true

      const host = hostRef.current
      const layer = turnLayerRef.current
      const renderer = view.renderer
      const width = host?.clientWidth ?? 0
      const height = host?.clientHeight ?? 0
      // 本章是否到头：到头就要换章，整屏都会变（页索引判断见 willCrossSection）
      const crossSection = willCrossSection(renderer, dir)

      const finish = (): void => {
        releaseTurn()
        snapshotSchedulerRef.current()
      }

      const play = (bitmap: ImageBitmap | null): void => {
        if (!turningRef.current || viewRef.current !== view || !layer || !host) {
          bitmap?.close()
          releaseTurn()
          snapshotSchedulerRef.current()
          return
        }
        // 悬停层不能被截进翻页动画里
        dropHover()

        /*
         * 没有截图（网页 / iOS / 窗口被遮挡）：整块书页横向滑一下，内容在中途切换。
         * 只动 transform / opacity——iframe 不进滤镜，任何机器都翻得动。
         */
        if (!bitmap && !crossSection) {
          host.classList.add('reader__host--turning')
          if (turnTimerRef.current) window.clearTimeout(turnTimerRef.current)
          turnTimerRef.current = window.setTimeout(finish, 1200)
          const out = host.animate(
            [
              { transform: 'translateX(0)', opacity: 1 },
              { transform: `translateX(${dir * -7}%)`, opacity: 0.06 }
            ],
            { duration: 150, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' }
          )
          void out.finished
            .then(() => nav())
            .catch(() => undefined)
            .then(() => {
              const back = host.animate(
                [
                  { transform: `translateX(${dir * 7}%)`, opacity: 0.06 },
                  { transform: 'translateX(0)', opacity: 1 }
                ],
                { duration: 250, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
              )
              return back.finished.then(() => {
                out.cancel()
                back.cancel()
                finish()
              })
            })
            .catch(() => finish())
          return
        }

        if (!turnPlayerRef.current) turnPlayerRef.current = new PageTurnPlayer(layer)
        const player = turnPlayerRef.current

        let kind: 'veil' | 'sheet' | 'slide'
        if (!bitmap) kind = 'veil'
        else if (crossSection) kind = 'sheet'
        else kind = 'slide'

        if (kind === 'slide' || kind === 'sheet') {
          // 有截图的三种都在舞台上操作，先把 iframe 提成合成层，翻完就摘掉
          host.classList.add('reader__host--turning')
        }

        if (turnTimerRef.current) window.clearTimeout(turnTimerRef.current)
        // 兜底：排版异常/动画被取消时别让“正在翻页”的锁一直卡着
        turnTimerRef.current = window.setTimeout(finish, 1600)

        const playing = player.play({
          kind,
          dir,
          bitmap,
          width,
          height,
          nav: () => nav(),
          crossSection
        })
        void playing.catch(() => undefined).then(finish)
      }

      // 有预取：直接播
      const key = pageTurnKey()
      const cached = snapshotRef.current
      const canCapture =
        Boolean(host) &&
        Boolean(layer) &&
        Boolean(window.api.reader?.capturePage) &&
        !overlayRef.current &&
        !menuOpenRef.current &&
        !inkDocRef.current &&
        !document.querySelector('.book-stage')

      if (canCapture && cached && key && cached.key === key) {
        snapshotRef.current = null
        play(cached.bitmap)
        return
      }

      // 没预取：不能截就退回纸色扫过
      if (!canCapture) {
        play(null)
        return
      }

      // 能截：现截一张（首翻多等几十毫秒），失败就退回纸色扫过
      dropHover()
      turnTimerRef.current = window.setTimeout(finish, 2000)
      const stage = host
      if (!stage) {
        releaseTurn()
        return
      }
      // 先按住翻页键的隐藏，等 play() 把翻页动画挂上（按钮本来就淡到 0）再放，
      // 免得截图结束和动画开始之间按钮闪回来一帧。
      const revealButtons = holdPageButtonsHidden(stage)
      void (async () => {
        const bitmap = await captureStage(stage)
        if (!turningRef.current || viewRef.current !== view) {
          bitmap?.close()
          revealButtons()
          return
        }
        try {
          play(bitmap)
        } finally {
          // 万一播动画时抛了，也不能把翻页键留在隐藏态
          revealButtons()
        }
      })()
    },
    [dropHover, pageTurnKey, releaseTurn]
  )
  useEffect(() => {
    turnPageRef.current = turnPage
  }, [turnPage])

  const jumpTo = useCallback((fractionValue: number) => {
    setFraction(fractionValue)
    void viewRef.current?.goToFraction(fractionValue)
  }, [])

  useEffect(() => {
    jumpToRef.current = jumpTo
  }, [jumpTo])

  /** 目录跳转后给书页一点“落定”的反馈，和翻页区分开 */
  const playSettle = useCallback(() => {
    const host = hostRef.current
    if (!host || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    host.animate(
      [
        { opacity: 0.35, transform: 'scale(0.995)' },
        { opacity: 1, transform: 'scale(1)' }
      ],
      { duration: 460, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
    )
  }, [])

  const openTocEntry = useCallback(
    (href: string) => {
      // 跳章后目录保持打开，可以接着点下一章；失败时给提示，别把 rejection 丢出去
      void (async () => {
        try {
          await viewRef.current?.goTo(href)
          playSettle()
        } catch (e) {
          showToast(`跳转章节失败：${e instanceof Error ? e.message : String(e)}`, 'bad')
        }
      })()
    },
    [playSettle, showToast]
  )

  const step = (delta: number): void => {
    turnPageRef.current(delta < 0 ? -1 : 1)
  }

  const closeAi = (): void => {
    setAiTarget(null)
    clearSelectionInk(inkDocRef.current)
    inkDocRef.current = null
    dropHover()
  }

  /**
   * AI 弹窗里右键一个单词：复用同一个划词菜单。
   *
   * 菜单里的查词 / 加词 / 朗读全都在阅读器这边，弹窗只负责报"点了哪个词"；
   * CFI 沿用当前这次解释的位置，问 AI 时仍然能落回书里的那一段。
   */
  const openAiWordMenu = useCallback((hit: AiWordHit) => {
    // AI 弹窗里的词没有书页 Range：只放声音，不做逐词高亮
    ttsSourceRef.current = null
    setMenu({
      x: hit.x,
      y: hit.y,
      unit: 'word',
      text: hit.word,
      word: hit.word,
      sentence: hit.sentence,
      cfi: aiTarget?.cfi ?? null,
      before: '',
      after: '',
      anchor: null,
      // AI 弹窗里的词没有书页 Range，不可能命中书里的笔记
      annotation: null
    })
  }, [aiTarget])

  /**
   * 关闭 AI 精读 / 目录 / 排版三个浮层，并把它们留在书页里的墨迹与悬停高亮一起清掉。
   *
   * 和 closeOverlays 的区别：这里不碰划词菜单——菜单自己有一套「点外面关闭」，
   * 由 SelectionMenu 负责清原生选区和高亮；同一时刻它可能和 AI 面板一起开着。
   */
  const closeReadPanels = useCallback(() => {
    setShowToc(false)
    setShowSearch(false)
    setShowSettings(false)
    setShowNotes(false)
    setAiTarget(null)
    clearSelectionInk(inkDocRef.current)
    inkDocRef.current = null
    dropHover()
  }, [dropHover])

  const closeOverlays = useCallback(() => {
    setMenu(null)
    closeReadPanels()
  }, [closeReadPanels])

  useEffect(() => {
    closeOverlaysRef.current = closeOverlays
  }, [closeOverlays])

  /**
   * 主窗口里点浮层外空白：把 AI 精读 / 目录 / 排版一起收起来。
   *
   * 书页在 iframe 里，那里的点击不会冒泡到窗口，由书页自己的 click 处理（见上面 load 监听）；
   * 这里负责阅读页外壳（顶栏、舞台边缘、页脚）上的空白点击。
   * 面板本身和控件要放行：点面板内部不该被关掉，点「目录 / 排版」开关、翻页键、底栏滑杆时
   * 也不能先关面板再重新打开。
   */
  useEffect(() => {
    if (!showToc && !showSearch && !showSettings && !showNotes && !aiTarget) return
    const onWindowDown = (event: Event): void => {
      const target = event.target
      if (target instanceof Element) {
        // 浮层 / 弹窗内部：交给它们自己的交互处理
        if (target.closest('.ai-panel, .panel, .sel-menu, .modal-backdrop')) return
        // 控件：不放行会误伤「目录/排版」开关、面板里的关闭按钮、翻页键和进度滑杆
        if (target.closest('button, a, input, select, textarea, [role="button"]')) return
      }
      closeReadPanels()
    }
    // pointerdown 覆盖鼠标和触屏；mousedown 兜住只派发鼠标事件的环境（旧内核 / 测试）
    window.addEventListener('pointerdown', onWindowDown, true)
    window.addEventListener('mousedown', onWindowDown, true)
    return () => {
      window.removeEventListener('pointerdown', onWindowDown, true)
      window.removeEventListener('mousedown', onWindowDown, true)
    }
  }, [showToc, showSearch, showSettings, showNotes, aiTarget, closeReadPanels])

  // ---- 划词菜单的动作 ----

  const lookupInEudic = useCallback(async () => {
    if (!menu?.word) return
    const word = menu.word
    // 查词只发单词，上下文只给 AI；加词/笔记另行处理
    closeMenu()
    try {
      const result = await window.api.eudic.open(word)
      if (!result.ok) {
        showToast(result.message ?? `未找到欧路词典，已复制「${word}」`, 'info')
      }
    } catch (e) {
      showToast(`打开欧路词典失败：${e instanceof Error ? e.message : String(e)}`, 'bad')
    }
  }, [menu, closeMenu, showToast])

  /** 打开设置弹窗；默认停在「界面」，AI 面板进模型设置，缺授权码时直接落到词典配置 */
  const openSettings = useCallback((tab: SettingsTab = 'appearance') => {
    setSettingsTab(tab)
    setShowAiSettings(true)
  }, [])

  /**
   * 加入欧路生词本。
   *
   * 主进程会按设置决定是否顺便写三行笔记（示意 / 原句加粗 / 译文），
   * 所以这里只负责「先把球踢出去」和「把结果翻译成人话」。
   */
  const addToEudic = useCallback(async () => {
    if (!menu?.word) return
    const word = menu.word
    const sentence = menu.sentence
    closeMenu()
    showToast('正在加入欧路生词本…', 'info')
    try {
      const result = await window.api.eudic.addWord(word, sentence)
      if (!result.ok) {
        showToast(result.message ?? '加入生词本失败', result.code === 'rate_limited' ? 'info' : 'bad')
        if (result.code === 'no_token' || result.code === 'unauthorized') {
          openSettings('dictionary')
        }
        return
      }
      const suffix =
        result.note === 'written'
          ? '，笔记已写入'
          : result.note === 'skipped-existing'
            ? '；该词已有笔记，未覆盖'
            : result.note === 'skipped-no-ai'
              ? '；未配置 AI，未写笔记'
              : result.note === 'failed'
                ? '；笔记生成失败'
                : ''
      showToast(
        `已加入欧路生词本${result.categoryName ? `（${result.categoryName}）` : ''}${suffix}`,
        'ok'
      )
    } catch (e) {
      showToast(`加入生词本失败：${e instanceof Error ? e.message : String(e)}`, 'bad')
    }
  }, [menu, closeMenu, showToast, openSettings])

  const sendToAi = useCallback(() => {
    if (!menu) return
    const isWord = menu.unit === 'word' && Boolean(menu.word)
    setAiTarget({
      text: isWord ? menu.sentence : menu.text,
      word: isWord ? (menu.word ?? undefined) : undefined,
      mode: isWord ? 'word' : 'passage',
      cfi: menu.cfi,
      before: menu.before,
      after: menu.after
    })
    closeMenu()
  }, [menu, closeMenu])

  const copyFromMenu = useCallback(async () => {
    if (!menu) return
    const text = menu.text
    closeMenu()
    try {
      await navigator.clipboard.writeText(text)
      showToast('已复制', 'ok')
    } catch {
      // 剪贴板被拒时不打扰用户
    }
  }, [menu, showToast, closeMenu])

  // ---- 朗读：合成 → 播放 / 暂停 / 继续 / 停止 + 逐词高亮 ----

  /**
   * 画当前播放时间对应的词。
   * 没有逐词时间轴（Azure / 对齐失败）时什么都不做：整段高亮在开播时已经画好。
   */
  const paintTtsProgress = useCallback(() => {
    const spans = ttsSpansRef.current
    const audio = ttsAudioRef.current
    const doc = ttsDocRef.current
    if (!spans?.length || !audio || !doc) return
    const index = indexAtTime(spans, audio.currentTime * 1000)
    if (index < 0 || index === ttsIndexRef.current) return
    ttsIndexRef.current = index
    try {
      setTtsHighlight(doc, spans[index].ranges)
    } catch {
      // doc 已随换章销毁时忽略
    }
    setTtsPlayback((prev) => (prev ? { ...prev, wordIndex: index } : prev))
  }, [])

  /** rAF 泵：用 audio.currentTime 驱动；timeupdate 只有 ~4Hz，逐词会跳 */
  const startTtsPump = useCallback(() => {
    if (ttsRafRef.current !== null) return
    const loop = (): void => {
      ttsRafRef.current = null
      if (ttsPhaseRef.current !== 'playing') return
      paintTtsProgress()
      ttsRafRef.current = requestAnimationFrame(loop)
    }
    ttsRafRef.current = requestAnimationFrame(loop)
  }, [paintTtsProgress])

  const stopTtsPump = useCallback(() => {
    if (ttsRafRef.current !== null) {
      cancelAnimationFrame(ttsRafRef.current)
      ttsRafRef.current = null
    }
  }, [])

  /** 停朗读：停音频、清高亮、回空闲（新朗读/切章/回书库/Esc/卸载共用） */
  const stopTts = useCallback(() => {
    ttsRequestIdRef.current += 1
    ttsPhaseRef.current = 'idle'
    stopTtsPump()
    const audio = ttsAudioRef.current
    if (audio) {
      audio.onended = null
      audio.onerror = null
      try {
        audio.pause()
        audio.currentTime = 0
        audio.removeAttribute('src')
        audio.load()
      } catch {
        // 元素不可用时忽略
      }
    }
    ttsSpansRef.current = null
    ttsIndexRef.current = -1
    const doc = ttsDocRef.current
    ttsDocRef.current = null
    ttsSourceRef.current = null
    if (doc) {
      try {
        clearTtsHighlight(doc)
      } catch {
        // doc 已销毁
      }
    }
    setTtsPlayback(null)
  }, [stopTtsPump])

  useEffect(() => {
    stopTtsRef.current = stopTts
  }, [stopTts])

  const pauseTts = useCallback(() => {
    const audio = ttsAudioRef.current
    if (!audio || ttsPhaseRef.current !== 'playing') return
    audio.pause()
    ttsPhaseRef.current = 'paused'
    stopTtsPump()
    setTtsPlayback((prev) => (prev ? { ...prev, phase: 'paused' } : prev))
  }, [stopTtsPump])

  const resumeTts = useCallback(() => {
    const audio = ttsAudioRef.current
    if (!audio || ttsPhaseRef.current !== 'paused') return
    void audio
      .play()
      .then(() => {
        if (ttsPhaseRef.current !== 'paused') return
        ttsPhaseRef.current = 'playing'
        setTtsPlayback((prev) => (prev ? { ...prev, phase: 'playing' } : prev))
        startTtsPump()
      })
      .catch(() => {
        // 续播失败（元素被复位等）：回到空闲，用户可重新点朗读
        stopTts()
      })
  }, [startTtsPump, stopTts])

  const toggleTts = useCallback(() => {
    if (ttsPhaseRef.current === 'playing') pauseTts()
    else if (ttsPhaseRef.current === 'paused') resumeTts()
  }, [pauseTts, resumeTts])

  /**
   * 朗读：桌面版走 Edge / Azure 的神经网络音色（主进程合成 + 本地缓存），
   * 浏览器/iOS 由 web-api 退化成系统语音。
   *
   * 菜单弹出时已经预取过同一段文字，所以正常情况下这里是缓存命中、几乎瞬发；
   * Edge 档会额外返回逐词时间轴，这里把它对齐回书页 Range，用 CSS Custom Highlight 画。
   */
  const speakFromMenu = useCallback(async (): Promise<void> => {
    if (!menu) return
    const text = menu.word ?? menu.text
    const unit = menu.unit
    // 先取这次菜单对应的 Range：stopTts 会清掉它
    const source = ttsSourceRef.current
    closeMenu()

    // 老版本主进程没有 tts 接口：退回系统语音，别让朗读直接失效
    if (!window.api.tts) {
      stopTts()
      const utterance = new SpeechSynthesisUtterance(text)
      utterance.lang = /[\u4e00-\u9fa5]/.test(text) ? 'zh-CN' : 'en-US'
      utterance.rate = 0.92
      window.speechSynthesis.speak(utterance)
      return
    }

    // 新朗读取消旧的：请求序号 +1，旧音频与旧高亮一起清掉
    stopTts()
    const requestId = ttsRequestIdRef.current
    ttsSourceRef.current = source
    ttsPhaseRef.current = 'synth'
    setTtsPlayback({ phase: 'synth', wordIndex: -1, wordCount: 0, engine: null })

    try {
      const result = await window.api.tts.speak(text, unit)
      if (requestId !== ttsRequestIdRef.current) return
      if (!result.ok || !result.data) {
        stopTts()
        showToast(result.error ?? '朗读失败：去「设置 → 朗读」看看引擎', 'bad')
        return
      }

      // 服务端词边界 → 书页词 Range；对不上就降级整段（Azure 本来就没有词）
      let spans: TtsWordSpan[] | null = null
      if (source && result.words?.length) {
        try {
          const tokens = collectTtsTokens(source.doc, source.range)
          spans = alignTtsWords(tokens, result.words)
        } catch {
          spans = null
        }
      }
      ttsSpansRef.current = spans
      ttsDocRef.current = source?.doc ?? null
      // 有逐词时间轴就先亮第一个词：服务端首词 offset 有 50~150ms 前导静音，
      // 不先亮的话播放条会先闪一下「整句」再跳到「1/N」。
      let initialWordIndex = -1
      if (spans?.length && source) {
        try {
          setTtsHighlight(source.doc, spans[0].ranges)
          initialWordIndex = 0
        } catch {
          initialWordIndex = -1
        }
      }
      ttsIndexRef.current = initialWordIndex

      const audio = ttsAudioRef.current ?? new Audio()
      ttsAudioRef.current = audio
      audio.onended = () => stopTts()
      audio.onerror = () => {
        if (ttsPhaseRef.current === 'idle') return
        stopTts()
        showToast('朗读音频播放失败', 'bad')
      }
      audio.src = `data:audio/mpeg;base64,${result.data}`
      ttsPhaseRef.current = 'playing'
      setTtsPlayback({
        phase: 'playing',
        wordIndex: initialWordIndex,
        wordCount: spans?.length ?? 0,
        engine: result.engine ?? null
      })
      // 没有逐词时间轴时先亮整段（Azure 句级兜底 / Edge 对齐失败）
      if ((!spans || !spans.length) && source) {
        try {
          setTtsHighlight(source.doc, [source.range])
        } catch {
          // Range 失效时只是没有高亮
        }
      }
      await audio.play()
      if (requestId !== ttsRequestIdRef.current) return
      startTtsPump()
    } catch (e) {
      if (requestId !== ttsRequestIdRef.current) return
      stopTts()
      showToast(`朗读失败：${e instanceof Error ? e.message : String(e)}`, 'bad')
    }
  }, [menu, closeMenu, showToast, stopTts, startTtsPump])

  // ---- 高亮 / 笔记动作 ----

  const openNotesPanel = useCallback((focusId: string | null = null): void => {
    setShowNotes(true)
    setShowToc(false)
    setShowSearch(false)
    setShowSettings(false)
    setNotesFocusId(focusId)
  }, [])

  const updateHighlightItem = useCallback(async (id: string, patch: HighlightPatch): Promise<void> => {
    const updated = await window.api.highlights.update(id, patch)
    setHighlights((list) => list.map((item) => (item.id === id ? updated : item)))
    setHighlightTick((tick) => tick + 1)
  }, [])

  const deleteHighlightItem = useCallback(async (id: string): Promise<void> => {
    await window.api.highlights.remove(id)
    setHighlights((list) => list.filter((item) => item.id !== id))
    setHighlightTick((tick) => tick + 1)
  }, [])

  const jumpToHighlight = useCallback(
    async (item: Highlight): Promise<void> => {
      const view = viewRef.current
      if (!view) return
      try {
        await view.goTo(item.cfiStart)
      } catch {
        showToast('这条高亮的位置已经在书里找不到了', 'bad')
      }
    },
    [showToast]
  )

  // ---- 书签动作 ----

  /**
   * 书签键（默认 M）是**切换**：这一页还没有书签就加一条，已经有了就把这一页的全删。
   *
   * "这一页"用 `currentPageBookmarks` 判：拿当前页 Range 做包含判断，所以换字号后
   * 页变了也认得出来；一页上有好几条（旧数据 / 换排版后重复加的）就一起清掉，
   * 用户直觉是"这一页现在没有书签了"。
   */
  const toggleBookmark = useCallback((): void => {
    const view = viewRef.current
    const loc = locationRef.current
    if (!view || !loc.cfi) {
      showToast('书页还没定位好，稍等一下再试', 'bad')
      return
    }
    const onPage = currentPageMarks()
    if (onPage.length) {
      const ids = onPage.map((item) => item.id)
      void (async () => {
        try {
          await Promise.all(ids.map((id) => window.api.bookmarks.remove(id)))
          setBookmarks((list) => list.filter((item) => !ids.includes(item.id)))
          setLastAddedBookmarkId(null)
          showToast(ids.length > 1 ? `已取消这一页的 ${ids.length} 条书签` : '已取消这一页的书签', 'ok')
        } catch (error) {
          showToast(`取消书签失败：${error instanceof Error ? error.message : String(error)}`, 'bad')
        }
      })()
      return
    }

    const cfi = loc.cfi
    const excerpt = excerptAtCfi(view, cfi)
    void (async () => {
      try {
        const created = await window.api.bookmarks.create({
          bookId,
          cfi,
          fraction: loc.fraction,
          chapterIndex: loc.chapterIndex,
          chapterLabel: loc.chapterLabel,
          excerpt
        })
        setBookmarks((list) =>
          list.some((item) => item.id === created.id) ? list : [...list, created]
        )
        setLastAddedBookmarkId(created.id)
        showToast('已加书签；可在「目录」双击书签改名 / 写备注', 'ok')
      } catch (error) {
        showToast(`加书签失败：${error instanceof Error ? error.message : String(error)}`, 'bad')
      }
    })()
  }, [bookId, currentPageMarks, showToast])
  toggleBookmarkRef.current = toggleBookmark

  const updateBookmarkItem = useCallback(
    async (id: string, patch: BookmarkPatch): Promise<void> => {
      const updated = await window.api.bookmarks.update(id, patch)
      setBookmarks((list) => list.map((item) => (item.id === id ? updated : item)))
    },
    []
  )

  const deleteBookmarkItem = useCallback(
    async (id: string): Promise<void> => {
      await window.api.bookmarks.remove(id)
      setBookmarks((list) => list.filter((item) => item.id !== id))
      showToast('已删除书签', 'ok')
    },
    [showToast]
  )

  const jumpToBookmark = useCallback(
    async (item: Bookmark): Promise<void> => {
      const view = viewRef.current
      if (!view) return
      try {
        await view.goTo(item.cfi)
        playSettle()
      } catch {
        showToast('这条书签的位置已经在书里找不到了', 'bad')
      }
    },
    [playSettle, showToast]
  )

  /** 划词菜单里点「高亮 / 笔记」：把菜单里的精确锚点存库，再画到书上 */
  const saveHighlightFromMenu = useCallback(
    async (kind: 'highlight' | 'note'): Promise<void> => {
      if (!menu?.anchor) {
        showToast('没有取到可保存的位置，换个地方再试', 'bad')
        return
      }
      const anchor = menu.anchor
      closeMenu()
      // 同一段文字只留一条：先按起止 CFI 查重（CFI 一致就是同一段）
      const existing = highlights.find(
        (item) => item.cfiStart === anchor.cfiStart && item.cfiEnd === anchor.cfiEnd
      )
      if (existing) {
        if (kind === 'highlight') {
          showToast('这段已经高亮过了', 'info')
          return
        }
        // 已有带笔记的：不重复建，直接把面板定位到那一条
        if (existing.kind === 'note' || existing.note.trim()) {
          openNotesPanel(existing.id)
          showToast('这段已有笔记，已打开', 'info')
          return
        }
        // 已有纯高亮：就地升级成笔记，样式沿用外观里的默认笔记样式
        try {
          await updateHighlightItem(existing.id, { kind: 'note', style: appearance.noteStyle })
          openNotesPanel(existing.id)
          showToast('已把这段高亮升级成笔记', 'ok')
        } catch (error) {
          showToast(`保存失败：${error instanceof Error ? error.message : String(error)}`, 'bad')
        }
        return
      }
      try {
        const created = await window.api.highlights.create({
          bookId,
          kind,
          // 笔记用外观里设的默认色 / 样式；纯高亮保持琥珀 + 默认（下划线）
          color: kind === 'note' ? appearance.noteColor : 'amber',
          style: kind === 'note' ? appearance.noteStyle : undefined,
          cfiStart: anchor.cfiStart,
          cfiEnd: anchor.cfiEnd,
          quote: anchor.quote,
          prefix: anchor.prefix,
          suffix: anchor.suffix,
          chapterIndex: anchor.chapterIndex,
          chapterLabel: anchor.chapterLabel
        })
        // 极端情况下主进程可能返回"已存在的那一条"（渲染层 CFI 与库里没对齐）：
        // 按 id 替换而不是盲目 append，否则同一条会在列表里出现两次。
        setHighlights((list) =>
          list.some((item) => item.id === created.id)
            ? list.map((item) => (item.id === created.id ? created : item))
            : [...list, created]
        )
        setHighlightTick((tick) => tick + 1)
        if (kind === 'note') {
          openNotesPanel(created.id)
          showToast('已加笔记，在右侧面板里写内容', 'ok')
        } else {
          showToast('已高亮，可在「笔记」面板管理', 'ok')
        }
      } catch (error) {
        showToast(`保存失败：${error instanceof Error ? error.message : String(error)}`, 'bad')
      }
    },
    [
      menu,
      bookId,
      closeMenu,
      openNotesPanel,
      showToast,
      appearance,
      highlights,
      updateHighlightItem
    ]
  )

  /** 「笔记 ▸」→ 编辑笔记：关掉菜单，打开右侧笔记面板并定位到这一条 */
  const editAnnotationNote = useCallback((): void => {
    const annotation = menu?.annotation
    if (!annotation) return
    closeMenu()
    openNotesPanel(annotation.id)
  }, [menu, closeMenu, openNotesPanel])

  /** 「笔记 ▸」→ 换样式：改完关菜单并提示（笔记永远是 note 类型） */
  const setAnnotationStyle = useCallback(
    (style: HighlightStyle): void => {
      const annotation = menu?.annotation
      if (!annotation) return
      closeMenu()
      void updateHighlightItem(annotation.id, { kind: 'note', style })
        .then(() => showToast('已换样式', 'ok'))
        .catch((error) =>
          showToast(`修改失败：${error instanceof Error ? error.message : String(error)}`, 'bad')
        )
    },
    [menu, closeMenu, updateHighlightItem, showToast]
  )

  /** 子菜单 → 换颜色：笔记和高亮共用同一条逻辑 */
  const setAnnotationColor = useCallback(
    (color: HighlightColor): void => {
      const annotation = menu?.annotation
      if (!annotation) return
      closeMenu()
      void updateHighlightItem(annotation.id, { color })
        .then(() => showToast('已换颜色', 'ok'))
        .catch((error) =>
          showToast(`修改失败：${error instanceof Error ? error.message : String(error)}`, 'bad')
        )
    },
    [menu, closeMenu, updateHighlightItem, showToast]
  )

  /** 子菜单 → 删除笔记 / 取消高亮：删掉后关菜单并提示（文案由调用方给） */
  const removeAnnotation = useCallback(
    (message: string): void => {
      const annotation = menu?.annotation
      if (!annotation) return
      closeMenu()
      void deleteHighlightItem(annotation.id)
        .then(() => showToast(message, 'ok'))
        .catch((error) =>
          showToast(`删除失败：${error instanceof Error ? error.message : String(error)}`, 'bad')
        )
    },
    [menu, closeMenu, deleteHighlightItem, showToast]
  )

  const percent = Math.round(fraction * 100)
  const showPages = style.flow !== 'scrolled'
  const modifierLabel =
    interaction.sentenceModifier === 'Control' ? 'Ctrl' : interaction.sentenceModifier

  return (
    <div
      className={`reader${entering ? ' reader--entering' : ''}${
        leaving && fadeOnBack ? ' reader--leaving' : ''
      }`}
      data-theme={style.theme}
    >
      <header className="reader__bar">
        <button
          className="btn btn--ghost btn--small reader__back"
          onClick={requestBack}
          title={withKey('返回书库', 'escape')}
        >
          <Icon name="arrow-left" size={15} />
          书库
        </button>
        <div className="reader__heading">
          <span className="reader__title" title={title}>
            {title || '未命名'}
          </span>
          {chapter && (
            <span className="reader__chapter" title={chapter}>
              {chapter}
            </span>
          )}
        </div>
        <span className="reader__hint">
          悬停选词 · <kbd>{modifierLabel}</kbd> 选整句
          {interaction.paragraphSelection && (
            <>
              {' · '}
              <kbd>Ctrl+Shift</kbd> 选整段
            </>
          )}
          {' · '}点击出菜单
        </span>
        <div className="reader__actions">
          <button
            className={`btn btn--ghost btn--small${showSearch ? ' is-active' : ''}`}
            onClick={() => {
              setShowSearch((v) => !v)
              setShowToc(false)
              setShowSettings(false)
            }}
            title={withKey('全文搜索', 'search')}
          >
            <Icon name="search" size={14} />
            搜索
          </button>
          <button
            className={`btn btn--ghost btn--small${showNotes ? ' is-active' : ''}`}
            onClick={() => {
              setShowNotes((v) => !v)
              setShowToc(false)
              setShowSearch(false)
              setShowSettings(false)
            }}
            title="高亮与笔记"
          >
            <Icon name="note" size={14} />
            笔记
            {highlights.length > 0 && <span className="reader__badge">{highlights.length}</span>}
          </button>
          <button
            className={`btn btn--ghost btn--small${showToc ? ' is-active' : ''}`}
            onClick={() => {
              setShowToc((v) => !v)
              setShowSearch(false)
              setShowSettings(false)
            }}
            title={`目录与书签 · ${withKey('加 / 取消书签', 'bookmark')}`}
          >
            <Icon name="book" size={14} />
            目录
            {bookmarks.length > 0 && <span className="reader__badge">{bookmarks.length}</span>}
          </button>
          <button
            className={`btn btn--ghost btn--small${showSettings ? ' is-active' : ''}`}
            onClick={() => {
              setShowSettings((v) => !v)
              setShowSearch(false)
              setShowToc(false)
            }}
            title="排版"
          >
            <Icon name="settings" size={14} />
            排版
          </button>
          <button className="btn btn--ghost btn--small" onClick={() => openSettings()}>
            <Icon name="sparkles" size={14} />
            设置
          </button>
        </div>
      </header>

      <div className="reader__stage">
        <div className="reader__host" ref={hostRef} />

        {/* 双页摊开的书：中缝 + 两侧纸边 + 左右页码。只做覆盖，不参与排版 */}
        <div
          className={`reader__spread${spread && style.flow !== 'scrolled' ? ' is-ready' : ''}`}
          style={
            {
              '--spread-w': `${spread?.spreadWidth ?? 0}px`,
              '--spread-h': `${spread?.height ?? 0}px`,
              '--spread-top': `${spread?.top ?? 0}px`,
              '--page-w': `${spread?.pageWidth ?? 0}px`
            } as React.CSSProperties
          }
          aria-hidden="true"
        >
          {spread && spread.columns === 2 && (
            <>
              <span className="reader__spread-gutter" />
              <span className="reader__spread-edge reader__spread-edge--left" />
              <span className="reader__spread-edge reader__spread-edge--right" />
            </>
          )}
          <span
            className={`reader__folio reader__folio--left${
              spread && spread.columns === 1 ? ' reader__folio--single' : ''
            }`}
          >
            <b key={`l${pageState.left}`}>{pageState.left}</b>
          </span>
          {spread && spread.columns === 2 && (
            <span className="reader__folio reader__folio--right">
              <b key={`r${pageState.right}`}>{pageState.right}</b>
            </span>
          )}
          {/* 有书签的这一屏，右上角垂一条丝带（颜色 = 书签颜色）；纯装饰，不挡点击 */}
          {pageMarks.length > 0 && style.flow !== 'scrolled' && (
            <span className={`reader__mark reader__mark--${pageMarks[0].color}`} />
          )}
        </div>

        {/* 左右翻页键：贴在书页两侧的窄条，鼠标停上去才亮起来。
            滚动模式没有"页"，和页脚翻页键一样藏掉；开关在排版面板里。 */}
        {ready && !error && style.pageButtons && style.flow !== 'scrolled' && (
          <>
            <button
              className="reader__page-btn reader__page-btn--prev"
              onClick={() => step(-1)}
              title={withKey('上一页', 'prev')}
              aria-label="上一页"
            >
              <Icon name="arrow-left" size={18} />
            </button>
            <button
              className="reader__page-btn reader__page-btn--next"
              onClick={() => step(1)}
              title={withKey('下一页', 'next')}
              aria-label="下一页"
            >
              <Icon name="arrow-right" size={18} />
            </button>
          </>
        )}

        {/* 翻页覆盖层；内容由 PageTurnPlayer 在翻页时创建 */}
        <div className="reader__turn-layer" ref={turnLayerRef} aria-hidden="true" />

        {!ready && !error && (
          <div className="reader__overlay reader__overlay--loading">
            <BrandMark size={58} variant="tile" animated />
            <p className="reader__overlay-title">正在打开书页</p>
            <span className="reader__loader" aria-hidden="true">
              <i />
            </span>
          </div>
        )}
        {error && (
          <div className="reader__overlay reader__overlay--error">
            <span className="reader__overlay-icon">
              <Icon name="alert" size={24} />
            </span>
            <p className="reader__overlay-title">这本书打不开</p>
            <p className="reader__error-detail">{error}</p>
            <button className="btn" onClick={requestBack}>
              <Icon name="arrow-left" size={14} />
              返回书库
            </button>
          </div>
        )}

        {showToc && (
          <aside className="panel panel--left">
            <div className="panel__header">
              <span className="panel__heading">
                <Icon name="book" size={14} />
                目录
              </span>
              <span className="toc__head-actions">
                <button
                  className={`btn btn--ghost btn--small${pageMarks.length ? ' is-active' : ''}`}
                  onClick={toggleBookmark}
                  disabled={!ready}
                  title={
                    !ready
                      ? '书页还没就绪'
                      : pageMarks.length
                        ? '取消这一页的书签'
                        : '在当前位置加书签'
                  }
                >
                  <Icon name="bookmark" size={13} />
                  {pageMarks.length ? '取消书签' : '书签'}
                </button>
                <button className="btn btn--ghost btn--small" onClick={() => setShowToc(false)}>
                  关闭
                </button>
              </span>
            </div>
            <div className="panel__body">
              {/* 书签嵌在章节节点下面（章节 → 该书签），不是另开一块列表 */}
              <TocTree
                items={toc}
                bookmarks={bookmarks}
                activeLabel={chapter}
                highlightId={lastAddedBookmarkId}
                onJumpChapter={openTocEntry}
                onJumpBookmark={(item) => void jumpToBookmark(item)}
                onUpdateBookmark={updateBookmarkItem}
                onDeleteBookmark={deleteBookmarkItem}
              />
            </div>
          </aside>
        )}

        {showSearch && (
          <SearchPanel
            view={viewRef.current}
            onClose={() => setShowSearch(false)}
            onJumped={() => setShowSearch(false)}
          />
        )}

        {showSettings && (
          <aside className="panel panel--right">
            <div className="panel__header">
              <span className="panel__heading">
                <Icon name="settings" size={14} />
                排版
              </span>
              <button className="btn btn--ghost btn--small" onClick={() => setShowSettings(false)}>
                关闭
              </button>
            </div>
            <div className="panel__body">
              <div className="setting">
                <span className="setting__label">字号</span>
                <div className="setting__control">
                  <button
                    className="btn btn--small"
                    onClick={() =>
                      setStyle((s) => ({ ...s, fontSize: Math.max(12, s.fontSize - 1) }))
                    }
                  >
                    A−
                  </button>
                  <span className="setting__value">{style.fontSize}px</span>
                  <button
                    className="btn btn--small"
                    onClick={() =>
                      setStyle((s) => ({ ...s, fontSize: Math.min(32, s.fontSize + 1) }))
                    }
                  >
                    A+
                  </button>
                </div>
              </div>

              <div className="setting">
                <span className="setting__label">行距</span>
                <div className="setting__control">
                  <button
                    className="btn btn--small"
                    onClick={() =>
                      setStyle((s) => ({
                        ...s,
                        lineHeight: Math.max(1.2, Math.round((s.lineHeight - 0.1) * 10) / 10)
                      }))
                    }
                  >
                    A−
                  </button>
                  <span className="setting__value">{style.lineHeight.toFixed(1)}</span>
                  <button
                    className="btn btn--small"
                    onClick={() =>
                      setStyle((s) => ({
                        ...s,
                        lineHeight: Math.min(2.4, Math.round((s.lineHeight + 0.1) * 10) / 10)
                      }))
                    }
                  >
                    +
                  </button>
                </div>
              </div>

              <div className="setting">
                <span className="setting__label">段距</span>
                <div className="setting__control">
                  <button
                    className="btn btn--small"
                    onClick={() =>
                      setStyle((s) => ({
                        ...s,
                        paragraphSpacing: Math.max(0, Math.round((s.paragraphSpacing - 0.1) * 10) / 10)
                      }))
                    }
                  >
                    A−
                  </button>
                  <span className="setting__value">
                    {style.paragraphSpacing === 0 ? '书' : style.paragraphSpacing.toFixed(1)}
                  </span>
                  <button
                    className="btn btn--small"
                    onClick={() =>
                      setStyle((s) => ({
                        ...s,
                        paragraphSpacing: Math.min(2, Math.round((s.paragraphSpacing + 0.1) * 10) / 10)
                      }))
                    }
                  >
                    +
                  </button>
                </div>
              </div>

              <div className="setting">
                <span className="setting__label">中文字体</span>
                <div className="setting__control setting__control--wrap">
                  {FONTS.map((font) => (
                    <button
                      key={font.key}
                      className={`btn btn--small font-option font-option--${font.key}${style.fontFamily === font.key ? ' is-active' : ''}`}
                      onClick={() => setStyle((s) => ({ ...s, fontFamily: font.key }))}
                    >
                      {font.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting">
                <span className="setting__label">英文字体</span>
                <div className="setting__control setting__control--wrap">
                  {LATIN_FONT_OPTIONS.map((font) => (
                    <button
                      key={font.value}
                      className={`btn btn--small font-option font-option--latin-${font.value}${style.latinFont === font.value ? ' is-active' : ''}`}
                      onClick={() => setStyle((s) => ({ ...s, latinFont: font.value }))}
                    >
                      {font.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting">
                <span className="setting__label">主题</span>
                <div className="setting__control setting__control--wrap">
                  {THEMES.map((theme) => (
                    <button
                      key={theme.key}
                      className={`btn btn--small theme-option theme-option--${theme.key}${style.theme === theme.key ? ' is-active' : ''}`}
                      onClick={() => {
                        // 主题的唯一真源是全局 appearance；本地 style 只做即时镜像，
                        // 保存失败时 appearance 会回滚并再把 style 同步回来。
                        void setAppearanceTheme(theme.key)
                        setStyle((s) => (s.theme === theme.key ? s : { ...s, theme: theme.key }))
                      }}
                    >
                      <span className={`theme-option__swatch theme-option__swatch--${theme.key}`} />
                      {theme.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting">
                <span className="setting__label">翻页方式</span>
                <div className="setting__control">
                  <button
                    className={`btn btn--small${style.flow === 'paginated' ? ' is-active' : ''}`}
                    onClick={() => setStyle((s) => ({ ...s, flow: 'paginated' }))}
                  >
                    翻页
                  </button>
                  <button
                    className={`btn btn--small${style.flow === 'scrolled' ? ' is-active' : ''}`}
                    onClick={() => setStyle((s) => ({ ...s, flow: 'scrolled' }))}
                  >
                    滚动
                  </button>
                </div>
              </div>

              {/* 双页显示：滚动模式没有"屏"的概念，三档都禁用（和翻页动画一样） */}
              <div className="setting">
                <span className="setting__label">双页显示</span>
                <div className="setting__control setting__control--wrap">
                  {SPREAD_MODES.map((mode) => (
                    <button
                      key={mode.key}
                      className={`btn btn--small${style.spread === mode.key ? ' is-active' : ''}`}
                      onClick={() => setStyle((s) => ({ ...s, spread: mode.key }))}
                      disabled={style.flow === 'scrolled'}
                      title={mode.hint}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting">
                <span className="setting__label">翻页动画</span>
                <div className="setting__control setting__control--wrap">
                  {TURN_MODES.map((mode) => (
                    <button
                      key={mode.key}
                      className={`btn btn--small${style.pageTurn === mode.key ? ' is-active' : ''}`}
                      onClick={() => setStyle((s) => ({ ...s, pageTurn: mode.key }))}
                      disabled={style.flow === 'scrolled'}
                      title={mode.hint}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting">
                <span className="setting__label">左右翻页键</span>
                <div className="setting__control">
                  <button
                    className={`btn btn--small${style.pageButtons ? ' is-active' : ''}`}
                    onClick={() => setStyle((s) => ({ ...s, pageButtons: !s.pageButtons }))}
                    disabled={style.flow === 'scrolled'}
                    title="书页左右两侧的上一页 / 下一页按钮"
                  >
                    {style.pageButtons ? '开' : '关'}
                  </button>
                </div>
              </div>

              <div className="setting">
                <span className="setting__label">两端对齐</span>
                <div className="setting__control">
                  <button
                    className={`btn btn--small${style.justify ? ' is-active' : ''}`}
                    onClick={() => setStyle((s) => ({ ...s, justify: !s.justify }))}
                  >
                    {style.justify ? '开' : '关'}
                  </button>
                </div>
              </div>
            </div>
          </aside>
        )}

        {showNotes && (
          <NotesPanel
            bookId={bookId}
            bookTitle={title}
            highlights={highlights}
            focusId={notesFocusId}
            onFocusConsumed={() => setNotesFocusId(null)}
            onClose={() => setShowNotes(false)}
            onUpdate={updateHighlightItem}
            onDelete={deleteHighlightItem}
            onJump={(item) => void jumpToHighlight(item)}
          />
        )}

        {aiTarget && (
          <AiPanel
            bookId={bookId}
            cfi={aiTarget.cfi}
            text={aiTarget.text}
            word={aiTarget.word}
            mode={aiTarget.mode}
            contextBefore={aiTarget.before}
            contextAfter={aiTarget.after}
            bookTitle={title}
            fontSize={style.aiFontSize}
            onFontSize={(next) => setStyle((s) => ({ ...s, aiFontSize: next }))}
            onWordMenu={openAiWordMenu}
            onClose={closeAi}
            onOpenSettings={() => openSettings('model')}
          />
        )}

        {menu && (
          <SelectionMenu
            x={menu.x}
            y={menu.y}
            unit={menu.unit}
            text={menu.text}
            canLookup={Boolean(menu.word) && !hasCjk(menu.word ?? '')}
            lookupNote={menu.word && hasCjk(menu.word) ? '中文词' : '仅单词'}
            onClose={closeMenu}
            onLookup={() => void lookupInEudic()}
            onAddWord={() => void addToEudic()}
            onAskAi={sendToAi}
            onHighlight={() => void saveHighlightFromMenu('highlight')}
            onNote={() => void saveHighlightFromMenu('note')}
            annotation={menu.annotation}
            onEditNote={editAnnotationNote}
            onDeleteNote={() => removeAnnotation('已删除笔记')}
            onSetStyle={setAnnotationStyle}
            onSetColor={setAnnotationColor}
            onClearHighlight={() => removeAnnotation('已取消高亮')}
            onCopy={() => void copyFromMenu()}
            onSpeak={speakFromMenu}
          />
        )}
      </div>

      {ttsPlayback && (
        <TtsBar
          phase={ttsPlayback.phase}
          wordIndex={ttsPlayback.wordIndex}
          wordCount={ttsPlayback.wordCount}
          engine={ttsPlayback.engine}
          onToggle={toggleTts}
          onStop={stopTts}
        />
      )}

      {showAiSettings && (
        <SettingsDialog
          initialTab={settingsTab}
          theme={style.theme}
          onClose={() => {
            setShowAiSettings(false)
            setSettingsTab('appearance')
            refreshInteraction()
            refreshShortcuts()
          }}
        />
      )}

      {toast && <Toast toast={toast} onClose={closeToast} />}

      <footer className="reader__foot">
        <button
          className="btn btn--ghost btn--icon reader__nav"
          onClick={() => step(-1)}
          title={withKey('上一页', 'prev')}
          aria-label={withKey('上一页', 'prev')}
        >
          <Icon name="arrow-left" size={16} />
        </button>
        <div className="reader__progress">
          <input
            className="reader__slider"
            type="range"
            min={0}
            max={1}
            step={0.001}
            value={fraction}
            style={{ '--fill': `${Math.min(100, Math.max(0, fraction * 100))}%` } as React.CSSProperties}
            onChange={(e) => jumpTo(Number(e.target.value))}
            aria-label="阅读进度"
          />
        </div>
        {/* 右下角：第几页 / 共几页 + 百分比。
            摊开时显示「第 21–22 页」，单页时只有"第 21 页"。
            总页数要等后台逐章排完才准，没算完先只显示当前页，避免给出错的数字。 */}
        {showPages && (
          <span className="reader__pages" aria-label="页码">
            第{' '}
            <b key={`l${pageState.left}`} className="reader__page-num">
              {pageState.left}
            </b>
            {pageState.right !== pageState.left && (
              <>
                –
                <b key={`r${pageState.right}`} className="reader__page-num">
                  {pageState.right}
                </b>
              </>
            )}
            {pageState.total ? ` / ${pageState.total} 页` : ' 页'}
            {pageState.measuring && !pageState.total && (
              <em className="reader__pages-tip"> · 计算页数…</em>
            )}
          </span>
        )}
        <span className="reader__percent">
          {percent}
          <em>%</em>
        </span>
        <button
          className="btn btn--ghost btn--icon reader__nav"
          onClick={() => step(1)}
          title={withKey('下一页', 'next')}
          aria-label={withKey('下一页', 'next')}
        >
          <Icon name="arrow-right" size={16} />
        </button>
      </footer>
    </div>
  )
}
