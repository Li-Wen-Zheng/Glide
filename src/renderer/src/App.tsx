import { useCallback, useEffect, useRef, useState } from 'react'
import type { Book, BookMotion, ReaderTheme } from '@core/types'
import Library from './pages/Library'
import Reader from './pages/Reader'
import Splash from './components/Splash'
import BookOpening from './components/BookOpening'
import BookClosing from './components/BookClosing'
import type { BookOpenOrigin } from './components/BookOpening'
import { getAppearanceSnapshot } from './lib/appearance'
import { getBookMotionSpec } from './lib/book-motion'

type Route =
  | { name: 'library' }
  | { name: 'reader'; bookId: string; sessionKey: number }

interface OpeningState {
  book: Book
  origin: BookOpenOrigin
  targetTheme?: ReaderTheme
  motion: BookMotion
  sessionKey: number
}

interface ClosingState {
  bookId: string
  book?: Book
  coverSrc?: string | null
  theme?: ReaderTheme
  motion: BookMotion
}

interface ClosingReaderState {
  bookId: string
  sessionKey: number
  /**
   * 合书期间阅读页要不要自己做 95ms 微缩淡出。
   * paper 需要（readerCoverMs 就是按这个淡出调的）；新样式要等舞台把阅读页
   * 一点点盖住后再由 onCovered 卸载，所以不淡出。由 closeReader 按当时的
   * 合书样式冻结，避免 Reader 自己在返回那一帧猜。
   */
  fadeReaderOnBack: boolean
}

/** 开屏每个窗口只放一次；页面重载（开发时很常见）不再重复，免得调试被拖慢 */
const SPLASH_KEY = 'ayreader.booted'

