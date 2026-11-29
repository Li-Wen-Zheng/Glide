import { useCallback, useEffect, useRef, useState } from 'react'
import { DEFAULT_INTERACTION, DEFAULT_READER_STYLE } from '@core/types'
import type {
  InteractionSettings,
  PageTurnMode,
  ReaderFont,
  ReaderStyle,
  ReaderTheme,
  SelectionUnit
} from '@core/types'
import { buildReaderCss } from '@core/epub/style'
import { LATIN_FONT_OPTIONS, latinFontFaceCss } from '../lib/reader-fonts'
import { createFoliateView, guardRendererAgainstEarlyRender, textOf, toArrayBuffer, tocLabel } from '../lib/foliate'
import type { FoliateRenderer, FoliateViewElement, RelocateDetail, TocItem } from '../lib/foliate'
import {
  BLOCK_SELECTOR,
  clearAllHighlights,
  clearHoverInk,
  clearSelection,
  clearSelectionInk,
  fadeHoverInk,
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
import { PageTurnPlayer, captureStage, prefersReducedMotion } from '../lib/page-turn'
import type { TurnSnapshot } from '../lib/page-turn'
import AiPanel from '../components/AiPanel'
import SelectionMenu from '../components/SelectionMenu'
import SettingsDialog from '../components/SettingsDialog'
import Toast from '../components/Toast'
import type { ToastKind, ToastState } from '../components/Toast'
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
  onBack: (theme?: ReaderTheme) => void
  /** 第一页真正排好之后回调：开书过场靠它决定何时退场 */
  onReady?: () => void
  /** 样式读出或切换主题时通知外壳，让开书纸色无缝对齐 */
  onTheme?: (theme: ReaderTheme) => void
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
  /** 现在画的是词还是整句 */
  tone: 'word' | 'range'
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

/** 翻页动画：市面上常见的三种，默认"直接"（最省，什么都翻得动） */
const TURN_MODES: Array<{ key: PageTurnMode; label: string; hint: string }> = [
  { key: 'instant', label: '直接', hint: '不播动画，立刻换页（默认）' },
  { key: 'slide', label: '平滑', hint: '整屏纸页横向推走，新页在下面就位' },
  { key: 'curl', label: '仿真', hint: '只翻被翻走的那一页，绕书脊转走，带投影与纸背' }
]

/** 书页 CSS + Literata 的 @font-face；测量页数时必须用同一份，否则列数会对不上 */
function readerCssFor(style: ReaderStyle): string {
  return buildReaderCss(style, { fontFaceCss: latinFontFaceCss(style.latinFont) })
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

/** 触屏选区稳定多久之后才弹菜单：系统拖手柄时会连续触发 selectionchange */
const TOUCH_SELECT_DELAY = 260

function TocList({
  items,
  onJump,
  depth = 0,
  activeLabel
}: {
  items: TocItem[]
  onJump: (href: string) => void
  depth?: number
  activeLabel?: string
}): React.JSX.Element {
  return (
    <ul className="toc__list" style={{ paddingLeft: depth === 0 ? 0 : 14 }}>
      {items.map((item, index) => {
        const label = tocLabel(item.label)
        const current = Boolean(activeLabel) && label === activeLabel
        return (
          <li key={`${item.href}-${index}`}>
            {item.href ? (
              <button
                className={`toc__item${current ? ' is-current' : ''}`}
                onClick={() => onJump(item.href)}
                aria-current={current ? 'location' : undefined}
              >
                {label}
              </button>
            ) : (
              <span className={`toc__item toc__item--static${current ? ' is-current' : ''}`}>
                {label}
              </span>
            )}
            {item.subitems?.length ? (
              <TocList
                items={item.subitems}
                onJump={onJump}
                depth={depth + 1}
                activeLabel={activeLabel}
              />
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}

export default function Reader({
  bookId,
  deferOpenMs = 0,
  entering = false,
  leaving = false,
  fadeOnBack = true,
  onBack,
  onReady,
  onTheme
}: ReaderProps): React.JSX.Element {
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
  const [showSettings, setShowSettings] = useState(false)
  const [showAiSettings, setShowAiSettings] = useState(false)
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
  const onThemeRef = useRef(onTheme)
  onThemeRef.current = onTheme

  useEffect(() => {
    styleRef.current = style
    onThemeRef.current?.(style.theme)
  }, [style])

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

  // ---- 轻提示：复制 / 欧路词典失败 ----
  const [toast, setToast] = useState<ToastState | null>(null)
  const toastIdRef = useRef(0)
  const showToast = useCallback((text: string, kind: ToastKind = 'ok') => {
    // 每次换 id：同一条提示连点两次也能重新计时
    toastIdRef.current += 1
    setToast({ id: toastIdRef.current, kind, text })
  }, [])
  const closeToast = useCallback(() => setToast(null), [])

  /**
   * 返回书库：把主题交给 App 去开合书层。
   * 阅读页要不要淡出由 App 按当前合书样式的 fadeOnBack 决定（paper 淡、新样式保持
   * 可见到被盖住），所以这里不再自己 setState；leavingRef 只负责防重复点击。
   */
  const requestBack = useCallback(() => {
    if (leavingRef.current) return
    leavingRef.current = true
    onBack(styleRef.current.theme)
  }, [onBack])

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
    const key = (event as KeyboardEvent).key
    if (key === 'Escape') {
      closeOverlaysRef.current()
      return
    }
    if (key === 'ArrowLeft' || key === 'PageUp' || (key === ' ' && (event as KeyboardEvent).shiftKey)) {
      event.preventDefault()
      turnPageRef.current(-1)
    } else if (key === 'ArrowRight' || key === 'PageDown' || key === ' ') {
      event.preventDefault()
      turnPageRef.current(1)
    } else if (key === 'Home') {
      event.preventDefault()
      jumpToRef.current(0)
    } else if (key === 'End') {
      event.preventDefault()
      jumpToRef.current(1)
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
      showToc || showSettings || showAiSettings || Boolean(aiTarget) || Boolean(menu)
  }, [showToc, showSettings, showAiSettings, aiTarget, menu])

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

  /** 悬停层的淡出：换词、移出、按住修饰键切换单位都走这里 */
  const clearHover = useCallback(() => {
    const hover = hoverRef.current
    hoverRef.current = null
    if (hover) fadeHoverInk(hover.doc)
  }, [])

  /** 立刻清掉悬停层（换页、截屏、卸载时用，不留淡出尾巴） */
  const dropHover = useCallback(() => {
    const hover = hoverRef.current
    hoverRef.current = null
    if (hover) clearHoverInk(hover.doc)
  }, [])

  /**
   * 同一个词、同一种语气就不用重画：否则鼠标在词内移动会不停重新淡入。
   *
   * 但**词要比位置**：同一段里 the…the 这种重复词，只比文字会让高亮停在旧的那一处。
   * 整句不比词的位置——按住 Shift 在句子里换词时，整句底衬应当保持稳定，
   * 不能每换一个词就重新从词向两端长一次。
   */
  const sameHoverSpot = (a: HoverPoint | null, b: HoverPoint | null): boolean => {
    if (!a || !b) return false
    if (a.block !== b.block || a.tone !== b.tone) return false
    if (b.tone === 'word') return a.wordStart === b.wordStart && b.wordText.length > 0
    return a.sentenceStart === b.sentenceStart && b.sentenceText.length > 0
  }

  /**
   * 光标位置 → 高亮。按住修饰键时从"当前词"向整句扩开。
   *
   * `sentence` 由调用方给，而不是从事件里读：键盘按下/松开修饰键时也要重画；
   * 那种时刻没有鼠标事件。
   *
   * 命中判定交给 `wordAtPoint`：它用指针左右两个字格的矩形判断"到底点在哪个字上"，
   * 停在段右侧留白时返回 onText=false——这时候要清掉高亮，而不是选下一行的词。
   */
  const updateHover = useCallback(
    (doc: Document, target: EventTarget | null, x: number, y: number, sentence: boolean): void => {
      const block = (target as Element | null)?.closest(BLOCK_SELECTOR) as HTMLElement | null
      const raw = block?.textContent ?? ''
      if (!block || !raw.trim()) {
        clearHover()
        return
      }

      const point = wordAtPoint(doc, block, x, y)
      if (!point.onText) {
        clearHover()
        return
      }

      const word = point.word
      const wordRange = word ? rangeFromOffsets(doc, block, word.start, word.end) : null
      const span = findSentenceAt(raw, point.offset)
      const sentenceRange = rangeFromOffsets(doc, block, span.start, span.end)
      const sentenceText = normalizeWhitespace(raw.slice(span.start, span.end))

      const next: HoverPoint = {
        doc,
        block,
        x,
        y,
        wordRange,
        wordText: word?.text ?? '',
        wordStart: word?.start ?? -1,
        // 中文没有分词器：没有"词"的时候退化成整句
        sentenceRange,
        sentenceText,
        sentenceStart: span.start,
        tone: sentence && sentenceRange ? 'range' : 'word'
      }
      if (next.tone === 'word' && !wordRange) next.tone = 'range'

      if (sameHoverSpot(hoverRef.current, next)) {
        hoverRef.current = next
        return
      }
      hoverRef.current = next

      if (next.tone === 'range' && sentenceRange) {
        // 从当前词的位置向两端长出去（origin = 词的范围）
        paintHoverInk(doc, sentenceRange, { tone: 'range', origin: wordRange })
      } else if (wordRange) {
        paintHoverInk(doc, wordRange, { tone: 'word' })
      } else if (sentenceRange) {
        paintHoverInk(doc, sentenceRange, { tone: 'range' })
      } else {
        fadeHoverInk(doc)
      }
    },
    [clearHover]
  )

  /** 按住/松开修饰键：用最后一次的指针位置重画，不等鼠标动 */
  const refreshHoverTone = useCallback(() => {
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
    updateHover(hover.doc, hover.block, hover.x, hover.y, held)
  }, [updateHover])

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
        setStyle(savedStyle)
        onThemeRef.current?.(savedStyle.theme)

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

        view.renderer?.setStyles?.(readerCssFor(savedStyle))

        view.addEventListener('relocate', (event: Event) => {
          const detail = (event as CustomEvent<RelocateDetail>).detail ?? {}
          const frac = typeof detail.fraction === 'number' ? detail.fraction : 0
          setFraction(frac)
          // 重排/换主题时 foliate 不一定再给出 tocItem，不能把已有章节名清空
          const chapterLabel = detail.tocItem?.label ? tocLabel(detail.tocItem.label) : ''
          if (chapterLabel) setChapter(chapterLabel)
          scheduleSave(detail.cfi ?? null, frac)
          // 页码：本章序号 + 本章当前页；全书页数来自后台测量
          pageLocRef.current = {
            index: detail.section?.current ?? detail.index ?? 0,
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
        })

        // ---- 划词：解析 → 高亮 → 菜单 / 直接问 AI ----

        /** 修饰键是否按住：按住时选中的是"整句"（键可在设置里改，默认 Shift） */
        const isSentenceMode = (event: MouseEvent): boolean => {
          const modifier = interactionRef.current.sentenceModifier
          if (modifier === 'Shift') return event.shiftKey
          if (modifier === 'Alt') return event.altKey
          return event.ctrlKey
        }

        /** 光标位置 → 词或整句；菜单 / AI / 右键都从这一个入口取内容 */
        const resolveAt = (doc: Document, event: MouseEvent): ResolvedSelection | null => {
          const block = (event.target as Element | null)?.closest(BLOCK_SELECTOR) as HTMLElement | null
          if (!block) return null
          const raw = block.textContent ?? ''
          if (!raw.trim()) return null

          // 先做字格命中判定：点在段右侧留白/行间空隙时直接返回 null，不当成"选了下一句"
          const point = wordAtPoint(doc, block, event.clientX, event.clientY)
          if (!point.onText) return null
          const offset = point.offset

          if (!isSentenceMode(event)) {
            const word = point.word
            if (word) {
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
          setAiTarget({
            text: resolved.text.slice(0, 3000),
            word: resolved.unit === 'word' ? (resolved.word ?? undefined) : undefined,
            mode: resolved.unit === 'word' ? 'word' : 'passage',
            cfi: target.cfi,
            before: target.before,
            after: target.after
          })
          // 这里只清菜单状态，别换成 closeMenu()：它刚画好墨迹，closeMenu 会把墨迹一起清掉
          setMenu(null)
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
          menuDocRef.current = doc
          setMenu({
            x: point.x,
            y: point.y,
            unit: resolved.unit,
            text: resolved.text.slice(0, 3000),
            word: resolved.word,
            sentence: resolved.sentence.slice(0, 3000),
            cfi: target.cfi,
            before: target.before,
            after: target.after
          })
          setShowToc(false)
          setShowSettings(false)
        }

        view.addEventListener('load', (event: Event) => {
          const detail = (event as CustomEvent<{ doc?: Document; index?: number }>).detail
          const doc = detail?.doc
          if (!doc) return
          const index = detail?.index ?? 0
          doc.addEventListener('keydown', onKeydown)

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
              updateHover(doc, mouse.target, mouse.clientX, mouse.clientY, isSentenceMode(mouse))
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

          // 翻页模式下滚轮 = 上一页 / 下一页。
          // 触控板会连发很多小事件，累计到阈值再翻；翻完 480ms 内不再响应，避免一滑好几页。
          let wheelAcc = 0
          let wheelLockedUntil = 0
          doc.addEventListener(
            'wheel',
            (event) => {
              const wheel = event as WheelEvent
              if (wheel.ctrlKey || overlayRef.current) return
              if (styleRef.current.flow !== 'paginated') return
              if (Date.now() < wheelLockedUntil) {
                wheel.preventDefault()
                return
              }
              if (pointerDown || hasNativeSelection()) return
              wheelAcc += wheel.deltaY
              if (Math.abs(wheelAcc) < 36) return
              wheel.preventDefault()
              const dir = wheelAcc > 0 ? 1 : -1
              wheelAcc = 0
              wheelLockedUntil = Date.now() + 480
              turnPageRef.current(dir)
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

            if (!target?.closest(BLOCK_SELECTOR)) {
              // 点在块外（行间空隙/页边留白）：只收菜单。
              // 墨迹可能是 AI 面板的锚点（Shift+点击直发 AI），那层不归这里清。
              if (menuOpenRef.current) closeMenu()
              return
            }
            const resolved = resolveAt(doc, mouse)
            if (!resolved) {
              // 光标下没有字（段右侧留白）：按"点空白"处理，菜单收起
              if (menuOpenRef.current) closeMenu()
              return
            }
            mouse.preventDefault()
            mouse.stopPropagation()
            // 按住修饰键点左键 = 直接把这一句发给 AI（等价于旧版的 Ctrl+点击）
            if (isSentenceMode(mouse)) {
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
   * 窗口宽度跨过阈值、或者从分页切到滚动时，栏数会变——这时必须重新量，
   * 而且要在"全书页数"开始测量之前把配置定下来，否则页码会按旧栏数算。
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
      const columns: 1 | 2 =
        styleRef.current.flow === 'scrolled' ? 1 : spreadColumnsFor({ width: rect.width, height: rect.height })
      const config = spreadConfigFor(columns)
      spreadConfigRef.current = config
      const renderer = current.renderer as FoliateRenderer | undefined
      if (renderer && styleRef.current.flow !== 'scrolled') {
        try {
          applySpreadConfig(renderer, config)
        } catch (e) {
          console.warn('双页配置失败', e)
        }
      }
      const geometry = measureSpread(renderer)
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
  }, [ready, style.flow, recomputePage])

  // ---- 样式与排版方式热更新：改字号/行距/段距/字体/主题/翻页方式都不需要重开书 ----
  useEffect(() => {
    const view = viewRef.current
    if (!view || !ready) return
    // StrictMode 双挂载 / 换书过渡时 renderer 可能还没建好；不能在这里崩掉
    const renderer = view.renderer
    if (!renderer) return
    const previous = appliedStyleRef.current
    appliedStyleRef.current = style

    try {
      // flow 切换会让 paginator 自己重排，先设属性再注入样式
      renderer.setAttribute('flow', style.flow)
      renderer.setStyles?.(readerCssFor(style))
      // 首次挂载时不要额外重排：init() 已经排好版，此时再排会和书页加载抢时序
      // （foliate-js 在文档 body 还没解析完时被重排会抛 TypeError）
      if (previous) renderer.render?.()
    } catch (e) {
      console.warn('重新排版失败', e)
    }

    // Literata 是异步加载的：字体就绪后再排一次，否则第一次会按 Georgia 的宽度分页
    let cancelled = false
    const fontDoc = renderer.document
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

    /** 结束一次翻页：清计时器、解锁、撤掉覆盖层与临时合成层 */
  const releaseTurn = useCallback(() => {
    if (turnTimerRef.current) {
      window.clearTimeout(turnTimerRef.current)
      turnTimerRef.current = null
    }
    turningRef.current = false
    hostRef.current?.classList.remove('reader__host--turning')
  }, [])

  /** 当前页截图的 key：书 + 章节 + 页 + 排版 + 主题 + 视口，任何一项变了都不复用 */
  const pageTurnKey = useCallback((): string => {
    const view = viewRef.current
    const host = hostRef.current
    if (!view || !host) return ''
    const renderer = view.renderer
    if (!renderer) return ''
    const rect = host.getBoundingClientRect()
    const s = styleRef.current
    const page = Number(renderer.page) || 1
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
      Math.round(rect.width),
      Math.round(rect.height)
    ].join('|')
  }, [bookId])

  /** 这一页需不需要预取截图：只有「平滑 / 仿真」要用，直接翻页完全不截图 */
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
   *   仿真：只有被翻走的那一页绕书脊转走，带投影、折光和纸背
   *
   * 跨章时（本章到头）整屏都会变，单页纸页盖不住，改用"纸幕等新章节排好"的过渡。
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
      const geometry = spreadRef.current
      const width = host?.clientWidth ?? 0
      const height = host?.clientHeight ?? 0
      // 本章是否到头：到头就要换章，整屏都会变
      const crossSection = dir > 0 ? Boolean(renderer?.atEnd) : Boolean(renderer?.atStart)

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

        let kind: 'veil' | 'sheet' | 'slide' | 'curl'
        if (!bitmap) kind = 'veil'
        else if (crossSection) kind = 'sheet'
        else kind = mode === 'curl' ? 'curl' : 'slide'


        // 单页模式：整块舞台就是一页，翻页纸页就是整个宽度
        const columns = geometry?.columns ?? 2
        const leafWidth = columns === 2 ? Math.round(width / 2) : Math.round(width)
        const leafLeft = dir > 0 ? width - leafWidth : 0
        const leafSide: 'left' | 'right' = dir > 0 ? 'right' : 'left'

        if (kind === 'curl' || kind === 'slide' || kind === 'sheet') {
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
          leaf: { left: leafLeft, width: leafWidth, side: leafSide },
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
      void (async () => {
        const bitmap = await captureStage(stage)
        if (!turningRef.current || viewRef.current !== view) {
          bitmap?.close()
          return
        }
        play(bitmap)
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
      void (async () => {
        await viewRef.current?.goTo(href)
        setShowToc(false)
        playSettle()
      })()
    },
    [playSettle]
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

  const closeOverlays = useCallback(() => {
    setMenu(null)
    setShowToc(false)
    setShowSettings(false)
    setAiTarget(null)
    clearSelectionInk(inkDocRef.current)
    inkDocRef.current = null
    dropHover()
  }, [dropHover])

  useEffect(() => {
    closeOverlaysRef.current = closeOverlays
  }, [closeOverlays])

  // ---- 划词菜单的动作 ----

  const lookupInEudic = useCallback(async () => {
    if (!menu?.word) return
    const word = menu.word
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

  const speakFromMenu = useCallback(() => {
    if (!menu) return
    const text = menu.word ?? menu.text
    closeMenu()

    // 本地词典的真人发音随词典一起移除；这里用系统 TTS
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.lang = menu.word ? 'en-US' : /[\u4e00-\u9fa5]/.test(text) ? 'zh-CN' : 'en-US'
    utterance.rate = 0.92
    window.speechSynthesis.speak(utterance)
  }, [menu, closeMenu])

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
          title="返回书库"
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
          悬停选词 · <kbd>{modifierLabel}</kbd> 选整句 · 点击出菜单
        </span>
        <div className="reader__actions">
          <button
            className={`btn btn--ghost btn--small${showToc ? ' is-active' : ''}`}
            onClick={() => {
              setShowToc((v) => !v)
              setShowSettings(false)
            }}
            title="目录"
          >
            <Icon name="book" size={14} />
            目录
          </button>
          <button
            className={`btn btn--ghost btn--small${showSettings ? ' is-active' : ''}`}
            onClick={() => {
              setShowSettings((v) => !v)
              setShowToc(false)
            }}
            title="排版"
          >
            <Icon name="settings" size={14} />
            排版
          </button>
          <button className="btn btn--ghost btn--small" onClick={() => setShowAiSettings(true)}>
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
        </div>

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
              <button className="btn btn--ghost btn--small" onClick={() => setShowToc(false)}>
                关闭
              </button>
            </div>
            <div className="panel__body">
              {toc.length ? (
                <TocList items={toc} onJump={openTocEntry} activeLabel={chapter} />
              ) : (
                <p className="panel__empty">这本书没有目录信息</p>
              )}
            </div>
          </aside>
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
                      onClick={() => setStyle((s) => ({ ...s, theme: theme.key }))}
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
            onClose={closeAi}
            onOpenSettings={() => setShowAiSettings(true)}
          />
        )}

        {menu && (
          <SelectionMenu
            x={menu.x}
            y={menu.y}
            unit={menu.unit}
            text={menu.text}
            canLookup={Boolean(menu.word)}
            onClose={closeMenu}
            onLookup={() => void lookupInEudic()}
            onAskAi={sendToAi}
            onCopy={() => void copyFromMenu()}
            onSpeak={speakFromMenu}
          />
        )}
      </div>

      {showAiSettings && (
        <SettingsDialog
          initialTab="model"
          theme={style.theme}
          onClose={() => {
            setShowAiSettings(false)
            refreshInteraction()
          }}
        />
      )}

      {toast && <Toast toast={toast} onClose={closeToast} />}

      <footer className="reader__foot">
        <button
          className="btn btn--ghost btn--icon reader__nav"
          onClick={() => step(-1)}
          title="上一页（←）"
          aria-label="上一页（←）"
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
          title="下一页（→）"
          aria-label="下一页（→）"
        >
          <Icon name="arrow-right" size={16} />
        </button>
      </footer>
    </div>
  )
}
