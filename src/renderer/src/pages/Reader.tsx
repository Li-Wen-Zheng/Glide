import { useCallback, useEffect, useRef, useState } from 'react'
import { DEFAULT_INTERACTION, DEFAULT_READER_STYLE } from '@core/types'
import type {
  InteractionSettings,
  ReaderFont,
  ReaderStyle,
  ReaderTheme,
  SelectionUnit
} from '@core/types'
import { buildReaderCss } from '@core/epub/style'
import { createFoliateView, guardRendererAgainstEarlyRender, textOf, toArrayBuffer, tocLabel } from '../lib/foliate'
import type { FoliateRenderer, FoliateViewElement, RelocateDetail, TocItem } from '../lib/foliate'
import {
  BLOCK_SELECTOR,
  HOVER_RANGE_HIGHLIGHT,
  HOVER_WORD_HIGHLIGHT,
  clearAllHighlights,
  clearSelection,
  offsetAtPoint,
  rangeFromOffsets,
  setNamedHighlight,
  snapshotSelection,
  wordAtOffset
} from '../lib/selection'
import type { SelectionSnapshot } from '../lib/selection'
import {
  cachedPageMap,
  measureBookPages,
  pageCacheKey,
  rememberPageMap
} from '../lib/book-pages'
import type { PageMap } from '../lib/book-pages'
import { findSentenceAt, normalizeWhitespace } from '@core/text/sentence'
import AiPanel from '../components/AiPanel'
import DictPanel from '../components/DictPanel'
import SelectionMenu from '../components/SelectionMenu'
import SettingsDialog from '../components/SettingsDialog'
import Toast from '../components/Toast'
import type { ToastKind, ToastState } from '../components/Toast'
import { Icon } from '../components/Icon'
import { BrandMark } from '../components/Brand'
import '../styles/reader.css'
import '../styles/ai.css'
import '../styles/dict.css'
import '../styles/menu.css'
import '../styles/toast.css'

interface ReaderProps {
  bookId: string
  /** 从生词本"去原文"进来时指定位置，优先于保存的进度 */
  initialCfi?: string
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

/** 词典词条是 HTML，这里取纯文本用于生词本释义 */
function htmlToText(html: string): string {
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    return (doc.body.textContent ?? '').replace(/\s+/g, ' ').trim()
  } catch {
    return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  }
}

const THEMES: Array<{ key: ReaderTheme; label: string }> = [
  { key: 'light', label: '白纸' },
  { key: 'sepia', label: '米黄' },
  { key: 'dark', label: '夜间' }
]

