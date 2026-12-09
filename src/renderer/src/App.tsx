import { useCallback, useEffect, useRef, useState } from 'react'
import type { Book, BookMotion, LaunchIntent } from '@core/types'
import Library, { hasBooksCache, primeBooksCache, promoteOpenedBookCache } from './pages/Library'
import Reader, { primeReaderOpen } from './pages/Reader'
import Review from './pages/Review'
import Splash from './components/Splash'
import SettingsDialog from './components/SettingsDialog'
import BookOpening from './components/BookOpening'
import BookClosing from './components/BookClosing'
import type { BookOpenOrigin } from './components/BookOpening'
import ReviewTransition from './components/ReviewTransition'
import type { ReviewCardRect, ReviewEntryOrigin } from './components/ReviewTransition'
import { getAppearanceSnapshot, useAppearance } from './lib/appearance'
import { getBookMotionSpec } from './lib/book-motion'
import { prefersReducedMotion } from './lib/reduced-motion'
import { useModalFocusTrap } from './lib/use-focus-trap'
import type { ReviewJumpTarget } from './lib/review-jump'

type Route =
  | { name: 'library' }
  | { name: 'reader'; bookId: string; sessionKey: number; initialJump?: ReviewJumpTarget }
  /** 复习是全屏路由页，不是弹窗（docs/15 §5.4） */
  | { name: 'review'; sessionKey: number }

interface ReviewEnteringState {
  origin: ReviewEntryOrigin
  sessionKey: number
  aborting?: boolean
}

interface ReviewLeavingState {
  sessionKey: number
  origin?: ReviewEntryOrigin
  cardRect?: ReviewCardRect | null
}

interface OpeningState {
  book: Book
  origin: BookOpenOrigin
  motion: BookMotion
  sessionKey: number
  aborting?: boolean
}

interface ClosingState {
  bookId: string
  book?: Book
  coverSrc?: string | null
  motion: BookMotion
}

interface ClosingReaderState {
  bookId: string
  sessionKey: number
  /**
   * 合书期间阅读页要不要自己做 95ms 微缩淡出。
   * paper 需要（readerCoverMs 就是按这个淡出调的）；新样式要等舞台把阅读页
   * 一点点盖住后再隐藏，所以不淡出。由 closeReader 按当时的
   * 合书样式冻结，避免 Reader 自己在返回那一帧猜。
   */
  fadeReaderOnBack: boolean
  /** 舞台已盖住阅读页：先置 visibility:hidden，等合书动画落位后再真正卸载以避开动画期 GC 掉帧 */
  covered?: boolean
}

/** 开屏每个窗口只放一次；页面重载（开发时很常见）不再重复，免得调试被拖慢 */
const SPLASH_KEY = 'glide.booted'
/** 记住关闭前正在阅读的书，用于「启动时恢复上次阅读的书」 */
const LAST_OPEN_BOOK_KEY = 'glide.session.last-book-id'

function readLastOpenBookId(): string | null {
  try {
    const id = localStorage.getItem(LAST_OPEN_BOOK_KEY)
    return id && id.trim() ? id.trim() : null
  } catch {
    return null
  }
}

function writeLastOpenBookId(bookId: string | null): void {
  try {
    if (bookId) localStorage.setItem(LAST_OPEN_BOOK_KEY, bookId)
    else localStorage.removeItem(LAST_OPEN_BOOK_KEY)
  } catch {
    // 隐私模式忽略
  }
}

/** 清除当前焦点，避免开书/进复习过场中被 Esc 打断时在原触发按钮上亮起 :focus-visible 聚焦框 */
function blurActiveElement(): void {
  const active = document.activeElement
  if (active instanceof HTMLElement && active !== document.body) {
    active.blur()
  }
}

