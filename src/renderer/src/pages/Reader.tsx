import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DEFAULT_FREE_TRANSLATE, DEFAULT_INTERACTION, DEFAULT_READER_STYLE } from '@core/types'
import type {
  Bookmark,
  BookmarkPatch,
  CardCreateInput,
  CompanionAction,
  CompanionOccurrencesSnapshot,
  CompanionPayload,
  FreeTranslateConfig,
  Highlight,
  HighlightColor,
  HighlightPatch,
  HighlightStyle,
  InteractionSettings,
  ReaderStyle,
  ReaderTheme,
  SelectionUnit
} from '@core/types'
import { clamp } from '@core/utils'
import { resolveDocumentLang } from '@core/epub/style'
import { cleanAiTerm, resolveSourceSentenceForTerm } from '@core/ai/terms'
import {
  createPanelHistory,
  getPanelHistoryNavInfo,
  pushPanelHistory,
  stepPanelHistory,
  type PanelHistoryState
} from '@core/panel-history'
import {
  createReadingHistory,
  getReadingHistoryNavInfo,
  recordReadingJump,
  stepReadingHistory,
  type ReadingHistoryEntry,
  type ReadingHistoryState
} from '@core/readingHistory'
import { classifyMainCardKind, classifySelectionKind } from '@core/text/cardKind'
import { ensureParentLatinFont } from '../lib/reader-fonts'
import { getAppearanceSnapshot, useAppearance } from '../lib/appearance'
import { createFoliateView, guardRendererAgainstEarlyRender, textOf, tocLabel } from '../lib/foliate'
import { isInteractiveInputFocused } from '../lib/dom-utils'
import type { FoliateRenderer, FoliateViewElement, RelocateDetail, TocItem } from '../lib/foliate'
import {
  clearEncounterHint as clearEncounterHintInDocument,
  extractEncounterPage,
  findEncounterMatchAtPoint,
  normalizeEncounterWord,
  paintEncounterMatches as paintEncounterMatchesInDocument,
  type EncounterPaintedMatch
} from '../lib/encounter'
import {
  excerptAtCfi,
  marksOnPage,
  paintSentenceBookmarksForView,
  sentenceEndAnchorForSelection,
  sentenceEndAnchorFromRange
} from '../lib/bookmarks'
import {
  bindingFromEvent,
  formatBinding,
  matchShortcut,
  sameBinding
} from '@core/shortcuts'
import type { ShortcutAction } from '@core/shortcuts'
import { hydrateShortcuts, useShortcuts } from '../lib/shortcuts-store'
import { useConfirmDialog } from '../components/ConfirmModal'
import {
  applyStoredHighlights,
  captureAnchorText,
  cfiPointsFromRange,
  clearStoredHighlights,
  searchQuoteInDocument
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
  offsetOfRangeStart,
  paintHoverInk,
  paintSelectionInk,
  rangeFromOffsets,
  sentenceOffsetAtPoint,
  setNamedHighlight,
  snapshotSelection,
  stripEntryDecorations,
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
import {
  occurrenceCfi,
  getBookOccurrences,
  resolveOccurrencePosition
} from '../lib/dict-occurrences'
import type { BookOccurrences, DictOccurrence, OccurrencePosition } from '../lib/dict-occurrences'
import { findSentenceAt, normalizeWhitespace } from '@core/text/sentence'
import {
  PageTurnPlayer,
  captureStage,
  nextPaint,
  prefersReducedMotion,
  releaseTurnTexture
} from '../lib/page-turn'
import type { CurlDragController, TurnSnapshot, TurnTexture } from '../lib/page-turn'
import { prewarmPageCurlGl } from '../lib/page-curl'
import { rasterizePageSurface, rasterizeSpreadHalf } from '../lib/page-raster'
import { createReaderProgressStore } from '../lib/reader-progress-store'
import { useReaderTts } from '../lib/use-reader-tts'
import type { DragOutAnchor } from '../lib/use-floating-panel'
import {
  ALT_HOVER_GLOSS_DELAY,
  HOVER_GLOSS_RENDER_TIMEOUT,
  HOVER_LOOKUP_DELAY,
  OCCURRENCE_HIGHLIGHT,
  PAGE_MEASURE_DELAY,
  PIN_MIN_WIDTH,
  PIN_REFLOW_RELOCATES,
  QUICK_ADD_BADGE_MS,
  SAVE_DELAY,
  STYLE_SAVE_DELAY,
  TAP_PREV_ZONE,
  TOUCH_SELECT_DELAY,
  WHEEL_CHAIN_GAP_MS,
  WHEEL_IDLE_RESET_MS,
  WHEEL_TURN_LOCK_MS,
  WHEEL_TURN_PX,
  blockTextRange,
  buildReviewCardInput,
  clearOccurrenceHighlight,
  consumeReaderPrefetch,
  createScrollBoundaryState,
  ensureOccurrenceHighlightStyle,
  fileFromBookBytes,
  findAnnotationByRange,
  glossBlockKey,
  glossWindowRect,
  isCoarsePointer,
  layoutKey,
  locateInContext,
  primeReaderOpen,
  rangeForCfi,
  readerCssFor,
  resetScrollBoundaryState,
  resolveChapterMarkers,
  stepScrollBoundary,
  willCrossSection,
  type AiTarget,
  type ChapterMarker,
  type DictTarget,
  type HoverPoint,
  type MenuState,
  type ModifierState,
  type PinnedPanel,
  type ReaderProps,
  type ResolvedSelection
} from '../lib/reader-helpers'
export { primeReaderOpen }
import AiPanel from '../components/AiPanel'
import SearchPanel from '../components/SearchPanel'
import NotesPanel from '../components/NotesPanel'
import TocTree from '../components/TocTree'
import type { AiWordHit } from '../components/AiPanel'
import type { AiLookupAnchor, AiReviewTermRequest } from '../components/AiMarkdownView'
import SelectionMenu from '../components/SelectionMenu'
import DictPanel from '../components/DictPanel'
import HoverGloss from '../components/HoverGloss'
import type { HoverGlossTarget } from '../components/HoverGloss'
import ReviewPreviewDialog from '../components/ReviewPreviewDialog'
import SettingsDialog from '../components/SettingsDialog'
import type { SettingsTab } from '../components/SettingsDialog'
import Toast from '../components/Toast'
import type { ToastKind, ToastState } from '../components/Toast'
import { TtsBar } from '../components/TtsBar'
import ReaderTopBar from '../components/reader/ReaderTopBar'
import ReaderSpreadOverlay from '../components/reader/ReaderSpreadOverlay'
import ReaderTypographyPanel from '../components/reader/ReaderTypographyPanel'
import ReaderFooter, { type QuickAddBadgeState } from '../components/reader/ReaderFooter'
import { Icon } from '../components/Icon'
import { BrandMark } from '../components/Brand'
import '../styles/reader.css'
import '../styles/ai.css'
import '../styles/menu.css'
import '../styles/toast.css'

export default function Reader({
  bookId,
  deferOpenMs = 0,
  entering = false,
  leaving = false,
  fadeOnBack = true,
  initialJump,
  backLabel,
  onBack,
  onReady
}: ReaderProps): React.JSX.Element {
  /** 全局外观：主题的唯一真源在 appearance store（书库/设置/阅读器共用） */
  const appearance = useAppearance()
  const hostRef = useRef<HTMLDivElement | null>(null)
  const deferOpenRef = useRef(deferOpenMs)
  deferOpenRef.current = deferOpenMs
  const initialJumpRef = useRef(initialJump)
  initialJumpRef.current = initialJump
  /** 从复习「回书中原位」临时跳回早期章节时，不覆盖读者原本的主线阅读进度 */
  const preserveProgressRef = useRef(Boolean(initialJump))
  preserveProgressRef.current = Boolean(initialJump)
  /** #9 临时高亮当前处于激活状态：用户手动翻页后自动撤掉 */
  const reviewHighlightActiveRef = useRef(false)
  const viewRef = useRef<FoliateViewElement | null>(null)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingRef = useRef<{ cfi: string | null; fraction: number } | null>(null)

  const [title, setTitle] = useState('')
  const [chapter, setChapter] = useState('')
  const [toc, setToc] = useState<TocItem[]>([])
  const [chapterMarkers, setChapterMarkers] = useState<ChapterMarker[]>([])
  const [style, setStyle] = useState<ReaderStyle>(DEFAULT_READER_STYLE)
  const progressStore = useMemo(() => createReaderProgressStore(), [])
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showToc, setShowToc] = useState(false)
  const [showSearch, setShowSearch] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [showAiSettings, setShowAiSettings] = useState(false)
  const [isFullScreen, setIsFullScreen] = useState(false)
  const isFullScreenRef = useRef(false)
  isFullScreenRef.current = isFullScreen
  const [readingHistory, setReadingHistory] = useState<ReadingHistoryState>(() =>
    createReadingHistory()
  )
  const readingHistoryRef = useRef(readingHistory)
  readingHistoryRef.current = readingHistory
  /** 发起目录/搜索/书签/高亮/链接等非顺序跳转前暂存的出发位，等 relocate 落地后压入跳转历史 */
  const pendingJumpFromRef = useRef<ReadingHistoryEntry | null>(null)
  /** 正在执行跳转历史的前进/后退，避免 relocate 把此次跳转再当成新跳转入栈 */
  const navigatingReadingHistoryRef = useRef(false)
  const navigateReadingHistoryRef = useRef<(delta: -1 | 1) => boolean>(() => false)
  const adjustFontSizeRef = useRef<(delta: number | 'reset') => void>(() => {})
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
  const toggleBookmarkRef = useRef<(fromShortcut?: boolean) => void>(() => {})
  /** 给稳定的键盘监听用的「一键收入复习」入口（菜单 / Alt 气泡两种取词来源） */
  const quickAddRef = useRef<() => void>(() => {})
  /** 全局快捷键表：与设置页、复习页、查词页实时同步 */
  const shortcuts = useShortcuts()
  const shortcutsRef = useRef(shortcuts)
  shortcutsRef.current = shortcuts
  /** 查词面板 / AI 面板 / 划词菜单 / 朗读条的全局发音快捷键入口 */
  const dictSpeechRef = useRef<{ speakWord: () => void } | null>(null)
  const aiSpeechRef = useRef<{ speakWord: () => void; speakSentence: () => void } | null>(null)
  const toggleTtsRef = useRef<() => void>(() => {})
  const speakMenuHotkeyRef = useRef<(kind: 'word' | 'sentence') => boolean>(() => false)

  /** 设置弹窗关掉后兜底重读一次：确保键位变更后立即可用 */
  const refreshShortcuts = useCallback(() => {
    void hydrateShortcuts()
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
  const pulseBookmarkIdRef = useRef<string | null>(null)
  const pulseBookmarkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 新建笔记后要直接进入编辑态的那一条 */
  const [notesFocusId, setNotesFocusId] = useState<string | null>(null)
  /** 当前章节在 spine 里的下标（高亮只画当前章） */
  const [locationIndex, setLocationIndex] = useState(0)
  /** +1 时重画一次高亮（换章 / 文档重载 / 新建后） */
  const [highlightTick, setHighlightTick] = useState(0)
  /** 打开设置弹窗时停在哪个分类：默认「界面」；加词缺授权码时直接落到「词典配置」 */
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('appearance')
  const [aiTarget, setAiTarget] = useState<AiTarget | null>(null)
  const aiTargetRef = useRef<AiTarget | null>(null)
  aiTargetRef.current = aiTarget
  /** 本地查词弹窗：查的词 + 从哪个点弹出；null 表示弹窗关着 */
  const [dictTarget, setDictTarget] = useState<DictTarget | null>(null)
  const dictTargetRef = useRef<DictTarget | null>(null)
  dictTargetRef.current = dictTarget
  /** 侧边固定 / 伴读独立窗的统一查询历史（查词 + AI 精读 + 句子翻译） */
  type PanelHistoryEntry =
    | { kind: 'dict'; target: DictTarget }
    | { kind: 'ai'; target: AiTarget }
  const [panelHistory, setPanelHistory] = useState<PanelHistoryState<PanelHistoryEntry>>(() =>
    createPanelHistory<PanelHistoryEntry>()
  )
  const panelHistoryRef = useRef(panelHistory)
  panelHistoryRef.current = panelHistory
  const recordAiHistoryRef = useRef<(target: AiTarget) => void>(() => {})
  const navigatePanelHistoryRef = useRef<(delta: -1 | 1) => boolean>(() => false)
  /** 独立伴读窗口：查词、AI 精读与普通机翻共用一个外部独立小窗 */
  const companionSupported = Boolean(window.api.companion?.isSupported?.())
  const [companionDetached, setCompanionDetached] = useState(false)
  const companionDetachedRef = useRef(false)
  companionDetachedRef.current = companionDetached
  const [companionKind, setCompanionKind] = useState<'dict' | 'ai' | null>(null)
  const companionKindRef = useRef<'dict' | 'ai' | null>(null)
  companionKindRef.current = companionKind
  const dictDetached = companionDetached && companionKind === 'dict'
  const aiDetached = companionDetached && companionKind === 'ai'
  const dictDetachedRef = useRef(false)
  dictDetachedRef.current = dictDetached
  const aiDetachedRef = useRef(false)
  aiDetachedRef.current = aiDetached
  /** 后台 occurrence 索引刷新计数器：用于同步最新出现次数到独立伴读窗 */
  const [occTick, setOccTick] = useState(0)
  /** 右侧固定分栏用户自定义宽度（px）；null 表示使用默认响应式宽度 */
  const [dockWidth, setDockWidth] = useState<number | null>(() => {
    try {
      const raw = localStorage.getItem('glide.reader.dock-width')
      const n = raw ? Number(raw) : NaN
      return Number.isFinite(n) && n >= 270 && n <= 680 ? Math.round(n) : null
    } catch {
      return null
    }
  })
  const [dockResizing, setDockResizing] = useState(false)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const dockRef = useRef<HTMLDivElement | null>(null)
  const dockResizeRef = useRef<{
    pointerId: number
    startX: number
    startWidth: number
    maxWidth: number
  } | null>(null)
  /** 免费机器翻译配置与自定义 AI Key 状态（决定修饰键+左键直接翻译还是问 AI） */
  const [freeTranslate, setFreeTranslate] = useState<FreeTranslateConfig>(DEFAULT_FREE_TRANSLATE)
  const freeTranslateRef = useRef<FreeTranslateConfig>(DEFAULT_FREE_TRANSLATE)
  freeTranslateRef.current = freeTranslate
  const [aiHasKey, setAiHasKey] = useState(false)
  const aiHasKeyRef = useRef(false)
  aiHasKeyRef.current = aiHasKey
  /** 当前查词面板是否固定停靠在右侧分栏（手动固定或开启了放置查词） */
  const dictPinnedRef = useRef(false)
  /** 右侧停靠分栏此刻是否打开 */
  const dockOpenRef = useRef(false)
  /** 抽屉/弹窗/划词菜单/笔记或 AI 面板开着时暂停放置查词，避免抢占当前任务 */
  const hoverLookupBlockedRef = useRef(false)
  /** 本机有没有词库文件：浏览器版没有，菜单里就不显示「查词（本地）」 */
  const [dictReady, setDictReady] = useState(false)
  /** dictReady 的 ref 副本：Alt 气泡的计时器/事件回调读不到最新 state，用它前置短路（无词库不冒气泡） */
  const dictReadyRef = useRef(false)
  /** 当前环境有没有复习系统：浏览器 没有 SQLite → 不显示「加入复习」 */
  const [reviewReady, setReviewReady] = useState(false)
  /** 「本书出现 N 次」索引：打开查词面板时后台建，按 bookId 缓存（lib/dict-occurrences） */
  const [occurrences, setOccurrences] = useState<BookOccurrences | null>(null)
  // ---- 大屏右侧固定分栏（item 8）----
  /**
   * 开关存在 AppearanceSettings.pinPanels（默认关），和主题 / 笔记样式一样由
   * 外观 store 统一读写：设置页保存后 emit，这里订阅同一个 store 立刻生效。
   */
  /** 窗口够不够宽：>= 1200px 才有「固定到右侧」按钮（窄屏保持原来的浮窗行为） */
  const [pinWideEnough, setPinWideEnough] = useState(
    () => typeof window !== 'undefined' && window.innerWidth >= PIN_MIN_WIDTH
  )
  /** 当前停靠的面板：同一时间最多一个 */
  const [pinnedPanel, setPinnedPanel] = useState<PinnedPanel | null>(null)
  /** iframe / 键盘监听只在挂载时建一次，停靠状态走 ref 读最新值 */
  const pinnedPanelRef = useRef<PinnedPanel | null>(null)
  pinnedPanelRef.current = pinnedPanel
  /** Esc 监听只建一次：通过 ref 先收停靠的面板（返回是否真的收了东西） */
  const closePinnedRef = useRef<() => boolean>(() => false)
  /**
   * 停靠切换自己的重排还没落地：这一段里的 relocate 不算翻页。
   *
   * 实测（隔离 profile + CDP 记录 relocate）：一次「取消固定」会连发多条 relocate，
   * 先一条**旧 CFI**，紧接着一条**新 CFI**（阅读位置被重新锚到新页首），后面是该 CFI 的重复。
   * 也就是说重排后 CFI 真的会变，光比 CFI 判不出来；这里再叠一个只覆盖紧随 1–2 次
   * 重排的计数窗口（不是墙钟时间）。用户自己翻页时（turnPage）先清零，不会被误吞。
   */
  const pinReflowPendingRef = useRef(0)
  /** 上一条 relocate 的签名（CFI + 章节 + 进度）：同一条事件会重复回调，重复的不算翻页 */
  const lastRelocateSigRef = useRef('')
  /** 开关打开且窗口够宽：两个条件同时满足才允许停靠 */
  const pinEnabled = appearance.pinPanels && pinWideEnough
  const pinEnabledRef = useRef(pinEnabled)
  pinEnabledRef.current = pinEnabled
  /** 「本书出现」跳转前的阅读位置：非 null 表示可以「回到原处」 */
  const bookJumpRef = useRef<{ cfi: string | null; fraction: number } | null>(null)
  /** 已经停在某个出现位置上：面板里给「回到原处」，Esc 也先回原位 */
  const [jumpedOccurrence, setJumpedOccurrence] = useState<{ label: string } | null>(null)
  /** 正在做「本书出现」的跳转 / 返回：这段时间的 relocate 不关查词面板 */
  const occurrenceNavRef = useRef(false)
  /** 跳转本身还在进行：挡住连点（连点会并发 goTo，落点互相打架） */
  const occurrenceJumpingRef = useRef(false)
  /** Esc 回到原处的稳定入口（onKeydown 只建一次，读 ref 拿最新闭包） */
  const returnJumpRef = useRef<() => void>(() => {})
  /** 墨迹选中层所在的书页 document；关闭菜单/换页时要清掉 */
  const inkDocRef = useRef<Document | null>(null)
  /** 修饰键按住状态（Shift/Alt/Ctrl 三份：设置里可以换用哪个键） */
  const modifierDownRef = useRef<ModifierState>({ shift: false, alt: false, control: false })
  /** 上一次已经应用到书页的样式，用来区分"首次挂载"和"用户真的改了设置" */
  const appliedStyleRef = useRef<ReaderStyle | null>(null)
  /** 「再遇见加成」上一次真发过请求的 CFI：同一页重排（改字号/主题）不重复发 */
  const encounterCfiRef = useRef<string | null>(null)
  /** 连续翻页去抖：只算最后停稳的那一页，中间掠过的页不各发一次 */
  const encounterTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 当前页命中的在学词形（小写）：正文虚线下划线与「点词直接查词」共用这一份 */
  const encounterWordsRef = useRef<Set<string>>(new Set())
  /** 当前页已画出虚线的完整命中列表（含单词与多词词组 Range，供点击与悬停命中测试） */
  const encounterMatchesRef = useRef<EncounterPaintedMatch[]>([])
  /** 当前页「再遇见」结果缓存：同页重排（改字号/主题）只补画，不重复请求 */
  const encounterLemmasRef = useRef<{ cfi: string; lemmas: string[] } | null>(null)
  /** 「再遇见」异步请求序号：防止旧请求晚回覆盖新收词后的下划线 */
  const encounterReqSeqRef = useRef(0)
  /** 新收一个词后立刻作废当前页缓存、重扫一次：刚加入的词要马上在正文里认出来 */
  const refreshEncounterRef = useRef<() => void>(() => {})
  /** Alt 悬停微型释义（可优化项 1）：气泡目标、计时器与当前词 key */
  const [hoverGlossTarget, setHoverGlossTarget] = useState<HoverGlossTarget | null>(null)
  const hoverGlossTargetRef = useRef<HoverGlossTarget | null>(null)
  const hoverGlossTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hoverGlossKeyRef = useRef<string | null>(null)
  /** 气泡渲染看门狗：target 给了但 HoverGloss 没画出来（查词失败）时收掉 target/key（R3-F2） */
  const hoverGlossWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** Esc 监听只建一次：通过 ref 收起气泡（返回是否真的收了东西） */
  const dismissHoverGlossRef = useRef<() => boolean>(() => false)
  /** 放置查词（hoverLookup）：鼠标停词触发右侧固定词典卡片 */
  const hoverLookupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hoverLookupPendingKeyRef = useRef<string | null>(null)
  const hoverLookupActiveKeyRef = useRef<string | null>(null)
  const hoverLookupDismissedKeyRef = useRef<string | null>(null)
  const hoverReflowCheckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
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
  const turnSeqRef = useRef(0)
  const pendingNavRef = useRef<(() => Promise<unknown>) | null>(null)
  const navQueueRef = useRef<Promise<unknown>>(Promise.resolve())
  /** 连翻队列：一次点击一条请求，由 pumpTurnQueue 串行起翻，多张纸页可以同时在翻 */
  const turnQueueRef = useRef<Array<{ dir: 1 | -1; grabY?: number; view: FoliateViewElement }>>([])
  const turnPumpRef = useRef(false)
  const turnActiveRef = useRef(0)
  /** 这条连翻链上一次 nav 的落定 promise：下一张纸页的光栅化要等它排完 */
  const lastNavRef = useRef<Promise<unknown> | null>(null)
  /** 真实截图翻页的覆盖层与播放器；web 下 layer 存在但 player 不会拿到截图 */
  const turnLayerRef = useRef<HTMLDivElement | null>(null)
  const turnPlayerRef = useRef<PageTurnPlayer | null>(null)
  const curlDragRef = useRef<CurlDragController | null>(null)
  /**
   * 拖拽翻页期间挂在 window / 书页文档上的监听器的拆除函数。
   *
   * 正常收尾走手势自己的 cleanupListeners；但拖到一半回书库（或组件卸载）时那个闭包
   * 没人能拿到，监听器会一直留着并拖住 view / host / controller 引用。
   */
  const stageGestureCleanupRef = useRef<(() => void) | null>(null)
  const draggingTurnRef = useRef(false)
  const suppressDragSaveRef = useRef(false)
  const snapshotRef = useRef<TurnSnapshot | null>(null)
  const snapshotTimerRef = useRef<number | null>(null)
  const snapshotRequestRef = useRef(0)
  const snapshotSchedulerRef = useRef<() => void>(() => {})
  const dragCommitSyncRef = useRef<() => void>(() => {})
  const markActiveReadingRef = useRef<() => void>(() => {})

  const resolveBookSpreadBounds = useCallback(
    (view: FoliateViewElement, width: number): { bookLeft: number; bookRight: number } => {
      const sp =
        measureSpread(view.renderer, styleRef.current.spread, styleRef.current.fontSize) ??
        spreadRef.current
      if (!sp) return { bookLeft: 0, bookRight: width }
      const bookLeft = Math.max(0, sp.left)
      const bookRight = Math.min(width, sp.right)
      if (bookRight - bookLeft < 40) return { bookLeft: 0, bookRight: width }
      return { bookLeft, bookRight }
    },
    []
  )

  const resolveCurlBackPage = useCallback(
    (
      view: FoliateViewElement,
      host: HTMLElement,
      width: number,
      height: number,
      dir: 1 | -1,
      columns: 1 | 2,
      bookLeft?: number,
      bookRight?: number
    ): HTMLCanvasElement | null => {
      if (columns !== 2) return null
      const pair = pagePairFor(
        pageMapRef.current,
        pageLocRef.current.index,
        pageLocRef.current.page,
        columns
      )
      const sp = spreadRef.current
      return rasterizeSpreadHalf({
        host,
        view,
        side: dir > 0 ? 'left' : 'right',
        width,
        height,
        bookLeft,
        bookRight,
        theme: styleRef.current.theme,
        latinFont: styleRef.current.latinFont,
        visibleRange: pageRangeRef.current?.range ?? null,
        folioText: String(dir > 0 ? pair.left : pair.right),
        spreadTop: sp?.top,
        spreadHeight: sp?.height
      })
    },
    []
  )
  const occurrenceNavTimerRef = useRef<number | null>(null)
  const { confirm, dialog: confirmDialog } = useConfirmDialog()
  /** 返回只走一次：短淡出由 App 按合书样式的 fadeOnBack 决定，这里只防重复点击 */
  const leavingRef = useRef(leaving)
  leavingRef.current = leaving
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

  /**
   * 持续阅读计时器：
   *   - 按当前阅读会话（id + startedAt）每秒累计活跃时长，每 15 秒自动落库一次；
   *   - 连续跨过午夜 00:00 的同一段阅读保持同一个 startedAt，整段时长都算在开始那天；
   *   - 离开/切书/隐藏/关窗时立即 sync flush；检测到系统休眠（tick 跳变 >30s）或
   *     超过 10 分钟无操作中断后自动切分新会话，不把锁屏或挂机时间算进阅读。
   */
  useEffect(() => {
    if (!ready || error || leaving) return
    const IDLE_PAUSE_MS = 5 * 60_000
    const SESSION_SPLIT_MS = 10 * 60_000
    const SLEEP_GAP_MS = 30_000
    const SAVE_EVERY_SEC = 15

    const newSession = (at: number) => ({
      id:
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${bookId}-${at}-${Math.random().toString(36).slice(2, 8)}`,
      startedAt: at,
      endedAt: at,
      durationSeconds: 0,
      savedSeconds: 0
    })

    let now0 = Date.now()
    let session = newSession(now0)
    let lastTickAt = now0
    let lastInteractionAt = now0
    let pausedAt: number | null = document.visibilityState === 'visible' ? null : now0

    const flushSession = (sync: boolean): void => {
      if (session.durationSeconds < 1 || session.durationSeconds === session.savedSeconds) return
      const payload = {
        sessionId: session.id,
        bookId,
        startedAt: session.startedAt,
        endedAt: Math.max(session.endedAt, session.startedAt + session.durationSeconds * 1000),
        durationSeconds: session.durationSeconds
      }
      session.savedSeconds = session.durationSeconds
      if (sync) {
        window.api.readingTime.flush(payload)
      } else {
        void window.api.readingTime.record(payload).catch(() => {})
      }
    }

    const markActive = (): void => {
      const now = Date.now()
      lastInteractionAt = now
      // 暂停超过 10 分钟后再回到书页：结束旧会话，另起新会话
      if (pausedAt !== null && now - pausedAt >= SESSION_SPLIT_MS) {
        flushSession(false)
        session = newSession(now)
        lastTickAt = now
      }
      if (document.visibilityState === 'visible') pausedAt = null
    }
    markActiveReadingRef.current = markActive

    const timer = window.setInterval(() => {
      const now = Date.now()
      const delta = now - lastTickAt
      lastTickAt = now

      // 系统休眠 / 冻结恢复：提交休眠前进度，另起一段新会话
      if (delta > SLEEP_GAP_MS) {
        flushSession(false)
        session = newSession(now)
        lastInteractionAt = now
        pausedAt = document.visibilityState === 'visible' ? null : now
        return
      }

      const visible = document.visibilityState === 'visible'
      const activeByInput = now - lastInteractionAt <= IDLE_PAUSE_MS
      const activeByTts = ttsPhaseRef.current === 'playing'
      if (!visible || (!activeByInput && !activeByTts)) {
        if (pausedAt === null) pausedAt = now
        return
      }

      if (pausedAt !== null) {
        if (now - pausedAt >= SESSION_SPLIT_MS) {
          flushSession(false)
          session = newSession(now)
        }
        pausedAt = null
      }

      const addSec = Math.max(1, Math.min(30, Math.round(delta / 1000)))
      session.durationSeconds += addSec
      session.endedAt = now
      if (session.durationSeconds - session.savedSeconds >= SAVE_EVERY_SEC) {
        flushSession(false)
      }
    }, 1000)

    let moveThrottle = 0
    const onInput = (): void => markActive()
    const onMove = (): void => {
      const t = performance.now()
      if (t - moveThrottle < 1500) return
      moveThrottle = t
      markActive()
    }
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') {
        pausedAt = Date.now()
        flushSession(true)
      } else {
        markActive()
      }
    }
    const onBeforeUnload = (): void => flushSession(true)

    window.addEventListener('pointerdown', onInput, true)
    window.addEventListener('keydown', onInput, true)
    window.addEventListener('wheel', onMove, { passive: true, capture: true })
    window.addEventListener('mousemove', onMove, { passive: true, capture: true })
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('beforeunload', onBeforeUnload)

    return () => {
      markActiveReadingRef.current = () => {}
      window.clearInterval(timer)
      window.removeEventListener('pointerdown', onInput, true)
      window.removeEventListener('keydown', onInput, true)
      window.removeEventListener('wheel', onMove, true)
      window.removeEventListener('mousemove', onMove, true)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('beforeunload', onBeforeUnload)
      flushSession(true)
    }
  }, [bookId, error, leaving, ready])

  useEffect(
    () => () => {
      if (turnTimerRef.current) window.clearTimeout(turnTimerRef.current)
      if (occurrenceNavTimerRef.current) window.clearTimeout(occurrenceNavTimerRef.current)
      turnQueueRef.current.length = 0
      turnActiveRef.current = 0
      turnPumpRef.current = false
      lastNavRef.current = null
      stageGestureCleanupRef.current?.()
      stageGestureCleanupRef.current = null
      curlDragRef.current?.dispose()
      curlDragRef.current = null
      draggingTurnRef.current = false
      suppressDragSaveRef.current = false
      turnPlayerRef.current?.dispose()
      turnPlayerRef.current = null
      if (snapshotTimerRef.current) window.clearTimeout(snapshotTimerRef.current)
      snapshotTimerRef.current = null
      snapshotRequestRef.current += 1
      releaseTurnTexture(snapshotRef.current?.bitmap)
      snapshotRef.current = null
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try {
          window.speechSynthesis.cancel()
        } catch {
          // 忽略浏览器环境清理异常
        }
      }
    },
    []
  )

  // ---- 全书页码：foliate 只知道自己这一章有几页，全书要另外量（见 lib/book-pages.ts） ----
  const pageMapRef = useRef<PageMap | null>(null)
  const pageLocRef = useRef<{ index: number; page: number }>({ index: 0, page: 1 })

  // ---- 双页摊开：版心几何 + 分页器配置 ----
  const [spread, setSpread] = useState<SpreadGeometry | null>(null)
  const spreadRef = useRef<SpreadGeometry | null>(null)
  const spreadConfigRef = useRef<SpreadConfig>(
    spreadConfigFor(2, DEFAULT_READER_STYLE.fontSize)
  )
  /** 上一次实际用到的栏数：切单页/双页、窗口跨阈值时用它判断全书页数要不要重测 */
  const spreadColumnsRef = useRef<1 | 2 | null>(null)
  /** 栏数变化时 +1：显式触发"重测全书页数"（和窗口尺寸变化是两条独立的路） */
  const [spreadTick, setSpreadTick] = useState(0)

  // ---- 轻提示：复制成功 / 操作失败等短反馈 ----
  const [toast, setToast] = useState<ToastState | null>(null)
  const toastIdRef = useRef(0)
  const showToast = useCallback((text: string, kind: ToastKind = 'ok') => {
    // 每次换 id：同一条提示连点两次也能重新计时
    toastIdRef.current += 1
    setToast({ id: toastIdRef.current, kind, text })
  }, [])
  const closeToast = useCallback(() => setToast(null), [])

  // ---- 朗读播放状态：由 useReaderTts Hook 统一管理 ----
  const {
    ttsPlayback,
    ttsPhaseRef,
    ttsIndexRef,
    ttsSourceRef,
    stopTts,
    stopTtsRef,
    toggleTts,
    speakSelectionAudio
  } = useReaderTts({ showToast, toggleTtsRef })
  /** 上一次 relocate 的章节下标：翻页不停朗读，只有换章才停 */
  const lastSectionRef = useRef<number | null>(null)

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
    // 气泡、提示都属于阅读器里的临时状态，回书库前收干净
    dismissHoverGlossRef.current()
    onBack()
  }, [onBack, stopTtsRef])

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
    progressStore.patch((prev) => ({
      left: pair.left,
      right: pair.right,
      total: pair.total ?? (map ? prev.total : null)
    }))
  }, [progressStore])

  /** 键盘、滚轮、页脚按钮共用同一套翻页入口；通过 ref 保持监听稳定 */
  const turnPageRef = useRef<(dir: 1 | -1, grabY?: number) => void>(() => {})
  const jumpToRef = useRef<(fractionValue: number) => void>(() => {})
  const closeOverlaysRef = useRef<() => void>(() => {})
  const togglePanelRef = useRef<(panel: 'search' | 'notes' | 'toc' | 'settings') => void>(() => {})

  /**
   * 滚轮累计量。横、竖各记一份：触控板"两指左右滑"只发 deltaX，
   * 早先只累加 deltaY，横向滑永远到不了阈值——书页纹丝不动，看着就像翻页坏了。
   */
  const wheelRef = useRef({ x: 0, y: 0, lockedUntil: 0, lastAt: 0 })
  const scrollEdgeRef = useRef(createScrollBoundaryState())
  const scrollNavBusyRef = useRef(false)
  const scrollChapterRef = useRef<(dir: 1 | -1) => void>(() => {})

  /**
   * 触控板两指滑动 / 滚轮 → 翻页 / 滚动边界切章。书页 iframe 和舞台外壳共用这一套判定。
   *
   * 返回 true 表示这次滚轮已经被接管（调用方不必再管）。
   * 翻页模式下横向为主的方向按"自然滚动"理解：两指左滑（deltaX > 0）= 下一页。
   * 滚动模式下每章保持独立，仅当滑到章首/章尾继续推动时才跨章。
   */
  const handleWheel = useCallback((event: WheelEvent): boolean => {
    // Ctrl/⌘ + 滚轮：调节书页正文字号（主进程已锁死 Chromium 整窗缩放，不扭曲界面）
    if (event.ctrlKey || event.metaKey) {
      if (event.deltaY !== 0) {
        event.preventDefault()
        adjustFontSizeRef.current(event.deltaY < 0 ? 1 : -1)
        return true
      }
      return false
    }
    // 浮层滚动的优先级高于翻页
    if (overlayRef.current) return false
    if (styleRef.current.flow !== 'paginated') {
      if (styleRef.current.flow !== 'scrolled') return false
      // 横向为主的手势留给宽表格/代码块滚动，不误触上下跨章
      if (Math.abs(event.deltaY) < Math.abs(event.deltaX) || event.deltaY === 0) return false
      if (scrollNavBusyRef.current) {
        event.preventDefault()
        return true
      }
      const renderer = viewRef.current?.renderer
      if (!renderer) return false
      const action = stepScrollBoundary(scrollEdgeRef.current, event.deltaY, Date.now(), {
        atStart: renderer.atStart,
        atEnd: renderer.atEnd,
        start: renderer.start,
        end: renderer.end,
        viewSize: renderer.viewSize
      })
      if (action === 'passthrough') return false
      event.preventDefault()
      if (action === 'switch-next') scrollChapterRef.current(1)
      else if (action === 'switch-prev') scrollChapterRef.current(-1)
      return true
    }
    const state = wheelRef.current
    const now = Date.now()
    if (now < state.lockedUntil) {
      if (now - state.lastAt < WHEEL_CHAIN_GAP_MS) {
        // 上一次翻页的惯性还在：吞掉，别一滑好几页
        state.lastAt = now
        event.preventDefault()
        return true
      }
      // 停手后又起手：上一页的卷曲可以慢慢放，但新的一页要立刻接上
      state.lockedUntil = 0
      state.x = 0
      state.y = 0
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
    const keyEvent = event as KeyboardEvent
    if (keyEvent.defaultPrevented) return
    // 设置弹窗打开时，键盘只归弹窗；否则空格会在背后翻页
    if (document.querySelector('.modal-backdrop')) return
    const target = event.target as HTMLElement | null
    if (isInteractiveInputFocused(target)) return

    // Alt 悬停释义气泡是最薄的一层：Esc 先收气泡，不继续吞成「收浮层 / 回书库」
    if (keyEvent.key === 'Escape' && dismissHoverGlossRef.current()) {
      event.preventDefault()
      return
    }

    // Ctrl/Cmd + '=' / '+' / '-' / '0'：调节书页正文字号（支持书页 iframe 获得焦点时触发）
    if ((keyEvent.ctrlKey || keyEvent.metaKey) && !keyEvent.altKey) {
      if (keyEvent.key === '=' || keyEvent.key === '+') {
        event.preventDefault()
        adjustFontSizeRef.current(1)
        return
      }
      if (keyEvent.key === '-' || keyEvent.key === '_') {
        event.preventDefault()
        adjustFontSizeRef.current(-1)
        return
      }
      if (keyEvent.key === '0') {
        event.preventDefault()
        adjustFontSizeRef.current('reset')
        return
      }
    }

    // 侧边固定分栏或独立伴读窗开启时，支持 Alt+← / Alt+→ 前后回看查词/AI 历史；
    // 否则回落到正文阅读跳转历史（目录/搜索/书签/脚注跳转后返回原位）
    if (
      keyEvent.altKey &&
      !keyEvent.ctrlKey &&
      !keyEvent.metaKey &&
      !keyEvent.shiftKey &&
      (keyEvent.key === 'ArrowLeft' || keyEvent.key === 'ArrowRight')
    ) {
      const delta: -1 | 1 = keyEvent.key === 'ArrowLeft' ? -1 : 1
      if (navigatePanelHistoryRef.current(delta) || navigateReadingHistoryRef.current(delta)) {
        event.preventDefault()
        return
      }
    }

    // 查词 / 划词菜单 / AI 面板 / 朗读条激活时，同步响应全局「单词 / 整句发音」键（哪怕焦点刚停在面板按钮上）
    const binding = bindingFromEvent(keyEvent)
    if (binding) {
      const speakWord = sameBinding(shortcutsRef.current.reviewSpeakWord, binding)
      const speakSentence = !speakWord && sameBinding(shortcutsRef.current.reviewSpeakSentence, binding)
      if (speakWord || speakSentence) {
        if (dictSpeechRef.current) {
          if (speakWord) {
            event.preventDefault()
            dictSpeechRef.current.speakWord()
          }
          return
        }
        if (speakMenuHotkeyRef.current(speakWord ? 'word' : 'sentence')) {
          event.preventDefault()
          return
        }
        if (aiSpeechRef.current) {
          event.preventDefault()
          if (speakWord) aiSpeechRef.current.speakWord()
          else aiSpeechRef.current.speakSentence()
          return
        }
        if (companionDetachedRef.current && companionKindRef.current) {
          const kind = companionKindRef.current
          if (kind === 'ai' || (kind === 'dict' && speakWord)) {
            event.preventDefault()
            window.api.companion.sendCommand({
              type: speakWord ? 'speak-word' : 'speak-sentence'
            })
            return
          }
        }
        if (
          speakSentence &&
          (ttsPhaseRef.current === 'playing' || ttsPhaseRef.current === 'paused')
        ) {
          event.preventDefault()
          toggleTtsRef.current()
          return
        }
      }
    }

    // 焦点停在按钮上时：面板开着就全让给面板；面板已经关了则只把按钮自己要用的
    // Space / Enter 让给它——否则点过「目录」按钮再把面板关掉，焦点还留在那个按钮上，
    // 方向键和空格都不再翻页，用户会以为键盘坏了。
    if (target?.tagName === 'BUTTON') {
      if (overlayRef.current) return
      if (keyEvent.key === ' ' || keyEvent.key === 'Enter') return
    }
    // 键位全部来自设置（core/shortcuts.ts）：这里只认动作，不写死具体键
    const action = matchShortcut(shortcutsRef.current, keyEvent)

    /*
     * Alt 悬停气泡必须按住 Alt 才存在，而「一键收入复习」默认是不带修饰键的 A：
     * 直接 matchShortcut 会因 altKey=true 匹配不上。这里对气泡场景放宽 Alt——
     * 也只放宽 Alt，Ctrl / Shift 仍要求一致，避免误触别的组合键。
     */
    if (!action && hoverGlossTargetRef.current) {
      const quick = shortcutsRef.current.reviewQuickAdd
      if (
        binding &&
        quick &&
        binding.key === quick.key &&
        binding.ctrl === quick.ctrl &&
        binding.shift === quick.shift &&
        binding.alt === true &&
        !quick.alt
      ) {
        event.preventDefault()
        quickAddRef.current()
        return
      }
    }

    if (!action) return

    if (action === 'escape') {
      // 有朗读时 Esc 先停朗读（再按一次才收浮层）
      if (ttsPhaseRef.current !== 'idle') {
        event.preventDefault()
        stopTtsRef.current()
        return
      }
      // Esc 逐层往回退：先收菜单，再收浮层（有查词小窗时先收小窗保留 AI 精读），浮层都收完了再回书库。
      // 浮层开着就直接走人，等于把"关面板"这一步吞掉了，用户会以为 Esc 失灵。
      event.preventDefault()
      if (menuOpenRef.current) {
        closeMenuRef.current()
        return
      }
      if (overlayRef.current) {
        closeOverlaysRef.current()
        return
      }
      // 停靠的面板不算"浮层"（它不挡翻页），但 Esc 仍要先收它，再回书库
      if (closePinnedRef.current()) return
      // 「本书出现」跳转后（面板已经收起时）：这一次 Esc 回到跳转前的位置，
      // 下一次才回书库。查词面板开着时它自己的 Esc 监听会先接管。
      if (bookJumpRef.current) {
        returnJumpRef.current()
        return
      }
      // 处于 F11 全屏沉浸阅读时，Esc 先退出全屏，再按一次才返回书库
      if (isFullScreenRef.current) {
        void window.api.app?.setFullScreen?.(false)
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
        togglePanelRef.current('search')
        break
      case 'bookmark':
        // 悬停在正文上时切换该句末书签；否则按当前页切换（书签键是切换键）
        toggleBookmarkRef.current(true)
        break
      case 'reviewQuickAdd':
        // 静默收词：菜单 / Alt 气泡里取当前词或句；都没有就什么都不做
        quickAddRef.current()
        break
    }
  }, [])

  // ---- 划词交互：悬停高亮、修饰键、菜单 ----
  const [interaction, setInteraction] = useState<InteractionSettings>(DEFAULT_INTERACTION)
  const [menu, setMenu] = useState<MenuState | null>(null)
  /**
   * 「加入复习」预览/编辑弹窗的草稿（ReviewPreviewDialog）。
   * 右键菜单与查词面板的「加入复习」共用这一个入口，先看样子再改再提交。
   */
  const [reviewDraftInput, setReviewDraftInput] = useState<CardCreateInput | null>(null)
  /**
   * 静默收词的页脚计数角标：成功「+1」、重复「已收过」、失败「未收上」。
   * 只在这一个小组件上闪一下，不弹 toast、不占布局（绝对定位在页码上方）。
   */
  const [quickAddBadge, setQuickAddBadge] = useState<{
    id: number
    text: string
    kind: 'ok' | 'repeat' | 'fail'
  } | null>(null)
  const quickAddBadgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (quickAddBadgeTimerRef.current) {
        clearTimeout(quickAddBadgeTimerRef.current)
        quickAddBadgeTimerRef.current = null
      }
    },
    []
  )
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

  /**
   * 有浮层时滚轮只给浮层用，别在背后悄悄翻页。
   *
   * 停靠在右侧分栏里的面板不算浮层：它不在正文页上、也不会被截进翻页快照，
   * 让它参与这个判断会把滚轮翻页和截图预取一起关掉——那正是固定分栏要解决的场景。
   */
  const aiDockedCandidate = !aiDetached && pinEnabled && pinnedPanel === 'ai' && Boolean(aiTarget)
  const dictDockLocked =
    !dictDetached &&
    Boolean(dictTarget) &&
    !dictTarget?.floatingOnly &&
    ((interaction.hoverLookup && !aiDockedCandidate) || (pinEnabled && pinnedPanel === 'dict'))

  useEffect(() => {
    overlayRef.current =
      showToc ||
      showSearch ||
      showSettings ||
      showAiSettings ||
      (showNotes && pinnedPanel !== 'notes') ||
      (!aiDetached && Boolean(aiTarget) && pinnedPanel !== 'ai') ||
      // 查词弹窗也是浮层：开着时滚轮不该在背后翻页，顺带别把弹窗截进下一页的纸页快照
      (!dictDetached && Boolean(dictTarget) && !dictDockLocked) ||
      Boolean(menu)
  }, [
    showToc,
    showSearch,
    showSettings,
    showAiSettings,
    showNotes,
    aiTarget,
    dictTarget,
    menu,
    pinnedPanel,
    dictDockLocked,
    aiDetached,
    dictDetached
  ])

  hoverLookupBlockedRef.current =
    showToc ||
    showSearch ||
    showSettings ||
    showAiSettings ||
    Boolean(reviewDraftInput) ||
    Boolean(menu) ||
    Boolean(aiTarget) ||
    showNotes

  useEffect(() => {
    window.api.settings
      .getInteraction()
      .then(setInteraction)
      .catch(() => setInteraction(DEFAULT_INTERACTION))
  }, [])

  /** 设置关掉后重读一次：修饰键、快捷查词、放置查词开关可能刚被改过 */
  const refreshInteraction = useCallback(() => {
    window.api.settings
      .getInteraction()
      .then(setInteraction)
      .catch(() => setInteraction(DEFAULT_INTERACTION))
  }, [])

  /** 读取免费句子翻译设置与自定义 AI Key 状态 */
  const refreshTranslateAndAi = useCallback(() => {
    window.api.translate
      ?.getConfig?.()
      .then(setFreeTranslate)
      .catch(() => setFreeTranslate(DEFAULT_FREE_TRANSLATE))
    window.api.ai
      ?.getConfig?.()
      .then((cfg) => setAiHasKey(Boolean(cfg.hasKey)))
      .catch(() => setAiHasKey(false))
  }, [])

  useEffect(() => {
    refreshTranslateAndAi()
  }, [refreshTranslateAndAi])

  // ---- 大屏右侧固定分栏（item 8）----

  // 窗口跨过 / 退回 1200px：够宽才有「固定到右侧」，变窄立刻取消停靠（回到原来的浮层）
  useEffect(() => {
    const onResize = (): void => setPinWideEnough(window.innerWidth >= PIN_MIN_WIDTH)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // 开关关掉 / 窗口变窄：退出停靠
  useEffect(() => {
    if (!pinEnabled) setPinnedPanel(null)
  }, [pinEnabled])

  // 面板自己关了（关闭按钮 / Esc / 切换书籍）：一起退出停靠，别留一条空分栏
  useEffect(() => {
    if (!pinnedPanel) return
    const stillOpen =
      pinnedPanel === 'dict'
        ? Boolean(dictTarget)
        : pinnedPanel === 'ai'
          ? Boolean(aiTarget)
          : showNotes
    if (!stillOpen) setPinnedPanel(null)
  }, [pinnedPanel, dictTarget, aiTarget, showNotes])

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
   * 指针最后停留在正文块内的位置（与 hoverRef 分离）：
   * 精准取词模式下停在词间空隙/标点时，hoverRef 会因不亮词被清掉，
   * 但按下整句/整段快捷键时仍应立刻按此处坐标扩选，不需要再挪动鼠标。
   */
  const lastPointerRef = useRef<{
    doc: Document
    sectionIndex: number
    block: HTMLElement
    x: number
    y: number
  } | null>(null)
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
    lastPointerRef.current = null
    hoverPaintedRef.current = null
    if (hover) clearHoverInk(hover.doc)
  }, [])

  /* ---------------- Alt 悬停微型释义（可优化项 1） ---------------- */

  /** 指针下这一处可查的英文词或已划线多词词组：词条、稳定 key、以及在窗口坐标里的矩形 */
  const glossSpotAt = useCallback(
    (doc: Document, block: HTMLElement | null, x: number, y: number) => {
      if (!block) return null
      const raw = block.textContent ?? ''
      if (!raw.trim()) return null
      const phraseHit = findEncounterMatchAtPoint(encounterMatchesRef.current, doc, x, y, {
        multiWordOnly: true,
        within: block
      })
      if (phraseHit) {
        const phraseText =
          normalizeWhitespace(phraseHit.match.range.toString()) || phraseHit.match.lemma
        if (phraseText && !hasCjk(phraseText)) {
          const rect = glossWindowRect(doc, phraseHit.match.range, phraseHit.rect)
          if (rect) {
            const start = offsetOfRangeStart(doc, block, phraseHit.match.range)
            return { word: phraseText, key: glossBlockKey(block, start, phraseText), rect }
          }
        }
      }
      const point = wordAtPoint(doc, block, x, y, interactionRef.current.wordHitMode)
      if (!point.onText || point.kind !== 'word' || !point.word) return null
      const word = point.word.text.trim()
      // 只查英文单词：中文与纯符号不弹气泡（和划词菜单的「中文词」口径一致）
      if (!/[A-Za-z]/.test(word) || hasCjk(word)) return null
      const range = rangeFromOffsets(doc, block, point.word.start, point.word.end)
      if (!range) return null
      const rect = glossWindowRect(doc, range)
      if (!rect) return null
      return { word, key: glossBlockKey(block, point.word.start, word), rect }
    },
    []
  )

  /**
   * 收起气泡：松开 Alt / 移开 / 滚轮 / 翻页 / 点击 / Esc / 失焦都走这里。
   * 返回「是否真的收了东西」——Esc 据此决定把这次按键留给别的层还是吞掉。
   */
  const dismissHoverGloss = useCallback((): boolean => {
    /*
     * Esc 只该被「真的看得见的气泡」或「正在排队的计时」吃掉。
     * target 可能已经给了、但 HoverGloss 还没画出来（查词中）或查词失败（永远没有 DOM）：
     * 这时照样把 target/key 清掉，但不吞这次 Esc（R3-F2 的「首次 Esc 被吞」）。
     */
    const visible = Boolean(document.querySelector('.hover-gloss'))
    const active = Boolean(hoverGlossTimerRef.current || visible)
    if (hoverGlossTimerRef.current) {
      clearTimeout(hoverGlossTimerRef.current)
      hoverGlossTimerRef.current = null
    }
    if (hoverGlossWatchdogRef.current) {
      clearTimeout(hoverGlossWatchdogRef.current)
      hoverGlossWatchdogRef.current = null
    }
    hoverGlossKeyRef.current = null
    if (hoverGlossTargetRef.current) {
      hoverGlossTargetRef.current = null
      setHoverGlossTarget(null)
    }
    return active
  }, [])
  dismissHoverGlossRef.current = dismissHoverGloss

  const showHoverGloss = useCallback(
    (spot: { word: string; key: string; rect: HoverGlossTarget['rect'] }): void => {
      const target: HoverGlossTarget = { word: spot.word, key: spot.key, rect: spot.rect }
      hoverGlossKeyRef.current = spot.key
      hoverGlossTargetRef.current = target
      setHoverGlossTarget(target)
      // 看门狗：target 给了但 DOM 里一直没气泡（查词失败）时清掉，别让 key 卡死（R3-F2）
      if (hoverGlossWatchdogRef.current) clearTimeout(hoverGlossWatchdogRef.current)
      hoverGlossWatchdogRef.current = setTimeout(() => {
        hoverGlossWatchdogRef.current = null
        if (hoverGlossTargetRef.current?.key !== spot.key) return
        if (document.querySelector('.hover-gloss')) return
        dismissHoverGloss()
      }, HOVER_GLOSS_RENDER_TIMEOUT)
    },
    [dismissHoverGloss]
  )

  /**
   * 指针停在某处：同一个词不重启动计时；换词先收起旧气泡再等 240ms。
   * 到点前会重新解一次词：期间改字号/翻页让指针下换了词时，不会弹出旧词。
   */
  const trackHoverGloss = useCallback(
    (doc: Document, block: HTMLElement | null, x: number, y: number): void => {
      const settings = interactionRef.current
      /*
       * 浮层守卫（R3-F1）：划词菜单 / 查词 / AI 面板（含停靠分栏）已经开着时不再冒气泡，
       * 和 Esc「先收最薄一层」的层级一致；dictReady 前置短路（R3-F2）：没有词库就不排计时，
       * Reader 也不会留下一个不会渲染的 target（否则第一次 Esc 被白吞）。
       */
      if (
        !settings.altHoverGloss ||
        settings.sentenceModifier === 'Alt' ||
        isCoarsePointer() ||
        !dictReadyRef.current ||
        menuOpenRef.current ||
        overlayRef.current ||
        Boolean(pinnedPanelRef.current)
      ) {
        dismissHoverGloss()
        return
      }
      const spot = glossSpotAt(doc, block, x, y)
      if (!spot) {
        dismissHoverGloss()
        return
      }
      if (hoverGlossKeyRef.current === spot.key) return
      dismissHoverGloss()
      hoverGlossKeyRef.current = spot.key
      hoverGlossTimerRef.current = setTimeout(() => {
        hoverGlossTimerRef.current = null
        try {
          const page = pageRangeRef.current
          if (!page || page.doc !== doc) return
          const live = glossSpotAt(doc, block, x, y)
          if (!live || live.key !== spot.key) return
          showHoverGloss(live)
        } catch {
          // 跨章/重排后 Range 失效：静默收起，不把气泡画到新页上
          dismissHoverGloss()
        }
      }, ALT_HOVER_GLOSS_DELAY)
    },
    [dismissHoverGloss, glossSpotAt, showHoverGloss]
  )

  /** Alt+轻点单词：不弹划词菜单，直接浮出同一个气泡（可优化项 1 的「轻点」路径） */
  const showHoverGlossNow = useCallback(
    (doc: Document, block: HTMLElement | null, x: number, y: number): boolean => {
      const settings = interactionRef.current
      if (
        !settings.altHoverGloss ||
        settings.sentenceModifier === 'Alt' ||
        isCoarsePointer() ||
        !dictReadyRef.current ||
        menuOpenRef.current ||
        overlayRef.current ||
        Boolean(pinnedPanelRef.current)
      ) {
        return false
      }
      const spot = glossSpotAt(doc, block, x, y)
      if (!spot) return false
      dismissHoverGloss()
      showHoverGloss(spot)
      return true
    },
    [dismissHoverGloss, glossSpotAt, showHoverGloss]
  )

  /** 取消尚未到点的放置查词定时器和重排视野修正定时器 */
  const cancelHoverLookupTimer = useCallback(() => {
    if (hoverLookupTimerRef.current) {
      clearTimeout(hoverLookupTimerRef.current)
      hoverLookupTimerRef.current = null
    }
    hoverLookupPendingKeyRef.current = null
    if (hoverReflowCheckTimerRef.current) {
      clearTimeout(hoverReflowCheckTimerRef.current)
      hoverReflowCheckTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!interaction.hoverLookup) {
      cancelHoverLookupTimer()
      hoverLookupDismissedKeyRef.current = null
      hoverLookupActiveKeyRef.current = null
    }
  }, [interaction.hoverLookup, cancelHoverLookupTimer])

  useEffect(() => () => cancelHoverLookupTimer(), [cancelHoverLookupTimer])

  /* ---------------- 「再遇见」正文虚线下划线（可优化项 3） ---------------- */

  /** 清掉当前页的「再遇见」虚线下划线（换页 / 关闭开关 / 离开本书） */
  const clearEncounterHint = useCallback((doc?: Document | null): void => {
    encounterWordsRef.current = new Set()
    encounterMatchesRef.current = []
    clearEncounterHintInDocument(doc ?? pageRangeRef.current?.doc ?? null)
  }, [])

  /** 把命中的在学词 / 多词词组画成极浅虚线下划线；返回画上去的条数（0 = 这一页没有命中） */
  const paintEncounterHint = useCallback(
    (doc: Document, range: Range, lemmas: string[], theme: ReaderTheme): number => {
      const cleaned = lemmas
        .map((lemma) => String(lemma ?? '').trim().toLowerCase())
        .filter((lemma) => lemma.length >= 2)
      if (!cleaned.length) {
        clearEncounterHint(doc)
        return 0
      }
      const { count, matches } = paintEncounterMatchesInDocument(doc, range, cleaned, theme)
      encounterMatchesRef.current = count > 0 ? matches : []
      encounterWordsRef.current =
        count > 0 ? new Set(matches.filter((m) => m.wordCount === 1).map((m) => m.norm)) : new Set()
      return count
    },
    [clearEncounterHint]
  )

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
      sectionIndex: number,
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
      const hitMode = interactionRef.current.wordHitMode
      const point = wordAtPoint(doc, block, x, y, hitMode)
      const word = point.word
      const wordRange = word ? rangeFromOffsets(doc, block, word.start, word.end) : null
      // 快捷键选整句时，词间空隙 / 两端对齐拉宽的缝隙 / 行间轻度空隙也应稳定选上整句
      const sentenceOffset =
        sentence && !point.onText
          ? sentenceOffsetAtPoint(doc, block, x, y)
          : point.onText
            ? point.offset
            : null
      const effectiveOffset = sentenceOffset ?? point.offset
      const span = findSentenceAt(raw, effectiveOffset)
      const sentenceRange = rangeFromOffsets(doc, block, span.start, span.end)
      const sentenceText = normalizeWhitespace(raw.slice(span.start, span.end))
      // 扩选的原点：词优先；命中标点/词间空隙/段内留白/中文单字取不到词时退化成当前字符的 Range
      const originRange =
        wordRange ??
        rangeFromOffsets(doc, block, effectiveOffset, Math.min(effectiveOffset + 1, raw.length))

      // 整段手势：只要落在这一段上就亮整段（包括段末标点、段内留白）
      if (paragraph) {
        const blockRange = blockTextRange(doc, block)
        const next: HoverPoint = {
          doc,
          sectionIndex,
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
          effect: interactionRef.current.hoverEffect,
          boldColor: interactionRef.current.hoverBoldColor,
          origin: originRange,
          fadeOldMs: fromWord ? 200 : 130,
          insertBehindWord: fromWord
        })
        hoverPaintedRef.current = layer ? next : null
        return
      }

      if (sentenceOffset === null) {
        clearHover()
        return
      }

      // 整句修饰键：不管命中词/标点/中文，都按整句画；
      // 不按键时中文能切出词就亮词（ICU 分词），切不出才退化成整句。
      const sentenceHighlight = sentence || (point.kind === 'cjk' && !word)
      const tone: 'word' | 'range' = sentenceHighlight && sentenceRange ? 'range' : 'word'

      const next: HoverPoint = {
        doc,
        sectionIndex,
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
          effect: interactionRef.current.hoverEffect,
          boldColor: interactionRef.current.hoverBoldColor,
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
        const layer = paintHoverInk(doc, wordRange, {
          tone: 'word',
          effect: interactionRef.current.hoverEffect,
          boldColor: interactionRef.current.hoverBoldColor
        })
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
      const pointer = lastPointerRef.current
      const source =
        hover ??
        (pointer && pointer.doc.isConnected && pointer.block.isConnected ? pointer : null)
      if (!source) return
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
      updateHover(
        source.doc,
        source.sectionIndex,
        source.block,
        source.x,
        source.y,
        held,
        paragraph,
        force || !hoverPaintedRef.current
      )
      // 只按键不动鼠标：Alt 按住时同样把微型释义排上，松开立刻收（和 D55 扩选同一条路径）
      if (modifierDownRef.current.alt && !held) {
        trackHoverGloss(source.doc, source.block, source.x, source.y)
      } else if (hoverGlossKeyRef.current) {
        dismissHoverGloss()
      }
    },
    [dismissHoverGloss, trackHoverGloss, updateHover]
  )

  /**
   * 悬停开关、悬停视觉样式或取词灵敏度切换后，立刻用当前位置重画一次。
   * force 跳过"同一处不重画"——设置更改时指针位置没变，不 force 就不会更新效果。
   */
  const hoverVisualKey = `${interaction.hoverInk}:${interaction.hoverEffect}:${interaction.hoverBoldColor}:${interaction.wordHitMode}`
  const hoverVisualKeyRef = useRef(hoverVisualKey)
  useEffect(() => {
    if (hoverVisualKeyRef.current === hoverVisualKey) return
    hoverVisualKeyRef.current = hoverVisualKey
    refreshHoverTone(true)
  }, [hoverVisualKey, refreshHoverTone])

  /** Alt 悬停释义关掉时立刻收起当前气泡（指针没动，不会再有 mousemove 来收） */
  useEffect(() => {
    if (!interaction.altHoverGloss) dismissHoverGloss()
  }, [interaction.altHoverGloss, dismissHoverGloss])

  /** 浮层 / 菜单 / 查词面板打开时收掉气泡：它只属于「什么都没弹出来」的阅读状态 */
  useEffect(() => {
    if (
      showToc ||
      showSearch ||
      showSettings ||
      showAiSettings ||
      showNotes ||
      aiTarget ||
      dictTarget ||
      menu
    ) {
      dismissHoverGloss()
    }
  }, [
    showToc,
    showSearch,
    showSettings,
    showAiSettings,
    showNotes,
    aiTarget,
    dictTarget,
    menu,
    dismissHoverGloss
  ])

  /** 「再遇见」开关切换：关掉清线；重新打开用当前页缓存补画，不重复请求 */
  useEffect(() => {
    if (!interaction.encounterHint) {
      clearEncounterHint()
      return
    }
    const cached = encounterLemmasRef.current
    const page = pageRangeRef.current
    if (cached && page && cached.cfi === locationRef.current.cfi) {
      paintEncounterHint(page.doc, page.range, cached.lemmas, styleRef.current.theme)
    }
  }, [interaction.encounterHint, clearEncounterHint, paintEncounterHint])

  /** 焦点可能不在书页 iframe 里（比如刚点过顶栏）：主窗口也听一遍修饰键 */
  useEffect(() => {
    const onModifier = (event: KeyboardEvent, down: boolean): void => {
      if (event.key !== 'Shift' && event.key !== 'Alt' && event.key !== 'Control') return
      if (event.key === 'Shift') modifierDownRef.current.shift = down
      else if (event.key === 'Alt') modifierDownRef.current.alt = down
      else modifierDownRef.current.control = down
      if (down) cancelHoverLookupTimer()
      // 松开 Alt 一律收气泡：哪怕指针状态在切窗时丢了，也不留尾巴
      if (event.key === 'Alt' && !down) dismissHoverGloss()
      refreshHoverTone()
    }
    const onDown = (event: KeyboardEvent): void => onModifier(event, true)
    const onUp = (event: KeyboardEvent): void => onModifier(event, false)
    const onBlur = (): void => {
      modifierDownRef.current = { shift: false, alt: false, control: false }
      cancelHoverLookupTimer()
      dismissHoverGloss()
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
  }, [cancelHoverLookupTimer, dismissHoverGloss, refreshHoverTone])

  /** keepInk=true：只收菜单，不收选区底色（查词弹窗开着时要保留，方便定位） */
  const closeMenu = useCallback((opts?: { keepInk?: boolean }) => {
    setMenu(null)
    dropHover()
    const doc = menuDocRef.current
    menuDocRef.current = null
    if (!opts?.keepInk && !aiTargetRef.current && !dictTargetRef.current) {
      const inkDoc = inkDocRef.current
      inkDocRef.current = null
      clearSelectionInk(doc)
      clearSelectionInk(inkDoc)
    }
    if (!doc) return
    clearAllHighlights(doc.defaultView)
    clearSelection(doc)
  }, [dropHover])
  const closeMenuRef = useRef(closeMenu)
  closeMenuRef.current = closeMenu

  /**
   * 打开本地查词面板的唯一入口：划词菜单「查词」与「再遇见」点词共用。
   *
   * 两份调用点只负责把「查什么、锚在哪」拼好；收菜单、让位其它浮层、后台统计
   * 「本书出现 N 次」都在这里做一次，避免两套逻辑各自漏一步（R3-F3）。
   * keepInk：保留被查词的选区底色，面板贴着词展开时还看得出查的是哪个词。
   */
  const panelHistoryKey = useCallback((entry: PanelHistoryEntry): string => {
    if (entry.kind === 'dict') {
      return `dict\u0000${entry.target.word.trim().toLowerCase()}\u0000${entry.target.cfi ?? ''}\u0000${(entry.target.sentence ?? '').trim()}`
    }
    return `ai\u0000${entry.target.mode}\u0000${(entry.target.word ?? '').trim().toLowerCase()}\u0000${entry.target.cfi ?? ''}\u0000${entry.target.text.trim()}`
  }, [])

  const panelHistoryLabel = useCallback((entry: PanelHistoryEntry): string => {
    if (entry.kind === 'dict') return entry.target.word.trim()
    if (entry.target.mode === 'word' && entry.target.word?.trim()) {
      return `AI 词义：${entry.target.word.trim()}`
    }
    const snippet = normalizeWhitespace(entry.target.text).slice(0, 26)
    const ellipsis = normalizeWhitespace(entry.target.text).length > 26 ? '…' : ''
    return entry.target.mode === 'translate'
      ? `句子翻译：${snippet}${ellipsis}`
      : `AI 精读：${snippet}${ellipsis}`
  }, [])

  const pushHistoryEntry = useCallback(
    (entry: PanelHistoryEntry): void => {
      const next = pushPanelHistory(panelHistoryRef.current, entry, panelHistoryKey)
      panelHistoryRef.current = next
      setPanelHistory(next)
    },
    [panelHistoryKey]
  )

  const recordAiHistory = useCallback(
    (target: AiTarget): void => {
      pushHistoryEntry({ kind: 'ai', target })
    },
    [pushHistoryEntry]
  )
  recordAiHistoryRef.current = recordAiHistory

  // 换书时重置当前书的侧边查询历史
  useEffect(() => {
    const fresh = createPanelHistory<PanelHistoryEntry>()
    panelHistoryRef.current = fresh
    setPanelHistory(fresh)
  }, [bookId])

  const openDictPanel = useCallback(
    (target: DictTarget, options?: { skipHistory?: boolean }): void => {
      const view = viewRef.current
      if (view) setOccurrences(getBookOccurrences(view, bookId))
      const aiOpen = Boolean(aiTargetRef.current)
      const aiInCompanion = aiDetachedRef.current
      const forceFloating = Boolean(target.floatingOnly || aiOpen || aiInCompanion)
      const nextTarget: DictTarget = forceFloating ? { ...target, floatingOnly: true } : target
      closeMenu({ keepInk: !target.fromHover || aiOpen })
      setShowToc(false)
      setShowSearch(false)
      setShowSettings(false)
      if (interactionRef.current.hoverLookup && !forceFloating) {
        setShowNotes(false)
        if (pinnedPanelRef.current === 'notes') {
          setPinnedPanel(null)
        }
        if (!dockOpenRef.current) pinReflowPendingRef.current = PIN_REFLOW_RELOCATES
      } else {
        // 停靠中的笔记 / 已打开的 AI 精读是当前阅读上下文：开查词小窗时不关它
        if (pinnedPanelRef.current !== 'notes') setShowNotes(false)
      }
      // 独立伴读窗正在显示 AI 精读时，查词以主窗贴词小窗弹出，不顶掉外窗 AI 精读
      if (!aiInCompanion) {
        setCompanionKind('dict')
      }
      setDictTarget(nextTarget)
      if (!options?.skipHistory && nextTarget.word.trim()) {
        pushHistoryEntry({ kind: 'dict', target: { ...nextTarget, fromHistory: false } })
      }
    },
    [bookId, closeMenu, pushHistoryEntry]
  )

  const navigatePanelHistory = useCallback(
    (delta: -1 | 1): void => {
      const stepped = stepPanelHistory(panelHistoryRef.current, delta)
      if (!stepped) return
      panelHistoryRef.current = stepped.state
      setPanelHistory(stepped.state)
      const { entry } = stepped
      if (entry.kind === 'dict') {
        const restored: DictTarget = { ...entry.target, fromHistory: true }
        const view = viewRef.current
        if (view) setOccurrences(getBookOccurrences(view, bookId))
        setShowToc(false)
        setShowSearch(false)
        setShowSettings(false)
        setAiTarget(null)
        if (!companionDetachedRef.current && pinnedPanelRef.current === 'ai') {
          setPinnedPanel(pinEnabledRef.current ? 'dict' : null)
        }
        setCompanionKind('dict')
        setDictTarget(restored)
      } else {
        setShowToc(false)
        setShowSearch(false)
        setShowSettings(false)
        setDictTarget(null)
        if (
          !companionDetachedRef.current &&
          (pinnedPanelRef.current === 'dict' || dictPinnedRef.current)
        ) {
          setPinnedPanel(pinEnabledRef.current ? 'ai' : null)
        }
        setCompanionKind('ai')
        setAiTarget(entry.target)
      }
    },
    [bookId]
  )

  const panelHistoryNav = useMemo(
    () => getPanelHistoryNavInfo(panelHistory, panelHistoryLabel),
    [panelHistory, panelHistoryLabel]
  )

  const panelHistoryControls = useMemo(
    () => ({
      ...panelHistoryNav,
      onBack: () => navigatePanelHistory(-1),
      onForward: () => navigatePanelHistory(1)
    }),
    [panelHistoryNav, navigatePanelHistory]
  )

  /** 提取指针下可触发「放置查词」的英文单词与语境 */
  const hoverSpotAt = useCallback(
    (
      doc: Document,
      block: HTMLElement | null,
      x: number,
      y: number
    ): {
      word: string
      sentence: string
      range: Range
      block: HTMLElement
      before: string
      after: string
      key: string
      x: number
      y: number
    } | null => {
      if (!block) return null
      const raw = block.textContent ?? ''
      if (!raw.trim()) return null
      const phraseHit = findEncounterMatchAtPoint(encounterMatchesRef.current, doc, x, y, {
        multiWordOnly: true,
        within: block
      })
      if (phraseHit) {
        const phraseText =
          normalizeWhitespace(phraseHit.match.range.toString()) || phraseHit.match.lemma
        if (phraseText && !hasCjk(phraseText)) {
          const start = offsetOfRangeStart(doc, block, phraseHit.match.range)
          const frameRect = doc.defaultView?.frameElement?.getBoundingClientRect()
          const span = findSentenceAt(raw, start)
          return {
            word: phraseText,
            sentence: normalizeWhitespace(raw.slice(span.start, span.end)) || phraseText,
            range: phraseHit.match.range,
            block,
            before: (block.previousElementSibling?.textContent ?? '')
              .trim()
              .replace(/\s+/g, ' ')
              .slice(-160),
            after: (block.nextElementSibling?.textContent ?? '')
              .trim()
              .replace(/\s+/g, ' ')
              .slice(0, 160),
            key: glossBlockKey(block, start, phraseText),
            x: (frameRect?.left ?? 0) + phraseHit.rect.left + phraseHit.rect.width / 2,
            y: (frameRect?.top ?? 0) + phraseHit.rect.bottom
          }
        }
      }
      const point = wordAtPoint(doc, block, x, y, interactionRef.current.wordHitMode)
      if (!point.onText || point.kind !== 'word' || !point.word) return null
      const word = point.word.text.trim()
      if (!/[A-Za-z]/.test(word) || hasCjk(word)) return null
      const range = rangeFromOffsets(doc, block, point.word.start, point.word.end)
      if (!range) return null
      let rect: DOMRect | null = null
      try {
        rect = range.getBoundingClientRect()
      } catch {
        rect = null
      }
      const frameRect = doc.defaultView?.frameElement?.getBoundingClientRect()
      const span = findSentenceAt(raw, point.offset)
      return {
        word,
        sentence: normalizeWhitespace(raw.slice(span.start, span.end)) || word,
        range,
        block,
        before: (block.previousElementSibling?.textContent ?? '')
          .trim()
          .replace(/\s+/g, ' ')
          .slice(-160),
        after: (block.nextElementSibling?.textContent ?? '')
          .trim()
          .replace(/\s+/g, ' ')
          .slice(0, 160),
        key: glossBlockKey(block, point.word.start, word),
        x: (frameRect?.left ?? 0) + (rect ? rect.left + rect.width / 2 : 0),
        y: (frameRect?.top ?? 0) + (rect ? rect.bottom : 0)
      }
    },
    []
  )

  /** 停词定时器触发后打开右侧固定查词栏，并防止首次打开分栏重排把当前词挤出视口 */
  const openDictForHover = useCallback(
    (
      doc: Document,
      index: number,
      spot: NonNullable<ReturnType<typeof hoverSpotAt>>
    ): void => {
      const wasDockClosed = !dockOpenRef.current
      if (inkDocRef.current) {
        clearSelectionInk(inkDocRef.current)
        inkDocRef.current = null
      }
      let cfi: string | null = null
      try {
        cfi = viewRef.current?.getCFI(index, spot.range) ?? null
      } catch {
        cfi = null
      }
      const position = resolveOccurrencePosition(doc, index, spot.range, spot.block)
      hoverLookupActiveKeyRef.current = spot.key
      openDictPanel({
        word: spot.word,
        x: spot.x,
        y: spot.y,
        sentence: spot.sentence,
        cfi,
        before: spot.before,
        after: spot.after,
        position,
        fromHover: true
      })
      if (wasDockClosed && cfi) {
        if (hoverReflowCheckTimerRef.current) {
          clearTimeout(hoverReflowCheckTimerRef.current)
          hoverReflowCheckTimerRef.current = null
        }
        const targetDoc = doc
        const targetRange = spot.range.cloneRange()
        const fallbackCfi = cfi
        const spotKey = spot.key
        hoverReflowCheckTimerRef.current = setTimeout(() => {
          hoverReflowCheckTimerRef.current = null
          if (!dockOpenRef.current) return
          if (dictTargetRef.current?.fromHover !== true) return
          if (hoverLookupActiveKeyRef.current !== spotKey) return
          try {
            const frameRect = (
              targetDoc.defaultView?.frameElement as HTMLElement | null
            )?.getBoundingClientRect()
            const hostRect = hostRef.current?.getBoundingClientRect()
            const rect = targetRange.getBoundingClientRect()
            const offView =
              !frameRect ||
              rect.width === 0 ||
              rect.height === 0 ||
              (styleRef.current.flow === 'scrolled' && hostRect
                ? frameRect.top + rect.bottom <= hostRect.top ||
                  frameRect.top + rect.top >= hostRect.bottom
                : rect.right <= 0 || rect.left >= frameRect.width)
            if (offView) {
              occurrenceNavRef.current = true
              void viewRef.current?.goTo(fallbackCfi).finally(() => {
                setTimeout(() => {
                  occurrenceNavRef.current = false
                }, 180)
              })
            }
          } catch {
            // 跨章后 range 失效时忽略
          }
        }, 180)
      }
    },
    [openDictPanel]
  )

  /** 指针悬停查词：同一词不重复计时，移到新词等待 HOVER_LOOKUP_DELAY 后更新右侧卡片 */
  const trackHoverLookup = useCallback(
    (doc: Document, index: number, block: HTMLElement | null, x: number, y: number): void => {
      if (
        !interactionRef.current.hoverLookup ||
        isCoarsePointer() ||
        !dictReadyRef.current ||
        menuOpenRef.current ||
        hoverLookupBlockedRef.current
      ) {
        cancelHoverLookupTimer()
        return
      }
      const spot = hoverSpotAt(doc, block, x, y)
      if (!spot) {
        cancelHoverLookupTimer()
        hoverLookupDismissedKeyRef.current = null
        return
      }
      if (hoverLookupDismissedKeyRef.current === spot.key) {
        cancelHoverLookupTimer()
        return
      }
      hoverLookupDismissedKeyRef.current = null
      if (
        (dictTargetRef.current && hoverLookupActiveKeyRef.current === spot.key) ||
        hoverLookupPendingKeyRef.current === spot.key
      ) {
        return
      }
      cancelHoverLookupTimer()
      hoverLookupPendingKeyRef.current = spot.key
      hoverLookupTimerRef.current = setTimeout(() => {
        hoverLookupTimerRef.current = null
        hoverLookupPendingKeyRef.current = null
        if (
          !interactionRef.current.hoverLookup ||
          isCoarsePointer() ||
          menuOpenRef.current ||
          hoverLookupBlockedRef.current ||
          modifierDownRef.current.alt ||
          modifierDownRef.current.shift ||
          modifierDownRef.current.control
        ) {
          return
        }
        const liveSpot = hoverSpotAt(doc, block, x, y)
        if (!liveSpot || hoverLookupDismissedKeyRef.current === liveSpot.key) return
        openDictForHover(doc, index, liveSpot)
      }, HOVER_LOOKUP_DELAY)
    },
    [cancelHoverLookupTimer, hoverSpotAt, openDictForHover]
  )

  /** 书页文档换章 / 重载后延迟一拍再画高亮：文档刚就绪时文本节点可能还没排完 */
  const highlightTickTimerRef = useRef<number | null>(null)
  const scheduleHighlightTick = useCallback(() => {
    // 连续快速翻页时只保留最后一个：每个定时器都会触发一次全书高亮重算
    if (highlightTickTimerRef.current !== null) {
      window.clearTimeout(highlightTickTimerRef.current)
    }
    highlightTickTimerRef.current = window.setTimeout(() => {
      highlightTickTimerRef.current = null
      setHighlightTick((tick) => tick + 1)
    }, 120)
  }, [])
  highlightTickRef.current = scheduleHighlightTick

  useEffect(
    () => () => {
      if (highlightTickTimerRef.current !== null) {
        window.clearTimeout(highlightTickTimerRef.current)
      }
    },
    []
  )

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

  const paintSentenceMarks = useCallback((): void => {
    const view = viewRef.current
    if (!view) return
    paintSentenceBookmarksForView(
      view,
      bookmarksRef.current,
      locationRef.current.chapterIndex,
      pulseBookmarkIdRef.current
    )
  }, [])

  const triggerBookmarkPulse = useCallback((id: string | null): void => {
    if (pulseBookmarkTimerRef.current) {
      clearTimeout(pulseBookmarkTimerRef.current)
      pulseBookmarkTimerRef.current = null
    }
    pulseBookmarkIdRef.current = id
    if (!id) return
    pulseBookmarkTimerRef.current = setTimeout(() => {
      pulseBookmarkTimerRef.current = null
      pulseBookmarkIdRef.current = null
    }, 700)
  }, [])

  useEffect(
    () => () => {
      if (pulseBookmarkTimerRef.current) {
        clearTimeout(pulseBookmarkTimerRef.current)
        pulseBookmarkTimerRef.current = null
      }
    },
    []
  )

  /**
   * 重算"当前这一页上有哪些书签"，并同步重绘书页正文里的句末 `/` 书签标记。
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
      if (
        prev.length === next.length &&
        prev.every(
          (mark, i) =>
            mark.id === next[i].id &&
            mark.color === next[i].color &&
            mark.scope === next[i].scope
        )
      ) {
        return prev
      }
      return next
    })
    paintSentenceMarks()
  }, [paintSentenceMarks])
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

  // 书签增删改之后立刻重算一次：在"当前页加的/删的"要马上反映到丝带标识与句末 `/` 上
  useEffect(() => {
    bookmarksRef.current = bookmarks
    refreshPageMarksRef.current()
  }, [bookmarks])

  // 章节加载、排版样式或分栏几何变更后重绘句末 `/` 标记，确保坐标与正文严格对齐
  useEffect(() => {
    if (!ready || leaving) return
    paintSentenceMarks()
  }, [ready, leaving, bookmarks, locationIndex, highlightTick, style, spread, paintSentenceMarks])

  /**
   * 把高亮画到当前章节。
   * 高亮只影响"画"，不改 DOM；CFI 漂了的会用 quote 在章内模糊找回并把新 CFI 回写。
   */
  useEffect(() => {
    if (!ready || leaving) return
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

    // 换书要重来：CFI 只在一个书内唯一，上一本的 lastCfi 可能和这本首屏撞上
    encounterCfiRef.current = null

    const flush = (): void => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      const pending = pendingRef.current
      pendingRef.current = null
      if (preserveProgressRef.current) return
      if (pending) void window.api.progress.save(bookId, pending.cfi, pending.fraction)
    }

    const scheduleSave = (cfi: string | null, frac: number): void => {
      if (preserveProgressRef.current) return
      pendingRef.current = { cfi, fraction: frac }
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null
        const pending = pendingRef.current
        pendingRef.current = null
        if (pending) void window.api.progress.save(bookId, pending.cfi, pending.fraction)
      }, SAVE_DELAY)
    }

    /**
     * 「再遇见加成」+ 正文虚线下划线（docs/15 §8.4，可优化项 3）。
     *
     * 三点约束都在这里落地：
     * - 同一 CFI 不重复发请求：改字号/主题触发的 relocate 只补画，不再问一次；
     * - 600ms 去抖：连按翻页键时只算最后停下的那一页，不是每页都发一次；
     * - 「每卡每天一次」不在这里判，主进程用 cards_srs.updated_at 在 SQL 里挡掉。
     */
    const applyEncounterHint = (cfi: string, range: Range | null, lemmas: string[]): void => {
      if (!range) return
      if (!interactionRef.current.encounterHint) return
      if (encounterCfiRef.current !== cfi) return
      const page = pageRangeRef.current
      if (!page || page.range !== range) return
      try {
        paintEncounterHint(page.doc, range, lemmas, styleRef.current.theme)
      } catch {
        // 书页文档正在换章时 Range 会失效：这一页当没有提示，别在阅读路径上抛
      }
    }

    const scheduleEncounter = (
      cfi: string | null,
      range: Range | null,
      immediate = false
    ): void => {
      if (!cfi) return
      if (!immediate && cfi === encounterCfiRef.current) {
        // 同一页重排（改字号 / 主题 / 重新渲染）：不重复请求，用这一页的缓存词表补画
        const cached = encounterLemmasRef.current
        if (cached && cached.cfi === cfi) applyEncounterHint(cfi, range, cached.lemmas)
        return
      }
      if (encounterTimerRef.current) {
        clearTimeout(encounterTimerRef.current)
        encounterTimerRef.current = null
      }
      const runScan = (): void => {
        // 去抖窗口里又翻页了：这一页不再算「再遇见」
        if (cfi !== locationRef.current.cfi) return
        const { lemmas, pageText } = extractEncounterPage(range)
        encounterCfiRef.current = cfi
        if (!lemmas.length && !pageText) {
          encounterLemmasRef.current = { cfi, lemmas: [] }
          clearEncounterHint()
          return
        }
        const seq = ++encounterReqSeqRef.current
        // 浏览器壳 / 复习库未就绪时 IPC 会拒绝：阅读不该被复习系统打断，静默跳过
        void window.api.review
          .encounter(lemmas, pageText)
          .then((result) => {
            if (!result || seq !== encounterReqSeqRef.current) return
            const hitLemmas = Array.isArray(result.lemmas) ? result.lemmas : []
            encounterLemmasRef.current = { cfi, lemmas: hitLemmas }
            applyEncounterHint(cfi, range, hitLemmas)
          })
          .catch(() => {})
      }
      if (immediate) {
        runScan()
        return
      }
      encounterTimerRef.current = setTimeout(() => {
        encounterTimerRef.current = null
        runScan()
      }, 600)
    }

    /** 新收词/词组后立刻作废当前页缓存并重扫：刚加入的词条马上在正文里画出虚线 */
    refreshEncounterRef.current = () => {
      encounterCfiRef.current = null
      encounterLemmasRef.current = null
      if (encounterTimerRef.current) {
        clearTimeout(encounterTimerRef.current)
        encounterTimerRef.current = null
      }
      scheduleEncounter(locationRef.current.cfi, pageRangeRef.current?.range ?? null, true)
    }

    dragCommitSyncRef.current = () => {
      scheduleSave(locationRef.current.cfi, locationRef.current.fraction)
      if (pageRangeRef.current?.range) {
        scheduleEncounter(locationRef.current.cfi, pageRangeRef.current.range)
      }
    }

    const run = async (): Promise<void> => {
      try {
        const startedAt = performance.now()
        const prefetched = consumeReaderPrefetch(bookId)
        let savedStyle: ReaderStyle
        let progress: Awaited<ReturnType<typeof window.api.progress.get>>
        let bytes: Uint8Array
        if (prefetched) {
          const loaded = await prefetched
          if (cancelled) return
          savedStyle = loaded.savedStyle
          progress = loaded.progress
          bytes = loaded.bytes
        } else {
          const [s, p] = await Promise.all([
            window.api.settings.getReaderStyle(bookId),
            window.api.progress.get(bookId)
          ])
          if (cancelled) return
          savedStyle = s
          progress = p
          const waitOpen = Math.max(0, deferOpenRef.current - (performance.now() - startedAt))
          if (waitOpen > 0) {
            await new Promise<void>((resolve) => window.setTimeout(resolve, waitOpen))
            if (cancelled) return
          }
          bytes = await window.api.books.read(bookId)
          if (cancelled) return
        }

        // 全局主题是唯一真源：这本书存的主题只当排版快照，打开时一律跟全局走
        const initialStyle: ReaderStyle = { ...savedStyle, theme: getAppearanceSnapshot().theme }
        setStyle(initialStyle)

        const file = fileFromBookBytes(bytes, bookId)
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

        const initRect = host.getBoundingClientRect()
        const initCols: 1 | 2 =
          initialStyle.flow === 'scrolled'
            ? 1
            : spreadColumnsFor(
                { width: initRect.width, height: initRect.height },
                initialStyle.spread,
                initialStyle.fontSize
              )
        const initSpread = spreadConfigFor(initCols, initialStyle.fontSize)
        spreadConfigRef.current = initSpread
        if (view.renderer) {
          try {
            view.renderer.setAttribute('flow', initialStyle.flow)
            applySpreadConfig(view.renderer, initSpread)
          } catch {
            // 初次挂载时文档尚未加载，ready 后会再同步一次
          }
          view.renderer.addEventListener('scroll', () => {
            if (styleRef.current.flow !== 'scrolled') return
            dismissHoverGloss()
            cancelHoverLookupTimer()
            if (menuOpenRef.current) closeMenuRef.current()
          })
        }
        view.renderer?.setStyles?.(readerCssFor(initialStyle))

        view.addEventListener('relocate', (event: Event) => {
          const detail = (event as CustomEvent<RelocateDetail>).detail ?? {}
          const frac = typeof detail.fraction === 'number' ? detail.fraction : 0
          progressStore.patch({ fraction: frac })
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
          /*
           * 判断这一次 relocate 是不是「翻页」：
           *   1. 停靠切换会连发 1–2 条**不同 CFI** 的重排（实测：先旧页首、再新页首，
           *      后面是同一条的重复）。重排后 CFI 真的会变，所以不能只比 CFI，
           *      用"紧随切换的 1–2 条"这个有界计数（不是墙钟时间窗）兜住；
           *   2. 同一条 relocate 会重复回调好几次：签名（CFI + 章节 + 进度）相同就只算一次，
           *      否则重复回调会把刚保住的面板又关掉。
           * 只有以上两种之外的 relocate 才是真翻页 / 真跳转。
           */
          const nextCfi = typeof detail.cfi === 'string' && detail.cfi ? detail.cfi : null
          const relocateSig = `${nextCfi ?? ''}|${sectionIndex}|${frac.toFixed(6)}`
          const repeated = relocateSig === lastRelocateSigRef.current
          lastRelocateSigRef.current = relocateSig
          const pinReflow = !repeated && pinReflowPendingRef.current > 0
          if (pinReflow) pinReflowPendingRef.current -= 1
          const layoutOnly = repeated || pinReflow
          locationRef.current = {
            cfi: nextCfi,
            chapterIndex: sectionIndex,
            chapterLabel: chapterLabel || (sameSection ? chapterLabelRef.current : ''),
            fraction: frac
          }
          // 落地后把本次非顺序跳转记入阅读位置历史栈（供 Alt+←/→、鼠标侧键与顶栏回退按钮使用）
          if (!layoutOnly && nextCfi) {
            if (navigatingReadingHistoryRef.current) {
              navigatingReadingHistoryRef.current = false
              pendingJumpFromRef.current = null
            } else if (pendingJumpFromRef.current) {
              const fromEntry = pendingJumpFromRef.current
              pendingJumpFromRef.current = null
              const nextHistory = recordReadingJump(readingHistoryRef.current, fromEntry, {
                cfi: nextCfi,
                label: locationRef.current.chapterLabel || undefined
              })
              readingHistoryRef.current = nextHistory
              setReadingHistory(nextHistory)
            }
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
          // 「再遇见」只标当前页：先撤旧页的线；同一页重排会由 scheduleEncounter 用缓存补画
          // （必须放在 scheduleEncounter 之前：缓存补画是同步的，后清会把刚画的线抹掉）
          clearEncounterHint()
          refreshPageMarksRef.current()
          // 换章必须停朗读并清高亮（旧 doc 已销毁，Range 失效）；
          // 连续滚动模式只要朗读所在章节文档仍在挂载窗口内，跨章边界时不断开朗读
          if (lastSectionRef.current !== null && lastSectionRef.current !== sectionIndex) {
            const ttsDoc = ttsSourceRef.current?.doc ?? null
            const keepTtsInScroll =
              styleRef.current.flow === 'scrolled' &&
              Boolean(
                ttsDoc &&
                  view.renderer?.getContents?.().some((entry) => entry.doc === ttsDoc)
              )
            if (!keepTtsInScroll) {
              stopTtsRef.current()
            }
          }
          lastSectionRef.current = sectionIndex
          markActiveReadingRef.current()
          if (!suppressDragSaveRef.current) {
            scheduleSave(detail.cfi ?? null, frac)
            // 「再遇见加成」：把这一页的词交给主进程筛活卡（同页重排/连续翻页都不重复发）
            scheduleEncounter(
              typeof detail.cfi === 'string' && detail.cfi ? detail.cfi : null,
              detail.range ?? null
            )
          }
          // 页码：本章序号 + 本章当前页；全书页数来自后台测量
          pageLocRef.current = {
            index: sectionIndex,
            page: Number(view.renderer.page) || 1
          }
          recomputePage()
          // 新页停稳后预取一张截图，供下一次翻页做真实纸页
          if (!suppressDragSaveRef.current) {
            snapshotSchedulerRef.current()
          }
          // 换页/换章后旧的文档已销毁，菜单与高亮都要清掉
          setMenu(null)
          // 查词弹窗钉在划词那一下的位置上：翻页后词已不在那儿，直接收起来。
          // 例外：「本书出现」的跳转 / 返回自己会触发 relocate，这时面板要留着
          //（跳转完还会把锚点挪到词旁边）；用户自己翻页则把跳转状态一并清掉。
          if (!occurrenceNavRef.current) {
            // 同一位置的重新排版不算翻页（2026-12-05 修复：原来用 2.2s 墙钟猜，太粗）
            if (!layoutOnly) {
              // 停靠或已移出到独立外窗的查词卡片是"常驻参考栏"：翻页不收起它（浮窗才按 D71 收）
              if (!dictPinnedRef.current && !dictDetachedRef.current) setDictTarget(null)
              if (bookJumpRef.current) {
                bookJumpRef.current = null
                setJumpedOccurrence(null)
                clearOccurrenceHighlight(viewRef.current)
              }
              if (reviewHighlightActiveRef.current) {
                reviewHighlightActiveRef.current = false
                clearOccurrenceHighlight(viewRef.current)
              }
            }
          }
          dropHover()
          cancelHoverLookupTimer()
          hoverLookupDismissedKeyRef.current = null
          hoverLookupActiveKeyRef.current = null
          // Alt 悬停气泡属于"这一页的这一个词"：翻页/重排立刻收起
          dismissHoverGloss()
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

          // 先做字格命中判定：普通点词时点在段右侧留白/空隙直接返回 null；
          // 快捷键整句模式下允许词间空格、对齐缝隙与行间轻度空隙也选上该句。
          const hitMode = interactionRef.current.wordHitMode
          const sentenceMode = isSentenceMode(event)
          const point = wordAtPoint(doc, block, event.clientX, event.clientY, hitMode)
          const offset = sentenceMode
            ? point.onText
              ? point.offset
              : sentenceOffsetAtPoint(doc, block, event.clientX, event.clientY)
            : point.onText
              ? point.offset
              : null
          if (offset === null) return null

          if (!sentenceMode) {
            const word = point.word
            // 标点上取到的 word 是"左边那个词"（宽松模式悬停时亮它）；点击标点仍然应该给整句菜单，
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
            // 精准模式：空格和标点上悬停本就不亮任何内容（只有中文单字退化成整句时才亮整句），
            // 左键点击也不再悄悄退化成整句菜单，保持"没亮就不会误点中"。
            if (hitMode === 'strict' && point.kind !== 'cjk') return null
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
          // 拖选本身只是"一段文本"，但 AI 与笔记要的是**它所在的句子**：
          // 拿拖选文本当语境的话，加词组会得到「释义 / 词组 / 释义」这种三行同义的东西。
          // 所以按选区起点回查所在句；查不出来（跨段、块里没句读）才退回拖选原文。
          // text 保持拖选原文不动：菜单顶部显示的必须是用户真正选中的那一段。
          const raw = snapshot.block.textContent ?? ''
          // 选区的文档直接从 Range 身上取：书页是另一个 realm，也省得依赖外层作用域里有没有 doc
          const rangeDoc = snapshot.range.startContainer.ownerDocument
          const start = rangeDoc
            ? offsetOfRangeStart(rangeDoc, snapshot.block, snapshot.range)
            : 0
          const span = findSentenceAt(raw, start)
          const sentence = normalizeWhitespace(raw.slice(span.start, span.end)) || snapshot.text
          return {
            unit: 'selection',
            text: snapshot.text,
            word: snapshot.word,
            sentence,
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
          if (inkDocRef.current && inkDocRef.current !== doc) {
            clearSelectionInk(inkDocRef.current)
          }
          inkDocRef.current = doc
          paintSelectionInk(doc, range)
        }

        /** 修饰键 + 左键：默认用免费句子翻译（或按模型设置走 AI 精读），不经过菜单 */
        const askAiDirect = (doc: Document, index: number, resolved: ResolvedSelection): void => {
          const target = buildTarget(doc, index, resolved)
          clearHover()
          cancelHoverLookupTimer()
          lockSelectionInk(doc, resolved.range)
          clearSelection(doc)
          // 中文词不走"词模式"：那套模板是给英文词准备的（词性/搭配/例句）
          const wordMode = resolved.unit === 'word' && !!resolved.word && !hasCjk(resolved.word)
          const ft = freeTranslateRef.current
          const preferFree = ft.enabled && (!aiHasKeyRef.current || ft.preferOverAi)
          const mode: AiTarget['mode'] = wordMode
            ? 'word'
            : preferFree
              ? 'translate'
              : 'passage'
          const nextAi: AiTarget = {
            text: resolved.text.slice(0, 3000),
            word: wordMode ? (resolved.word ?? undefined) : undefined,
            mode,
            cfi: target.cfi,
            before: target.before,
            after: target.after
          }
          setCompanionKind('ai')
          setAiTarget(nextAi)
          recordAiHistoryRef.current(nextAi)
          // 这里只清菜单状态，别换成 closeMenu()：它刚画好墨迹，closeMenu 会把墨迹一起清掉
          setMenu(null)
          if (pinnedPanelRef.current !== 'notes') setShowNotes(false)
          setShowSettings(false)
          if (
            companionDetachedRef.current ||
            !dictPinnedRef.current ||
            interactionRef.current.hoverLookup
          ) {
            setDictTarget(null)
            if (interactionRef.current.hoverLookup && pinnedPanelRef.current === 'dict') {
              setPinnedPanel(null)
            }
          }
          // 面板一开就念原文：先把音频合成起来，和解释同时在跑，开口时基本是缓存命中
          void window.api.tts?.prepare?.(resolved.text, wordMode ? 'word' : 'selection')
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
          // 精确到句末的书签锚点：右键任意词/句/选区/段落都能在其所在句末切换书签
          let bookmarkAnchor: MenuState['bookmarkAnchor'] = null
          let sentenceBookmark: Bookmark | null = null
          if (currentView) {
            const rawAnchor = sentenceEndAnchorForSelection(
              currentView,
              doc,
              index,
              resolved.block,
              resolved.range,
              resolved.unit
            )
            if (rawAnchor) {
              bookmarkAnchor = {
                cfi: rawAnchor.cfi,
                excerpt: rawAnchor.excerpt,
                chapterIndex: rawAnchor.chapterIndex,
                chapterLabel: chapterLabelRef.current,
                fraction: locationRef.current.fraction
              }
              sentenceBookmark =
                bookmarksRef.current.find(
                  (item) => item.scope === 'sentence' && item.cfi === rawAnchor.cfi
                ) ?? null
            }
          }
          const position = resolveOccurrencePosition(doc, index, resolved.range, resolved.block)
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
            annotation,
            bookmarkAnchor,
            sentenceBookmark,
            position
          })
          // 菜单一弹出就预取：用户从菜单移到「朗读」再点下去通常要 300~600ms，
          // 这段时间足够把音频合成好，点下去基本是瞬发；就算不点，也只是多一条缓存。
          void window.api.tts?.prepare?.(resolved.text, resolved.unit)
          setShowToc(false)
          setShowSearch(false)
          setShowSettings(false)
          if (pinnedPanelRef.current !== 'notes') setShowNotes(false)
        }

        /**
         * 「再遇见」词直接查词（可优化项 3）：点一下就看自己存过的释义，不经过划词菜单。
         * 锚点用词矩形而不是点击点，查词弹窗贴着词展开；保留选区墨迹方便定位。
         */
        const openDictForWord = (
          doc: Document,
          index: number,
          resolved: ResolvedSelection,
          anchorRect?: DOMRect | null
        ): void => {
          const word = resolved.word?.trim() || resolved.text.trim()
          if (!word) return
          const target = buildTarget(doc, index, resolved)
          const position = resolveOccurrencePosition(doc, index, resolved.range, resolved.block)
          const frameRect = doc.defaultView?.frameElement?.getBoundingClientRect()
          let rect: DOMRect | null = anchorRect ?? null
          if (!rect) {
            try {
              rect = resolved.range.getBoundingClientRect()
            } catch {
              rect = null
            }
          }
          const x = (frameRect?.left ?? 0) + (rect ? rect.left + rect.width / 2 : 0)
          const y = (frameRect?.top ?? 0) + (rect ? rect.bottom : 0)
          cancelHoverLookupTimer()
          hoverLookupDismissedKeyRef.current = null
          const startOffset = offsetOfRangeStart(doc, resolved.block, resolved.range)
          hoverLookupActiveKeyRef.current = glossBlockKey(resolved.block, startOffset, word)
          clearHover()
          lockSelectionInk(doc, resolved.range)
          clearSelection(doc)
          // 复用「查词」的同一套收菜单 / 让位浮层 / 建出现索引逻辑（R3-F3）
          openDictPanel({
            word,
            x,
            y,
            sentence: resolved.sentence || resolved.text,
            cfi: target.cfi,
            before: target.before,
            after: target.after,
            position,
            fromHover: false
          })
          void window.api.tts?.prepare?.(resolved.text, 'word')
        }

        view.addEventListener('load', (event: Event) => {
          const detail = (event as CustomEvent<{ doc?: Document; index?: number }>).detail
          const doc = detail?.doc
          if (!doc) return
          const lang = resolveDocumentLang({
            existingLang: doc.documentElement.lang,
            xmlLang: doc.documentElement.getAttribute('xml:lang'),
            bookLanguage: view.book.metadata?.language,
            sampleText: doc.body?.textContent
          })
          if (lang) doc.documentElement.lang = lang
          const index = detail?.index ?? 0
          doc.addEventListener('keydown', onKeydown)
          highlightTickRef.current()

          // 左键按下即进入"可能拖选"的状态；这期间不自动选词
          let pointerDown = false
          let suppressClick = false
          let hadBlockedAtDown = false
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
                dismissHoverGloss()
                return
              }
              // 菜单或浮窗墨迹开着的时候不在底下继续点亮；停靠查词期间允许继续滑过其他单词实时查询
              if (menuOpenRef.current || (inkDocRef.current && !dictPinnedRef.current)) {
                dropHover()
                dismissHoverGloss()
                cancelHoverLookupTimer()
                return
              }
              // 鼠标事件自带修饰键状态：从别处按着 Shift 移进来也能立刻对上
              modifierDownRef.current.shift = mouse.shiftKey
              modifierDownRef.current.alt = mouse.altKey
              modifierDownRef.current.control = mouse.ctrlKey
              const sentenceActive = isSentenceMode(mouse)
              const paragraphActive = isParagraphMode(mouse)
              const block = (mouse.target as Element | null)?.closest(BLOCK_SELECTOR) as
                | HTMLElement
                | null
              lastPointerRef.current = block
                ? { doc, sectionIndex: index, block, x: mouse.clientX, y: mouse.clientY }
                : null
              updateHover(
                doc,
                index,
                mouse.target,
                mouse.clientX,
                mouse.clientY,
                sentenceActive,
                paragraphActive
              )
              // Alt 悬停微型释义：换词先收起旧气泡，同一个词停满 240ms 才出（可优化项 1）
              if (mouse.altKey && !sentenceActive && !paragraphActive) {
                cancelHoverLookupTimer()
                trackHoverGloss(doc, block, mouse.clientX, mouse.clientY)
              } else {
                if (hoverGlossKeyRef.current) dismissHoverGloss()
                if (!sentenceActive && !paragraphActive) {
                  trackHoverLookup(doc, index, block, mouse.clientX, mouse.clientY)
                } else {
                  cancelHoverLookupTimer()
                }
              }
            })
          })

          doc.addEventListener('mouseleave', () => {
            lastPointerRef.current = null
            clearHover()
            dismissHoverGloss()
            cancelHoverLookupTimer()
            hoverLookupDismissedKeyRef.current = null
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
            if (down) cancelHoverLookupTimer()
            // 松开 Alt 一律收气泡（指针没动也立刻消失）
            if (key === 'Alt' && !down) dismissHoverGloss()
            refreshHoverTone()
          }
          doc.addEventListener('keydown', (event) => modifierKey(event, true))
          doc.addEventListener('keyup', (event) => modifierKey(event, false))
          // 窗口失焦后按键状态会失真（比如按着 Shift 切走再切回来）
          doc.defaultView?.addEventListener('blur', () => {
            modifierDownRef.current = { shift: false, alt: false, control: false }
            cancelHoverLookupTimer()
            dismissHoverGloss()
            refreshHoverTone()
          })

          // 书页内鼠标前进/后退侧键（button 3 / 4）与书内超链接/脚注点击（记录跳转前位置）
          doc.addEventListener('mouseup', (e) => {
            const mouse = e as MouseEvent
            if (mouse.button === 3) {
              if (navigateReadingHistoryRef.current(-1)) mouse.preventDefault()
            } else if (mouse.button === 4) {
              if (navigateReadingHistoryRef.current(1)) mouse.preventDefault()
            }
          })
          doc.addEventListener(
            'click',
            (e) => {
              const anchor = (e.target as Element | null)?.closest?.('a[href]')
              if (!anchor) return
              const href = anchor.getAttribute('href') ?? ''
              if (!href || /^https?:\/\//i.test(href) || /^mailto:/i.test(href)) return
              if (locationRef.current.cfi) {
                pendingJumpFromRef.current = {
                  cfi: locationRef.current.cfi,
                  label: locationRef.current.chapterLabel || undefined
                }
              }
            },
            true
          )

          // 翻页模式下滚轮 / 触控板两指滑动 = 上一页 / 下一页。
          // 横向、纵向都认（两指左右滑只发 deltaX），累计与上锁都在 handleWheel 里。
          doc.addEventListener(
            'wheel',
            (event) => {
              // 滚轮/两指一滑：先收掉 Alt 悬停气泡与未触发的放置查词（滚动后词已不在原处）
              dismissHoverGloss()
              cancelHoverLookupTimer()
              // 正在拖选：滚轮不翻页，免得选区被换页打断
              if (pointerDown || hasNativeSelection()) return
              handleWheel(event as WheelEvent)
            },
            { passive: false }
          )

          doc.addEventListener('mousedown', (e) => {
            markActiveReadingRef.current()
            const mouse = e as MouseEvent
            // 一按下就收气泡并取消放置查词定时器：点击/拖选/右键都不该被悬停抢跑
            dismissHoverGloss()
            cancelHoverLookupTimer()
            if (mouse.button === 2) {
              // 阻止浏览器在右键按下时改写原生选区：尤其是按住 Shift 右键选整句时，
              // Chromium 会把 foliate 翻页/上次点击留下的折叠光标扩成到鼠标处的残缺选区，
              // 导致 contextmenu 优先读到它而不是按光标位置选整句。
              if (!isCoarsePointer()) mouse.preventDefault()
              return
            }
            if (mouse.button !== 0) return
            // 按住整句/整段修饰键左键按下时，同样阻止 Shift+Click 从残留折叠光标拉出跨句原生选区
            if (!isCoarsePointer() && (isParagraphMode(mouse) || isSentenceMode(mouse))) {
              mouse.preventDefault()
            }
            // 菜单开着时在书页空白处按下就先收起：SelectionMenu 只听主窗口的 mousedown，
            // iframe 里的点击它收不到；不在这里关，菜单会一直挂在书页上
            hadBlockedAtDown = Boolean(overlayRef.current || menuOpenRef.current)
            if (menuOpenRef.current && !(mouse.target as Element | null)?.closest(BLOCK_SELECTOR)) {
              closeMenu()
            }
            pointerDown = true
            // 每次按下都重置：上一次拖选留下的标记不能吞掉这一次的点击
            suppressClick = false
            downAt = { x: mouse.clientX, y: mouse.clientY }
            // 一开始拖就撤掉"自动选词"的颜色，让原生选区看得清
            clearHover()

            // 外侧留白 / 页边窄带 / 触屏左滑右滑：交由舞台手势判断跟手拖翻
            const targetEl = mouse.target as Element | null
            if (
              !hadBlockedAtDown &&
              !mouse.ctrlKey &&
              !mouse.shiftKey &&
              !mouse.altKey &&
              !mouse.metaKey &&
              !targetEl?.closest('a[href]')
            ) {
              const inBlock = Boolean(targetEl?.closest(BLOCK_SELECTOR))
              const fRect = doc.defaultView?.frameElement?.getBoundingClientRect()
              const hRect = hostRef.current?.getBoundingClientRect()
              const hx = fRect && hRect ? fRect.left + mouse.clientX - hRect.left : mouse.clientX
              const hostW = hRect?.width ?? 1
              const sp = spreadRef.current
              const bLeft = sp ? Math.max(0, sp.left) : 0
              const bRight = sp ? Math.min(hostW, sp.right) : hostW
              const nearEdge = hx <= bLeft + 44 || hx >= bRight - 44
              if (!inBlock || isCoarsePointer() || (nearEdge && !resolveAt(doc, mouse))) {
                startStageGestureRef.current({
                  sourceDoc: doc,
                  target: targetEl,
                  clientX: mouse.clientX,
                  clientY: mouse.clientY,
                  allowMarginClick: false,
                  onDragActivated: () => {
                    suppressClick = true
                    pointerDown = false
                    clearHover()
                  }
                })
              }
            }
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

            // Alt+轻点单词 = 只浮出微型释义（可优化项 1）：不弹划词菜单、不开查词面板
            // 浮层守卫（R3-F1）：菜单 / 查词 / AI 面板（含停靠）已开时不抢这次点击
            const glossSettings = interactionRef.current
            if (
              glossSettings.altHoverGloss &&
              glossSettings.sentenceModifier !== 'Alt' &&
              mouse.altKey &&
              dictReadyRef.current &&
              !overlayRef.current &&
              !menuOpenRef.current &&
              !pinnedPanelRef.current &&
              !isParagraphMode(mouse) &&
              !isSentenceMode(mouse)
            ) {
              const block = target?.closest(BLOCK_SELECTOR) as HTMLElement | null
              mouse.preventDefault()
              mouse.stopPropagation()
              if (block) showHoverGlossNow(doc, block, mouse.clientX, mouse.clientY)
              // 按住 Alt 的点击只用来「扫一眼」：不弹菜单、不打开查词面板，也不当空白翻页
              return
            }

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
              const fRect = doc.defaultView?.frameElement?.getBoundingClientRect()
              const winY = (fRect?.top ?? 0) + mouse.clientY
              mouse.preventDefault()
              turnPageRef.current(mouse.clientX / width < TAP_PREV_ZONE ? -1 : 1, winY)
              return
            }

            /*
             * 点块外留白（左右外页边距）：若按下前没有任何浮层/菜单开着，点击左/右外缘翻页；
             * 若浮层/菜单开着或落在段落内部（哪怕段落右侧空白/行间空隙），只关浮层不翻页。
             */
            const inBlock = Boolean(target?.closest(BLOCK_SELECTOR))
            if (
              !inBlock &&
              !isCoarsePointer() &&
              (encounterWordsRef.current.size > 0 || encounterMatchesRef.current.length > 0)
            ) {
              /*
               * 「再遇见」下划线可能画在非段落块里（标题页的 div、封面上的书名等）：
               * 那些位置本来没有划词菜单，但下划线承诺了「点一下看自己存的释义」，
               * 所以这里单独给一条直达查词的路，不要求目标是 p / li。
               */
              const hitEncounter = findEncounterMatchAtPoint(
                encounterMatchesRef.current,
                doc,
                mouse.clientX,
                mouse.clientY
              )
              if (hitEncounter) {
                const startNode = hitEncounter.match.range.startContainer
                const wordRoot =
                  (target as HTMLElement | null) ??
                  (startNode.nodeType === 1
                    ? (startNode as HTMLElement)
                    : startNode.parentElement)
                const phraseText =
                  normalizeWhitespace(hitEncounter.match.range.toString()) ||
                  hitEncounter.match.lemma
                if (wordRoot && phraseText) {
                  const raw = wordRoot.textContent ?? ''
                  const offset = offsetOfRangeStart(doc, wordRoot, hitEncounter.match.range)
                  const span = findSentenceAt(raw, offset)
                  const sentence =
                    normalizeWhitespace(raw.slice(span.start, span.end)) || phraseText
                  mouse.preventDefault()
                  mouse.stopPropagation()
                  openDictForWord(
                    doc,
                    index,
                    {
                      unit: 'word',
                      text: phraseText,
                      word: phraseText,
                      sentence,
                      range: hitEncounter.match.range,
                      block: wordRoot
                    },
                    hitEncounter.rect
                  )
                  return
                }
              }
              const wordRoot = target as HTMLElement | null
              const raw = wordRoot?.textContent ?? ''
              if (wordRoot && raw.trim()) {
                const hit = wordAtPoint(
                  doc,
                  wordRoot,
                  mouse.clientX,
                  mouse.clientY,
                  interactionRef.current.wordHitMode
                )
                if (
                  hit.onText &&
                  hit.kind === 'word' &&
                  hit.word &&
                  encounterWordsRef.current.has(normalizeEncounterWord(hit.word.text))
                ) {
                  const range = rangeFromOffsets(doc, wordRoot, hit.word.start, hit.word.end)
                  if (range) {
                    const span = findSentenceAt(raw, hit.offset)
                    const sentence =
                      normalizeWhitespace(raw.slice(span.start, span.end)) || hit.word.text
                    mouse.preventDefault()
                    mouse.stopPropagation()
                    openDictForWord(doc, index, {
                      unit: 'word',
                      text: hit.word.text,
                      word: hit.word.text,
                      sentence,
                      range,
                      block: wordRoot
                    })
                    return
                  }
                }
              }
            }
            if (!inBlock) {
              // 启用左右翻页按钮时禁用点击书页边缘翻页，避免与按钮区域误触；点空白仍正常关闭浮层/菜单
              const canMarginTurn =
                !hadBlockedAtDown &&
                !menuOpenRef.current &&
                !overlayRef.current &&
                !styleRef.current.pageButtons
              if (menuOpenRef.current) closeMenu()
              closeOverlaysRef.current()
              if (canMarginTurn && styleRef.current.flow === 'paginated') {
                const fRect = doc.defaultView?.frameElement?.getBoundingClientRect()
                const hRect = hostRef.current?.getBoundingClientRect()
                if (fRect && hRect && hRect.width > 0) {
                  const hx = fRect.left + mouse.clientX - hRect.left
                  const winY = fRect.top + mouse.clientY
                  if (hx < hRect.width * 0.28) turnPageRef.current(-1, winY)
                  else if (hx > hRect.width * 0.72) turnPageRef.current(1, winY)
                }
              }
              return
            }
            // 「再遇见」在学多词词组：点在词组任一词或词间空格/虚线上，直接打开该词组的查词面板
            if (
              !isParagraphMode(mouse) &&
              !isSentenceMode(mouse) &&
              !isCoarsePointer() &&
              encounterMatchesRef.current.length > 0
            ) {
              const blockEl = target?.closest(BLOCK_SELECTOR) as HTMLElement | null
              const phraseHit = findEncounterMatchAtPoint(
                encounterMatchesRef.current,
                doc,
                mouse.clientX,
                mouse.clientY,
                { multiWordOnly: true, within: blockEl }
              )
              if (phraseHit && blockEl) {
                const phraseText =
                  normalizeWhitespace(phraseHit.match.range.toString()) || phraseHit.match.lemma
                if (phraseText) {
                  const raw = blockEl.textContent ?? ''
                  const offset = offsetOfRangeStart(doc, blockEl, phraseHit.match.range)
                  const span = findSentenceAt(raw, offset)
                  const sentence =
                    normalizeWhitespace(raw.slice(span.start, span.end)) || phraseText
                  mouse.preventDefault()
                  mouse.stopPropagation()
                  openDictForWord(
                    doc,
                    index,
                    {
                      unit: 'word',
                      text: phraseText,
                      word: phraseText,
                      sentence,
                      range: phraseHit.match.range,
                      block: blockEl
                    },
                    phraseHit.rect
                  )
                  return
                }
              }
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
            // 「再遇见」在学词：直接看查词面板，不弹划词菜单（可优化项 3）
            if (
              resolved.unit === 'word' &&
              resolved.word &&
              encounterWordsRef.current.has(normalizeEncounterWord(resolved.word))
            ) {
              openDictForWord(doc, index, resolved)
              return
            }
            // 快捷查词（默认开启）：左键点击英文单词直接打开词典（右键或取消开关时出划词菜单）
            if (
              interactionRef.current.quickClickLookup &&
              dictReadyRef.current &&
              resolved.unit === 'word' &&
              resolved.word &&
              !hasCjk(resolved.word)
            ) {
              openDictForWord(doc, index, resolved)
              return
            }
            openMenuFor(doc, index, resolved, toWindowPoint(doc, mouse))
          })

          doc.addEventListener('contextmenu', (e) => {
            const mouse = e as MouseEvent
            if (!(mouse.target as Element | null)?.closest(BLOCK_SELECTOR)) return
            mouse.preventDefault()
            mouse.stopPropagation()
            // 按住整句/整段修饰键时，右键明确取光标所在的整句/整段，
            // 不被残留的原生选区截胡；普通右键才优先针对已有拖选操作。
            const preferAtPoint = isParagraphMode(mouse) || isSentenceMode(mouse)
            const snapshot = preferAtPoint ? null : snapshotSelection(doc)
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
           * 触屏的长按选词、拖手柄扩选全是系统行为，应用只能监听 selectionchange，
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
        setChapterMarkers([])
        void resolveChapterMarkers(view).then((markers) => {
          if (!cancelled) setChapterMarkers(markers)
        })

        // init 内部会处理「有进度就跳过去，没有就从正文开头」，比手写 goTo 可靠；
        // #9 从复习「回书中原位」进入时优先定位到卡片保存的 CFI
        const jumpTarget = initialJumpRef.current
        const lastLocation = jumpTarget?.cfi || progress?.cfi || undefined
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

        if (jumpTarget && !cancelled) {
          const cfiLive = jumpTarget.cfi ? rangeForCfi(view, jumpTarget.cfi) : null
          const doc =
            cfiLive?.doc ??
            view.renderer?.document ??
            view.renderer?.getContents?.()[0]?.doc ??
            null
          let targetRange: Range | null = null
          let targetCfi: string | null = jumpTarget.cfi
          if (doc) {
            const trimmedSurface = jumpTarget.surface.trim()
            const ctx = jumpTarget.context.trim()
            if (jumpTarget.kind === 'sentence' && ctx) {
              targetRange = searchQuoteInDocument(doc, ctx, '', '')
            } else if (trimmedSurface && ctx) {
              const hitStart =
                typeof jumpTarget.hitStart === 'number' && jumpTarget.hitStart >= 0
                  ? jumpTarget.hitStart
                  : ctx.toLowerCase().indexOf(trimmedSurface.toLowerCase())
              const prefix = hitStart >= 0 ? ctx.slice(0, hitStart) : ''
              const suffix = hitStart >= 0 ? ctx.slice(hitStart + trimmedSurface.length) : ctx
              targetRange =
                searchQuoteInDocument(doc, trimmedSurface, prefix, suffix) ??
                searchQuoteInDocument(doc, ctx, '', '')
            } else if (trimmedSurface) {
              targetRange = searchQuoteInDocument(doc, trimmedSurface, '', '')
            }
            if (!targetRange && jumpTarget.cfi) {
              targetRange = rangeForCfi(view, jumpTarget.cfi)?.range ?? null
            }
            if (targetRange) {
              const rect = targetRange.getBoundingClientRect()
              const frame =
                targetRange.startContainer.ownerDocument?.defaultView?.frameElement as HTMLElement | null
              const frameRect = frame?.getBoundingClientRect()
              const offScreen =
                rect.width === 0 ||
                (styleRef.current.flow === 'scrolled' && frameRect
                  ? frameRect.top + rect.bottom < 0 || frameRect.top + rect.top > window.innerHeight
                  : rect.left < 0 || rect.right > window.innerWidth)
              if (offScreen) {
                try {
                  const sectionIdx = locationRef.current.chapterIndex
                  targetCfi = view.getCFI(sectionIdx, targetRange) ?? targetCfi
                  if (targetCfi) {
                    occurrenceNavRef.current = true
                    await view.goTo(targetCfi)
                    if (cancelled) return
                    const liveAfter = rangeForCfi(view, targetCfi)
                    if (liveAfter) targetRange = liveAfter.range
                  }
                } catch {
                  // 精确偏移跳转失败时沿用已落位页与可用范围
                } finally {
                  window.setTimeout(() => {
                    occurrenceNavRef.current = false
                  }, 600)
                }
              }
              const activeDoc =
                targetRange.startContainer.ownerDocument ??
                view.renderer?.document ??
                view.renderer?.getContents?.()[0]?.doc ??
                doc
              ensureOccurrenceHighlightStyle(activeDoc)
              setNamedHighlight(activeDoc.defaultView, OCCURRENCE_HIGHLIGHT, targetRange)
              reviewHighlightActiveRef.current = true
            }
          }
          showToast(
            jumpTarget.chapterLabel
              ? `已定位到「${jumpTarget.chapterLabel}」原书语境`
              : '已定位到原书语境',
            'info'
          )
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
      // 还没发出去的「再遇见」不再发：Range 随旧文档一起失效了
      if (encounterTimerRef.current) {
        clearTimeout(encounterTimerRef.current)
        encounterTimerRef.current = null
      }
      // 换书：Alt 悬停气泡与「再遇见」缓存都属于上一本书
      dismissHoverGloss()
      encounterReqSeqRef.current += 1
      encounterLemmasRef.current = null
      refreshEncounterRef.current = () => {}
      clearEncounterHint()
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
  // ---- 全书页码视口追踪：与 host 摊开几何共用一个 ResizeObserver ----
  const [viewportTick, setViewportTick] = useState(0)
  const lastRendererSizeRef = useRef('')

  useEffect(() => {
    if (!ready) return
    const view = viewRef.current
    const host = hostRef.current
    if (!view || !host) return
    const renderer = view.renderer as FoliateRenderer | undefined
    let frame = 0
    let last = ''
    let viewportTimer: ReturnType<typeof setTimeout> | null = null
    if (renderer && !lastRendererSizeRef.current) {
      const initial = renderer.getBoundingClientRect()
      lastRendererSizeRef.current = `${Math.round(initial.width)}x${Math.round(initial.height)}`
    }

    const apply = (): void => {
      frame = 0
      const current = viewRef.current
      if (!current) return
      const rect = host.getBoundingClientRect()
      const flow = styleRef.current.flow
      const mode = styleRef.current.spread
      const fontSize = styleRef.current.fontSize
      const columns: 1 | 2 =
        flow === 'scrolled'
          ? 1
          : spreadColumnsFor({ width: rect.width, height: rect.height }, mode, fontSize)
      const config = spreadConfigFor(columns, fontSize)
      spreadConfigRef.current = config
      const curRenderer = current.renderer as FoliateRenderer | undefined
      if (curRenderer) {
        try {
          applySpreadConfig(curRenderer, config)
        } catch (e) {
          console.warn('双页配置失败', e)
        }
      }
      // 滚动模式没有"栏"，量不到真实列宽时别按双页去猜（否则会在滚动模式里误判成两栏）
      const geometry = measureSpread(curRenderer, flow === 'scrolled' ? 'single' : mode, fontSize)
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
       * 栏数变了（用户切单页/双页、窗口跨过 980px / 字号阈值、竖屏降级）：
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
      }
    }

    const observer = new ResizeObserver((entries) => {
      if (!frame) frame = window.requestAnimationFrame(apply)
      if (renderer) {
        const rendererEntry = entries.find((entry) => entry.target === renderer)
        if (rendererEntry) {
          const rRect = rendererEntry.contentRect
          const size = `${Math.round(rRect.width)}x${Math.round(rRect.height)}`
          if (size && size !== lastRendererSizeRef.current) {
            lastRendererSizeRef.current = size
            if (viewportTimer) clearTimeout(viewportTimer)
            viewportTimer = setTimeout(() => setViewportTick((tick) => tick + 1), 800)
          }
        }
      }
    })
    observer.observe(host)
    if (renderer) observer.observe(renderer)
    apply()
    return () => {
      observer.disconnect()
      if (frame) window.cancelAnimationFrame(frame)
      if (viewportTimer) clearTimeout(viewportTimer)
    }
  }, [ready, style.flow, style.spread, style.fontSize, recomputePage])

  // ---- 样式与排版方式热更新：改字号/行距/段距/字体/主题/翻页方式都不需要重开书 ----
  useEffect(() => {
    const view = viewRef.current
    if (!view || !ready) return
    // StrictMode 双挂载 / 换书过渡时 renderer 可能还没建好；不能在这里崩掉
    const renderer = view.renderer
    if (!renderer) return
    ensureParentLatinFont(style.latinFont)
    const previous = appliedStyleRef.current
    appliedStyleRef.current = style
    // 只改了翻页键开关 / AI 弹窗字号：不重排书页，照样把设置存下去
    const relayout = !previous || layoutKey(previous) !== layoutKey(style)
    // 滚动切回分页时，清掉跨章滚动遗留的状态锁
    if (style.flow !== 'scrolled') {
      scrollNavBusyRef.current = false
      resetScrollBoundaryState(scrollEdgeRef.current)
    }

    try {
      if (relayout) {
        // flow 切换会让 paginator 自己重排，先设属性再注入样式
        if (renderer.getAttribute('flow') !== style.flow) {
          renderer.setAttribute('flow', style.flow)
        }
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
    const fontDocs = relayout
      ? (renderer.getContents?.() ?? [])
          .map((entry) => entry.doc)
          .filter((doc): doc is Document => Boolean(doc?.fonts))
      : []
    if (!fontDocs.length && relayout && renderer.document?.fonts) {
      fontDocs.push(renderer.document)
    }
    if (fontDocs.length) {
      void Promise.all(fontDocs.map((doc) => doc.fonts.ready)).then(() => {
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

  useEffect(() => {
    if (!ready) return
    // 视口尺寸变了：重新预取；旧图靠 key 不匹配自然失效，不必主动清掉
    snapshotSchedulerRef.current()
  }, [ready, viewportTick])

  useEffect(() => {
    if (!ready || leaving) return
    const view = viewRef.current
    if (!view) return
    // 滚动模式没有"页"，不必测量
    if (style.flow === 'scrolled') {
      progressStore.patch({ measuring: false })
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
      progressStore.patch({ total: cached.total, measuring: false })
      recomputePage()
      return
    }

    const controller = new AbortController()
    // 排版变了，旧页数立刻作废：否则重测的这两秒里会显示上一套排版的总页数
    pageMapRef.current = null
    progressStore.patch({ total: null, measuring: true })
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
            spread: spreadConfigRef.current,
            // 离屏测量整章排版会抢主线程：用户翻页/拖拽/关书时先让路，
            // 否则单次翻页会撞出上千次强制布局（见 docs/29 问题 A）
            isBusy: () =>
              turningRef.current || draggingTurnRef.current || leavingRef.current
          })
          if (measured) void window.api.settings.savePageMap(bookId, measured)
        }

        if (controller.signal.aborted) {
          progressStore.patch({ measuring: false })
          return
        }
        if (!measured) {
          // 量不出来（老旧内核 / 某章卡住）就只显示当前页，不挡住阅读
          progressStore.patch({ measuring: false })
          return
        }
        rememberPageMap(key, measured)
        pageMapRef.current = measured
        progressStore.patch({ total: measured.total, measuring: false })
        recomputePage()
      })()
    }, PAGE_MEASURE_DELAY)

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [
    ready,
    leaving,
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
      // 纸边留白上的滚动同样要收掉 Alt 悬停气泡
      dismissHoverGloss()
      handleWheel(event as WheelEvent)
    }
    host.addEventListener('wheel', onWheel, { passive: false })
    return () => host.removeEventListener('wheel', onWheel)
  }, [dismissHoverGloss, handleWheel])

  const enqueueNav = useCallback((fn: () => Promise<unknown> | unknown): Promise<unknown> => {
    const next = navQueueRef.current.then(() => fn()).catch(() => undefined)
    navQueueRef.current = next
    return next
  }, [])

    /** 结束一次翻页：清计时器、解锁、撤掉覆盖层与临时合成层 */
  const releaseTurn = useCallback(() => {
    if (turnTimerRef.current) {
      window.clearTimeout(turnTimerRef.current)
      turnTimerRef.current = null
    }
    turningRef.current = false
    pendingNavRef.current = null
    const host = hostRef.current
    host?.classList.remove('reader__host--turning')
    host?.closest('.reader__stage')?.classList.remove('reader__stage--turning')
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
    if (leavingRef.current || !snapshotWanted()) return
    snapshotTimerRef.current = window.setTimeout(() => {
      snapshotTimerRef.current = null
      void (async () => {
        const view = viewRef.current
        const host = hostRef.current
        if (!view || !host || leavingRef.current) return
        if (!window.api.reader?.capturePage) return
        if (styleRef.current.flow !== 'paginated' || turningRef.current) return
        if (overlayRef.current || menuOpenRef.current) return
        if (document.visibilityState !== 'visible') return
        // 开书过场还盖在书页上：现在截会把“正在打开”截进上一页
        if (document.querySelector('.book-stage')) {
          // 已经截到的也可能是过场画面，作废后等它退场再重截
          releaseTurnTexture(snapshotRef.current?.bitmap)
          snapshotRef.current = null
          snapshotSchedulerRef.current()
          return
        }
        if (styleRef.current.pageTurn === 'curl') prewarmPageCurlGl()
        if (inkDocRef.current) return
        const liveDoc = view.renderer?.getContents?.()[0]?.doc
        const liveSelection = liveDoc?.getSelection()
        if (liveSelection && !liveSelection.isCollapsed) return
        const key = pageTurnKey()
        if (!key || snapshotRef.current?.key === key) return

        // 悬停高亮只是一时的提示，不能被截进“这一页”里；下一次 mousemove 会重新点亮
        dropHover()

        const request = ++snapshotRequestRef.current
        const bitmap = await captureStage(host, {
          view,
          theme: styleRef.current.theme,
          latinFont: styleRef.current.latinFont,
          visibleRange: pageRangeRef.current?.range ?? null
        })
        if (!bitmap) return
        if (request !== snapshotRequestRef.current) {
          releaseTurnTexture(bitmap)
          return
        }
        releaseTurnTexture(snapshotRef.current?.bitmap)
        snapshotRef.current = { key, bitmap }
      })()
    }, 420)
  }, [dropHover, pageTurnKey, snapshotWanted])

  useEffect(() => {
    snapshotSchedulerRef.current = scheduleSnapshot
  }, [scheduleSnapshot])

  /** 结束整条连翻链：队列空、没有正在翻的纸页、也没有在跑的泵 */
  const finishTurnChain = useCallback(() => {
    if (turnQueueRef.current.length > 0 || turnPumpRef.current || turnActiveRef.current > 0) return
    if (draggingTurnRef.current) return
    lastNavRef.current = null
    releaseTurn()
    snapshotSchedulerRef.current()
  }, [releaseTurn])

  /**
   * 翻页请求的串行泵。
   *
   * 连点时不再"清掉上一张、重新截一张"——那会让前面的动画瞬间消失。
   * 这里把每一次翻页排进队列逐个起翻：上一张纸页还在滑/卷时，新的纸页
   * 被垫到它下面继续走；等旧页翻走，露出的正是这张新页，于是看起来
   * 是好几张纸页同时在翻。
   *
   * 纹理来源分两种：
   *   - 队列里的第一张（屏幕上没有别的纸页）：优先用预取截图，否则现截；
   *   - 连翻的第 2 张起：覆盖层在场时 capturePage 会把动画帧截进去，改从活 DOM
   *     光栅化整页。为此必须等上一次 nav 落定，并且在本张的 nav 之前完成光栅化。
   */
  const pumpTurnQueue = useCallback(() => {
    if (turnPumpRef.current) return
    turnPumpRef.current = true
    const epoch = turnSeqRef.current
    const releaseTexture = releaseTurnTexture
    void (async () => {
      try {
        while (turnQueueRef.current.length && epoch === turnSeqRef.current) {
          const request = turnQueueRef.current.shift()
          if (!request) break
          const view = viewRef.current
          const host = hostRef.current
          const layer = turnLayerRef.current
          if (!view || view !== request.view || !host || !layer || leavingRef.current) continue

          // 上一张纸页的底层翻页必须先落定：这张的纹理要拍"它下面那一页"
          if (lastNavRef.current) {
            await lastNavRef.current.catch(() => undefined)
            lastNavRef.current = null
          }
          if (epoch !== turnSeqRef.current || viewRef.current !== view || !turningRef.current) break
          if (!host.isConnected) continue

          const width = host.clientWidth
          const height = host.clientHeight
          if (width < 40 || height < 40) continue

          const crossSection = willCrossSection(view.renderer, request.dir)
          const columns: 1 | 2 =
            (spreadRef.current?.columns ?? spreadConfigRef.current.columns) === 1 ? 1 : 2
          const theme = styleRef.current.theme
          const latinFont = styleRef.current.latinFont
          const mode = styleRef.current.pageTurn
          // 屏幕上已经有纸页在翻 = 连点：这张垫到它下面，纹理从活 DOM 现取
          const chained = turnActiveRef.current > 0
          const canCapture =
            !overlayRef.current &&
            !menuOpenRef.current &&
            !inkDocRef.current &&
            !document.querySelector('.book-stage') &&
            Boolean(window.api.reader?.capturePage)

          let texture: ImageBitmap | HTMLCanvasElement | null = null
          if (chained) {
            // 等上一记 nav 的排版提交后再读活 DOM；覆盖层不影响读取，只影响截图
            await nextPaint()
            if (epoch !== turnSeqRef.current || viewRef.current !== view || !turningRef.current) break
            dropHover()
            const sp = spreadRef.current
            const pair = pagePairFor(
              pageMapRef.current,
              pageLocRef.current.index,
              pageLocRef.current.page,
              columns
            )
            texture = rasterizePageSurface({
              host,
              view,
              width,
              height,
              theme,
              latinFont,
              visibleRange: pageRangeRef.current?.range ?? null,
              columns,
              folioText:
                columns === 2
                  ? { left: String(pair.left), right: String(pair.right) }
                  : { left: String(pair.left) },
              pageWidth: sp?.pageWidth,
              spreadTop: sp?.top,
              spreadHeight: sp?.height
            })
          } else if (canCapture) {
            // 首翻：优先吃预取截图（0ms 延迟），没有就现截一张像素级截图
            const key = pageTurnKey()
            const cached = snapshotRef.current
            if (cached && key && cached.key === key) {
              snapshotRef.current = null
              texture = cached.bitmap
            } else {
              dropHover()
              texture = await captureStage(host, {
                view,
                theme,
                latinFont,
                visibleRange: pageRangeRef.current?.range ?? null
              })
              if (epoch !== turnSeqRef.current || viewRef.current !== view || !turningRef.current) {
                releaseTexture(texture)
                break
              }
            }
          }
          if (epoch !== turnSeqRef.current || viewRef.current !== view || !turningRef.current) {
            releaseTexture(texture)
            break
          }

          const armWatchdog = (ms: number): void => {
            if (turnTimerRef.current) window.clearTimeout(turnTimerRef.current)
            turnTimerRef.current = window.setTimeout(() => {
              turnQueueRef.current.length = 0
              turnActiveRef.current = 0
              lastNavRef.current = null
              turnSeqRef.current += 1
              turnPlayerRef.current?.dispose()
              releaseTurn()
            }, ms)
          }

          /*
           * 没有纹理、也不是跨章（网页 / 窗口被遮挡）：整块书页轻滑切换，内容在中途换页。
           * 只动 transform / opacity——iframe 不进滤镜，任何机器都翻得动。
           */
          if (!texture && !crossSection) {
            dropHover()
            host.getAnimations().forEach((a) => a.cancel())
            host.classList.add('reader__host--turning')
            armWatchdog(chained ? 1600 : 1000)
            let out: Animation | null = null
            let back: Animation | null = null
            let stopped = false
            const stopNudge = (): void => {
              if (stopped) return
              stopped = true
              try {
                out?.cancel()
                back?.cancel()
              } catch {
                // 已经结束
              }
              turnActiveRef.current = Math.max(0, turnActiveRef.current - 1)
              if (turnActiveRef.current === 0) finishTurnChain()
            }
            const nav = (): Promise<unknown> => {
              const pending = enqueueNav(() => (request.dir > 0 ? view.goRight() : view.goLeft()))
              lastNavRef.current = pending
              return pending
            }
            turnActiveRef.current += 1
            out = host.animate(
              [
                { transform: 'translate3d(0, 0, 0)', opacity: 1 },
                { transform: `translate3d(${request.dir * -4.5}%, 0, 0)`, opacity: 0.14 }
              ],
              {
                duration: chained ? 60 : 115,
                easing: 'cubic-bezier(0.4, 0, 1, 1)',
                fill: 'forwards'
              }
            )
            void out.finished
              .then(() => (epoch === turnSeqRef.current ? nav() : undefined))
              .catch(() => undefined)
              .then(() => {
                if (epoch !== turnSeqRef.current) {
                  stopNudge()
                  return
                }
                back = host.animate(
                  [
                    { transform: `translate3d(${request.dir * 4.5}%, 0, 0)`, opacity: 0.14 },
                    { transform: 'translate3d(0, 0, 0)', opacity: 1 }
                  ],
                  { duration: chained ? 120 : 225, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
                )
                return back.finished.then(() => stopNudge())
              })
              .catch(() => stopNudge())
            continue
          }

          dropHover()
          const kind: 'veil' | 'sheet' | 'slide' | 'curl' =
            !texture ? 'veil' : mode === 'curl' ? 'curl' : crossSection ? 'sheet' : 'slide'
          if (!turnPlayerRef.current) turnPlayerRef.current = new PageTurnPlayer(layer)
          const player = turnPlayerRef.current
          if (kind !== 'veil') {
            host.closest('.reader__stage')?.classList.add('reader__stage--turning')
          }
          // 连点太密时兜底：只留最近几张纸页，避免堆出十几个 WebGL context / 大画布
          while (player.activeCount > 6) player.retireOldest()
          armWatchdog(2600)
          const stageRect = host.getBoundingClientRect()
          const localGrabY =
            typeof request.grabY === 'number' && Number.isFinite(request.grabY)
              ? request.grabY - stageRect.top
              : undefined
          const nav = (): Promise<unknown> => {
            const pending = enqueueNav(() => (request.dir > 0 ? view.goRight() : view.goLeft()))
            lastNavRef.current = pending
            return pending
          }
          const { bookLeft, bookRight } = resolveBookSpreadBounds(view, width)
          turnActiveRef.current += 1
          const playing = player.play({
            kind,
            dir: request.dir,
            bitmap: texture,
            width,
            height,
            nav,
            crossSection,
            theme,
            grabY: localGrabY,
            durationMs: chained ? 210 : undefined,
            columns,
            bookLeft,
            bookRight,
            resolveBackPage: () =>
              resolveCurlBackPage(
                view,
                host,
                width,
                height,
                request.dir,
                columns,
                bookLeft,
                bookRight
              )
          })
          void playing
            .catch(() => undefined)
            .finally(() => {
              turnActiveRef.current = Math.max(0, turnActiveRef.current - 1)
              if (turnActiveRef.current === 0) finishTurnChain()
            })
        }
      } finally {
        turnPumpRef.current = false
        if (turnActiveRef.current === 0) finishTurnChain()
      }
    })()
  }, [
    dropHover,
    enqueueNav,
    finishTurnChain,
    pageTurnKey,
    releaseTurn,
    resolveBookSpreadBounds,
    resolveCurlBackPage
  ])

  /**
   * 翻页。
   *
   *   直接：调用 goRight/goLeft，不播任何动画（不截图、不耗合成层）
   *   平滑 / 仿真：纸页滑走或卷走；连点时排队逐个起翻，多张纸页同时在翻
   *
   * 跨章时（本章到头）整屏都会变，等新章节排好，改用"纸幕"过渡。
   * 没有截图（web、窗口不可见、首翻截失败）时退回一层纸色扫过——
   * 只动 transform/opacity，任何机器都翻得动。
   */
  const turnPage = useCallback(
    (dir: 1 | -1, grabY?: number) => {
      const view = viewRef.current
      if (!view) return
      // 用户明确翻页：停靠切换留下的重排保护作废，这一下的 relocate 必须按翻页处理
      pinReflowPendingRef.current = 0
      const mode = styleRef.current.pageTurn

      if (styleRef.current.flow !== 'paginated' || prefersReducedMotion()) {
        void enqueueNav(() => (dir > 0 ? view.goRight() : view.goLeft()))
        return
      }
      // 直接翻页：不锁、不截图，立刻换页
      if (mode === 'instant') {
        dropHover()
        void enqueueNav(() => (dir > 0 ? view.goRight() : view.goLeft()))
        snapshotSchedulerRef.current()
        return
      }

      // 上一段跟手拖拽可能还在收尾动画里：先收掉，别让旧的 settle 回调覆盖这次翻页
      if (curlDragRef.current) {
        curlDragRef.current.dispose()
        curlDragRef.current = null
        draggingTurnRef.current = false
        suppressDragSaveRef.current = false
      }
      if (!turningRef.current) {
        // 新开一条连翻链：清掉上一次的残留，并让还在飞的旧回调作废
        turnSeqRef.current += 1
        turnQueueRef.current.length = 0
        turnActiveRef.current = 0
        lastNavRef.current = null
      }
      turningRef.current = true
      turnQueueRef.current.push({ dir, grabY, view })
      pumpTurnQueue()
    },
    [dropHover, enqueueNav, pumpTurnQueue]
  )
  useEffect(() => {
    turnPageRef.current = turnPage
  }, [turnPage])

  const scrollChapter = useCallback(
    (dir: 1 | -1) => {
      const view = viewRef.current
      if (!view || scrollNavBusyRef.current) return
      pinReflowPendingRef.current = 0
      scrollNavBusyRef.current = true
      void enqueueNav(async () => {
        try {
          await (dir > 0 ? view.next() : view.prev())
        } finally {
          scrollNavBusyRef.current = false
        }
      })
    },
    [enqueueNav]
  )
  useEffect(() => {
    scrollChapterRef.current = scrollChapter
  }, [scrollChapter])

  /**
   * 舞台手势（拖拽跟手翻页 + 外侧空白边缘单击翻页）：
   * 同一套状态机同时服务主窗口舞台外边缘（hostRef）与章节 iframe 内书页外缘（doc）。
   * 返回 true 表示此次按下已接管（例如拖翻启动后需要压住后续 click）。
   */
  const startStageGestureRef = useRef<
    (options: {
      sourceDoc: Document | null
      target: EventTarget | null
      clientX: number
      clientY: number
      allowMarginClick?: boolean
      onDragActivated?: () => void
    }) => void
  >(() => {})

  const startStageGesture = useCallback(
    (options: {
      sourceDoc: Document | null
      target: EventTarget | null
      clientX: number
      clientY: number
      allowMarginClick?: boolean
      onDragActivated?: () => void
    }) => {
      const view = viewRef.current
      const host = hostRef.current
      const layer = turnLayerRef.current
      if (!view || !host || !layer) return
      if (styleRef.current.flow !== 'paginated') return
      if (overlayRef.current || menuOpenRef.current || inkDocRef.current) return
      if (document.querySelector('.book-stage')) return
      if (draggingTurnRef.current) return
      /*
       * 仿真/平滑（点击翻页 / 上一次松手收尾）还在跑时允许新手势接管：
       * 按下先只登记，越过拖拽阈值再收掉旧动画、重新截图跟手，翻页不用等上一段动画跑完。
       * 直接 / 减弱动效没有动画可接管；跨章纸幕/纸页退场中也不接管，避免和换章抢导航。
       */
      const takeover = turningRef.current
      if (takeover && (styleRef.current.pageTurn === 'instant' || prefersReducedMotion())) return
      if (takeover && layer.querySelector('.turn--sheet, .turn--veil')) return
      if (!takeover && curlDragRef.current) return

      const hostRect = host.getBoundingClientRect()
      const width = hostRect.width
      const height = hostRect.height
      if (width < 120 || height < 120) return

      const toHostXY = (doc: Document | null, cx: number, cy: number): { x: number; y: number } => {
        if (!doc) {
          return { x: cx - hostRect.left, y: cy - hostRect.top }
        }
        const frame = doc.defaultView?.frameElement as HTMLElement | null
        const fRect = frame?.getBoundingClientRect()
        return {
          x: (fRect?.left ?? 0) + cx - hostRect.left,
          y: (fRect?.top ?? 0) + cy - hostRect.top
        }
      }

      // 收集此刻所有活着的章节文档（包括从 host 边缘滑入 iframe 时接管事件的 iframe）
      const trackedDocs = new Set<Document>()
      if (options.sourceDoc) trackedDocs.add(options.sourceDoc)
      for (const item of view.renderer?.getContents?.() ?? []) {
        if (item?.doc) trackedDocs.add(item.doc)
      }

      const startPt = toHostXY(options.sourceDoc, options.clientX, options.clientY)
      const startX = startPt.x
      const startY = startPt.y

      // 如果没有缓存截图且处于可截图动画模式，按下边缘时立刻异步热身一张
      let prewarmPromise: Promise<TurnTexture | null> | null = null
      let bitmapSettled: TurnTexture | null = null
      let bitmapTaken = false
      const key = pageTurnKey()
      const cached = snapshotRef.current
      // 接管旧卷曲时画布还盖在舞台上，此刻截图会截进动画：等收掉旧动画再截
      const prewarmAllowed = !takeover
      if (prewarmAllowed && cached && key && cached.key === key) {
        snapshotRef.current = null
        bitmapSettled = cached.bitmap
      } else if (
        prewarmAllowed &&
        styleRef.current.pageTurn !== 'instant' &&
        !prefersReducedMotion() &&
        window.api.reader?.capturePage
      ) {
        prewarmPromise = captureStage(host, {
          view,
          theme: styleRef.current.theme,
          latinFont: styleRef.current.latinFont,
          visibleRange: pageRangeRef.current?.range ?? null
        }).then((bmp) => {
          if (bitmapTaken) {
            releaseTurnTexture(bmp)
            return null
          }
          bitmapSettled = bmp
          return bmp
        })
      }

      let dragActivated = false
      let finished = false
      let dragDir: 1 | -1 = 1
      let lastX = startX
      let lastY = startY
      let crossSection = false
      let controller: CurlDragController | null = null
      const samples: Array<{ x: number; t: number }> = [{ x: startX, t: performance.now() }]

      const { bookLeft, bookRight } = resolveBookSpreadBounds(view, width)

      // 计算映射后的仿真光标 X：靠近书页外缘按 1:1 粘附指针横穿书脊到另一页，外侧留白起拖即刻从书边起卷，靠近内缘时等比例无跳变跟手
      const mappedPointerX = (curX: number, dir: 1 | -1): number => {
        const bookW = Math.max(1, bookRight - bookLeft)
        if (dir === 1) {
          if (startX > bookRight) return bookRight - Math.max(0, startX - curX)
          const inset = bookRight - startX
          if (inset <= 120) return curX
          const delta = Math.max(0, startX - curX)
          return bookRight - 12 - delta * (bookW / Math.max(startX - bookLeft, 240))
        }
        if (startX < bookLeft) return bookLeft + Math.max(0, curX - startX)
        if (startX - bookLeft <= 120) return curX
        const delta = Math.max(0, curX - startX)
        return bookLeft + 12 + delta * (bookW / Math.max(bookRight - startX, 240))
      }

      const docCleanups: Array<() => void> = []

      const cleanupListeners = (): void => {
        window.removeEventListener('mousemove', onWindowMove, true)
        window.removeEventListener('mouseup', onWindowUp, true)
        window.removeEventListener('blur', onBlurCancel)
        for (const off of docCleanups) off()
        docCleanups.length = 0
        host.classList.remove('reader__host--dragging')
        if (stageGestureCleanupRef.current === cleanupListeners) {
          stageGestureCleanupRef.current = null
        }
      }

      const abortUnusedBitmap = (): void => {
        bitmapTaken = true
        if (bitmapSettled) {
          releaseTurnTexture(bitmapSettled)
          bitmapSettled = null
        }
      }

      const initControllerWithBitmap = (bmp: TurnTexture): void => {
        if (finished || viewRef.current !== view) {
          releaseTurnTexture(bmp)
          return
        }
        if (!turnPlayerRef.current) turnPlayerRef.current = new PageTurnPlayer(layer)
        const player = turnPlayerRef.current
        crossSection = willCrossSection(view.renderer, dragDir)
        suppressDragSaveRef.current = true
        host.closest('.reader__stage')?.classList.add('reader__stage--turning')
        const columns: 1 | 2 =
          (spreadRef.current?.columns ?? spreadConfigRef.current.columns) === 1 ? 1 : 2
        const bounds = resolveBookSpreadBounds(view, width)
        controller = player.beginCurlDrag({
          dir: dragDir,
          bitmap: bmp,
          width,
          height,
          theme: styleRef.current.theme,
          grabY: startY,
          columns,
          bookLeft: bounds.bookLeft,
          bookRight: bounds.bookRight,
          crossSection,
          nav: () => (dragDir > 0 ? view.goRight() : view.goLeft()),
          resolveBackPage: () =>
            resolveCurlBackPage(
              view,
              host,
              width,
              height,
              dragDir,
              columns,
              bounds.bookLeft,
              bounds.bookRight
            )
        })
        curlDragRef.current = controller
        controller.update(mappedPointerX(lastX, dragDir), lastY)
      }

      const activateDrag = (dir: 1 | -1): void => {
        const renderer = view.renderer
        if ((dir < 0 && renderer?.atStart) || (dir > 0 && renderer?.atEnd)) {
          finished = true
          cleanupListeners()
          abortUnusedBitmap()
          if (takeover) {
            // 已到首/末页：接不了手，但旧卷曲还没收尾，替它把状态收干净
            const pending = pendingNavRef.current
            pendingNavRef.current = null
            turnSeqRef.current += 1
            turnQueueRef.current.length = 0
            turnActiveRef.current = 0
            lastNavRef.current = null
            turnPumpRef.current = false
            if (pending) void enqueueNav(pending)
            turnPlayerRef.current?.dispose()
            host.getAnimations().forEach((a) => a.cancel())
            releaseTurn()
          }
          return
        }
        dragActivated = true
        dragDir = dir
        draggingTurnRef.current = true
        turningRef.current = true
        dropHover()
        if (options.sourceDoc) clearSelection(options.sourceDoc)
        options.onDragActivated?.()
        host.classList.add('reader__host--dragging')

        if (takeover) {
          // 接过正在跑的翻页（仿真卷曲 / 平滑滑动）：旧动画、连翻队列、待截图导航、兜底计时器全部作废。
          // 平滑没有跟手弯曲，只把状态收干净，松手时再按提交结果重新起一记平滑。
          turnSeqRef.current += 1
          turnQueueRef.current.length = 0
          turnActiveRef.current = 0
          lastNavRef.current = null
          turnPumpRef.current = false
          if (turnTimerRef.current) {
            window.clearTimeout(turnTimerRef.current)
            turnTimerRef.current = null
          }
          const pending = pendingNavRef.current
          pendingNavRef.current = null
          turnPlayerRef.current?.dispose()
          curlDragRef.current?.dispose()
          curlDragRef.current = null
          host.getAnimations().forEach((a) => a.cancel())
          releaseTurn()
          turningRef.current = true
          draggingTurnRef.current = true
          if (pending) void enqueueNav(pending)
          if (styleRef.current.pageTurn !== 'curl' || prefersReducedMotion()) {
            abortUnusedBitmap()
            return
          }
          // 仿真：等底层导航落定并重绘后再截一张，交给新的一卷跟手
          void enqueueNav(() => undefined)
            .then(() => nextPaint())
            .then(() =>
              captureStage(host, {
                view,
                theme: styleRef.current.theme,
                latinFont: styleRef.current.latinFont,
                visibleRange: pageRangeRef.current?.range ?? null
              })
            )
            .then((bmp) => {
              if (!bmp) return
              if (finished || viewRef.current !== view) {
                releaseTurnTexture(bmp)
                return
              }
              bitmapTaken = true
              bitmapSettled = null
              initControllerWithBitmap(bmp)
            })
            .catch(() => undefined)
          return
        }

        if (styleRef.current.pageTurn !== 'curl' || prefersReducedMotion()) {
          // 非仿真模式（平滑/直接/减弱动效）：不做实时纸面弯曲，仅标记拖拽已激活
          abortUnusedBitmap()
          return
        }

        if (bitmapSettled) {
          const bmp = bitmapSettled
          bitmapSettled = null
          bitmapTaken = true
          initControllerWithBitmap(bmp)
          return
        }

        if (prewarmPromise) {
          void prewarmPromise.then((bmp) => {
            if (!bmp) return
            if (finished) {
              releaseTurnTexture(bmp)
              return
            }
            bitmapTaken = true
            bitmapSettled = null
            initControllerWithBitmap(bmp)
          })
        }
      }

      const handleMove = (hx: number, hy: number): void => {
        if (finished) return
        lastX = hx
        lastY = hy
        const now = performance.now()
        samples.push({ x: hx, t: now })
        while (samples.length > 6 && now - samples[0].t > 110) samples.shift()

        if (!dragActivated) {
          const dx = hx - startX
          const dy = hy - startY
          if (Math.abs(dx) < 8) return
          if (Math.abs(dy) > Math.abs(dx) * 0.9) {
            // 更偏竖向滑动：交还给普通交互
            finished = true
            cleanupListeners()
            abortUnusedBitmap()
            return
          }
          activateDrag(dx < 0 ? 1 : -1)
          return
        }

        if (controller) {
          controller.update(mappedPointerX(hx, dragDir), hy)
        }
      }

      const finishGesture = (wasClickUp: boolean, clientYForClick?: number): void => {
        if (finished) return
        finished = true
        cleanupListeners()

        if (!dragActivated) {
          // 没达到拖拽阈值：若刚抢过缓存截图，归还到 snapshotRef 免得白白丢失
          if (bitmapSettled && !bitmapTaken) {
            bitmapTaken = true
            releaseTurnTexture(snapshotRef.current?.bitmap)
            snapshotRef.current = { key, bitmap: bitmapSettled }
            bitmapSettled = null
          } else {
            abortUnusedBitmap()
          }
          if (
            wasClickUp &&
            options.allowMarginClick &&
            !styleRef.current.pageButtons &&
            !overlayRef.current &&
            !menuOpenRef.current &&
            Math.hypot(lastX - startX, lastY - startY) <= 4
          ) {
            const leftWing = startX < width * 0.28
            const rightWing = startX > width * 0.72
            if (leftWing || rightWing) {
              turnPageRef.current(leftWing ? -1 : 1, clientYForClick)
            }
          }
          return
        }

        // 计算松手水平速度（px/ms，正值表示朝翻页完成方向甩动）
        const latest = samples[samples.length - 1]
        const older = samples[0]
        const dt = Math.max(1, latest.t - older.t)
        const vx = (latest.x - older.x) / dt
        const velocityToward = -dragDir * vx
        const travelAlongDir = -dragDir * (lastX - startX)
        const commit =
          travelAlongDir >= Math.min(width * 0.20, 140) ||
          (velocityToward > 0.34 && travelAlongDir >= 18)

        if (styleRef.current.pageTurn !== 'curl' || prefersReducedMotion()) {
          draggingTurnRef.current = false
          releaseTurn()
          if (commit) turnPageRef.current(dragDir, startY + hostRect.top)
          return
        }

        const finishInteractiveTurn = (committed: boolean): void => {
          // 已被下一段拖拽/翻页接管：旧 settle 的收尾不能再改新手势的状态
          if (curlDragRef.current !== controller) return
          curlDragRef.current = null
          draggingTurnRef.current = false
          suppressDragSaveRef.current = false
          releaseTurn()
          if (committed) {
            dragCommitSyncRef.current()
          }
          snapshotSchedulerRef.current()
        }

        if (controller) {
          const active = controller
          // 手指已松开，只剩收尾动画：期间允许下一段拖拽接管
          draggingTurnRef.current = false
          void active
            .settle(commit, velocityToward, () => (dragDir > 0 ? view.goLeft() : view.goRight()))
            .then((committed) => finishInteractiveTurn(committed))
            .catch(() => finishInteractiveTurn(false))
          return
        }

        // 若极短促拖拽松手时预热截图仍未返回：撤回标志并退化为标准翻页（若已过阈值）
        abortUnusedBitmap()
        draggingTurnRef.current = false
        suppressDragSaveRef.current = false
        releaseTurn()
        if (commit) turnPageRef.current(dragDir, startY + hostRect.top)
      }

      const onWindowMove = (e: MouseEvent): void => {
        handleMove(e.clientX - hostRect.left, e.clientY - hostRect.top)
      }
      const onWindowUp = (e: MouseEvent): void => {
        if (e.button !== 0) return
        finishGesture(true, e.clientY)
      }
      const onBlurCancel = (): void => {
        finishGesture(false)
      }

      window.addEventListener('mousemove', onWindowMove, true)
      window.addEventListener('mouseup', onWindowUp, true)
      window.addEventListener('blur', onBlurCancel)
      for (const doc of trackedDocs) {
        const onMove = (e: MouseEvent): void => {
          const pt = toHostXY(doc, e.clientX, e.clientY)
          handleMove(pt.x, pt.y)
        }
        const onUp = (e: MouseEvent): void => {
          if (e.button !== 0) return
          const fRect = (doc.defaultView?.frameElement as HTMLElement | null)?.getBoundingClientRect()
          const winY = (fRect?.top ?? 0) + e.clientY
          finishGesture(true, winY)
        }
        doc.addEventListener('mousemove', onMove, true)
        doc.addEventListener('mouseup', onUp, true)
        docCleanups.push(() => {
          doc.removeEventListener('mousemove', onMove, true)
          doc.removeEventListener('mouseup', onUp, true)
        })
      }
      // 交给卸载清理：拖到一半就离开阅读页时由它来拆
      stageGestureCleanupRef.current = cleanupListeners
    },
    [dropHover, enqueueNav, pageTurnKey, releaseTurn, resolveBookSpreadBounds, resolveCurlBackPage]
  )

  useEffect(() => {
    startStageGestureRef.current = startStageGesture
  }, [startStageGesture])

  const markJumpDeparture = useCallback((label?: string) => {
    const cfi = locationRef.current.cfi
    if (!cfi) return
    pendingJumpFromRef.current = {
      cfi,
      label: label ?? (locationRef.current.chapterLabel || undefined)
    }
  }, [])

  const navigateReadingHistory = useCallback(
    (delta: -1 | 1): boolean => {
      const view = viewRef.current
      if (!view) return false
      const stepped = stepReadingHistory(
        readingHistoryRef.current,
        delta,
        locationRef.current.cfi
      )
      if (!stepped.entry) return false
      readingHistoryRef.current = stepped.state
      setReadingHistory(stepped.state)
      navigatingReadingHistoryRef.current = true
      pendingJumpFromRef.current = null
      pinReflowPendingRef.current = 0
      scrollNavBusyRef.current = false
      resetScrollBoundaryState(scrollEdgeRef.current)
      void view.goTo(stepped.entry.cfi).catch(() => {
        navigatingReadingHistoryRef.current = false
      })
      return true
    },
    []
  )
  navigateReadingHistoryRef.current = navigateReadingHistory

  const adjustFontSize = useCallback(
    (delta: number | 'reset') => {
      const current = styleRef.current.fontSize
      const next =
        delta === 'reset'
          ? DEFAULT_READER_STYLE.fontSize
          : clamp(current + delta, 12, 32)
      if (next === current) {
        showToast(
          delta === 'reset'
            ? `已是默认字号 ${next}px`
            : next >= 32
              ? '已是最大字号 32px'
              : '已是最小字号 12px',
          'info'
        )
        return
      }
      setStyle((prev) => ({ ...prev, fontSize: next }))
      showToast(delta === 'reset' ? `字号已重置 ${next}px` : `字号 ${next}px`, 'info')
    },
    [showToast]
  )
  adjustFontSizeRef.current = adjustFontSize

  // 全屏状态同步、Windows 鼠标侧键、全局 Ctrl+, 设置开关、浏览器侧键 mouseup
  useEffect(() => {
    void window.api.app
      ?.isFullScreen?.()
      .then((flag) => setIsFullScreen(Boolean(flag)))
      .catch(() => {})
    const offFs = window.api.app?.onFullScreenChange?.((flag) => setIsFullScreen(flag))
    const offNav = window.api.app?.onNavCommand?.((dir) => {
      navigateReadingHistoryRef.current(dir === 'back' ? -1 : 1)
    })
    const onToggleSettings = (): void => {
      setSettingsTab('appearance')
      setShowAiSettings((open) => !open)
    }
    const onMouseUp = (event: MouseEvent): void => {
      if (event.button === 3) {
        if (navigateReadingHistoryRef.current(-1)) event.preventDefault()
      } else if (event.button === 4) {
        if (navigateReadingHistoryRef.current(1)) event.preventDefault()
      }
    }
    window.addEventListener('glide:toggle-settings', onToggleSettings)
    window.addEventListener('mouseup', onMouseUp)
    return () => {
      offFs?.()
      offNav?.()
      window.removeEventListener('glide:toggle-settings', onToggleSettings)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [])

  const jumpTo = useCallback(
    (fractionValue: number) => {
      markJumpDeparture()
      // 滑块 / 目录这类主动跳转同样作废停靠切换的重排保护：跳完该收的面板要收
      pinReflowPendingRef.current = 0
      scrollNavBusyRef.current = false
      resetScrollBoundaryState(scrollEdgeRef.current)
      progressStore.patch({ fraction: fractionValue })
      void viewRef.current?.goToFraction(fractionValue)
    },
    [markJumpDeparture, progressStore]
  )

  useEffect(() => {
    jumpToRef.current = jumpTo
  }, [jumpTo])

  /** 目录跳转后给书页一点“落定”的反馈，和翻页区分开 */
  const playSettle = useCallback(() => {
    const host = hostRef.current
    if (!host || prefersReducedMotion()) return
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
      markJumpDeparture()
      // 主动跳章：停靠切换留下的重排保护作废，跳完该收的浮窗要收
      pinReflowPendingRef.current = 0
      scrollNavBusyRef.current = false
      resetScrollBoundaryState(scrollEdgeRef.current)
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
    [markJumpDeparture, playSettle, showToast]
  )

  const step = (delta: number, grabY?: number): void => {
    turnPageRef.current(delta < 0 ? -1 : 1, grabY)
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
    // AI 弹窗里的词/词组没有书页 Range：只放声音，不做逐词高亮；
    // sentence 已经由 AiPanel 自动联动匹配到文章原句，保留 CFI 与前后文便于直接加入复习
    ttsSourceRef.current = null
    const currentAi = aiTargetRef.current
    setMenu({
      x: hit.x,
      y: hit.y,
      unit: hit.isPhrase ? 'selection' : 'word',
      text: hit.word,
      word: hit.word,
      sentence: hit.sentence,
      cfi: currentAi?.cfi ?? null,
      before: currentAi?.before ?? '',
      after: currentAi?.after ?? '',
      anchor: null,
      // AI 弹窗里的词没有书页 Range，不可能命中书里的笔记
      annotation: null,
      hitStart: hit.hitStart,
      hitEnd: hit.hitEnd,
      fromAi: true
    })
  }, [])

  /**
   * 关闭 AI 精读 / 目录 / 排版等浮层，并把它们留在书页里的墨迹与悬停高亮一起清掉。
   *
   * 逐层收起：当浮窗查词小窗与浮窗 AI 精读（或抽屉）同时开着时，
   * 第一次点空白 / 按 Esc 只收起最上层的查词小窗，不把底下的 AI 精读一并关掉。
   */
  const closeReadPanels = useCallback(() => {
    const pinned = pinnedPanelRef.current
    const floatingDictOpen =
      Boolean(dictTargetRef.current) && !dictPinnedRef.current && !dictDetachedRef.current
    const floatingAiOpen =
      Boolean(aiTargetRef.current) && pinned !== 'ai' && !aiDetachedRef.current
    if (floatingDictOpen && floatingAiOpen) {
      setDictTarget(null)
      if (!bookJumpRef.current) clearOccurrenceHighlight(viewRef.current)
      dropHover()
      return
    }
    setShowToc(false)
    setShowSearch(false)
    setShowSettings(false)
    // 停靠或已移出到独立外窗的面板不是窗内浮层：点空白收浮层时留着它
    if (pinned !== 'notes') setShowNotes(false)
    if (pinned !== 'ai' && !aiDetachedRef.current) setAiTarget(null)
    if (pinned !== 'dict' && !dictDetachedRef.current) setDictTarget(null)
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
   * 把某个面板停靠到正文右侧（同一时间最多一个）。
   * 再点一次 = 取消固定，面板回到原来的浮窗 / 右侧浮层形态。
   */
  const togglePin = useCallback((panel: PinnedPanel) => {
    // 停靠 ↔ 浮窗会改正文宽度：紧随其后的 1–2 条 relocate 是重排，不是翻页
    pinReflowPendingRef.current = PIN_REFLOW_RELOCATES
    if (panel === 'dict') {
      setDictTarget((cur) => (cur?.floatingOnly ? { ...cur, floatingOnly: false } : cur))
    }
    setPinnedPanel((current) => (current === panel ? null : panel))
  }, [])

  /**
   * Esc 逐层往回退里的一层：先收停靠的面板（它不算浮层，但也该被 Esc 关掉）。
   * 返回是否真的收了东西，没收过就交回给「回书库」。
   */
  const closePinnedPanel = useCallback((): boolean => {
    if (dictPinnedRef.current) {
      pinReflowPendingRef.current = PIN_REFLOW_RELOCATES
      hoverLookupDismissedKeyRef.current = hoverLookupActiveKeyRef.current
      cancelHoverLookupTimer()
      if (pinnedPanelRef.current === 'dict') setPinnedPanel(null)
      setDictTarget(null)
      clearSelectionInk(inkDocRef.current)
      inkDocRef.current = null
      dropHover()
      return true
    }
    const pinned = pinnedPanelRef.current
    if (!pinned) return false
    pinReflowPendingRef.current = PIN_REFLOW_RELOCATES
    setPinnedPanel(null)
    if (pinned === 'ai') setAiTarget(null)
    else setShowNotes(false)
    clearSelectionInk(inkDocRef.current)
    inkDocRef.current = null
    dropHover()
    return true
  }, [cancelHoverLookupTimer, dropHover])
  closePinnedRef.current = closePinnedPanel

  /** 切换顶栏的「搜索 / 高亮 / 目录 / 排版」抽屉：同屏只保留一个，互不遮挡 */
  const toggleReaderPanel = useCallback(
    (panel: 'search' | 'notes' | 'toc' | 'settings') => {
      setShowSearch((v) => (panel === 'search' ? !v : false))
      setShowNotes((v) => (panel === 'notes' ? !v : false))
      setShowToc((v) => (panel === 'toc' ? !v : false))
      setShowSettings((v) => (panel === 'settings' ? !v : false))
      // 停靠或已移出到独立伴读窗的面板绝不跟着主窗抽屉关闭；
      // 左侧「目录 / 搜索」不遮挡右侧 AI 精读，只有右侧「高亮 / 排版」才让浮窗 AI 让位
      const isRightDrawer = panel === 'notes' || panel === 'settings'
      if (isRightDrawer && pinnedPanelRef.current !== 'ai' && !aiDetachedRef.current) {
        setAiTarget(null)
      }
      if (panel === 'notes' && interactionRef.current.hoverLookup && !dictDetachedRef.current) {
        setDictTarget(null)
        hoverLookupActiveKeyRef.current = null
      } else if (!dictPinnedRef.current && !dictDetachedRef.current) {
        setDictTarget(null)
      }
      if (!aiTargetRef.current || (isRightDrawer && pinnedPanelRef.current !== 'ai' && !aiDetachedRef.current)) {
        clearSelectionInk(inkDocRef.current)
        inkDocRef.current = null
      }
      dropHover()
    },
    [dropHover]
  )
  togglePanelRef.current = toggleReaderPanel

  /**
   * 主窗口里点浮层外空白：把 AI 精读 / 目录 / 排版一起收起来。
   *
   * 书页在 iframe 里，那里的点击不会冒泡到窗口，由书页自己的 click 处理（见上面 load 监听）；
   * 这里负责阅读页外壳（顶栏、舞台边缘、页脚）上的空白点击。
   * 面板本身和控件要放行：点面板内部不该被关掉，点「目录 / 排版」开关、翻页键、底栏滑杆时
   * 也不能先关面板再重新打开。
   */
  useEffect(() => {
    if (!showToc && !showSearch && !showSettings && !showNotes && !aiTarget && !dictTarget) return
    const onWindowDown = (event: Event): void => {
      const target = event.target
      if (target instanceof Element) {
        // 浮层 / 弹窗 / 缩放热区 / 停靠分栏内部：交给它们自己的交互处理
        if (
          target.closest(
            '.ai-panel, .ai-panel-scene, .panel, .sel-menu, .dict-panel, .dict-panel-scene, .reader__dock, .reader__dock-resizer, .modal-backdrop'
          )
        )
          return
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
  }, [showToc, showSearch, showSettings, showNotes, aiTarget, dictTarget, closeReadPanels])

  // ---- 划词菜单的动作 ----

  /** 本机词库探测：只问一次，浏览器版返回 available:false（D69） */
  useEffect(() => {
    let alive = true
    void window.api.dict
      .stats()
      .then((s) => {
        dictReadyRef.current = s.available
        if (alive) setDictReady(s.available)
      })
      .catch(() => {
        dictReadyRef.current = false
        if (alive) setDictReady(false)
      })
    return () => {
      alive = false
    }
  }, [])

  /** 复习能力探测：只问一次。浏览器版 available:false，菜单里整项不渲染（docs/18 §3.6） */
  useEffect(() => {
    let alive = true
    void window.api.review
      .stats()
      .then((s) => {
        if (alive) setReviewReady(s.available)
      })
      .catch(() => {
        if (alive) setReviewReady(false)
      })
    return () => {
      alive = false
    }
  }, [])


  /** 换书：上一本的索引句柄 / 跳转状态全部作废（索引本身按 bookId 缓存在 lib 里） */
  useEffect(() => {
    setOccurrences(null)
    setJumpedOccurrence(null)
    bookJumpRef.current = null
    occurrenceNavRef.current = false
    occurrenceJumpingRef.current = false
    pendingJumpFromRef.current = null
    navigatingReadingHistoryRef.current = false
    const emptyHistory = createReadingHistory()
    readingHistoryRef.current = emptyHistory
    setReadingHistory(emptyHistory)
  }, [bookId])

  /**
   * 查词面板打开时才在后台建「本书出现」索引（docs/18 §3.8：不能划词瞬间扫全书）。
   * 同一本书的索引按 bookId 复用，第二次查词直接出数字，不再逐章解析。
   */
  useEffect(() => {
    if (!dictTarget || !ready) return
    const view = viewRef.current
    if (!view) return
    setOccurrences(getBookOccurrences(view, bookId))
  }, [dictTarget, ready, bookId])

  /** 查本地词库：保留已打开的 AI 精读，锚点跟着这次划词/点击的位置走，并保留所在句语境 */
  const lookupLocal = useCallback(() => {
    if (!menu?.word) return
    openDictPanel({
      word: menu.word,
      x: menu.x,
      y: menu.y,
      sentence: menu.sentence || menu.text,
      cfi: menu.cfi,
      before: menu.before,
      after: menu.after,
      position: menu.position ?? null,
      floatingOnly: Boolean(menu.fromAi)
    })
  }, [menu, openDictPanel])


  /** 打开设置弹窗；默认停在「界面」，AI 面板进模型设置，缺授权码时直接落到词典配置 */
  const openSettings = useCallback((tab: SettingsTab = 'appearance') => {
    setSettingsTab(tab)
    setShowAiSettings(true)
  }, [])


  /**
   * 加入复习（docs/18 §3.6）。
   *
   * 卡片内容全部来自当前 MenuState：context 是菜单所在整句、cfi/chapterLabel
   * 是这次划词的位置，不重新解析一遍上下文。同书同词已经收过时
   * （created:false + existingId）问一句后再 updateContext，保留原有复习进度。
   */
  /** 真正写库：同书同词已收过时走「更新语境」确认流程；右键菜单与查词面板的加入复习共用这一份逻辑 */
  const submitReviewCard = useCallback(
    async (input: CardCreateInput): Promise<boolean> => {
      try {
        const result = await window.api.review.create(input)
        if (result.created) {
          showToast('已加入复习', 'ok')
          // 刚收的词立刻在正文里画出「再遇见」下划线（不等下一次翻页）
          refreshEncounterRef.current()
          return true
        }
        if (!result.existingId) {
          showToast('这一条已经收过了', 'info')
          return true
        }
        // 同书同词已经收过：弹自定义确认框，问是否更新语境并保留原有复习进度
        const confirmed = await confirm({
          title: '更新复习语境',
          message: '这个词已在当前书的复习库中，要更新例句和上下文吗？',
          detail: '更新只会替换原句与锚点，原有的 FSRS 复习间隔不会重置。',
          confirmLabel: '更新语境',
          cancelLabel: '保留原句'
        })
        if (!confirmed) return true
        const updated = await window.api.review.updateContext(result.existingId, {
          context: input.context,
          contextBefore: input.contextBefore ?? null,
          contextAfter: input.contextAfter ?? null,
          hitStart: input.hitStart ?? 0,
          hitEnd: input.hitEnd ?? 0,
          cfi: input.cfi ?? null,
          chapterLabel: input.chapterLabel ?? ''
        })
        showToast(updated ? '已更新语境' : '更新语境失败', updated ? 'ok' : 'bad')
        if (updated) refreshEncounterRef.current()
        return true
      } catch (e) {
        showToast(`加入复习失败：${e instanceof Error ? e.message : String(e)}`, 'bad')
        return false
      }
    },
    [confirm, showToast]
  )

  /**
   * 静默收词的页脚角标：成功 +1 / 重复「已收过」/ 失败「未收上」。
   * 只在本组件闪 1.2s（reduced-motion 下静态短显），不弹 toast、不推动底栏布局。
   */
  const showQuickAddBadge = useCallback((text: string, kind: 'ok' | 'repeat' | 'fail'): void => {
    if (quickAddBadgeTimerRef.current) clearTimeout(quickAddBadgeTimerRef.current)
    setQuickAddBadge({ id: Date.now(), text, kind })
    quickAddBadgeTimerRef.current = setTimeout(() => {
      quickAddBadgeTimerRef.current = null
      setQuickAddBadge(null)
    }, QUICK_ADD_BADGE_MS)
  }, [])

  /**
   * 静默收词的释义：个人释义优先，其次词库首义；查不到就返回空。
   *
   * 空结果不是失败：主进程 createFromSelection 会先走本地词库兜底（dictGloss），
   * 再按 D76 在后台异步补 AI 句意 / 整句翻译；这里只负责把「更懂用户」的那一条提前塞进去。
   * 来源标记也在这里定：用户手改过的标 user、AI 生成标 ai、词库首义标 dict。
   */
  const resolveQuickAddGloss = useCallback(
    async (word: string): Promise<{ gloss?: string; glossSource?: 'dict' | 'ai' | 'user' }> => {
      const cleaned = stripEntryDecorations(word).trim()
      if (!cleaned) return {}
      try {
        const result = await window.api.dict.lookup(cleaned)
        if (!result.available) return {}
        const personal = result.personalGloss?.text?.trim()
        if (personal) {
          const source = result.personalGloss?.source
          return {
            gloss: personal,
            glossSource: source === 'user' ? 'user' : source === 'ai' ? 'ai' : 'dict'
          }
        }
        const best = result.bestGloss?.trim() || result.entry?.senses?.[0]?.cn?.trim()
        return best ? { gloss: best, glossSource: 'dict' } : {}
      } catch {
        // 查词失败不挡收词：留空让主进程走词库兜底 + 后台 AI
        return {}
      }
    },
    []
  )

  /**
   * 静默落库：不弹预览、不弹 toast，只在页脚闪角标。
   * 直接复用 review.create（内部已有去重、词库兜底与 D76 的异步 AI 补齐），不重复实现。
   */
  const silentAddCard = useCallback(
    async (input: CardCreateInput): Promise<void> => {
      try {
        const result = await window.api.review.create(input)
        if (result.created) {
          showQuickAddBadge('+1', 'ok')
          // 刚收的词立刻在正文画出「再遇见」下划线（不等下一次翻页）
          refreshEncounterRef.current()
          return
        }
        // 同书同词已存在：静默口径不弹「更新语境」确认，给同样克制的「已收过」
        showQuickAddBadge('已收过', 'repeat')
      } catch {
        showQuickAddBadge('未收上', 'fail')
      }
    },
    [showQuickAddBadge]
  )

  /** 右键菜单「加入复习」：静默收词开启时直接落库，否则沿用预览/编辑窗口 */
  const addToReview = useCallback(() => {
    if (!menu) return
    const input = buildReviewCardInput(menu, bookId, chapterLabelRef.current)
    if (!input) {
      showToast('这段内容没法加入复习', 'info')
      return
    }
    closeMenu()
    if (interactionRef.current.instantAdd) {
      void (async () => {
        const resolved = input.kind === 'sentence' ? {} : await resolveQuickAddGloss(input.surface)
        await silentAddCard({ ...input, ...resolved })
      })()
      return
    }
    setReviewDraftInput(input)
  }, [menu, bookId, closeMenu, showToast, resolveQuickAddGloss, silentAddCard])

  /** 查词面板「加入复习」：静默收词开启时直接落库，否则开同一个预览窗口 */
  const openReviewFromDict = useCallback(
    (gloss: string) => {
      if (!dictTarget) return
      const word = stripEntryDecorations(dictTarget.word)
      if (!word) return
      const context = normalizeWhitespace(dictTarget.sentence || '') || word
      const hit = locateInContext(context, word)
      const input: CardCreateInput = {
        kind: classifySelectionKind(word, 'word'),
        surface: word,
        lemma: word.toLowerCase(),
        gloss,
        context,
        contextBefore: dictTarget.before || null,
        contextAfter: dictTarget.after || null,
        hitStart: hit?.start ?? 0,
        hitEnd: hit?.end ?? 0,
        bookId,
        cfi: dictTarget.cfi ?? null,
        chapterLabel: chapterLabelRef.current
      }
      if (interactionRef.current.instantAdd) {
        // 面板传进来的 gloss 是 bestGloss 拼出来的、来源不可辨；静默路径重查一次拿准确的 user/dict
        void (async () => {
          const resolved = await resolveQuickAddGloss(word)
          await silentAddCard({ ...input, gloss: resolved.gloss, glossSource: resolved.glossSource })
        })()
        return
      }
      setReviewDraftInput(input)
    },
    [dictTarget, bookId, resolveQuickAddGloss, silentAddCard]
  )

  /** Alt 气泡里的词 → 建卡入参：context 取气泡所在整句，CFI 落段首（和划词口径一致） */
  const buildQuickAddFromHover = useCallback(
    (hover: HoverPoint, word: string): CardCreateInput | null => {
      const surface = stripEntryDecorations(word).trim()
      if (!surface) return null
      const context = hover.sentenceText || normalizeWhitespace(hover.block.textContent ?? '')
      if (!context) return null
      const kind = classifySelectionKind(surface, 'word')
      const hit = locateInContext(context, surface)
      let cfi: string | null = null
      try {
        const view = viewRef.current
        if (view) {
          const range = hover.doc.createRange()
          range.selectNodeContents(hover.block)
          cfi = view.getCFI(locationRef.current.chapterIndex, range)
        }
      } catch {
        cfi = null
      }
      const before = (hover.block.previousElementSibling?.textContent ?? '')
        .trim()
        .replace(/\s+/g, ' ')
        .slice(-160)
      const after = (hover.block.nextElementSibling?.textContent ?? '')
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, 160)
      return {
        kind,
        surface,
        lemma: kind === 'sentence' ? null : surface.toLowerCase(),
        context,
        contextBefore: before || null,
        contextAfter: after || null,
        hitStart: hit?.start ?? 0,
        hitEnd: hit?.end ?? 0,
        bookId,
        cfi,
        chapterLabel: chapterLabelRef.current
      }
    },
    [bookId]
  )

  /**
   * 「一键收入复习」快捷键：优先当前划词菜单（词/句），其次 Alt 气泡里的词；
   * 两者都没有就什么都不做（不报错、不建空卡）。开关关时走预览窗（第 4 条验收）。
   */
  const quickAddFromSelection = useCallback((): void => {
    if (menu) {
      addToReview()
      return
    }
    const glossTarget = hoverGlossTargetRef.current
    const hover = hoverRef.current
    if (!glossTarget || !hover) return
    // 气泡与最后一次指针位置必须指向同一个词（防翻页 / 重排后残留）
    if (normalizeEncounterWord(hover.wordText) !== normalizeEncounterWord(glossTarget.word)) return
    const input = buildQuickAddFromHover(hover, glossTarget.word)
    if (!input) return
    dismissHoverGloss()
    if (interactionRef.current.instantAdd) {
      void (async () => {
        const resolved = input.kind === 'sentence' ? {} : await resolveQuickAddGloss(input.surface)
        await silentAddCard({ ...input, ...resolved })
      })()
      return
    }
    setReviewDraftInput(input)
  }, [
    menu,
    addToReview,
    buildQuickAddFromHover,
    dismissHoverGloss,
    resolveQuickAddGloss,
    silentAddCard
  ])
  quickAddRef.current = quickAddFromSelection

  /** AI 解释里的词/固定搭配加入复习：自动联动文章对应原句，遵循静默收词或预览弹窗设置 */
  const openReviewFromAiTerm = useCallback(
    (req: AiReviewTermRequest) => {
      const term = cleanAiTerm(req.term)
      if (!term) return
      const context = normalizeWhitespace(req.sentence || '') || term
      let hitStart = req.hitStart
      let hitEnd = req.hitEnd
      if (!(hitEnd > hitStart && hitStart >= 0 && hitEnd <= context.length)) {
        const resolved = resolveSourceSentenceForTerm(term, context)
        hitStart = resolved.hitStart
        hitEnd = resolved.hitEnd
      }
      const kind = classifyMainCardKind(term)
      const currentAi = aiTargetRef.current
      const currentDict = dictTargetRef.current
      const input: CardCreateInput = {
        kind,
        surface: term,
        lemma: term.toLowerCase(),
        gloss: req.gloss.trim() || undefined,
        context,
        contextBefore: req.contextBefore || currentAi?.before || currentDict?.before || null,
        contextAfter: req.contextAfter || currentAi?.after || currentDict?.after || null,
        hitStart,
        hitEnd,
        bookId,
        cfi: req.cfi ?? currentAi?.cfi ?? currentDict?.cfi ?? null,
        chapterLabel: chapterLabelRef.current
      }
      if (interactionRef.current.instantAdd) {
        void (async () => {
          const aiGloss = req.gloss.trim()
          const resolved = aiGloss
            ? { gloss: aiGloss, glossSource: 'ai' as const }
            : await resolveQuickAddGloss(term)
          await silentAddCard({ ...input, ...resolved })
        })()
        return
      }
      setReviewDraftInput(input)
    },
    [bookId, resolveQuickAddGloss, silentAddCard]
  )

  /** 从 AI 解释里点击「查词」：以悬浮小窗口贴词弹出，不关闭 AI 精读并保留文章原句语境 */
  const lookupFromAiTerm = useCallback(
    (word: string, sentence: string, anchor?: AiLookupAnchor) => {
      const cleaned = cleanAiTerm(word)
      if (!cleaned) return
      const currentAi = aiTargetRef.current
      const currentDict = dictTargetRef.current
      openDictPanel({
        word: cleaned,
        x: anchor?.x ?? Math.round(window.innerWidth / 2),
        y: anchor?.y ?? Math.round(window.innerHeight / 2),
        sentence: normalizeWhitespace(sentence) || currentAi?.text || currentDict?.sentence || cleaned,
        cfi: currentAi?.cfi ?? currentDict?.cfi ?? null,
        before: currentAi?.before ?? currentDict?.before,
        after: currentAi?.after ?? currentDict?.after,
        floatingOnly: true
      })
    },
    [openDictPanel]
  )

  /** 预览窗口确认后：按编辑过的词条重新在原句里定位，再真正写库 */
  const handleReviewDialogSubmit = useCallback(
    async (edited: { surface: string; gloss: string }): Promise<boolean> => {
      const base = reviewDraftInput
      if (!base) return true
      let hit = base.kind === 'sentence' ? null : locateInContext(base.context, edited.surface)
      if (!hit && base.kind !== 'sentence') {
        const fuzzy = resolveSourceSentenceForTerm(edited.surface, base.context)
        if (fuzzy.matched && fuzzy.hitEnd > fuzzy.hitStart) {
          hit = { start: fuzzy.hitStart, end: fuzzy.hitEnd }
        }
      }
      const surfaceEdited = edited.surface.trim() !== base.surface.trim()
      const nextKind = base.kind === 'sentence' ? 'sentence' : classifyMainCardKind(edited.surface)
      const finalInput: CardCreateInput = {
        ...base,
        kind: nextKind,
        surface: edited.surface,
        lemma: nextKind === 'sentence' ? null : edited.surface.toLowerCase(),
        gloss: nextKind === 'sentence' ? undefined : edited.gloss,
        hitStart: hit ? hit.start : surfaceEdited ? 0 : (base.hitStart ?? 0),
        hitEnd: hit ? hit.end : surfaceEdited ? 0 : (base.hitEnd ?? 0)
      }
      const ok = await submitReviewCard(finalInput)
      if (ok) setReviewDraftInput(null)
      return ok
    },
    [reviewDraftInput, submitReviewCard]
  )


  const sendToAi = useCallback(() => {
    if (!menu) return
    const isWord = menu.unit === 'word' && Boolean(menu.word)
    // 停靠中的查词 / 笔记面板不跟着关：AI 卡片自己浮在外侧（独立外窗共用，切到 AI）
    if (
      companionDetachedRef.current ||
      !dictPinnedRef.current ||
      interactionRef.current.hoverLookup
    ) {
      setDictTarget(null)
      if (interactionRef.current.hoverLookup) hoverLookupActiveKeyRef.current = null
    }
    setShowSettings(false)
    if (pinnedPanelRef.current !== 'notes') setShowNotes(false)
    const nextAi: AiTarget = {
      text: isWord ? menu.sentence : menu.text,
      word: isWord ? (menu.word ?? undefined) : undefined,
      mode: isWord ? 'word' : 'passage',
      cfi: menu.cfi,
      before: menu.before,
      after: menu.after
    }
    setCompanionKind('ai')
    setAiTarget(nextAi)
    recordAiHistory(nextAi)
    closeMenu()
  }, [menu, closeMenu, recordAiHistory])

  const translateFromMenu = useCallback(() => {
    if (!menu) return
    if (
      companionDetachedRef.current ||
      !dictPinnedRef.current ||
      interactionRef.current.hoverLookup
    ) {
      setDictTarget(null)
      if (interactionRef.current.hoverLookup) hoverLookupActiveKeyRef.current = null
    }
    setShowSettings(false)
    if (pinnedPanelRef.current !== 'notes') setShowNotes(false)
    const nextAi: AiTarget = {
      text: menu.text,
      mode: 'translate',
      cfi: menu.cfi,
      before: menu.before,
      after: menu.after
    }
    setCompanionKind('ai')
    setAiTarget(nextAi)
    recordAiHistory(nextAi)
    closeMenu()
  }, [menu, closeMenu, recordAiHistory])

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

  /**
   * 跳到「本书出现」的某一处（docs/18 §3.8）。
   *
   * 定位照 book-search.jump：重开该章 → 段内 Range → foliate getCFI → goTo。
   * 跳之前记住当前阅读位置（CFI + 全书进度），「回到原处」时用同一条路回去。
   * 跳过去之后：
   *   - 给那个词画一层临时 CSS Custom Highlight（内核不支持就只跳转，不失败）；
   *   - 把查词面板的锚点挪到词旁边，面板不挡着刚跳到的正文；
   *   - 标记 jumped，面板里的按钮 / Esc 都能回到原位。
   */
  const jumpToOccurrence = useCallback(
    async (occurrence: DictOccurrence) => {
      const view = viewRef.current
      if (!view || occurrenceJumpingRef.current) return
      // goTo 之后 locationRef 就被 relocate 改掉了，原位必须在跳之前记
      markJumpDeparture()
      const previous = {
        cfi: locationRef.current.cfi,
        fraction: locationRef.current.fraction
      }
      occurrenceJumpingRef.current = true
      occurrenceNavRef.current = true
      try {
        const cfi = await occurrenceCfi(view, occurrence)
        if (!cfi) {
          showToast('这一处定位失败，换一处试试', 'bad')
          return
        }
        await view.goTo(cfi)
        // 连点几处出现位置时只认第一次跳之前的位置
        if (!bookJumpRef.current) bookJumpRef.current = previous
        const live = rangeForCfi(view, cfi)
        if (live) {
          ensureOccurrenceHighlightStyle(live.doc)
          setNamedHighlight(live.doc.defaultView, OCCURRENCE_HIGHLIGHT, live.range)
          // 面板跟着跳过去的词走：锚点换成命中词在窗口里的位置（贴着词弹出），保留原语境
          const rect = live.range.getBoundingClientRect()
          const frame = live.doc.defaultView?.frameElement as HTMLElement | null
          const frameRect = frame?.getBoundingClientRect()
          if (frameRect && (rect.width || rect.height)) {
            setDictTarget((prev) =>
              prev
                ? {
                    ...prev,
                    x: frameRect.left + rect.left,
                    y: frameRect.top + rect.bottom
                  }
                : prev
            )
          }
        }
        setJumpedOccurrence({ label: occurrence.chapterLabel })
      } catch (e) {
        showToast(`跳转失败：${e instanceof Error ? e.message : String(e)}`, 'bad')
      } finally {
        // 跳转本身结束：放开连点；relocate 抑制再多留 600ms，等 goTo 引发的重排收尾
        occurrenceJumpingRef.current = false
        if (occurrenceNavTimerRef.current) window.clearTimeout(occurrenceNavTimerRef.current)
        occurrenceNavTimerRef.current = window.setTimeout(() => {
          occurrenceNavTimerRef.current = null
          occurrenceNavRef.current = false
        }, 600)
      }
    },
    [showToast]
  )

  /**
   * 回到「本书出现」跳转前的阅读位置。
   * Esc（面板里 / 面板收起后）与面板里的「回到原处」都走这里。
   */
  const returnFromOccurrenceJump = useCallback(() => {
    const view = viewRef.current
    const previous = bookJumpRef.current
    bookJumpRef.current = null
    setJumpedOccurrence(null)
    setDictTarget(null)
    clearOccurrenceHighlight(view)
    if (!view || !previous) return
    occurrenceNavRef.current = true
    void (async () => {
      try {
        // 有位置 CFI 就精确回跳；没有（刚打开书还没拿到 CFI）就按全书进度回
        if (previous.cfi) await view.goTo(previous.cfi)
        else await view.goToFraction(previous.fraction)
      } catch {
        showToast('没回到原位置，可以用目录回找', 'info')
      } finally {
        if (occurrenceNavTimerRef.current) window.clearTimeout(occurrenceNavTimerRef.current)
        occurrenceNavTimerRef.current = window.setTimeout(() => {
          occurrenceNavTimerRef.current = null
          occurrenceNavRef.current = false
        }, 600)
      }
    })()
  }, [showToast])
  // onKeydown 只建一次，Esc 分支经 ref 拿最新闭包
  returnJumpRef.current = returnFromOccurrenceJump

  // ---- 朗读：合成 → 播放 / 暂停 / 继续 / 停止 + 逐词高亮 ----

  // ---- 朗读动作 ----

  const speakFromMenu = useCallback(async (): Promise<void> => {
    if (!menu) return
    const text = menu.word ?? menu.text
    const unit = menu.unit
    const source = ttsSourceRef.current
    closeMenu()
    await speakSelectionAudio(text, unit, source)
  }, [menu, closeMenu, speakSelectionAudio])

  speakMenuHotkeyRef.current = (kind: 'word' | 'sentence'): boolean => {
    if (!menu) return false
    if (kind === 'word') {
      const target = (menu.word ?? (menu.unit === 'word' ? menu.text : '')).trim()
      if (!target) return false
      const source = menu.unit === 'word' ? ttsSourceRef.current : null
      closeMenu()
      void speakSelectionAudio(target, 'word', source)
      return true
    }
    const target = (
      menu.unit === 'word' ? menu.sentence || menu.text : menu.text || menu.sentence
    ).trim()
    if (!target) return false
    const source = menu.unit === 'word' ? null : ttsSourceRef.current
    const unit: SelectionUnit = menu.unit === 'word' ? 'sentence' : menu.unit
    closeMenu()
    void speakSelectionAudio(target, unit, source)
    return true
  }

  // ---- 高亮 / 笔记动作 ----

  const openNotesPanel = useCallback((focusId: string | null = null): void => {
    setShowNotes(true)
    setShowToc(false)
    setShowSearch(false)
    setShowSettings(false)
    // 停靠或已移出到独立外窗的其他面板留着
    if (pinnedPanelRef.current !== 'ai' && !aiDetachedRef.current) setAiTarget(null)
    if (pinnedPanelRef.current !== 'dict' && !dictDetachedRef.current) setDictTarget(null)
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
      markJumpDeparture()
      // 主动跳转：作废停靠切换的重排保护
      pinReflowPendingRef.current = 0
      try {
        await view.goTo(item.cfiStart)
      } catch {
        showToast('这条高亮的位置已经在书里找不到了', 'bad')
      }
    },
    [markJumpDeparture, showToast]
  )

  // ---- 书签动作 ----

  /** 在指定句末切换书签：已有则取消，没有则新建（scope='sentence'） */
  const toggleSentenceBookmarkAt = useCallback(
    (anchor: {
      cfi: string
      excerpt: string
      chapterIndex: number
      chapterLabel: string
      fraction: number
    }): void => {
      const existing = bookmarksRef.current.find(
        (item) => item.scope === 'sentence' && item.cfi === anchor.cfi
      )
      if (existing) {
        void (async () => {
          try {
            await window.api.bookmarks.remove(existing.id)
            setBookmarks((list) => list.filter((item) => item.id !== existing.id))
            setLastAddedBookmarkId((prev) => (prev === existing.id ? null : prev))
            showToast('已取消此句书签', 'ok')
          } catch (error) {
            showToast(`取消书签失败：${error instanceof Error ? error.message : String(error)}`, 'bad')
          }
        })()
        return
      }

      void (async () => {
        try {
          const created = await window.api.bookmarks.create({
            bookId,
            cfi: anchor.cfi,
            fraction: anchor.fraction,
            chapterIndex: anchor.chapterIndex,
            chapterLabel: anchor.chapterLabel,
            excerpt: anchor.excerpt,
            scope: 'sentence'
          })
          triggerBookmarkPulse(created.id)
          setBookmarks((list) =>
            list.some((item) => item.id === created.id) ? list : [...list, created]
          )
          setLastAddedBookmarkId(created.id)
          showToast('已在句末加书签；可在「目录」双击改名 / 换色', 'ok')
        } catch (error) {
          showToast(`加书签失败：${error instanceof Error ? error.message : String(error)}`, 'bad')
        }
      })()
    },
    [bookId, showToast, triggerBookmarkPulse]
  )

  /** 划词 / 右键菜单里的「在此句末加书签 / 取消此句书签」 */
  const toggleSentenceBookmarkFromMenu = useCallback((): void => {
    const anchor = menu?.bookmarkAnchor
    if (!anchor) {
      showToast('没有取到可标记的句末位置，换个地方再试', 'bad')
      return
    }
    closeMenu()
    toggleSentenceBookmarkAt(anchor)
  }, [closeMenu, menu, showToast, toggleSentenceBookmarkAt])

  /**
   * 书签切换：
   * - 快捷键（默认 M，fromShortcut=true）且鼠标正悬停在正文某句上 → 直接在该句末切换书签；
   * - 未悬停正文按 M，或点击底栏 / 目录面板里的书签按钮 → 沿用整页书签切换：
   *   这一页还没有书签就加一条整页书签，已经有了就把这一页的全部书签清掉。
   */
  const toggleBookmark = useCallback(
    (fromShortcut = false): void => {
      const view = viewRef.current
      const loc = locationRef.current
      if (!view || !loc.cfi) {
        showToast('书页还没定位好，稍等一下再试', 'bad')
        return
      }

      if (fromShortcut) {
        const hover = hoverRef.current
        if (hover && hover.doc.isConnected && hover.sentenceRange) {
          const anchor = sentenceEndAnchorFromRange(
            view,
            hover.doc,
            hover.sectionIndex,
            hover.sentenceRange,
            hover.sentenceText
          )
          if (anchor) {
            toggleSentenceBookmarkAt({
              cfi: anchor.cfi,
              excerpt: anchor.excerpt,
              chapterIndex: anchor.chapterIndex,
              chapterLabel:
                hover.sectionIndex === loc.chapterIndex ? loc.chapterLabel : chapterLabelRef.current,
              fraction: loc.fraction
            })
            return
          }
        }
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
            excerpt,
            scope: 'page'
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
    },
    [bookId, currentPageMarks, showToast, toggleSentenceBookmarkAt]
  )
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
      markJumpDeparture()
      // 主动跳转：作废停靠切换的重排保护
      pinReflowPendingRef.current = 0
      if (item.scope === 'sentence') triggerBookmarkPulse(item.id)
      try {
        await view.goTo(item.cfi)
        if (item.scope === 'sentence') paintSentenceMarks()
        playSettle()
      } catch {
        showToast('这条书签的位置已经在书里找不到了', 'bad')
      }
    },
    [markJumpDeparture, paintSentenceMarks, playSettle, showToast, triggerBookmarkPulse]
  )

  /** 划词菜单里点「高亮」：把菜单里的精确锚点存库（kind 固定 note），再画到书上。
   *  独立纯高亮入口已移除；落在旧数据纯高亮上时仍原地升级。 */
  const saveHighlightFromMenu = useCallback(
    async (): Promise<void> => {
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
        // 已有带内容的高亮：不重复建，直接把面板定位到那一条
        if (existing.kind === 'note' || existing.note.trim()) {
          openNotesPanel(existing.id)
          showToast('这段已有高亮，已打开', 'info')
          return
        }
        // 已有旧数据纯高亮：就地升级成高亮（note），样式沿用外观里的默认值
        try {
          await updateHighlightItem(existing.id, { kind: 'note', style: appearance.noteStyle })
          openNotesPanel(existing.id)
          showToast('已把这段纯高亮升级，可写内容', 'ok')
        } catch (error) {
          showToast(`保存失败：${error instanceof Error ? error.message : String(error)}`, 'bad')
        }
        return
      }
      try {
        const created = await window.api.highlights.create({
          bookId,
          kind: 'note',
          // 高亮用外观里设的默认色 / 样式
          color: appearance.noteColor,
          style: appearance.noteStyle,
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
        openNotesPanel(created.id)
        showToast('已加高亮，在右侧面板里写内容', 'ok')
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

  /** 「本条高亮 ▸」→ 编辑内容：关掉菜单，打开右侧高亮面板并定位到这一条 */
  const editAnnotationNote = useCallback((): void => {
    const annotation = menu?.annotation
    if (!annotation) return
    closeMenu()
    openNotesPanel(annotation.id)
  }, [menu, closeMenu, openNotesPanel])

  /** 「本条高亮 ▸」→ 换样式：改完关菜单并提示（kind 永远是 note） */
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

  /** 子菜单 → 删除高亮 / 取消纯高亮：删掉后关菜单并提示（文案由调用方给） */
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

  // ---- 独立伴读窗口（查词 / AI 精读 / 普通机翻共用外窗）与右侧分栏调宽 ----

  useEffect(() => {
    if (!occurrences) return
    return occurrences.subscribe(() => setOccTick((n) => n + 1))
  }, [occurrences])

  const buildDictCompanionPayload = useCallback(
    (target: DictTarget): CompanionPayload => {
      let occSnap: CompanionOccurrencesSnapshot | null = null
      if (occurrences && target.word.trim()) {
        const occQuery = target.word.trim()
        const total = occurrences.ready ? occurrences.count(occQuery) : 0
        const afterCount =
          occurrences.ready && target.position
            ? occurrences.countAfter(occQuery, target.position)
            : 0
        occSnap = {
          ready: occurrences.ready,
          progress: occurrences.progress,
          total,
          afterCount,
          items: occurrences.ready && total > 0 ? occurrences.list(occQuery) : []
        }
      }
      return {
        kind: 'dict',
        bookId,
        bookTitle: title,
        theme: style.theme,
        fontSize: style.dictFontSize,
        word: target.word,
        sentence: target.sentence,
        cfi: target.cfi ?? null,
        contextBefore: target.before,
        contextAfter: target.after,
        position: target.position ?? null,
        occurrences: occSnap,
        jumped: Boolean(jumpedOccurrence),
        suppressAutoPlay: Boolean(target.fromHover || target.fromHistory),
        canAddToReview: reviewReady,
        history: panelHistoryNav
      }
    },
    [
      bookId,
      title,
      style.theme,
      style.dictFontSize,
      occurrences,
      jumpedOccurrence,
      reviewReady,
      panelHistoryNav
    ]
  )

  const buildAiCompanionPayload = useCallback(
    (target: AiTarget): CompanionPayload => ({
      kind: 'ai',
      bookId,
      bookTitle: title,
      theme: style.theme,
      fontSize: style.aiFontSize,
      dictFontSize: style.dictFontSize,
      dictReady,
      cfi: target.cfi,
      text: target.text,
      word: target.word,
      mode: target.mode,
      hasAiKey: aiHasKey,
      contextBefore: target.before,
      contextAfter: target.after,
      canAddToReview: reviewReady,
      history: panelHistoryNav
    }),
    [
      bookId,
      title,
      style.theme,
      style.aiFontSize,
      style.dictFontSize,
      dictReady,
      aiHasKey,
      reviewReady,
      panelHistoryNav
    ]
  )

  const detachPanel = useCallback(
    (kind: 'dict' | 'ai'): void => {
      if (!companionSupported) return
      const payload =
        kind === 'dict'
          ? dictTargetRef.current
            ? buildDictCompanionPayload(dictTargetRef.current)
            : null
          : aiTargetRef.current
            ? buildAiCompanionPayload(aiTargetRef.current)
            : null
      if (!payload) return
      if (pinnedPanelRef.current === 'dict' || pinnedPanelRef.current === 'ai') {
        pinReflowPendingRef.current = PIN_REFLOW_RELOCATES
        setPinnedPanel(null)
      }
      setCompanionKind(kind)
      setCompanionDetached(true)
      void window.api.companion.open(payload)
    },
    [companionSupported, buildDictCompanionPayload, buildAiCompanionPayload]
  )

  const handleDragOutStart = useCallback(
    (kind: 'dict' | 'ai', anchor: DragOutAnchor): void => {
      if (!companionSupported) return
      const payload =
        kind === 'dict'
          ? dictTargetRef.current
            ? buildDictCompanionPayload(dictTargetRef.current)
            : null
          : aiTargetRef.current
            ? buildAiCompanionPayload(aiTargetRef.current)
            : null
      if (!payload) return
      void window.api.companion.startDragOut(payload, anchor)
    },
    [companionSupported, buildDictCompanionPayload, buildAiCompanionPayload]
  )

  const handleDragOutMove = useCallback((): void => {
    window.api.companion?.stepDragOut?.()
  }, [])

  const handleDragOutEnd = useCallback((kind: 'dict' | 'ai', commit: boolean): void => {
    void window.api.companion?.endDragOut?.(commit)
    if (!commit) return
    if (pinnedPanelRef.current === 'dict' || pinnedPanelRef.current === 'ai') {
      pinReflowPendingRef.current = PIN_REFLOW_RELOCATES
      setPinnedPanel(null)
    }
    setCompanionKind(kind)
    setCompanionDetached(true)
  }, [])

  // 独立伴读窗开启期间，主阅读器内查词、划句机翻、问 AI、主题与字号变动实时同步到外窗
  useEffect(() => {
    if (!companionSupported || !companionDetached) return
    let payload: CompanionPayload | null = null
    if (companionKind === 'dict' && dictTarget) {
      payload = buildDictCompanionPayload(dictTarget)
    } else if (companionKind === 'ai' && aiTarget) {
      payload = buildAiCompanionPayload(aiTarget)
    } else if (dictTarget) {
      payload = buildDictCompanionPayload(dictTarget)
    } else if (aiTarget) {
      payload = buildAiCompanionPayload(aiTarget)
    }
    if (!payload) {
      setCompanionDetached(false)
      void window.api.companion.close()
      return
    }
    void window.api.companion.sync(payload)
  }, [
    companionSupported,
    companionDetached,
    companionKind,
    dictTarget,
    aiTarget,
    occTick,
    buildDictCompanionPayload,
    buildAiCompanionPayload
  ])

  const companionActionHandlerRef = useRef<(action: CompanionAction) => void>(() => {})
  companionActionHandlerRef.current = (action: CompanionAction) => {
    switch (action.type) {
      case 'close': {
        const closingKind = companionKindRef.current
        setCompanionDetached(false)
        setCompanionKind(null)
        hoverLookupDismissedKeyRef.current = hoverLookupActiveKeyRef.current
        cancelHoverLookupTimer()
        if (closingKind !== 'ai') setDictTarget(null)
        if (closingKind !== 'dict') setAiTarget(null)
        if (!bookJumpRef.current) clearOccurrenceHighlight(viewRef.current)
        if (closingKind !== 'dict' || !aiTargetRef.current) {
          clearSelectionInk(inkDocRef.current)
          inkDocRef.current = null
        }
        dropHover()
        break
      }
      case 'reattach': {
        setCompanionDetached(false)
        break
      }
      case 'font-size': {
        if (action.target === 'dict') {
          setStyle((s) => ({ ...s, dictFontSize: action.fontSize }))
        } else {
          setStyle((s) => ({ ...s, aiFontSize: action.fontSize }))
        }
        break
      }
      case 'switch-to-ai': {
        const cur = aiTargetRef.current
        if (cur) {
          const nextAi: AiTarget = { ...cur, mode: 'passage' }
          setAiTarget(nextAi)
          recordAiHistory(nextAi)
        }
        break
      }
      case 'open-settings': {
        openSettings('model')
        break
      }
      case 'add-to-review': {
        openReviewFromDict(action.gloss)
        break
      }
      case 'add-term-to-review': {
        openReviewFromAiTerm(action)
        break
      }
      case 'jump-occurrence': {
        void jumpToOccurrence(action.occurrence)
        break
      }
      case 'return-occurrence': {
        returnFromOccurrenceJump()
        break
      }
      case 'lookup-word': {
        openDictPanel({
          word: action.word,
          x: Math.round(window.innerWidth / 2),
          y: Math.round(window.innerHeight / 2),
          sentence: action.sentence,
          cfi: aiTargetRef.current?.cfi ?? dictTargetRef.current?.cfi ?? null,
          before: aiTargetRef.current?.before ?? dictTargetRef.current?.before,
          after: aiTargetRef.current?.after ?? dictTargetRef.current?.after
        })
        break
      }
      case 'history-nav': {
        navigatePanelHistory(action.delta)
        break
      }
    }
  }

  useEffect(() => {
    if (!companionSupported) return
    const offAction = window.api.companion.onAction((action) => {
      companionActionHandlerRef.current(action)
    })
    const offState = window.api.companion.onStateChange((next) => {
      if (!next.open && companionDetachedRef.current) {
        setCompanionDetached(false)
      }
    })
    return () => {
      offAction()
      offState()
      void window.api.companion.close()
    }
  }, [companionSupported])

  const onDockResizePointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const dockEl = dockRef.current
    const stageEl = stageRef.current
    if (!dockEl || !stageEl) return
    event.preventDefault()
    event.stopPropagation()
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // ignore
    }
    const startWidth = Math.round(dockEl.getBoundingClientRect().width)
    const maxWidth = Math.min(680, Math.max(320, Math.floor(stageEl.getBoundingClientRect().width * 0.62)))
    dockResizeRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth,
      maxWidth
    }
    setDockResizing(true)
  }, [])

  const onDockResizePointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const session = dockResizeRef.current
    if (!session || event.pointerId !== session.pointerId) return
    const delta = session.startX - event.clientX
    const nextWidth = Math.round(clamp(session.startWidth + delta, 270, session.maxWidth))
    setDockWidth(nextWidth)
  }, [])

  const onDockResizePointerUp = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const session = dockResizeRef.current
    if (!session || event.pointerId !== session.pointerId) return
    dockResizeRef.current = null
    setDockResizing(false)
    pinReflowPendingRef.current = PIN_REFLOW_RELOCATES
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId)
      }
    } catch {
      // ignore
    }
    const dockEl = dockRef.current
    if (dockEl) {
      const w = Math.round(dockEl.getBoundingClientRect().width)
      try {
        localStorage.setItem('glide.reader.dock-width', String(w))
      } catch {
        // ignore
      }
    }
  }, [])

  const resetDockWidth = useCallback(() => {
    setDockWidth(null)
    pinReflowPendingRef.current = PIN_REFLOW_RELOCATES
    try {
      localStorage.removeItem('glide.reader.dock-width')
    } catch {
      // ignore
    }
  }, [])

  const showPages = style.flow !== 'scrolled'
  const modifierLabel =
    interaction.sentenceModifier === 'Control' ? 'Ctrl' : interaction.sentenceModifier
  /** 三个面板里此刻真正停靠在右侧分栏的那一个（同时最多一个；已移出到独立外窗的不进分栏） */
  const dictPinned =
    !dictDetached &&
    Boolean(dictTarget) &&
    !dictTarget?.floatingOnly &&
    ((interaction.hoverLookup && !aiDockedCandidate) || (pinEnabled && pinnedPanel === 'dict'))
  const aiPinned =
    !aiDetached && !dictPinned && pinEnabled && pinnedPanel === 'ai' && Boolean(aiTarget)
  const notesPinned = !dictPinned && !aiPinned && pinEnabled && pinnedPanel === 'notes' && showNotes
  const dockPanel: PinnedPanel | null = dictPinned
    ? 'dict'
    : aiPinned
      ? 'ai'
      : notesPinned
        ? 'notes'
        : null
  const dockOpen = dockPanel !== null
  dictPinnedRef.current = dictPinned
  dockOpenRef.current = dockOpen
  const preferFreeTranslate = freeTranslate.enabled && (!aiHasKey || freeTranslate.preferOverAi)
  navigatePanelHistoryRef.current = (delta: -1 | 1): boolean => {
    if (!(dockPanel === 'dict' || dockPanel === 'ai' || companionDetached)) return false
    navigatePanelHistory(delta)
    return true
  }

  /**
   * 三个面板各写一份、两处复用：浮窗（pinnedNow=false）与右侧分栏（pinnedNow=true）。
   * 停靠只换容器，内容与回调完全一致——点词 / 翻页 / 切选区时照常实时刷新。
   */
  const renderDictPanel = (pinnedNow: boolean): React.JSX.Element | null => {
    if (!dictTarget) return null
    return (
      <DictPanel
        word={dictTarget.word}
        x={dictTarget.x}
        y={dictTarget.y}
        bookId={bookId}
        bookTitle={title}
        sentence={dictTarget.sentence}
        cfi={dictTarget.cfi}
        contextBefore={dictTarget.before}
        contextAfter={dictTarget.after}
        fontSize={style.dictFontSize}
        onFontSize={(next) => setStyle((s) => ({ ...s, dictFontSize: next }))}
        onOpenSettings={() => openSettings('model')}
        onClose={() => {
          if (pinnedNow) pinReflowPendingRef.current = PIN_REFLOW_RELOCATES
          hoverLookupDismissedKeyRef.current = hoverLookupActiveKeyRef.current
          cancelHoverLookupTimer()
          setDictTarget(null)
          // 关掉面板就把临时出现高亮收掉；已经跳到某处（等"回到原处"）时留着，
          // 让用户看得见自己跳到了哪
          if (!bookJumpRef.current) clearOccurrenceHighlight(viewRef.current)
          // 查词弹窗这才真正关闭：仅在没有 AI 精读仍开着时才把选区底色收掉
          if (!aiTargetRef.current) {
            clearSelectionInk(inkDocRef.current)
            inkDocRef.current = null
          }
        }}
        onAddToReview={(gloss) => openReviewFromDict(gloss)}
        onAddTermToReview={reviewReady ? openReviewFromAiTerm : undefined}
        onLookupTerm={dictReady ? lookupFromAiTerm : undefined}
        historyNav={panelHistoryControls}
        occurrences={occurrences}
        position={dictTarget.position}
        onJump={(occ) => void jumpToOccurrence(occ)}
        jumped={Boolean(jumpedOccurrence)}
        onReturn={returnFromOccurrenceJump}
        speechRef={dictSpeechRef}
        suppressAutoPlay={Boolean(dictTarget.fromHover || dictTarget.fromHistory)}
        pinned={pinnedNow}
        pinnable={pinEnabled && !interaction.hoverLookup}
        onTogglePin={() => togglePin('dict')}
        detachable={companionSupported}
        onDetach={() => detachPanel('dict')}
        onDragOutStart={(anchor) => handleDragOutStart('dict', anchor)}
        onDragOutMove={handleDragOutMove}
        onDragOutEnd={(commit) => handleDragOutEnd('dict', commit)}
      />
    )
  }

  const renderAiPanel = (pinnedNow: boolean): React.JSX.Element | null => {
    if (!aiTarget) return null
    return (
      <AiPanel
        bookId={bookId}
        cfi={aiTarget.cfi}
        text={aiTarget.text}
        word={aiTarget.word}
        mode={aiTarget.mode}
        hasAiKey={aiHasKey}
        onSwitchToAi={() => {
          const cur = aiTargetRef.current
          if (!cur) return
          const nextAi: AiTarget = { ...cur, mode: 'passage' }
          setAiTarget(nextAi)
          recordAiHistory(nextAi)
        }}
        contextBefore={aiTarget.before}
        contextAfter={aiTarget.after}
        bookTitle={title}
        fontSize={style.aiFontSize}
        onFontSize={(next) => setStyle((s) => ({ ...s, aiFontSize: next }))}
        onWordMenu={openAiWordMenu}
        onAddTermToReview={reviewReady ? openReviewFromAiTerm : undefined}
        onLookupTerm={dictReady ? lookupFromAiTerm : undefined}
        historyNav={panelHistoryControls}
        speechRef={aiSpeechRef}
        onClose={closeAi}
        onOpenSettings={() => openSettings('model')}
        pinned={pinnedNow}
        pinnable={pinEnabled}
        onTogglePin={() => togglePin('ai')}
        detachable={companionSupported}
        onDetach={() => detachPanel('ai')}
        onDragOutStart={(anchor) => handleDragOutStart('ai', anchor)}
        onDragOutMove={handleDragOutMove}
        onDragOutEnd={(commit) => handleDragOutEnd('ai', commit)}
      />
    )
  }

  const renderNotesPanel = (pinnedNow: boolean): React.JSX.Element | null => {
    if (!showNotes) return null
    return (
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
        pinned={pinnedNow}
        pinnable={pinEnabled}
        onTogglePin={() => togglePin('notes')}
      />
    )
  }

  return (
    <div
      className={`reader${entering ? ' reader--entering' : ''}${
        leaving && fadeOnBack ? ' reader--leaving' : ''
      }${dockOpen ? ' reader--docked' : ''}${dockResizing ? ' reader--dock-resizing' : ''}`}
      data-theme={style.theme}
      onPointerDown={() => dismissHoverGloss()}
    >
      <ReaderTopBar
        title={title}
        chapter={chapter}
        backLabel={backLabel}
        modifierLabel={modifierLabel}
        sentenceActionLabel={
          preferFreeTranslate ? '翻译句子' : freeTranslate.enabled ? 'AI 精读' : '问 AI'
        }
        clickHint={
          interaction.quickClickLookup && dictReady ? '点词查词 · 右键菜单' : '点词/右键出菜单'
        }
        paragraphSelection={interaction.paragraphSelection}
        showSearch={showSearch}
        showNotes={showNotes}
        showToc={showToc}
        showSettings={showSettings}
        highlightCount={highlights.length}
        bookmarkCount={bookmarks.length}
        canHistoryBack={getReadingHistoryNavInfo(readingHistory).canBack}
        canHistoryForward={getReadingHistoryNavInfo(readingHistory).canForward}
        historyBackLabel={getReadingHistoryNavInfo(readingHistory).backLabel}
        historyForwardLabel={getReadingHistoryNavInfo(readingHistory).forwardLabel}
        isFullScreen={isFullScreen}
        withKey={withKey}
        onBack={requestBack}
        onHistoryBack={() => {
          navigateReadingHistory(-1)
        }}
        onHistoryForward={() => {
          navigateReadingHistory(1)
        }}
        onToggleFullScreen={() => {
          void window.api.app?.toggleFullScreen?.()
        }}
        onTogglePanel={toggleReaderPanel}
        onOpenSettings={() => openSettings()}
      />

      <div
        className="reader__stage"
        ref={stageRef}
        style={
          dockWidth !== null
            ? ({ '--dock-w': `${dockWidth}px` } as React.CSSProperties)
            : undefined
        }
      >
        <div
          className="reader__host"
          ref={hostRef}
          onMouseDown={(e) => {
            if (e.button !== 0 || e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return
            const el = e.target as Element | null
            if (el?.closest('button, a, input, select, textarea, [role="button"]')) return
            startStageGestureRef.current({
              sourceDoc: null,
              target: el,
              clientX: e.clientX,
              clientY: e.clientY,
              allowMarginClick: !styleRef.current.pageButtons
            })
          }}
        />

        <ReaderSpreadOverlay
          spread={spread}
          flow={style.flow}
          pageMarks={pageMarks}
          progressStore={progressStore}
        />

        {/* 左右翻页键：贴在书页两侧的窄条，鼠标停上去才亮起来。
            滚动模式没有"页"，和页脚翻页键一样藏掉；开关在排版面板里。 */}
        {ready && !error && style.pageButtons && style.flow !== 'scrolled' && (
          <>
            <button
              className="reader__page-btn reader__page-btn--prev"
              onClick={(e) => step(-1, e.clientY)}
              title={withKey('上一页', 'prev')}
              aria-label="上一页"
            >
              <Icon name="arrow-left" size={18} />
            </button>
            <button
              className="reader__page-btn reader__page-btn--next"
              onClick={(e) => step(1, e.clientY)}
              title={withKey('下一页', 'next')}
              aria-label="下一页"
            >
              <Icon name="arrow-right" size={18} />
            </button>
          </>
        )}

        {/* 翻页覆盖层；内容由 PageTurnPlayer 在翻页时创建 */}
        <div className="reader__turn-layer" ref={turnLayerRef} aria-hidden="true" />

        {/* 大屏右侧固定分栏（item 8）：停靠的面板在这里以静态卡片渲染，正文页区域
            按 --page-right 收窄；左侧手柄支持自由拖拽调节分栏宽度（双击恢复默认）。 */}
        {dockOpen && (
          <div
            ref={dockRef}
            className={`reader__dock reader__dock--${dockPanel ?? 'none'}`}
            data-panel={dockPanel ?? undefined}
          >
            <div
              className={`reader__dock-resizer${dockResizing ? ' is-dragging' : ''}`}
              role="separator"
              aria-orientation="vertical"
              aria-label="调节右侧分栏宽度"
              title="左右拖动调节分栏宽度，双击恢复默认"
              onPointerDown={onDockResizePointerDown}
              onPointerMove={onDockResizePointerMove}
              onPointerUp={onDockResizePointerUp}
              onPointerCancel={onDockResizePointerUp}
              onDoubleClick={resetDockWidth}
            />
            {dictPinned && renderDictPanel(true)}
            {aiPinned && renderAiPanel(true)}
            {notesPinned && renderNotesPanel(true)}
          </div>
        )}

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
              {backLabel ?? '返回书库'}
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
                  onClick={() => toggleBookmark(false)}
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
            onBeforeJump={() => markJumpDeparture()}
            onJumped={() => setShowSearch(false)}
          />
        )}

        {showSettings && (
          <ReaderTypographyPanel
            style={style}
            setStyle={setStyle}
            onClose={() => setShowSettings(false)}
          />
        )}

        {/* 停靠中或已移出到独立外窗的面板不在这里渲染 */}
        {!notesPinned && renderNotesPanel(false)}

        {!dictDetached && !dictPinned && renderDictPanel(false)}

        {/* 「本书出现」跳转后，面板若已收起（点了别处 / 手动关闭），仍留一个回到原处的入口 */}
        {jumpedOccurrence && !dictTarget && (
          <div className="dict-jump-back" role="status">
            <span className="dict-jump-back__label">已跳到「{jumpedOccurrence.label}」</span>
            <button className="dict-jump-back__btn" onClick={returnFromOccurrenceJump}>
              回到原处（Esc）
            </button>
          </div>
        )}

        {!aiDetached && !aiPinned && renderAiPanel(false)}

        {menu && (
          <SelectionMenu
            x={menu.x}
            y={menu.y}
            unit={menu.unit}
            text={menu.text}
            canLookup={Boolean(menu.word) && !hasCjk(menu.word ?? '')}
            lookupNote={menu.word && hasCjk(menu.word) ? '中文词' : '仅词/词组'}
            onClose={closeMenu}
            onLookupLocal={dictReady ? lookupLocal : undefined}
            // 浏览器 没有复习数据库：不传 = 整项不渲染（不是点不动的灰按钮）
            onAddToReview={reviewReady ? () => void addToReview() : undefined}
            onTranslate={
              menu.unit !== 'word' && freeTranslate.enabled ? translateFromMenu : undefined
            }
            onAskAi={sendToAi}
            onNote={menu.anchor ? () => void saveHighlightFromMenu() : undefined}
            sentenceBookmark={menu.sentenceBookmark}
            onToggleSentenceBookmark={
              menu.bookmarkAnchor ? toggleSentenceBookmarkFromMenu : undefined
            }
            bookmarkShortcut={shortcuts.bookmark ? formatBinding(shortcuts.bookmark) : null}
            annotation={menu.annotation}
            onEditNote={editAnnotationNote}
            onDeleteNote={() => removeAnnotation('已删除高亮')}
            onSetStyle={setAnnotationStyle}
            onSetColor={setAnnotationColor}
            onClearHighlight={() => removeAnnotation('已取消高亮')}
            onCopy={() => void copyFromMenu()}
            onSpeak={speakFromMenu}
            speakShortcut={(() => {
              const binding =
                menu.unit === 'word'
                  ? shortcuts.reviewSpeakWord
                  : shortcuts.reviewSpeakSentence
              return binding ? formatBinding(binding) : null
            })()}
          />
        )}

        {/* 加入复习预览/编辑弹窗：右键菜单与查词面板的「加入复习」共用这一个入口 */}
        {reviewDraftInput && (
          <ReviewPreviewDialog
            draft={{
              kind: reviewDraftInput.kind,
              surface: reviewDraftInput.surface,
              gloss: reviewDraftInput.gloss ?? '',
              context: reviewDraftInput.context,
              hitStart: reviewDraftInput.hitStart ?? 0,
              hitEnd: reviewDraftInput.hitEnd ?? 0,
              chapterLabel: reviewDraftInput.chapterLabel ?? ''
            }}
            onClose={() => setReviewDraftInput(null)}
            onSubmit={handleReviewDialogSubmit}
          />
        )}
      </div>

      {ttsPlayback && (
        <TtsBar
          phase={ttsPlayback.phase}
          wordIndexRef={ttsIndexRef}
          initialWordIndex={ttsPlayback.wordIndex}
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
            refreshTranslateAndAi()
          }}
        />
      )}

      {toast && <Toast toast={toast} onClose={closeToast} />}
      {confirmDialog}

      {/* Alt 悬停的微型释义：fixed 单行气泡，pointer-events:none；Reader 只决定何时出、锚在哪 */}
      <HoverGloss target={hoverGlossTarget} />

      <ReaderFooter
        progressStore={progressStore}
        showPages={showPages}
        flow={style.flow}
        chapter={chapter}
        chapterMarkers={chapterMarkers}
        showToc={showToc}
        ready={ready}
        isBookmarked={pageMarks.length > 0}
        quickAddBadge={quickAddBadge}
        withKey={withKey}
        onStep={step}
        onJumpTo={jumpTo}
        onToggleToc={() => toggleReaderPanel('toc')}
        onToggleBookmark={() => toggleBookmark(false)}
      />
    </div>
  )
}
