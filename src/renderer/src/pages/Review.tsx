import { useCallback, useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import type {
  CardCatalogCard,
  CardKind,
  CompanionBookPreviewPayload,
  ReviewAutoPlayMode,
  ReviewOrder,
  ReviewQueueItem,
  ReviewQueueSnapshot,
  ReviewStats
} from '@core/types'
import { formatDurationChinese } from '@core/reading-time'
import { DEFAULT_BUDGET_MINUTES, DEFAULT_REVIEW_ORDER } from '@core/srs/queue'
import { formatBinding } from '@core/shortcuts'
import type { ReviewJumpTarget } from '../lib/review-jump'
import BookPreviewPane from '../components/BookPreviewPane'
import Toast from '../components/Toast'
import type { ToastKind, ToastState } from '../components/Toast'
import ReviewCard from '../components/review/Card'
import type { ReviewGradePayload } from '../components/review/Card'
import ReviewCatalog from '../components/review/Catalog'
import GroupPractice from '../components/review/GroupPractice'
import type { GroupPracticeLaunch } from '../components/review/GroupStudyModal'
import ReviewGuideModal from '../components/review/ReviewGuideModal'
import CardEditModal from '../components/review/CardEditModal'
import { Icon } from '../components/Icon'
import type { IconName } from '../components/Icon'
import { SlidingThumb } from '../components/SlidingThumb'
import { setAppearanceReviewAutoPlay, useAppearance } from '../lib/appearance'
import { useShortcuts } from '../lib/shortcuts-store'
import { useSlidingThumb } from '../lib/use-sliding-thumb'
import '../styles/review.css'

type QueueTab = 'main' | 'sentence'

interface UndoEntry {
  item: ReviewQueueItem
  passedToday: boolean
}

interface ReviewProps {
  onBack: () => void
  /** 可优化项 #9：从复习卡 / 全部卡片点「回书中原位」跳进阅读器并定位高亮 */
  onJumpToBook?: (target: ReviewJumpTarget) => Promise<boolean>
  /** 与 Reader 一致：preloading（过场纸幕下加载）/ active（正式交互）/ leaving（回书库退场） */
  mode?: 'preloading' | 'active' | 'leaving'
  /** 从书库经过场动画进入时，首屏元素做一次错峰落位 */
  enteredFromTransition?: boolean
  /** 退场时是否由过场层接管飞回卡片 */
  leavingWithCard?: boolean
  /** 首次队列加载完成后通知 App，可以揭开过场纸幕 */
  onReady?: () => void
}

const TAB_LABEL: Record<QueueTab, string> = {
  main: '单词/词组',
  sentence: '句子'
}

const TAB_ORDER: QueueTab[] = ['main', 'sentence']

const ORDER_OPTIONS: Array<{ value: ReviewOrder; label: string; desc: string }> = [
  { value: 'added-desc', label: '加入时间', desc: '最新加入的词优先出现（默认）' },
  { value: 'added-asc', label: '最早加入', desc: '按最早加入时间顺序出现' },
  { value: 'random', label: '随机顺序', desc: '打乱待复习卡片，每次重新洗牌' },
  { value: 'alpha', label: '字母表', desc: '按单词 A–Z 字母顺序出现' },
  { value: 'due', label: '记忆到期', desc: '按记忆稳定度与到期时间优先' }
]

const ORDER_LABEL: Record<ReviewOrder, string> = {
  'added-desc': '加入时间',
  'added-asc': '最早加入',
  random: '随机顺序',
  alpha: '字母表',
  due: '记忆到期'
}

const AUTO_PLAY_OPTIONS: Array<{
  value: ReviewAutoPlayMode
  label: string
  shortLabel: string
  desc: string
}> = [
  {
    value: 'sentence',
    label: '默认读原句',
    shortLabel: '读原句',
    desc: '进入新卡自动朗读原句（无原句的裸词卡读单词）'
  },
  {
    value: 'word',
    label: '默认读单词',
    shortLabel: '读单词',
    desc: '进入新卡自动朗读单词 / 词组'
  },
  {
    value: 'off',
    label: '关闭自动读',
    shortLabel: '关自动读',
    desc: '不自动朗读，仅按键或点击喇叭时播放'
  }
]

const AUTO_PLAY_SHORT_LABEL: Record<ReviewAutoPlayMode, string> = {
  sentence: '读原句',
  word: '读单词',
  off: '关自动读'
}

const PREVIEW_WIDTH_KEY = 'glide.review.preview-width'
const PREVIEW_MIN_WIDTH = 360
const PREVIEW_MAX_WIDTH = 700
const PREVIEW_DEFAULT_WIDTH = 480

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 复习页（docs/15 §5–§8；docs/18 §3.5）。
 *
 * 全屏路由页，不是弹窗：要沉浸 + 键盘。这页只做「取队列 / 评分 / 撤销 / 已掌握 / 切队列」，
 * 所有写库都走 window.api.review.*（契约见 SPEC §2.1）。
 *
 * 键盘约定（与阅读器完全解耦，不进 core/shortcuts）：
 *   空格 揭示 · 1/2/3 评分 · ← 撤销 · Esc 回书库
 * 卡片自己的键盘监听在 Card.tsx，本页只留 Esc；两者都在卸载/切 tab 时清理。
 */
export default function Review({
  onBack,
  onJumpToBook,
  mode = 'active',
  enteredFromTransition = false,
  leavingWithCard = false,
  onReady
}: ReviewProps): React.JSX.Element {
  const isActive = mode === 'active'
  const readyNotifiedRef = useRef(false)
  const onReadyRef = useRef(onReady)
  onReadyRef.current = onReady
  // null = 还在探测（桌面版才有复习）；false = 浏览器 降级
  const [available, setAvailable] = useState<boolean | null>(null)
  const [stats, setStats] = useState<ReviewStats | null>(null)
  const [snapshot, setSnapshot] = useState<ReviewQueueSnapshot | null>(null)
  const [lists, setLists] = useState<Record<QueueTab, ReviewQueueItem[]>>({ main: [], sentence: [] })
  /** 本次会话里每个队列初始有多少张（进度条分母） */
  const [totals, setTotals] = useState<Record<QueueTab, number>>({ main: 0, sentence: 0 })
  /** 本次会话里每个队列已处理多少张（含「已掌握」） */
  const [done, setDone] = useState<Record<QueueTab, number>>({ main: 0, sentence: 0 })
  /**
   * ← 撤销栈：只有主队列（FSRS 卡）会写 card_reviews 快照，才能撤销。
   * 句子队列走 D+1/D+7/D+30 阶梯、不写快照，后端 undo 对句子卡会返回失败，
   * 所以句子 tab 干脆不记撤销栈、UI 上也不出现「撤销上一张」。
   */
  const [undoStack, setUndoStack] = useState<UndoEntry[]>([])
  const [cardTurn, setCardTurn] = useState(0)
  const [tab, setTab] = useState<QueueTab>('main')
  /**
   * 复习页的第二个视图：「全部卡片」总览（只读）。
   * 不新增 App 路由——进来时这条队列、进度、撤销栈都还在，Esc 回去接着做。
   */
  const [view, setView] = useState<'session' | 'catalog' | 'practice'>('session')
  const [practiceLaunch, setPracticeLaunch] = useState<GroupPracticeLaunch | null>(null)
  const viewRef = useRef(view)
  viewRef.current = view
  const [showGuide, setShowGuide] = useState(false)
  const [editingItem, setEditingItem] = useState<ReviewQueueItem | null>(null)
  const catalogDirtyRef = useRef(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<ToastState | null>(null)
  const [order, setOrder] = useState<ReviewOrder>(DEFAULT_REVIEW_ORDER)
  const [orderOpen, setOrderOpen] = useState(false)
  const orderOpenRef = useRef(orderOpen)
  orderOpenRef.current = orderOpen
  const orderWrapRef = useRef<HTMLDivElement | null>(null)
  const [autoPlayOpen, setAutoPlayOpen] = useState(false)
  const autoPlayOpenRef = useRef(autoPlayOpen)
  autoPlayOpenRef.current = autoPlayOpen
  const autoPlayWrapRef = useRef<HTMLDivElement | null>(null)
  const appearance = useAppearance()
  const appearanceThemeRef = useRef(appearance.theme)
  appearanceThemeRef.current = appearance.theme
  const companionSupported = Boolean(window.api.companion?.isSupported?.())
  /** 内嵌在复习页右侧的原书浏览磁贴（主窗口两侧无足够外展空间或浏览器预览时自动启用） */
  const [embeddedPreview, setEmbeddedPreview] = useState<ReviewJumpTarget | null>(null)
  const embeddedPreviewRef = useRef<ReviewJumpTarget | null>(null)
  embeddedPreviewRef.current = embeddedPreview
  /** 独立磁贴外窗当前展示的原书定位目标（贴合主窗口右/左外边缘或悬浮置顶） */
  const [externalPreview, setExternalPreview] = useState<ReviewJumpTarget | null>(null)
  const externalPreviewRef = useRef<ReviewJumpTarget | null>(null)
  externalPreviewRef.current = externalPreview
  const reattachingRef = useRef(false)
  const [previewWidth, setPreviewWidth] = useState<number>(() => {
    try {
      const raw = localStorage.getItem(PREVIEW_WIDTH_KEY)
      const n = raw ? Number(raw) : NaN
      return Number.isFinite(n) && n >= PREVIEW_MIN_WIDTH && n <= PREVIEW_MAX_WIDTH
        ? Math.round(n)
        : PREVIEW_DEFAULT_WIDTH
    } catch {
      return PREVIEW_DEFAULT_WIDTH
    }
  })
  const [previewResizing, setPreviewResizing] = useState(false)
  const previewResizeRef = useRef<{
    pointerId: number
    startX: number
    startWidth: number
    maxWidth: number
  } | null>(null)
  const queueSeqRef = useRef(0)
  /** 全局发音键位（与设置页 / 阅读器 / 全部卡片实时同步） */
  const shortcuts = useShortcuts()

  const busyRef = useRef(false)
  const listsRef = useRef(lists)
  listsRef.current = lists
  const tabRef = useRef(tab)
  tabRef.current = tab
  const undoStackRef = useRef(undoStack)
  undoStackRef.current = undoStack
  const toastIdRef = useRef(0)
  const onBackRef = useRef(onBack)
  onBackRef.current = onBack

  const showToast = useCallback((text: string, kind: ToastKind = 'ok') => {
    // 每次换 id：同一条提示连点两次也能重新计时
    toastIdRef.current += 1
    setToast({ id: toastIdRef.current, kind, text })
  }, [])
  const closeToast = useCallback(() => setToast(null), [])

  /** 拉今日队列：预算固定走 core/srs/queue 的 DEFAULT_BUDGET_MINUTES（15 分钟，永不加班） */
  const loadQueue = useCallback(async () => {
    const seq = (queueSeqRef.current += 1)
    setLoading(true)
    setError(null)
    try {
      const nextStats = await window.api.review.stats()
      if (seq !== queueSeqRef.current) return
      setStats(nextStats)
      if (!nextStats.available) {
        setAvailable(false)
        return
      }
      setAvailable(true)
      const next = await window.api.review.queue(DEFAULT_BUDGET_MINUTES)
      if (seq !== queueSeqRef.current) return
      setSnapshot(next)
      setOrder(next.order ?? DEFAULT_REVIEW_ORDER)
      setLists({ main: next.main, sentence: next.sentence })
      setTotals({ main: next.main.length, sentence: next.sentence.length })
      setDone({ main: 0, sentence: 0 })
      setUndoStack([])
      setCardTurn((t) => t + 1)
    } catch (loadError) {
      if (seq === queueSeqRef.current) {
        setError(`读取今日复习队列失败：${formatError(loadError)}`)
      }
    } finally {
      if (seq === queueSeqRef.current) setLoading(false)
    }
  }, [])

  const selectOrder = useCallback(
    async (nextOrder: ReviewOrder) => {
      setOrderOpen(false)
      if (nextOrder === order && nextOrder !== 'random') return
      setOrder(nextOrder)
      try {
        if (typeof window.api.review.setOrder === 'function') {
          await window.api.review.setOrder(nextOrder)
        }
        await loadQueue()
      } catch (orderError) {
        showToast(`切换排序失败：${formatError(orderError)}`, 'bad')
      }
    },
    [loadQueue, order, showToast]
  )

  useEffect(() => {
    if (!orderOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      if (orderWrapRef.current?.contains(event.target as Node)) return
      setOrderOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [orderOpen])

  useEffect(() => {
    if (!autoPlayOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      if (autoPlayWrapRef.current?.contains(event.target as Node)) return
      setAutoPlayOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [autoPlayOpen])

  const selectAutoPlayMode = useCallback(
    async (nextMode: ReviewAutoPlayMode) => {
      setAutoPlayOpen(false)
      if (nextMode === appearance.reviewAutoPlay) return
      try {
        await setAppearanceReviewAutoPlay(nextMode)
      } catch (err) {
        showToast(`切换默认读音失败：${formatError(err)}`, 'bad')
      }
    },
    [appearance.reviewAutoPlay, showToast]
  )

  const buildBookPreviewPayload = useCallback(
    (target: ReviewJumpTarget): CompanionBookPreviewPayload => ({
      kind: 'book-preview',
      theme: appearanceThemeRef.current,
      target
    }),
    []
  )

  // 监听独立磁贴外窗的收回/关闭动作与状态变化
  useEffect(() => {
    if (!companionSupported) return
    const offAction = window.api.companion.onAction((action) => {
      if (action.type === 'reattach') {
        const currentTarget = externalPreviewRef.current
        if (!currentTarget) return
        reattachingRef.current = true
        setExternalPreview(null)
        setEmbeddedPreview(currentTarget)
        window.setTimeout(() => {
          reattachingRef.current = false
        }, 120)
      } else if (action.type === 'close') {
        setExternalPreview(null)
      }
    })
    const offState = window.api.companion.onStateChange((next) => {
      if (!next.open && externalPreviewRef.current && !reattachingRef.current) {
        setExternalPreview(null)
      }
    })
    return () => {
      offAction()
      offState()
    }
  }, [companionSupported])

  // 主题变化时实时同步到独立原书浏览磁贴窗
  useEffect(() => {
    if (!companionSupported || !externalPreview) return
    void window.api.companion.sync({
      kind: 'book-preview',
      theme: appearance.theme,
      target: externalPreview
    })
  }, [appearance.theme, companionSupported, externalPreview])

  // 离开复习页时自动收起原书浏览磁贴外窗
  useEffect(() => {
    return () => {
      if (companionSupported && externalPreviewRef.current) {
        void window.api.companion.close()
      }
    }
  }, [companionSupported])

  const detachEmbeddedPreview = useCallback(async () => {
    const target = embeddedPreviewRef.current
    if (!target || !companionSupported) return
    const payload = buildBookPreviewPayload(target)
    setEmbeddedPreview(null)
    setExternalPreview(target)
    try {
      const res = await window.api.companion.open(payload, {
        preferEmbeddedWhenTight: false,
        width: previewWidth
      })
      if (!res.open) {
        setExternalPreview(null)
        setEmbeddedPreview(target)
      }
    } catch {
      setExternalPreview(null)
      setEmbeddedPreview(target)
    }
  }, [buildBookPreviewPayload, companionSupported, previewWidth])

  const onSplitterPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // ignore
      }
      const maxW = Math.min(PREVIEW_MAX_WIDTH, Math.max(PREVIEW_MIN_WIDTH, Math.floor(window.innerWidth * 0.6)))
      previewResizeRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startWidth: previewWidth,
        maxWidth: maxW
      }
      setPreviewResizing(true)
    },
    [previewWidth]
  )

  const onSplitterPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = previewResizeRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const nextWidth = Math.round(
      Math.min(drag.maxWidth, Math.max(PREVIEW_MIN_WIDTH, drag.startWidth + (drag.startX - event.clientX)))
    )
    setPreviewWidth(nextWidth)
  }, [])

  const onSplitterPointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = previewResizeRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    previewResizeRef.current = null
    setPreviewResizing(false)
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId)
      }
    } catch {
      // ignore
    }
    const finalWidth = Math.round(
      Math.min(drag.maxWidth, Math.max(PREVIEW_MIN_WIDTH, drag.startWidth + (drag.startX - event.clientX)))
    )
    try {
      localStorage.setItem(PREVIEW_WIDTH_KEY, String(finalWidth))
    } catch {
      // ignore
    }
  }, [])

  useEffect(() => {
    void loadQueue()
  }, [loadQueue])

  useEffect(() => {
    if (!loading && !readyNotifiedRef.current) {
      readyNotifiedRef.current = true
      onReadyRef.current?.()
    }
  }, [loading])

  /** Esc 回书库：全屏页保留一条退出路径，监听在卸载时清掉 */
  useEffect(() => {
    if (!isActive) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return
      if (event.key !== 'Escape') return
      if (orderOpenRef.current) {
        event.preventDefault()
        setOrderOpen(false)
        return
      }
      if (autoPlayOpenRef.current) {
        event.preventDefault()
        setAutoPlayOpen(false)
        return
      }
      if (embeddedPreviewRef.current) {
        event.preventDefault()
        setEmbeddedPreview(null)
        return
      }
      // 「全部卡片」视图自己处理 Esc（先清搜索、再收展开行、最后回来）
      if (viewRef.current !== 'session') return
      // 页面里没有弹窗；万一以后加了，Esc 先归弹窗
      if (document.querySelector('.modal-backdrop')) return
      event.preventDefault()
      onBackRef.current()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isActive])

  /** 评分：先落库再动内存队列；失败保留当前卡，不让用户以为已经评过 */
  const submitGrade = useCallback(
    async (payload: ReviewGradePayload): Promise<boolean> => {
      const active = tabRef.current
      const item = listsRef.current[active][0]
      if (!item || busyRef.current) return false
      busyRef.current = true
      setBusy(true)
      try {
        const result = await window.api.review.grade({
          cardId: item.card.id,
          rawGrade: payload.raw,
          revealStage: payload.revealStage,
          elapsedMs: payload.elapsedMs
        })
        if (!result.ok) {
          showToast(result.message ?? '评分没有写入，请再试一次', 'bad')
          return false
        }
        const passedToday = active === 'sentence' ? true : result.passedToday !== false
        if (passedToday) {
          setLists((previous) => ({ ...previous, [active]: previous[active].slice(1) }))
          setDone((previous) => ({ ...previous, [active]: previous[active] + 1 }))
          if (active === 'main') {
            setUndoStack((previous) => [...previous, { item, passedToday: true }])
          }
          if (result.mastered) showToast('这张已毕业，退出每日队列', 'ok')
        } else {
          // 未过今日分数线（Again / Hard / Good / 首轮 Easy）：更新今日分并重插到队列后续继续复习
          const updatedItem: ReviewQueueItem = {
            ...item,
            srs: result.srs ?? item.srs,
            preview: result.preview ?? item.preview
          }
          const score = updatedItem.srs.dailyScore ?? 0
          const targetGap = score === 0 ? 2 : payload.raw === 2 || score <= 2 ? 4 : 6
          setLists((previous) => {
            const rest = previous.main.slice(1)
            const insertAt = Math.min(targetGap, rest.length)
            const nextMain = [...rest.slice(0, insertAt), updatedItem, ...rest.slice(insertAt)]
            return { ...previous, main: nextMain }
          })
          setUndoStack((previous) => [...previous, { item, passedToday: false }])
        }
        setCardTurn((t) => t + 1)
        return true
      } catch (gradeError) {
        showToast(`评分失败：${formatError(gradeError)}`, 'bad')
        return false
      } finally {
        busyRef.current = false
        setBusy(false)
      }
    },
    [showToast]
  )

  /**
   * ← 撤销上一张：window.api.review.undo(上一张 id) + 内存队列回退到这一张。
   * 句子队列不写 card_reviews 快照、后端没有可回滚的记录，所以只给轻提示，
   * 不调 API，也不在句子 tab 上显示可用的撤销按钮（后端约束见 lead 同步）。
   */
  const undoLast = useCallback(async () => {
    if (busyRef.current) return
    if (tabRef.current !== 'main') {
      showToast('句子按天推进，没有可撤销的评分', 'info')
      return
    }
    const stack = undoStackRef.current
    const entry = stack[stack.length - 1]
    if (!entry) {
      showToast('没有可撤销的评分', 'info')
      return
    }
    busyRef.current = true
    setBusy(true)
    try {
      const result = await window.api.review.undo(entry.item.card.id)
      if (!result.ok) {
        showToast(result.message ?? '撤销失败', 'bad')
        return
      }
      setUndoStack((previous) => previous.slice(0, -1))
      setLists((previous) => {
        const rest = entry.passedToday
          ? previous.main
          : previous.main.filter((x) => x.card.id !== entry.item.card.id)
        return { ...previous, main: [entry.item, ...rest] }
      })
      if (entry.passedToday) {
        setDone((previous) => ({ ...previous, main: Math.max(0, previous.main - 1) }))
      }
      setCardTurn((t) => t + 1)
      showToast('已撤销，回到这一张', 'ok')
    } catch (undoError) {
      showToast(`撤销失败：${formatError(undoError)}`, 'bad')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }, [showToast])

  /** 「已掌握」：手动毕业（§8.3），否则队列永远脏 */
  const masterCurrent = useCallback(async () => {
    const active = tabRef.current
    const item = listsRef.current[active][0]
    if (!item || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      await window.api.review.master(item.card.id, true)
      setLists((previous) => ({ ...previous, [active]: previous[active].slice(1) }))
      setDone((previous) => ({ ...previous, [active]: previous[active] + 1 }))
      showToast('已标记为已掌握，不再进入每日队列', 'ok')
    } catch (masterError) {
      showToast(`标记失败：${formatError(masterError)}`, 'bad')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }, [showToast])

  const switchTab = useCallback((next: QueueTab) => {
    // 点完把焦点还给页面：否则焦点停在 tab 按钮上，空格会被原生按钮吃掉
    setTab(next)
  }, [])

  const tabThumb = useSlidingThumb({
    value: tab,
    order: TAB_ORDER,
    onChange: switchTab,
    layoutKey: `${view}:${lists.main.length}:${lists.sentence.length}`
  })

  const current = lists[tab][0] ?? null
  /**
   * 换卡时把舞台滚回顶部：上一张如果长到需要滚动，新卡会从中间开始，
   * 用户一上来看到的是半截句子。按 card.id 触发，撤销回同一张时也会归位。
   */
  const stageRef = useRef<HTMLDivElement | null>(null)
  const currentCardId = current?.card.id ?? null
  useEffect(() => {
    stageRef.current?.scrollTo({ top: 0 })
  }, [currentCardId, tab])
  const otherTab: QueueTab = tab === 'main' ? 'sentence' : 'main'
  const otherCount = lists[otherTab].length
  const activeTotal = totals[tab]
  const activeDone = Math.min(done[tab], activeTotal)
  const progressPercent = activeTotal > 0 ? (activeDone / activeTotal) * 100 : 0
  const position = current ? Math.min(activeDone + 1, activeTotal) : activeDone
  const countText = `${position} / ${activeTotal}`
  const sessionDone = done.main + done.sentence
  const spilled = tab === 'main' ? (snapshot?.spilledMain ?? 0) : (snapshot?.spilledSentence ?? 0)
  const canUndo = tab === 'main' && undoStack.length > 0
  const bothEmpty = !loading && !error && !current && otherCount === 0
  const nothingStarted = bothEmpty && stats !== null && stats.total === 0
  const justFinished = bothEmpty && !nothingStarted && (sessionDone > 0 || (snapshot !== null && totals.main + totals.sentence > 0))

  // 队列清空后再取一次统计：完成态里的「已掌握 / 漏卡」数要跟着今天的评分更新
  const exhausted = !loading && snapshot !== null && lists.main.length === 0 && lists.sentence.length === 0
  useEffect(() => {
    if (!exhausted) return
    let cancelled = false
    window.api.review
      .stats()
      .then((next) => {
        if (!cancelled) setStats(next)
      })
      .catch(() => {
        // 完成态里的统计只是锦上添花，取不到就沿用旧值
      })
    return () => {
      cancelled = true
    }
  }, [exhausted])

  const handleCatalogBack = useCallback(() => {
    setPracticeLaunch(null)
    setView('session')
    if (catalogDirtyRef.current) {
      catalogDirtyRef.current = false
      void loadQueue()
    }
  }, [loadQueue])

  const handleStartPractice = useCallback((launch: GroupPracticeLaunch) => {
    setPracticeLaunch(launch)
    setView('practice')
  }, [])

  const handleJumpFromCard = useCallback(
    (card: {
      bookId: string | null
      bookTitle?: string | null
      cfi: string | null
      surface: string
      kind: CardKind
      context: string
      hitStart?: number
      hitEnd?: number
      chapterLabel?: string
    }) => {
      if (!card.bookId || !card.cfi) {
        showToast('这张卡片没有记录原书位置，暂无法跳转', 'info')
        return
      }
      const bookId = card.bookId
      const cfi = card.cfi
      void (async () => {
        try {
          const detail = await window.api.books.detail(bookId)
          const book =
            detail?.book ?? (await window.api.books.list()).find((b) => b.id === bookId) ?? null
          if (!book) {
            showToast('原书已不在书库里，无法定位原位', 'bad')
            return
          }
          const target: ReviewJumpTarget = {
            bookId: book.id,
            bookTitle: book.title || card.bookTitle || null,
            cfi,
            surface: card.surface,
            kind: card.kind,
            context: card.context,
            hitStart: card.hitStart,
            hitEnd: card.hitEnd,
            chapterLabel: card.chapterLabel,
            returnToReview: true
          }

          // 若内嵌预览已展开：直接原地刷新到新位置
          if (embeddedPreviewRef.current) {
            setEmbeddedPreview(target)
            return
          }
          // 若独立磁贴外窗已打开：保持外窗并即时切换到新位置
          if (externalPreviewRef.current && companionSupported) {
            setExternalPreview(target)
            const res = await window.api.companion.open(buildBookPreviewPayload(target))
            if (!res.open) {
              setExternalPreview(null)
              setEmbeddedPreview(target)
            }
            return
          }
          // 首次打开：桌面版优先贴主窗右侧外缘，右侧无空间则贴左侧，两侧皆无空间则回退为内嵌右侧磁贴栏
          if (companionSupported) {
            const res = await window.api.companion.open(buildBookPreviewPayload(target), {
              preferEmbeddedWhenTight: true
            })
            if (res.open) {
              setExternalPreview(target)
              return
            }
          }
          setEmbeddedPreview(target)
        } catch {
          if (onJumpToBook) {
            const ok = await onJumpToBook({
              bookId,
              bookTitle: card.bookTitle ?? null,
              cfi,
              surface: card.surface,
              kind: card.kind,
              context: card.context,
              hitStart: card.hitStart,
              hitEnd: card.hitEnd,
              chapterLabel: card.chapterLabel,
              returnToReview: true
            })
            if (!ok) showToast('原书已不在书库里，无法定位原位', 'bad')
          } else {
            showToast('无法打开原书浏览窗口', 'bad')
          }
        }
      })()
    },
    [buildBookPreviewPayload, companionSupported, onJumpToBook, showToast]
  )

  const handlePracticeExit = useCallback(() => {
    setPracticeLaunch(null)
    setView('catalog')
  }, [])

  const handleSessionCardEdited = useCallback(
    (updated: CardCatalogCard) => {
      setEditingItem(null)
      setLists((prev) => {
        const patchList = (arr: ReviewQueueItem[]): ReviewQueueItem[] =>
          arr.map((entry) =>
            entry.card.id === updated.id
              ? {
                  ...entry,
                  card: {
                    ...entry.card,
                    surface: updated.surface,
                    gloss: updated.gloss,
                    context: updated.context,
                    contextTranslation: updated.contextTranslation,
                    chapterLabel: updated.chapterLabel,
                    hitStart: updated.hitStart,
                    hitEnd: updated.hitEnd
                  }
                }
              : entry
          )
        return { main: patchList(prev.main), sentence: patchList(prev.sentence) }
      })
      showToast('卡片修改已保存', 'ok')
    },
    [showToast]
  )

  const handleCardContentFilled = useCallback(
    (cardId: string, context: string, patch: { contextTranslation?: string; gloss?: string }) => {
      const applyEntry = (entry: ReviewQueueItem): ReviewQueueItem => {
        if (entry.card.id !== cardId) return entry
        const nextContexts = entry.contexts.map((ctx) =>
          ctx.context === context && !ctx.contextTranslation.trim() && patch.contextTranslation
            ? { ...ctx, contextTranslation: patch.contextTranslation }
            : ctx
        )
        const matchesDisplayed = entry.card.context === context
        return {
          ...entry,
          contexts: nextContexts,
          card: matchesDisplayed
            ? {
                ...entry.card,
                contextTranslation:
                  !entry.card.contextTranslation.trim() && patch.contextTranslation
                    ? patch.contextTranslation
                    : entry.card.contextTranslation,
                gloss:
                  !entry.card.gloss.trim() && patch.gloss ? patch.gloss : entry.card.gloss
              }
            : entry.card
        }
      }
      setLists((prev) => ({
        main: prev.main.map(applyEntry),
        sentence: prev.sentence.map(applyEntry)
      }))
      setUndoStack((prev) =>
        prev.map((undo) => ({
          ...undo,
          item: applyEntry(undo.item)
        }))
      )
    },
    []
  )

  const rootClass = `review${
    mode === 'preloading'
      ? ' review--preloading'
      : mode === 'leaving'
        ? ` review--leaving${leavingWithCard ? ' review--leaving-card' : ''}`
        : enteredFromTransition
          ? ' review--entering'
          : ''
  }${embeddedPreview ? ' review--has-preview' : ''}${
    previewResizing ? ' review--preview-resizing' : ''
  }`

  return (
    <div
      className={rootClass}
      data-review-page={
        mode === 'preloading' ? 'preloading' : available === false ? 'unavailable' : 'active'
      }
    >
      <div className="review__main">
      <div className={`review__frame${view === 'catalog' ? ' review__frame--catalog' : ''}`}>
        {view === 'catalog' ? (
          <ReviewCatalog
            onBack={handleCatalogBack}
            onNotify={(text, kind = 'bad') => showToast(text, kind)}
            onMutate={() => {
              catalogDirtyRef.current = true
            }}
            onStartPractice={handleStartPractice}
            onJumpToBook={handleJumpFromCard}
          />
        ) : view === 'practice' && practiceLaunch ? (
          <GroupPractice
            launch={practiceLaunch}
            onExit={handlePracticeExit}
            onNotify={(text, kind = 'bad') => showToast(text, kind)}
            onMutate={() => {
              catalogDirtyRef.current = true
            }}
            onJumpToBook={handleJumpFromCard}
          />
        ) : (
          <>
          {available === false ? (
            <div className="review__topbar">
              <div className="review__bar">
                <button type="button" className="review__action" onClick={onBack}>
                  <Icon name="arrow-left" size={14} />
                  书库
                </button>
              </div>
            </div>
          ) : (
            <div className="review__topbar">
              <div
                className="review__progress"
                role="progressbar"
                aria-label="今日复习进度"
                aria-valuemin={0}
                aria-valuemax={Math.max(activeTotal, 1)}
                aria-valuenow={activeDone}
              >
                <span className="review__progress-fill" style={{ width: `${progressPercent}%` }} />
              </div>
              <div className="review__bar">
                <button
                  type="button"
                  className="review__action"
                  onClick={onBack}
                  title="返回书库（Esc）"
                >
                  <Icon name="arrow-left" size={14} />
                  书库
                </button>
                <span className="review__count" data-review-count>
                  {loading ? '— / —' : countText}
                </span>
                <div
                  ref={tabThumb.trackRef}
                  className={`review__tabs${tabThumb.scrubbing ? ' is-scrubbing' : ''}`}
                  role="tablist"
                  aria-label="复习队列"
                  {...tabThumb.trackProps}
                >
                  <SlidingThumb thumbProps={tabThumb.thumbProps} />
                  {TAB_ORDER.map((value) => (
                    <button
                      key={value}
                      ref={tabThumb.setItemRef(value)}
                      type="button"
                      role="tab"
                      aria-selected={tab === value}
                      className={`review__tab${tab === value ? ' is-on' : ''}`}
                      data-review-tab={value}
                      onClick={(event) => {
                        event.currentTarget.blur()
                        if (tabThumb.shouldSuppressClick()) return
                        switchTab(value)
                      }}
                    >
                      <span className="sliding-item__inner">
                        {TAB_LABEL[value]}
                        <span className="review__tab-count">{lists[value].length}</span>
                      </span>
                    </button>
                  ))}
                </div>
                <div className="review__order-wrap" ref={autoPlayWrapRef}>
                  <button
                    type="button"
                    className={`review__action review__order-btn${autoPlayOpen ? ' is-open' : ''}`}
                    data-review-autoplay
                    aria-haspopup="menu"
                    aria-expanded={autoPlayOpen}
                    disabled={loading}
                    onClick={(event) => {
                      event.currentTarget.blur()
                      setOrderOpen(false)
                      setAutoPlayOpen((prev) => !prev)
                    }}
                    title="切换进入新卡片时的默认读音（读原句 / 读单词 / 关闭）"
                  >
                    <Icon name="speaker" size={14} />
                    <span>{AUTO_PLAY_SHORT_LABEL[appearance.reviewAutoPlay]}</span>
                  </button>
                  {autoPlayOpen && (
                    <div
                      className="review__order-menu"
                      role="menu"
                      aria-label="新卡默认读音"
                      data-review-autoplay-menu
                    >
                      {AUTO_PLAY_OPTIONS.map((opt) => {
                        const active = appearance.reviewAutoPlay === opt.value
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            role="menuitemradio"
                            aria-checked={active}
                            className={`review__order-item${active ? ' is-on' : ''}`}
                            data-review-autoplay-option={opt.value}
                            onClick={() => void selectAutoPlayMode(opt.value)}
                          >
                            <span className="review__order-item-head">
                              <span className="review__order-item-label">{opt.label}</span>
                              {active && <Icon name="check" size={13} />}
                            </span>
                            <span className="review__order-item-desc">{opt.desc}</span>
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
                <div className="review__order-wrap" ref={orderWrapRef}>
                  <button
                    type="button"
                    className={`review__action review__order-btn${orderOpen ? ' is-open' : ''}`}
                    data-review-order
                    aria-haspopup="menu"
                    aria-expanded={orderOpen}
                    disabled={loading || busy}
                    onClick={(event) => {
                      event.currentTarget.blur()
                      setAutoPlayOpen(false)
                      setOrderOpen((prev) => !prev)
                    }}
                    title="切换复习出词顺序（加入时间 / 随机 / 字母表 / 记忆到期）"
                  >
                    <Icon name="sort" size={14} />
                    <span>{ORDER_LABEL[order]}</span>
                  </button>
                  {orderOpen && (
                    <div className="review__order-menu" role="menu" aria-label="复习出词顺序" data-review-order-menu>
                      {ORDER_OPTIONS.map((opt) => {
                        const active = order === opt.value
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            role="menuitemradio"
                            aria-checked={active}
                            className={`review__order-item${active ? ' is-on' : ''}`}
                            data-review-order-option={opt.value}
                            onClick={() => void selectOrder(opt.value)}
                          >
                            <span className="review__order-item-head">
                              <span className="review__order-item-label">{opt.label}</span>
                              {active && <Icon name="check" size={13} />}
                            </span>
                            <span className="review__order-item-desc">{opt.desc}</span>
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  className="review__action"
                  data-review-catalog-entry
                  onClick={(event) => {
                    event.currentTarget.blur()
                    setOrderOpen(false)
                    setView('catalog')
                  }}
                  title="查看、修改或清理全部卡片"
                >
                  <Icon name="layers" size={14} />
                  全部卡片
                </button>
                <button
                  type="button"
                  className="review__action"
                  data-review-guide-entry
                  onClick={(event) => {
                    event.currentTarget.blur()
                    setShowGuide(true)
                  }}
                  title="了解为什么有复习、复习算法与作用"
                >
                  <Icon name="info" size={14} />
                  说明
                </button>
                <button
                  type="button"
                  className="review__action review__action--accent"
                  onClick={(event) => {
                    event.currentTarget.blur()
                    void masterCurrent()
                  }}
                  disabled={!current || busy}
                  title="这一张已经掌握：立即毕业，不再进入每日队列"
                >
                  <Icon name="check" size={14} />
                  已掌握
                </button>
              </div>
            </div>
          )}

          {available !== false && (
            <div className="review__notices">
              {stats && stats.untouched > 0 && (
                <p className="notice notice--info review__notice">
                  <Icon name="info" size={13} />
                  <span>这 {stats.untouched} 个词还没开始：建卡超过 30 天、一次都没复习过。</span>
                </p>
              )}
              {spilled > 0 && lists[tab].length > 0 && (
                <div className="review__note-bar">
                  <span className="review__note">
                    {tab === 'main'
                      ? `今天预算 ${snapshot?.budgetMinutes ?? DEFAULT_BUDGET_MINUTES} 分钟的 ${activeTotal} 张之外，还有 ${spilled} 张顺延到明天（永不加班）。`
                      : `句子每天最多 3 句，还有 ${spilled} 句顺延到明天。`}
                  </span>
                  <button
                    type="button"
                    className="review__note-link"
                    onClick={(event) => {
                      event.currentTarget.blur()
                      setView('catalog')
                    }}
                  >
                    整理卡片
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="review__stage" ref={stageRef}>
            <div className="review__stage-body">
              {available === false ? (
                <ReviewEmpty
                  icon="info"
                  title="复习只在桌面版可用"
                  copy="浏览器与移动版没有本地复习库。桌面版里，阅读时划词选「加入复习」的词会在这里按天到期。"
                  actions={
                    <button type="button" className="review__cta" onClick={onBack}>
                      返回书库
                    </button>
                  }
                />
              ) : loading ? (
                <div className="review__loading">
                  <span className="spinner" />
                  <span>正在整理今天的卡片…</span>
                </div>
              ) : error ? (
                <ReviewEmpty
                  icon="alert"
                  title="今天的队列没取到"
                  copy={error}
                  actions={
                    <>
                      <button type="button" className="review__cta" onClick={() => void loadQueue()}>
                        重试
                      </button>
                      <button
                        type="button"
                        className="review__cta review__cta--quiet"
                        onClick={onBack}
                      >
                        返回书库
                      </button>
                    </>
                  }
                />
              ) : current ? (
                <ReviewCard
                  key={`${tab}:${current.card.id}:${cardTurn}`}
                  item={current}
                  active={
                    isActive &&
                    !showGuide &&
                    !editingItem &&
                    !orderOpen &&
                    !autoPlayOpen &&
                    view === 'session'
                  }
                  entranceMotion={
                    enteredFromTransition && cardTurn <= 1 && tab === 'main' ? 'transition' : 'default'
                  }
                  busy={busy}
                  shortcuts={shortcuts}
                  onGrade={submitGrade}
                  onUndo={() => void undoLast()}
                  onEdit={() => setEditingItem(current)}
                  onContentFilled={handleCardContentFilled}
                  onJumpToBook={handleJumpFromCard}
                  onNotify={(text) => showToast(text, 'bad')}
                />
              ) : otherCount > 0 ? (
                <ReviewEmpty
                  icon={activeTotal > 0 ? 'check' : 'book'}
                  title={
                    activeTotal > 0
                      ? `${TAB_LABEL[tab]}清空了`
                      : `今天没有${TAB_LABEL[tab]}卡片`
                  }
                  copy={
                    activeTotal > 0
                      ? `还有 ${otherCount} 张在${TAB_LABEL[otherTab]}里，接着过就不算加班。`
                      : `${TAB_LABEL[otherTab]}里还有 ${otherCount} 张。`
                  }
                  actions={
                    <>
                      <button
                        type="button"
                        className="review__cta"
                        onClick={(event) => {
                          event.currentTarget.blur()
                          switchTab(otherTab)
                        }}
                      >
                        去{TAB_LABEL[otherTab]}
                      </button>
                      {canUndo && (
                        <button
                          type="button"
                          className="review__cta review__cta--quiet"
                          onClick={() => void undoLast()}
                        >
                          撤销上一张
                        </button>
                      )}
                      <button
                        type="button"
                        className="review__cta review__cta--quiet"
                        onClick={onBack}
                      >
                        返回书库
                      </button>
                    </>
                  }
                />
              ) : nothingStarted ? (
                <ReviewEmpty
                  icon="sparkles"
                  title="还没有要复习的词"
                  copy="阅读时选中单词或句子，在划词菜单里点「加入复习」，这里就会按天提醒你。"
                  actions={
                    <>
                      <button type="button" className="review__cta" onClick={onBack}>
                        去读书
                      </button>
                      <button
                        type="button"
                        className="review__cta review__cta--quiet"
                        onClick={() => setShowGuide(true)}
                      >
                        了解复习原理
                      </button>
                    </>
                  }
                />
              ) : justFinished ? (
                <ReviewEmpty
                  icon="check"
                  title="今天的复习做完了"
                  copy="每天最多 15 分钟，超出的自动顺延到明天——复习不加班。"
                  extra={
                    <div className="review__recap" data-review-today-recap aria-label="今日学习小复盘">
                      <div className="review__recap-item">
                        <span className="review__recap-label">今日新收词</span>
                        <strong className="review__recap-value">{stats?.todayNew ?? 0} 张</strong>
                      </div>
                      <div className="review__recap-item">
                        <span className="review__recap-label">今日已复习</span>
                        <strong className="review__recap-value">
                          {Math.max(stats?.todayReviewed ?? 0, sessionDone)} 张
                        </strong>
                      </div>
                      <div className="review__recap-item">
                        <span className="review__recap-label">今日阅读时长</span>
                        <strong className="review__recap-value">
                          {formatDurationChinese(stats?.todayReadingSeconds ?? 0)}
                        </strong>
                      </div>
                    </div>
                  }
                  stats={
                    <>
                      <span>
                        本次完成 <b>{done.main}</b> 个单词/词组 · <b>{done.sentence}</b> 个句子
                      </span>
                      <span>
                        已掌握 <b>{stats?.mastered ?? 0}</b> 张
                      </span>
                    </>
                  }
                  actions={
                    <>
                      {canUndo && (
                        <button
                          type="button"
                          className="review__cta review__cta--quiet"
                          onClick={() => void undoLast()}
                        >
                          撤销上一张
                        </button>
                      )}
                      <button
                        type="button"
                        className="review__cta review__cta--quiet"
                        onClick={() => setShowGuide(true)}
                      >
                        复习说明
                      </button>
                      <button type="button" className="review__cta" onClick={onBack}>
                        返回书库
                      </button>
                    </>
                  }
                />
              ) : (
                <ReviewEmpty
                  icon="book"
                  title="今天没有到期的卡片"
                  copy="到期日还没到，明天再来；或者回书库接着读，读到熟悉的词会顺手加深记忆。"
                  extra={
                    stats &&
                    (stats.todayNew > 0 ||
                      stats.todayReviewed > 0 ||
                      stats.todayReadingSeconds > 0) ? (
                      <div className="review__recap" data-review-today-recap aria-label="今日学习小复盘">
                        <div className="review__recap-item">
                          <span className="review__recap-label">今日新收词</span>
                          <strong className="review__recap-value">{stats.todayNew} 张</strong>
                        </div>
                        <div className="review__recap-item">
                          <span className="review__recap-label">今日已复习</span>
                          <strong className="review__recap-value">{stats.todayReviewed} 张</strong>
                        </div>
                        <div className="review__recap-item">
                          <span className="review__recap-label">今日阅读时长</span>
                          <strong className="review__recap-value">
                            {formatDurationChinese(stats.todayReadingSeconds)}
                          </strong>
                        </div>
                      </div>
                    ) : undefined
                  }
                  stats={
                    <span>
                      词卡共 <b>{stats?.total ?? 0}</b> 张 · 已掌握 <b>{stats?.mastered ?? 0}</b> 张
                    </span>
                  }
                  actions={
                    <>
                      <button
                        type="button"
                        className="review__cta review__cta--quiet"
                        onClick={() => void loadQueue()}
                      >
                        刷新
                      </button>
                      <button
                        type="button"
                        className="review__cta review__cta--quiet"
                        onClick={() => setShowGuide(true)}
                      >
                        复习说明
                      </button>
                      <button type="button" className="review__cta" onClick={onBack}>
                        返回书库
                      </button>
                    </>
                  }
                />
              )}
            </div>
          </div>

          {available !== false && (
            <footer className="review__keys" aria-hidden="true">
              {tab === 'sentence' ? (
                <span>
                  <kbd>1</kbd>没懂 / 选错了 <kbd>2</kbd>懂了 <kbd>空格</kbd>懂了 / 下一句
                </span>
              ) : (
                <span>
                  <kbd>1</kbd>不认识 / 选错了 <kbd>2</kbd>认识 <kbd>空格</kbd>认识 / 下一个词
                </span>
              )}
              {/* 发音：单词键只在主队列有意义，整句键在带原句的卡上都有（句子卡 tab 只留整句键）；
                  键位来自设置，解绑后这一条提示不显示 */}
              {(() => {
                const word = shortcuts.reviewSpeakWord
                const sentence = shortcuts.reviewSpeakSentence
                return tab === 'main' && word ? (
                  <span>
                    <kbd>{formatBinding(word)}</kbd>单词发音
                    {sentence && (
                      <>
                        {' '}
                        <kbd>{formatBinding(sentence)}</kbd>整句发音
                      </>
                    )}
                  </span>
                ) : sentence ? (
                  <span>
                    <kbd>{formatBinding(sentence)}</kbd>整句发音
                  </span>
                ) : null
              })()}
              {/* 句子卡后端没有可回滚的评分记录，句子卡 tab 不展示撤销键（lead 同步的后端约束） */}
              {tab === 'main' && (
                <span>
                  <kbd>←</kbd>撤销
                </span>
              )}
              <span>
                <kbd>Esc</kbd>返回
              </span>
            </footer>
          )}
          </>
        )}
      </div>
      </div>

      {embeddedPreview && (
        <aside
          className="review__preview-dock"
          style={{ width: `${previewWidth}px` }}
          data-review-preview-dock
        >
          <div
            className="review__preview-splitter"
            role="separator"
            aria-orientation="vertical"
            aria-label="拖动调节原书浏览侧栏宽度"
            onPointerDown={onSplitterPointerDown}
            onPointerMove={onSplitterPointerMove}
            onPointerUp={onSplitterPointerUp}
            onPointerCancel={onSplitterPointerUp}
          />
          <BookPreviewPane
            target={embeddedPreview}
            theme={appearance.theme}
            detachable={companionSupported}
            onDetach={() => void detachEmbeddedPreview()}
            onClose={() => setEmbeddedPreview(null)}
          />
        </aside>
      )}

      {showGuide && <ReviewGuideModal onClose={() => setShowGuide(false)} />}
      {editingItem && (
        <CardEditModal
          card={editingItem.card}
          onClose={() => setEditingItem(null)}
          onSaved={handleSessionCardEdited}
        />
      )}
      {toast && <Toast toast={toast} onClose={closeToast} />}
    </div>
  )
}

/** 空队列 / 完成态 / 降级提示共用的一块居中版式 */
interface ReviewEmptyProps {
  icon: IconName
  title: string
  copy: string
  extra?: React.ReactNode
  stats?: React.ReactNode
  actions: React.ReactNode
}
function ReviewEmpty({ icon, title, copy, extra, stats, actions }: ReviewEmptyProps): React.JSX.Element {
  return (
    <div className="review__empty">
      <span className="review__empty-icon">
        <Icon name={icon} size={22} />
      </span>
      <h2 className="review__empty-title">{title}</h2>
      <p className="review__empty-copy">{copy}</p>
      {extra}
      {stats && <div className="review__empty-stats">{stats}</div>}
      <div className="review__empty-actions">{actions}</div>
    </div>
  )
}