export default function App(): React.JSX.Element {
  useModalFocusTrap()
  const [route, setRoute] = useState<Route>({ name: 'library' })
  const [reviewSettingsOpen, setReviewSettingsOpen] = useState(false)
  const [showSplash, setShowSplash] = useState<boolean>(() => {
    try {
      return !sessionStorage.getItem(SPLASH_KEY)
    } catch {
      return true
    }
  })
  const [splashLeaving, setSplashLeaving] = useState(false)
  /**
   * 全局外观（主题 / 开合样式）的唯一真源。
   * 标题条符号色、开书目标纸色、合书起始纸色都读它，不再由 Reader 在底下上报。
   */
  const appearance = useAppearance()
  const [opening, setOpening] = useState<OpeningState | null>(null)
  const [closing, setClosing] = useState<ClosingState | null>(null)
  const [closingReader, setClosingReader] = useState<ClosingReaderState | null>(null)
  const [readerReady, setReaderReady] = useState(false)
  const [readerEntering, setReaderEntering] = useState(false)
  const [reviewEntering, setReviewEntering] = useState<ReviewEnteringState | null>(null)
  const [reviewReady, setReviewReady] = useState(false)
  const [reviewRevealing, setReviewRevealing] = useState(false)
  const [reviewLeaving, setReviewLeaving] = useState<ReviewLeavingState | null>(null)
  const bookCacheRef = useRef<Map<string, { book: Book; coverSrc: string | null }>>(new Map())
  const readerSessionRef = useRef(0)
  const reviewSessionRef = useRef(0)
  /** 从复习卡片「回书中原位」跳进阅读器时，按返回回到复习页而非书库 */
  const readerReturnRef = useRef<'library' | 'review'>('library')
  /**
   * 已经发起合书的阅读会话。
   * Reader 自己的 leavingRef 已经挡了重复点击，这里再按会话去重一层：closeReader 现在要先
   * await 一次查库再挂书库，连点/StrictMode 双跑如果进来两次，第二次会在第一个 await 期间
   * 通过 route 检查，导致合书层被重复挂载、动画重播。
   */
  const closingSessionRef = useRef<number | null>(null)
  const openingRef = useRef<OpeningState | null>(null)
  openingRef.current = opening
  const openingRevealingRef = useRef(false)
  const reviewEnteringRef = useRef<ReviewEnteringState | null>(null)
  reviewEnteringRef.current = reviewEntering
  const reviewRevealingRef = useRef(false)
  const lastReviewOriginRef = useRef<ReviewEntryOrigin | undefined>(undefined)
  const routeRef = useRef<Route>(route)
  routeRef.current = route
  /**
   * 这个书库实例是被合书过场"露"出来的：整段过场都别再播 route 的入场淡入。
   *
   * 只靠 `closing` 控制会晚一步——合书层卸下的那一刻 `closing` 变回 null，
   * `route--returning` 一起被摘掉，`.route` 上 `animation: route-in` 从头重播一次，
   * 于是整排书架先消失、再淡回来（实测 700ms 处 opacity 掉到 0，320ms 才回满）。
   * 这就是「关闭书籍最后会闪一下」最明显的一下。
   */
  const returnedLibraryRef = useRef(false)
  const returnedFromReviewRef = useRef(false)
  const enteringTimerRef = useRef<number | null>(null)
  const reviewLeavingTimerRef = useRef<number | null>(null)

  const clearTimers = useCallback(() => {
    if (enteringTimerRef.current) {
      window.clearTimeout(enteringTimerRef.current)
      enteringTimerRef.current = null
    }
    if (reviewLeavingTimerRef.current) {
      window.clearTimeout(reviewLeavingTimerRef.current)
      reviewLeavingTimerRef.current = null
    }
  }, [])

  useEffect(() => () => clearTimers(), [clearTimers])

  useEffect(() => {
    if (!showSplash) return
    // 立刻落标记：开屏还没播完就刷新时，也不需要重播
    try {
      sessionStorage.setItem(SPLASH_KEY, '1')
    } catch {
      // file:// 下极少数情况拿不到 sessionStorage，忽略即可
    }
  }, [showSplash])

  // 同步记录当前是否处于阅读会话：关书返回书库时清除，直接关闭窗口时保留供下次自动恢复
  useEffect(() => {
    if (route.name === 'reader') {
      writeLastOpenBookId(route.bookId)
    } else if (route.name === 'library') {
      writeLastOpenBookId(null)
    }
  }, [route])

  // 全局 Ctrl+, 打开 / 关闭设置弹窗（书库/阅读器通过事件切换自带弹窗，复习页由 App 挂载）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === ',') {
        event.preventDefault()
        if (routeRef.current.name === 'review') {
          setReviewSettingsOpen((open) => !open)
        } else {
          window.dispatchEvent(new CustomEvent('glide:toggle-settings'))
        }
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])

  // 非阅读页下处于全屏时，无弹窗/搜索阻挡按 Esc 可直接退出全屏
  useEffect(() => {
    let fullScreen = false
    void window.api.app
      ?.isFullScreen?.()
      .then((flag) => {
        fullScreen = Boolean(flag)
      })
      .catch(() => {})
    const offFs = window.api.app?.onFullScreenChange?.((flag) => {
      fullScreen = flag
    })
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.key !== 'Escape') return
      if (!fullScreen) return
      if (routeRef.current.name === 'reader') return
      if (document.querySelector('.modal-backdrop')) return
      event.preventDefault()
      void window.api.app?.setFullScreen?.(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      offFs?.()
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  const openBookDirectly = useCallback(
    async (bookId: string): Promise<boolean> => {
      try {
        const list = await window.api.books.list()
        primeBooksCache(list)
        const book = list.find((b) => b.id === bookId)
        if (!book) return false
        clearTimers()
        openingRevealingRef.current = false
        reviewRevealingRef.current = false
        returnedLibraryRef.current = false
        returnedFromReviewRef.current = false
        readerReturnRef.current = 'library'
        bookCacheRef.current.set(book.id, { book, coverSrc: null })
        readerSessionRef.current += 1
        primeReaderOpen(book.id)
        setShowSplash(false)
        setSplashLeaving(false)
        setOpening(null)
        setClosing(null)
        setClosingReader(null)
        setReviewEntering(null)
        setReviewReady(false)
        setReviewRevealing(false)
        setReviewLeaving(null)
        setReaderReady(false)
        setReaderEntering(false)
        setRoute({ name: 'reader', bookId: book.id, sessionKey: readerSessionRef.current })
        return true
      } catch {
        return false
      }
    },
    [clearTimers]
  )

  const handleLaunchIntent = useCallback(
    async (intent: LaunchIntent): Promise<boolean> => {
      if (intent.kind === 'open-book') {
        return openBookDirectly(intent.bookId)
      }
      if (intent.kind === 'open-files') {
        try {
          const list = await window.api.books.list()
          primeBooksCache(list)
        } catch {
          // 忽略刷新失败
        }
        if (intent.bookIds.length > 0) {
          return openBookDirectly(intent.bookIds[0])
        }
        return false
      }
      if (intent.kind === 'open-review') {
        clearTimers()
        setShowSplash(false)
        setSplashLeaving(false)
        reviewSessionRef.current += 1
        setRoute({ name: 'review', sessionKey: reviewSessionRef.current })
        return true
      }
      if (intent.kind === 'open-library') {
        clearTimers()
        setShowSplash(false)
        setSplashLeaving(false)
        setRoute({ name: 'library' })
        return true
      }
      return false
    },
    [clearTimers, openBookDirectly]
  )

  // 启动意图（外部双击/打开方式/Jump List）与「启动时恢复上次阅读的书」
  const bootIntentHandledRef = useRef(false)
  useEffect(() => {
    if (bootIntentHandledRef.current) return
    bootIntentHandledRef.current = true

    const offIntent = window.api.app?.onLaunchIntent?.((intent) => {
      void handleLaunchIntent(intent)
    })

    void (async () => {
      let handledByIntent = false
      try {
        const intents = (await window.api.app?.consumeLaunchIntents?.()) ?? []
        for (const intent of intents) {
          if (await handleLaunchIntent(intent)) handledByIntent = true
        }
      } catch {
        // 忽略
      }

      if (!handledByIntent && getAppearanceSnapshot().reopenLastBook) {
        const lastId = readLastOpenBookId()
        if (lastId) {
          const reopened = await openBookDirectly(lastId)
          if (!reopened) writeLastOpenBookId(null)
        }
      }
    })()

    return () => {
      offIntent?.()
    }
  }, [handleLaunchIntent, openBookDirectly])

  /**
   * 从阅读器退出：
   * - 先等一次最新的书库列表：打开这本书时 Reader 已经 markOpened，排序（最近读的在前）
   *   会把它挪到第 1 位；合书动画必须量"回来以后"的书卡位置，所以挂书库之前要把顺序
   *   同步给 Library 的缓存，不能让它在旧缓存上先量一帧再被 refresh 挪走。
   * - 然后书库立即挂载在底层（恢复滚动位置，合书动画当帧就能量到目标书卡坐标）
   * - Reader 在同一 React 槽位保留到纸幕盖住它为止；具体多久由当前开合样式
   *   的 readerCoverMs 决定，BookClosing 通过 onCovered 通知，不再写死 95ms
   */
  const closeReader = useCallback(
    (bookId: string) => {
      clearTimers()
      const currentRoute = routeRef.current
      const sessionKey =
        currentRoute.name === 'reader' ? currentRoute.sessionKey : readerSessionRef.current
      // 同一个阅读会话只合一次：第二个请求会在下面的 await 窗口里进来
      if (closingSessionRef.current === sessionKey) return
      closingSessionRef.current = sessionKey
      if (readerReturnRef.current === 'review') {
        readerReturnRef.current = 'library'
        reviewSessionRef.current += 1
        returnedLibraryRef.current = false
        returnedFromReviewRef.current = false
        openingRevealingRef.current = false
        reviewRevealingRef.current = false
        setOpening(null)
        setClosing(null)
        setClosingReader(null)
        setReaderReady(false)
        setReaderEntering(false)
        setReviewEntering(null)
        setReviewReady(false)
        setReviewRevealing(false)
        setReviewLeaving(null)
        setRoute({ name: 'review', sessionKey: reviewSessionRef.current })
        return
      }
      const cached = bookCacheRef.current.get(bookId)
      // 一套样式同时决定开与合：合书这一刻把样式冻结下来，Reader 自淡出与否、
      // 舞台时间线都按它走
      const motion = getAppearanceSnapshot().motion
      const closeSpec = getBookMotionSpec(motion)

      // 书库马上要挂到底下接住合上的书：这一份实例不再播入场淡入
      returnedLibraryRef.current = true
      openingRevealingRef.current = false

      const mountLibrary = (): void => {
        // await 期间如果已经开始了下一次开书，这次合书作废（防御：正常交互不会发生）
        if (readerSessionRef.current !== sessionKey) return
        setOpening(null)
        setReaderReady(false)
        setReaderEntering(false)
        setClosing({
          bookId,
          book: cached?.book,
          coverSrc: cached?.coverSrc,
          motion
        })
        setClosingReader({
          bookId,
          sessionKey,
          fadeReaderOnBack: closeSpec.fadeReaderOnBack
        })
        setRoute({ name: 'library' })
      }

      // 若书库缓存已有书单，乐观将当前书移到首位并立即播合书动画（0ms 响应），
      // 同时后台静默刷新 books.list() 校准顺序；若缓存为空（如直接从复习跳进来的）则先等一次查库。
      const canMountOptimistic = hasBooksCache() && promoteOpenedBookCache(bookId)
      if (canMountOptimistic) {
        mountLibrary()
        void window.api.books
          .list()
          .then((list) => primeBooksCache(list))
          .catch(() => {})
      } else {
        void window.api.books
          .list()
          .then((list) => primeBooksCache(list))
          .catch((error: unknown) => console.warn('合书前刷新书库顺序失败，沿用旧缓存', error))
          .then(mountLibrary)
      }
    },
    [clearTimers]
  )

  const openBook = useCallback(
    (book: Book, origin: BookOpenOrigin) => {
      if (openingRef.current && !openingRef.current.aborting) return
      blurActiveElement()
      clearTimers()
      openingRevealingRef.current = false
      reviewRevealingRef.current = false
      returnedLibraryRef.current = false
      returnedFromReviewRef.current = false
      readerReturnRef.current = 'library'
      bookCacheRef.current.set(book.id, { book, coverSrc: origin.coverSrc })
      readerSessionRef.current += 1
      setReaderReady(false)
      setReaderEntering(false)
      setClosing(null)
      setClosingReader(null)
      setReviewEntering(null)
      setReviewReady(false)
      setReviewRevealing(false)
      setReviewLeaving(null)
      // 在开书起飞阶段就让主进程异步预读图书字节、排版和进度，落幕切入 Reader 时零 IPC 等待
      primeReaderOpen(book.id)
      setOpening({
        book,
        origin,
        motion: getAppearanceSnapshot().motion,
        sessionKey: readerSessionRef.current
      })
    },
    [clearTimers]
  )

  /** 纸张已经铺满全屏：卸载书库、把预加载中的阅读器直接切到前台（不重新挂载） */
  const openBookCovered = useCallback((bookId: string) => {
    if (openingRef.current?.aborting) return
    const sessionKey = openingRef.current?.sessionKey ?? readerSessionRef.current
    returnedFromReviewRef.current = false
    setRoute({ name: 'reader', bookId, sessionKey })
  }, [])

  /** 可优化项 #9：从复习卡片「回书中原位」直跳书内原位；书不存在则返回 false 供界面提示 */
  const jumpToBook = useCallback(
    async (target: ReviewJumpTarget): Promise<boolean> => {
      try {
        const detail = await window.api.books.detail(target.bookId)
        const book =
          detail?.book ?? (await window.api.books.list()).find((b) => b.id === target.bookId) ?? null
        if (!book) return false
        clearTimers()
        openingRevealingRef.current = false
        reviewRevealingRef.current = false
        readerReturnRef.current = target.returnToReview === false ? 'library' : 'review'
        bookCacheRef.current.set(book.id, { book, coverSrc: null })
        readerSessionRef.current += 1
        setOpening(null)
        setClosing(null)
        setClosingReader(null)
        setReaderReady(false)
        setReaderEntering(false)
        setReviewEntering(null)
        setReviewReady(false)
        setReviewRevealing(false)
        setReviewLeaving(null)
        returnedFromReviewRef.current = false
        setRoute({
          name: 'reader',
          bookId: book.id,
          sessionKey: readerSessionRef.current,
          initialJump: target
        })
        return true
      } catch {
        return false
      }
    },
    [clearTimers]
  )

  /** 书库 → 复习页：从「复习」按钮展开纸幕、预加载复习页，就绪后顺滑揭幕 */
  const openReview = useCallback(
    (origin?: ReviewEntryOrigin) => {
      if (reviewEnteringRef.current && !reviewEnteringRef.current.aborting) return
      blurActiveElement()
      clearTimers()
      openingRevealingRef.current = false
      reviewRevealingRef.current = false
      returnedLibraryRef.current = false
      returnedFromReviewRef.current = false
      const reduced = prefersReducedMotion()
      reviewSessionRef.current += 1
      const sessionKey = reviewSessionRef.current
      setOpening(null)
      setClosing(null)
      setClosingReader(null)
      setReviewLeaving(null)
      const fallbackOrigin: ReviewEntryOrigin = origin ?? {
        x: Math.max(120, window.innerWidth - 180),
        y: 68,
        width: 76,
        height: 34
      }
      lastReviewOriginRef.current = fallbackOrigin
      if (reduced) {
        setReviewEntering(null)
        setReviewReady(false)
        setReviewRevealing(false)
        setRoute({ name: 'review', sessionKey })
        return
      }
      setReviewReady(false)
      setReviewRevealing(false)
      setReviewEntering({ origin: fallbackOrigin, sessionKey })
    },
    [clearTimers]
  )

  const openReviewCovered = useCallback(() => {
    if (reviewEnteringRef.current?.aborting) return
    const sessionKey = reviewEnteringRef.current?.sessionKey ?? reviewSessionRef.current
    returnedLibraryRef.current = false
    returnedFromReviewRef.current = false
    setRoute({ name: 'review', sessionKey })
  }, [])

  const onReviewReady = useCallback(() => setReviewReady(true), [])
  const onReviewRevealing = useCallback(() => {
    reviewRevealingRef.current = true
    setReviewRevealing(true)
  }, [])

  /** 复习页 → 书库：暖纸幕接住复习卡并飞回「复习」按钮，书库同步恢复滚动与落位 */
  const closeReview = useCallback(() => {
    clearTimers()
    reviewRevealingRef.current = false
    const currentRoute = routeRef.current
    const reduced = prefersReducedMotion()
    if (currentRoute.name !== 'review') {
      setReviewEntering(null)
      setReviewReady(false)
      setReviewRevealing(false)
      setReviewLeaving(null)
      setRoute({ name: 'library' })
      return
    }
    let cardRect: ReviewCardRect | null = null
    try {
      const cardEl =
        document.querySelector<HTMLElement>('.route--review.is-active .review-card-scene') ??
        document.querySelector<HTMLElement>('.route--review.is-active .review-card')
      const rect = cardEl?.getBoundingClientRect()
      if (
        rect &&
        rect.width >= 80 &&
        rect.height >= 80 &&
        rect.bottom > 40 &&
        rect.top < window.innerHeight - 40
      ) {
        cardRect = {
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height
        }
      }
    } catch {
      cardRect = null
    }
    setReviewEntering(null)
    setReviewReady(false)
    setReviewRevealing(false)
    returnedLibraryRef.current = false
    returnedFromReviewRef.current = true
    if (reduced) {
      setReviewLeaving(null)
      setRoute({ name: 'library' })
      return
    }
    setReviewLeaving({
      sessionKey: currentRoute.sessionKey,
      origin: lastReviewOriginRef.current,
      cardRect
    })
    setRoute({ name: 'library' })
    // 兜底清理：正常情况由 ReviewTransition 的 onDone 精准卸载
    reviewLeavingTimerRef.current = window.setTimeout(() => {
      reviewLeavingTimerRef.current = null
      setReviewLeaving(null)
    }, 480)
  }, [clearTimers])

  const hasOpening = Boolean(opening)
  useEffect(() => {
    if (!hasOpening) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.repeat) return
      if (event.key !== 'Escape') return
      if (document.querySelector('.modal-backdrop')) return
      const currentOpening = openingRef.current
      if (!currentOpening) return
      event.preventDefault()
      event.stopPropagation()
      blurActiveElement()
      if (currentOpening.aborting) return

      // 已开始揭幕露出阅读页：交由合书动画优雅飞回书架
      if (openingRevealingRef.current) {
        openingRevealingRef.current = false
        closeReader(currentOpening.book.id)
        return
      }

      clearTimers()
      // 若刚刚在满屏幕布下挂载了预加载中的 Reader，先把书库静默恢复到底下
      if (routeRef.current.name === 'reader') {
        returnedLibraryRef.current = true
        setRoute({ name: 'library' })
      }
      setReaderReady(false)
      setReaderEntering(false)
      setOpening((prev) =>
        prev && prev.sessionKey === currentOpening.sessionKey
          ? { ...prev, aborting: true }
          : prev
      )
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [hasOpening, clearTimers, closeReader])

  const hasReviewEntering = Boolean(reviewEntering)
  useEffect(() => {
    if (!hasReviewEntering) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.repeat) return
      if (event.key !== 'Escape') return
      if (document.querySelector('.modal-backdrop')) return
      const currentReview = reviewEnteringRef.current
      if (!currentReview) return
      event.preventDefault()
      event.stopPropagation()
      blurActiveElement()
      if (currentReview.aborting) return

      if (reviewRevealingRef.current) {
        reviewRevealingRef.current = false
        closeReview()
        return
      }

      clearTimers()
      if (routeRef.current.name === 'review') {
        returnedLibraryRef.current = true
        setRoute({ name: 'library' })
      }
      setReviewReady(false)
      setReviewRevealing(false)
      setReviewEntering((prev) =>
        prev && prev.sessionKey === currentReview.sessionKey
          ? { ...prev, aborting: true }
          : prev
      )
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [hasReviewEntering, clearTimers, closeReview])

  const onOpeningRevealing = useCallback(() => {
    if (openingRef.current?.aborting) return
    openingRevealingRef.current = true
    setReaderEntering(true)
    if (enteringTimerRef.current) window.clearTimeout(enteringTimerRef.current)
    enteringTimerRef.current = window.setTimeout(() => {
      enteringTimerRef.current = null
      setReaderEntering(false)
    }, 300)
  }, [])

  /**
   * 全局主题是不是深色。
   * 标题条不画底色，纸面直接铺到窗口顶端，所以顶部那三个原生按钮
   * 是落在当前页面的纸上：夜间纸是深色，符号得换成米白。
   * 书库和阅读器共用同一份主题，不能再按路由判断。
   */
  const nightChrome = appearance.theme === 'dark'

  useEffect(() => {
    void window.api.app.setTitleBarTone(nightChrome ? 'dark' : 'light').catch(() => {
      // 换符号色失败不影响阅读；最多是深色纸面上按钮对比度差一点
    })
  }, [nightChrome])

  const onReaderReady = useCallback(() => setReaderReady(true), [])
  const onSplashLeaving = useCallback(() => setSplashLeaving(true), [])
  const finishSplash = useCallback(() => {
    setShowSplash(false)
    setSplashLeaving(false)
  }, [])

  let mainPage: React.JSX.Element | null = null
  let mainKey: string = route.name

  if (route.name === 'library') {
    mainPage = (
      <Library
        onOpen={openBook}
        onReview={openReview}
        returning={Boolean(closing) || returnedFromReviewRef.current || returnedLibraryRef.current}
        deferSync={Boolean(closing) || Boolean(reviewLeaving)}
        openingId={opening?.book.id ?? null}
        closingId={closing?.bookId ?? null}
        hideClosingCard={closing?.motion === 'paper'}
      />
    )
  }

  // 复习页在 preloading（纸幕展开）→ active（正式复习）→ leaving（退场回书库）复用同一槽位，避免重复挂载
  const activeReview =
    route.name === 'review'
      ? {
          sessionKey: route.sessionKey,
          mode: 'active' as const
        }
      : reviewEntering
        ? {
            sessionKey: reviewEntering.sessionKey,
            mode: 'preloading' as const
          }
        : reviewLeaving
          ? {
              sessionKey: reviewLeaving.sessionKey,
              mode: 'leaving' as const
            }
          : null

  // 阅读器只在进入阅读页（纸幕已铺满全屏）和合书退场期间挂载：
  // 不在开书飞行期（0..filledAt）预挂载，避免 React 树初始化、6 路 IPC 与样式计算抢占飞行帧。
  const activeReader =
    route.name === 'reader'
      ? {
          bookId: route.bookId,
          sessionKey: route.sessionKey,
          initialJump: route.initialJump,
          backLabel: readerReturnRef.current === 'review' ? '返回复习' : undefined,
          mode: 'active' as const
        }
      : closingReader
        ? {
            bookId: closingReader.bookId,
            sessionKey: closingReader.sessionKey,
            initialJump: undefined,
            backLabel: undefined,
            mode: 'leaving' as const
          }
        : null

  const appClass = `app${showSplash ? (splashLeaving ? ' app--splash-revealing' : ' app--splashing') : ''}`
  const readerLeaving = activeReader?.mode === 'leaving'
  // 合书期间 Reader 是否自己做 95ms 微缩淡出：paper 保持现状，新样式等隐藏
  const readerFadeOnBack = readerLeaving ? (closingReader?.fadeReaderOnBack ?? true) : true
  const readerCovered = readerLeaving && Boolean(closingReader?.covered)

  return (
    <div className={appClass}>
      <div className="app-bg" aria-hidden="true" />

      {/* 透明拖动条：系统标题栏已隐藏，只负责拖动窗口 / 双击最大化，
          宽度正好避开右上角三个原生按钮；浏览器 上高度是 0，不占位。 */}
      <div className="app-drag" aria-hidden="true" />

      {mainPage && (
        <div
          className={`route route--main${
            closing || returnedLibraryRef.current
              ? ' route--returning'
              : returnedFromReviewRef.current
                ? ' route--review-return'
                : ''
          }`}
          key={mainKey}
        >
          {mainPage}
        </div>
      )}

      {activeReview && (
        <div
          className={`route route--review is-${activeReview.mode}`}
          key={`review-${activeReview.sessionKey}`}
        >
          <Review
            mode={activeReview.mode}
            enteredFromTransition={reviewRevealing}
            leavingWithCard={activeReview.mode === 'leaving' && Boolean(reviewLeaving?.cardRect)}
            onBack={closeReview}
            onJumpToBook={jumpToBook}
            onReady={onReviewReady}
          />
        </div>
      )}

      {activeReader && (
        <div
          className={`route route--reader is-${activeReader.mode}${readerCovered ? ' is-covered' : ''}`}
          key={`reader-${activeReader.sessionKey}`}
        >
          <Reader
            bookId={activeReader.bookId}
            initialJump={activeReader.initialJump}
            backLabel={activeReader.backLabel}
            deferOpenMs={0}
            entering={readerEntering}
            leaving={readerLeaving}
            fadeOnBack={readerFadeOnBack}
            onBack={() => closeReader(activeReader.bookId)}
            onReady={onReaderReady}
          />
        </div>
      )}

      {opening && (
        <BookOpening
          key={opening.sessionKey}
          book={opening.book}
          origin={opening.origin}
          motion={opening.motion}
          ready={readerReady}
          targetTheme={appearance.theme}
          aborting={Boolean(opening.aborting)}
          passive={Boolean(opening.aborting)}
          onCovered={() => openBookCovered(opening.book.id)}
          onRevealing={onOpeningRevealing}
          onDone={() => {
            openingRevealingRef.current = false
            setOpening(null)
          }}
          onAborted={() => {
            openingRevealingRef.current = false
            setOpening((cur) => (cur?.sessionKey === opening.sessionKey ? null : cur))
          }}
        />
      )}

      {closing && (
        <BookClosing
          bookId={closing.bookId}
          cachedBook={closing.book}
          cachedCoverSrc={closing.coverSrc}
          fromTheme={appearance.theme}
          motion={closing.motion}
          onCovered={() =>
            setClosingReader((prev) => (prev ? { ...prev, covered: true } : null))
          }
          onDone={() => {
            setClosing(null)
            setClosingReader(null)
          }}
        />
      )}

      {reviewEntering && (
        <ReviewTransition
          key={`enter-${reviewEntering.sessionKey}`}
          phase="enter"
          origin={reviewEntering.origin}
          ready={reviewReady}
          aborting={Boolean(reviewEntering.aborting)}
          passive={Boolean(reviewEntering.aborting)}
          onCovered={openReviewCovered}
          onRevealing={onReviewRevealing}
          onDone={() => {
            reviewRevealingRef.current = false
            setReviewEntering(null)
          }}
          onAborted={() => {
            reviewRevealingRef.current = false
            setReviewEntering((cur) =>
              cur?.sessionKey === reviewEntering.sessionKey ? null : cur
            )
          }}
        />
      )}

      {reviewLeaving && (
        <ReviewTransition
          key={`leave-${reviewLeaving.sessionKey}`}
          phase="leave"
          origin={reviewLeaving.origin}
          cardRect={reviewLeaving.cardRect}
          passive
          onDone={() => {
            if (reviewLeavingTimerRef.current) {
              window.clearTimeout(reviewLeavingTimerRef.current)
              reviewLeavingTimerRef.current = null
            }
            setReviewLeaving((cur) =>
              cur?.sessionKey === reviewLeaving.sessionKey ? null : cur
            )
          }}
        />
      )}

      {reviewSettingsOpen && route.name === 'review' && (
        <SettingsDialog onClose={() => setReviewSettingsOpen(false)} />
      )}

      {showSplash && <Splash onLeaving={onSplashLeaving} onDone={finishSplash} />}
    </div>
  )
}