/** 字体只用系统自带的，不打包字体文件（见 core/epub/style.ts 的说明） */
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
  initialCfi,
  onBack,
  onReady
}: ReaderProps): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null)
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
  /** 翻页时盖在书页上的一层纸；id 变化驱动重新挂载，同方向连翻也不会丢动画 */
  const [turn, setTurn] = useState<{ id: number; dir: 1 | -1 } | null>(null)
  /** 高亮所在的书页 window（每个章节是独立 document，换页就换了） */
  const highlightViewRef = useRef<Window | null>(null)
  /** 上一次已经应用到书页的样式，用来区分"首次挂载"和"用户真的改了设置" */
  const appliedStyleRef = useRef<ReaderStyle | null>(null)
  /** 排版写库的节流计时器，以及"还没写下去的那一份"（卸载时要补写） */
  const styleSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingStyleRef = useRef<{ style: ReaderStyle; bookId: string } | null>(null)

  /** 给稳定的键盘 / 滚轮监听读最新值，避免把它们重新挂一遍（重挂会重开书） */
  const styleRef = useRef(style)
  const overlayRef = useRef(false)
  const turnSeqRef = useRef(0)
  const turningRef = useRef(false)
  const turnTimerRef = useRef<number | null>(null)
  const turnTimersRef = useRef<number[]>([])
  const onReadyRef = useRef(onReady)
  onReadyRef.current = onReady

  useEffect(() => {
    styleRef.current = style
  }, [style])

  useEffect(() => {
    if (ready) onReadyRef.current?.()
  }, [ready])

  useEffect(
    () => () => {
      if (turnTimerRef.current) window.clearTimeout(turnTimerRef.current)
      for (const timer of turnTimersRef.current) window.clearTimeout(timer)
      turnTimersRef.current = []
    },
    []
  )

  // ---- 全书页码：foliate 只知道自己这一章有几页，全书要另外量（见 lib/book-pages.ts） ----
  const pageMapRef = useRef<PageMap | null>(null)
  const pageLocRef = useRef<{ index: number; page: number }>({ index: 0, page: 1 })
  const [pageState, setPageState] = useState<{
    current: number
    total: number | null
    measuring: boolean
  }>({ current: 0, total: null, measuring: false })

  // ---- 轻提示：加入生词本 / 复制 / 在线查词失败 ----
  const [toast, setToast] = useState<ToastState | null>(null)
  const toastIdRef = useRef(0)
  const showToast = useCallback((text: string, kind: ToastKind = 'ok') => {
    // 每次换 id：同一条提示连点两次也能重新计时
    toastIdRef.current += 1
    setToast({ id: toastIdRef.current, kind, text })
  }, [])
  const closeToast = useCallback(() => setToast(null), [])

  /** 本章起点之前的页数 + 本章当前页 = 全书第几页 */
  const recomputePage = useCallback(() => {
    const map = pageMapRef.current
    const { index, page } = pageLocRef.current
    const before = map ? map.perSection.slice(0, index).reduce((sum, value) => sum + value, 0) : 0
    const current = map ? Math.max(1, Math.min(map.total, before + page)) : page
    setPageState((prev) => ({
      current,
      total: map ? map.total : prev.total,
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
  const [dictTarget, setDictTarget] = useState<string | null>(null)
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
    overlayRef.current = showToc || showSettings || Boolean(aiTarget) || Boolean(dictTarget)
  }, [showToc, showSettings, aiTarget, dictTarget])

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

  const closeMenu = useCallback(() => {
    setMenu(null)
    const doc = menuDocRef.current
    menuDocRef.current = null
    if (!doc) return
    clearAllHighlights(doc.defaultView)
    clearSelection(doc)
  }, [])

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
        const [bytes, savedStyle, progress] = await Promise.all([
          window.api.books.read(bookId),
          // 每本书各自一套排版；这本书没有记录时回落到全局（最近一次使用）
          window.api.settings.getReaderStyle(bookId),
          window.api.progress.get(bookId)
        ])
        if (cancelled) return
        setStyle(savedStyle)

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
        guardRendererAgainstEarlyRender(view)

        view.renderer.setStyles?.(buildReaderCss(savedStyle))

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
          // 换页/换章后旧的文档已销毁，菜单与高亮都要清掉
          setMenu(null)
          if (highlightViewRef.current) clearAllHighlights(highlightViewRef.current)
          highlightViewRef.current = null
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

        /** 按住修饰键 → 整句；否则单词（中文没有分词器，退化成"光标所在的这一句"） */
        const resolveAt = (doc: Document, event: MouseEvent): ResolvedSelection | null => {
          const block = (event.target as Element | null)?.closest(BLOCK_SELECTOR) as HTMLElement | null
          if (!block) return null
          const raw = block.textContent ?? ''
          if (!raw.trim()) return null

          const offset = offsetAtPoint(doc, block, event.clientX, event.clientY)

          if (!isSentenceMode(event)) {
            const word = wordAtOffset(raw, offset)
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

        const clearHover = (): void => {
          if (!highlightViewRef.current) return
          setNamedHighlight(highlightViewRef.current, HOVER_WORD_HIGHLIGHT, null)
          setNamedHighlight(highlightViewRef.current, HOVER_RANGE_HIGHLIGHT, null)
          highlightViewRef.current = null
        }

        const showHover = (doc: Document, event: MouseEvent): void => {
          const win = doc.defaultView
          if (!win) return
          const resolved = resolveAt(doc, event)
          if (!resolved) {
            clearHover()
            return
          }
          // 整句用更淡的底色：提示范围，而不是抢视线
          const isRange = resolved.unit !== 'word'
          setNamedHighlight(win, isRange ? HOVER_RANGE_HIGHLIGHT : HOVER_WORD_HIGHLIGHT, resolved.range)
          setNamedHighlight(win, isRange ? HOVER_WORD_HIGHLIGHT : HOVER_RANGE_HIGHLIGHT, null)
          highlightViewRef.current = win
        }

        /**
         * 取 CFI 与上下文。
         * 单词/整句记整块的位置（生词本回跳落在段首，比句中间更好找），
         * 拖选取选区本身，跳回去能正正落在用户选过的地方。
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

        /** 修饰键 + 左键：直接把这一句发给 AI，不经过菜单 */
        const askAiDirect = (doc: Document, index: number, resolved: ResolvedSelection): void => {
          const target = buildTarget(doc, index, resolved)
          clearHover()
          clearSelection(doc)
          setAiTarget({
            text: resolved.text.slice(0, 3000),
            word: resolved.unit === 'word' ? (resolved.word ?? undefined) : undefined,
            mode: resolved.unit === 'word' ? 'word' : 'passage',
            cfi: target.cfi,
            before: target.before,
            after: target.after
          })
          setDictTarget(null)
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
                clearHover()
                return
              }
              showHover(doc, mouse)
            })
          })

          doc.addEventListener('mouseleave', () => {
            clearHover()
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
            pointerDown = true
            // 每次按下都重置：上一次拖选留下的标记不能吞掉这一次的点击
            suppressClick = false
            downAt = { x: mouse.clientX, y: mouse.clientY }
            // 一开始拖就撤掉"自动选词"的颜色，让原生选区看得清
            clearHover()
          })

          // 拖选松手 → 弹菜单（问 AI / 查词典 / 收藏 / 复制 / 朗读）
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
                setMenu(null)
                return
              }
              const width = doc.documentElement?.clientWidth || doc.body?.clientWidth || 1
              mouse.preventDefault()
              turnPageRef.current(mouse.clientX / width < TAP_PREV_ZONE ? -1 : 1)
              return
            }

            if (!target?.closest(BLOCK_SELECTOR)) return
            const resolved = resolveAt(doc, mouse)
            if (!resolved) {
              setMenu(null)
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
              setMenu(null)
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
        // 从生词本跳进来时用指定 CFI，覆盖上次阅读位置
        const lastLocation = initialCfi ?? progress?.cfi ?? undefined
        try {
          await view.init({ lastLocation, showTextStart: true })
        } catch {
          // CFI 失效（比如书被替换过）时退回从头读，不要让整页挂掉
          await view.init({ showTextStart: true })
        }
        if (cancelled) return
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
      viewRef.current?.close()
      viewRef.current?.remove()
      viewRef.current = null
    }
  }, [bookId, initialCfi, onKeydown, recomputePage])

  // ---- 样式与排版方式热更新：改字号/行距/段距/字体/主题/翻页方式都不需要重开书 ----
  useEffect(() => {
    const view = viewRef.current
    if (!view || !ready) return
    const previous = appliedStyleRef.current
    appliedStyleRef.current = style

    try {
      // flow 切换会让 paginator 自己重排，先设属性再注入样式
      view.renderer.setAttribute('flow', style.flow)
      view.renderer.setStyles?.(buildReaderCss(style))
      // 首次挂载时不要额外重排：init() 已经排好版，此时再排会和书页加载抢时序
      // （foliate-js 在文档 body 还没解析完时被重排会抛 TypeError）
      if (previous) view.renderer.render?.()
    } catch (e) {
      console.warn('重新排版失败', e)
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

    const signature = `${style.fontSize}|${style.lineHeight}|${style.paragraphSpacing}|${style.fontFamily}|${style.justify}`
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
            css: buildReaderCss(style),
            width: rect.width,
            height: rect.height,
            signal: controller.signal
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
    style.justify,
    recomputePage
  ])

  useEffect(() => {
    window.addEventListener('keydown', onKeydown)
    return () => window.removeEventListener('keydown', onKeydown)
  }, [onKeydown])

  /** 结束一次翻页动画：清计时器、解锁、撤掉纸页层 */
  const releaseTurn = useCallback(() => {
    if (turnTimerRef.current) {
      window.clearTimeout(turnTimerRef.current)
      turnTimerRef.current = null
    }
    turningRef.current = false
    setTurn(null)
  }, [])

  /**
   * 翻页动画。
   *
   * foliate 的书页在 iframe 里，拿不到“上一页的截图”，所以不做假 3D 卷曲，
   * 而是做“旧页被推走 → 新页落定”的纸页过场：页面轻微位移/旋转，
   * 再叠一张带折痕高光的纸。观感上像翻过去一页，而且不会挡阅读。
   */
  const turnPage = useCallback(
    (dir: 1 | -1) => {
      const view = viewRef.current
      if (!view) return
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
      if (styleRef.current.flow !== 'paginated' || reduced) {
        void (dir > 0 ? view.goRight() : view.goLeft())
        return
      }
      if (turningRef.current) return
      turningRef.current = true
      const id = ++turnSeqRef.current
      setTurn({ id, dir })

      const host = hostRef.current
      const out = host?.animate?.(
        [
          { transform: 'translateX(0) rotateY(0deg) scale(1)', filter: 'brightness(1)' },
          {
            transform: `translateX(${dir * -13}px) rotateY(${dir * -1.1}deg) scale(0.998)`,
            filter: 'brightness(0.965)'
          }
        ],
        { duration: 120, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' }
      )

      const started = performance.now()
      const nav = dir > 0 ? view.goRight() : view.goLeft()
      if (turnTimerRef.current) window.clearTimeout(turnTimerRef.current)
      // 兜底：排版异常时别让“正在翻页”的锁一直卡着
      turnTimerRef.current = window.setTimeout(releaseTurn, 900)

      Promise.resolve(nav)
        .catch(() => undefined)
        .then(() => {
          const wait = Math.max(0, 90 - (performance.now() - started))
          const timer = window.setTimeout(() => {
            out?.cancel()
            host?.animate?.(
              [
                {
                  transform: `translateX(${dir * 17}px) rotateY(${dir * 1.2}deg) scale(0.999)`,
                  filter: 'brightness(1.03)'
                },
                { transform: 'translateX(0) rotateY(0deg) scale(1)', filter: 'brightness(1)' }
              ],
              { duration: 260, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
            )
            if (turnTimerRef.current) window.clearTimeout(turnTimerRef.current)
            turnTimerRef.current = window.setTimeout(releaseTurn, 300)
          }, wait)
          turnTimersRef.current.push(timer)
        })
    },
    [releaseTurn]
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
    if (highlightViewRef.current) {
      clearAllHighlights(highlightViewRef.current)
      highlightViewRef.current = null
    }
  }

  const closeOverlays = useCallback(() => {
    setMenu(null)
    setShowToc(false)
    setShowSettings(false)
    setAiTarget(null)
    setDictTarget(null)
    if (highlightViewRef.current) {
      clearAllHighlights(highlightViewRef.current)
      highlightViewRef.current = null
    }
  }, [])

  useEffect(() => {
    closeOverlaysRef.current = closeOverlays
  }, [closeOverlays])

  // ---- 划词菜单的动作 ----

  const openDict = useCallback(
    (word: string) => {
      setDictTarget(word)
      setAiTarget(null)
      closeMenu()
    },
    [closeMenu]
  )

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
    setDictTarget(null)
    closeMenu()
  }, [menu, closeMenu])

  const collectFromMenu = useCallback(async () => {
    if (!menu) return
    let definition: string | null = null
    if (menu.word) {
      try {
        const result = await window.api.dict.lookup(menu.word)
        const html = result.entries[0]?.html
        if (html) definition = htmlToText(html).slice(0, 300)
      } catch {
        definition = null
      }
    }
    const term = menu.word ?? menu.text
    try {
      const added = await window.api.vocab.add({
        term,
        definition,
        sentence: menu.sentence,
        bookId,
        bookTitle: title,
        cfi: menu.cfi,
        source: 'manual'
      })
      showToast(
        added.duplicate ? `已在生词本里：${term.slice(0, 24)}` : `已加入生词本：${term.slice(0, 24)}`,
        added.duplicate ? 'info' : 'ok'
      )
    } catch (e) {
      showToast(`加入生词本失败：${e instanceof Error ? e.message : String(e)}`, 'bad')
    } finally {
      closeMenu()
    }
  }, [menu, bookId, title, showToast, closeMenu])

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

  const speakFromMenu = useCallback(async () => {
    if (!menu) return
    const text = menu.word ?? menu.text
    closeMenu()

    // 优先用词典自带的真人发音，取不到再退回系统 TTS
    if (menu.word) {
      try {
        const result = await window.api.dict.lookup(menu.word)
        const sound = result.entries[0]?.html.match(/data-sound="([^"]+)"/)?.[1]
        if (sound) {
          const dataUrl = await window.api.dict.audio(sound)
          if (dataUrl) {
            await new Audio(dataUrl).play()
            return
          }
        }
      } catch {
        // 落回系统 TTS
      }
    }

    const utterance = new SpeechSynthesisUtterance(text)
    utterance.lang = 'en-US'
    window.speechSynthesis.speak(utterance)
  }, [menu, closeMenu])

  const percent = Math.round(fraction * 100)
  const showPages = style.flow !== 'scrolled'
  const modifierLabel =
    interaction.sentenceModifier === 'Control' ? 'Ctrl' : interaction.sentenceModifier

  return (
    <div className="reader" data-theme={style.theme}>
      <header className="reader__bar">
        <button className="btn btn--ghost btn--small reader__back" onClick={onBack} title="返回书库">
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

        {turn && (
          <div
            key={turn.id}
            className={`reader__turn reader__turn--${turn.dir > 0 ? 'next' : 'prev'}`}
            aria-hidden="true"
          >
            <span className="reader__turn-sheet" />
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
            <button className="btn" onClick={onBack}>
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
                    −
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
                    −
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
                <span className="setting__label">字体</span>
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

        {dictTarget && (
          <DictPanel
            word={dictTarget}
            onClose={() => setDictTarget(null)}
            onOpenSettings={() => setShowAiSettings(true)}
            onPickWord={(next) => setDictTarget(next)}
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
            onLookup={() => {
              if (menu.word) openDict(menu.word)
            }}
            onAskAi={sendToAi}
            onCollect={() => void collectFromMenu()}
            onCopy={() => void copyFromMenu()}
            onSpeak={() => void speakFromMenu()}
          />
        )}
      </div>

      {showAiSettings && (
        <SettingsDialog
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
          aria-label="上一页"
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
            总页数要等后台逐章排完才准，没算完先只显示当前页，避免给出错的数字。 */}
        {showPages && (
          <span className="reader__pages" aria-label="页码">
            第{' '}
            <b key={pageState.current} className="reader__page-num">
              {pageState.current}
            </b>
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
          aria-label="下一页"
        >
          <Icon name="arrow-right" size={16} />
        </button>
      </footer>
    </div>
  )
}
