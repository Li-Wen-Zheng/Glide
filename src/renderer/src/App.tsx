import { useCallback, useEffect, useRef, useState } from 'react'
import type { Book, ReaderTheme } from '@core/types'
import Library from './pages/Library'
import Reader from './pages/Reader'
import Splash from './components/Splash'
import BookOpening from './components/BookOpening'
import BookClosing from './components/BookClosing'
import type { BookOpenOrigin } from './components/BookOpening'

type Route =
  | { name: 'library' }
  | { name: 'reader'; bookId: string; sessionKey: number }

interface OpeningState {
  book: Book
  origin: BookOpenOrigin
  targetTheme?: ReaderTheme
  sessionKey: number
}

interface ClosingState {
  bookId: string
  book?: Book
  coverSrc?: string | null
  theme?: ReaderTheme
}

interface ClosingReaderState {
  bookId: string
  sessionKey: number
}

/** 开屏每个窗口只放一次；页面重载（开发时很常见）不再重复，免得调试被拖慢 */
const SPLASH_KEY = 'ayreader.booted'

/** 退出阅读器时保留 95ms 让正文微缩淡入合书纸幕，随后卸载阅读器 */
const CLOSING_READER_MS = 95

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
  const closeTimerRef = useRef<number | null>(null)
  const enteringTimerRef = useRef<number | null>(null)

  const clearTimers = useCallback(() => {
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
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
   * - Reader 在同一 React 槽位保留 95ms 微缩淡入合书纸幕，零空档、零停顿
   */
  const closeReader = useCallback(
    (bookId: string, theme?: ReaderTheme) => {
      clearTimers()
      const currentRoute = routeRef.current
      const sessionKey =
        currentRoute.name === 'reader' ? currentRoute.sessionKey : readerSessionRef.current
      const cached = bookCacheRef.current.get(bookId)

      // 书库马上要挂到底下接住合上的书：这一份实例不再播入场淡入
      returnedLibraryRef.current = true

      setOpening(null)
      setReaderReady(false)
      setReaderEntering(false)
      setClosing({
        bookId,
        book: cached?.book,
        coverSrc: cached?.coverSrc,
        theme
      })
      setClosingReader({ bookId, sessionKey })
      setRoute({ name: 'library' })

      closeTimerRef.current = window.setTimeout(() => {
        closeTimerRef.current = null
        setClosingReader(null)
      }, CLOSING_READER_MS)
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
      setOpening({ book, origin, sessionKey: readerSessionRef.current })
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
          onDone={() => setClosing(null)}
        />
      )}

      {showSplash && <Splash onLeaving={onSplashLeaving} onDone={finishSplash} />}
    </div>
  )
}