export default function App(): React.JSX.Element {
  const [route, setRoute] = useState<Route>({ name: 'library' })
  const [showSplash, setShowSplash] = useState<boolean>(() => {
    try {
      return !sessionStorage.getItem(SPLASH_KEY)
    } catch {
      return true
    }
  })
  const [splashLeaving, setSplashLeaving] = useState(false)
  const [opening, setOpening] = useState<OpeningState | null>(null)
  const [closing, setClosing] = useState<ClosingState | null>(null)
  const [closingReader, setClosingReader] = useState<ClosingReaderState | null>(null)
  const [readerReady, setReaderReady] = useState(false)
  const [readerEntering, setReaderEntering] = useState(false)
  const bookCacheRef = useRef<Map<string, { book: Book; coverSrc: string | null }>>(new Map())
  const readerSessionRef = useRef(0)
  const openingRef = useRef<OpeningState | null>(null)
  openingRef.current = opening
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
  const enteringTimerRef = useRef<number | null>(null)

  const clearTimers = useCallback(() => {
    if (enteringTimerRef.current) {
      window.clearTimeout(enteringTimerRef.current)
      enteringTimerRef.current = null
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

  /**
   * 从阅读器退出：
   * - 书库立即挂载在底层（恢复滚动位置，合书动画当帧就能量到目标书卡坐标）
   * - Reader 在同一 React 槽位保留到纸幕盖住它为止；具体多久由当前开合样式
   *   的 readerCoverMs 决定，BookClosing 通过 onCovered 通知，不再写死 95ms
   */
  const closeReader = useCallback(
    (bookId: string, theme?: ReaderTheme) => {
      clearTimers()
      const currentRoute = routeRef.current
      const sessionKey =
        currentRoute.name === 'reader' ? currentRoute.sessionKey : readerSessionRef.current
      const cached = bookCacheRef.current.get(bookId)
      // 一套样式同时决定开与合：合书这一刻把样式冻结下来，Reader 自淡出与否、
      // 舞台时间线都按它走
      const motion = getAppearanceSnapshot().motion
      const closeSpec = getBookMotionSpec(motion)

      // 书库马上要挂到底下接住合上的书：这一份实例不再播入场淡入
      returnedLibraryRef.current = true

      setOpening(null)
      setReaderReady(false)
      setReaderEntering(false)
      setClosing({
        bookId,
        book: cached?.book,
        coverSrc: cached?.coverSrc,
        theme,
        motion
      })
      setClosingReader({
        bookId,
        sessionKey,
        fadeReaderOnBack: closeSpec.fadeReaderOnBack
      })
      setRoute({ name: 'library' })
    },
    [clearTimers]
  )

  const openBook = useCallback(
    (book: Book, origin: BookOpenOrigin) => {
      clearTimers()
      bookCacheRef.current.set(book.id, { book, coverSrc: origin.coverSrc })
      readerSessionRef.current += 1
      setReaderReady(false)
      setReaderEntering(false)
      setClosing(null)
      setClosingReader(null)
      // 书库先留在原地展示起飞动画；同时阅读器在同槽位后台预加载（错峰 140ms 不抢首帧）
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
    const sessionKey = openingRef.current?.sessionKey ?? readerSessionRef.current
    setRoute({ name: 'reader', bookId, sessionKey })
  }, [])

  const onOpeningRevealing = useCallback(() => {
    setReaderEntering(true)
    if (enteringTimerRef.current) window.clearTimeout(enteringTimerRef.current)
    enteringTimerRef.current = window.setTimeout(() => {
      enteringTimerRef.current = null
      setReaderEntering(false)
    }, 300)
  }, [])

  const onOpeningTheme = useCallback((theme: ReaderTheme) => {
    setOpening((prev) => (prev && prev.targetTheme !== theme ? { ...prev, targetTheme: theme } : prev))
  }, [])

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
        returning={Boolean(closing)}
        openingId={opening?.book.id ?? null}
        closingId={closing?.bookId ?? null}
      />
    )
  }

  // 阅读器在 preloading（开书过场）→ active（正式阅读）→ leaving（退出淡入合书层）全程复用同一个槽位，避免重复挂载
  const activeReader =
    route.name === 'reader'
      ? {
          bookId: route.bookId,
          sessionKey: route.sessionKey,
          mode: 'active' as const
        }
      : opening
        ? {
            bookId: opening.book.id,
            sessionKey: opening.sessionKey,
            mode: 'preloading' as const
          }
        : closingReader
          ? {
              bookId: closingReader.bookId,
              sessionKey: closingReader.sessionKey,
              mode: 'leaving' as const
            }
          : null

  const appClass = `app${showSplash ? (splashLeaving ? ' app--splash-revealing' : ' app--splashing') : ''}`
  const readerLeaving = activeReader?.mode === 'leaving'
  // 合书期间 Reader 是否自己做 95ms 微缩淡出：paper 保持现状，新样式等 onCovered 卸载
  const readerFadeOnBack = readerLeaving ? (closingReader?.fadeReaderOnBack ?? true) : true

  return (
    <div className={appClass}>
      <div className="app-bg" aria-hidden="true" />

      {mainPage && (
        <div
          className={`route route--main${
            closing || returnedLibraryRef.current ? ' route--returning' : ''
          }`}
          key={mainKey}
        >
          {mainPage}
        </div>
      )}

      {activeReader && (
        <div
          className={`route route--reader is-${activeReader.mode}`}
          key={`reader-${activeReader.sessionKey}`}
        >
          <Reader
            bookId={activeReader.bookId}
            deferOpenMs={activeReader.mode === 'preloading' ? 140 : 0}
            entering={readerEntering}
            leaving={readerLeaving}
            fadeOnBack={readerFadeOnBack}
            onBack={(theme) => closeReader(activeReader.bookId, theme)}
            onReady={onReaderReady}
            onTheme={onOpeningTheme}
          />
        </div>
      )}

      {opening && (
        <BookOpening
          book={opening.book}
          origin={opening.origin}
          motion={opening.motion}
          ready={readerReady}
          targetTheme={opening.targetTheme}
          onCovered={() => openBookCovered(opening.book.id)}
          onRevealing={onOpeningRevealing}
          onDone={() => setOpening(null)}
        />
      )}

      {closing && (
        <BookClosing
          bookId={closing.bookId}
          cachedBook={closing.book}
          cachedCoverSrc={closing.coverSrc}
          fromTheme={closing.theme}
          motion={closing.motion}
          onCovered={() => setClosingReader(null)}
          onDone={() => setClosing(null)}
        />
      )}

      {showSplash && <Splash onLeaving={onSplashLeaving} onDone={finishSplash} />}
    </div>
  )
}
