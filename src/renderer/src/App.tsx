import { useCallback, useEffect, useState } from 'react'
import type { Book } from '@core/types'
import Library from './pages/Library'
import Reader from './pages/Reader'
import Vocab from './pages/Vocab'
import Review from './pages/Review'
import Splash from './components/Splash'
import BookOpening from './components/BookOpening'
import type { BookOpenOrigin } from './components/BookOpening'

type Route =
  | { name: 'library' }
  | { name: 'reader'; bookId: string; initialCfi?: string | null }
  | { name: 'vocab' }
  | { name: 'review' }

interface OpeningState {
  book: Book
  origin: BookOpenOrigin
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
  const [opening, setOpening] = useState<OpeningState | null>(null)
  const [readerReady, setReaderReady] = useState(false)

  useEffect(() => {
    if (!showSplash) return
    // 立刻落标记：开屏还没播完就刷新时，也不需要重播
    try {
      sessionStorage.setItem(SPLASH_KEY, '1')
    } catch {
      // file:// 下极少数情况拿不到 sessionStorage，忽略即可
    }
  }, [showSplash])

  useEffect(() => {
    if (route.name !== 'reader') {
      setOpening(null)
      setReaderReady(false)
    }
  }, [route.name])

  const backToLibrary = useCallback(() => {
    setOpening(null)
    setRoute({ name: 'library' })
  }, [])

  const openBook = useCallback((book: Book, origin: BookOpenOrigin) => {
    setReaderReady(false)
    setOpening({ book, origin })
    // 阅读器立刻在过场后面开始加载；过场等 onReady 再退场
    setRoute({ name: 'reader', bookId: book.id })
  }, [])

  const openFromVocab = useCallback((bookId: string, cfi: string | null) => {
    setOpening(null)
    setRoute({ name: 'reader', bookId, initialCfi: cfi })
  }, [])

  const onReaderReady = useCallback(() => setReaderReady(true), [])
  const finishSplash = useCallback(() => setShowSplash(false), [])

  let page: React.JSX.Element
  let routeKey: string = route.name

  if (route.name === 'vocab') {
    page = <Vocab onBack={backToLibrary} onOpenBook={openFromVocab} />
  } else if (route.name === 'review') {
    page = <Review onBack={backToLibrary} />
  } else if (route.name === 'reader') {
    routeKey = `reader-${route.bookId}`
    page = (
      <Reader
        bookId={route.bookId}
        initialCfi={route.initialCfi ?? undefined}
        onBack={backToLibrary}
        onReady={onReaderReady}
      />
    )
  } else {
    page = (
      <Library
        onOpen={openBook}
        onOpenVocab={() => setRoute({ name: 'vocab' })}
        onOpenReview={() => setRoute({ name: 'review' })}
      />
    )
  }

  return (
    <div className="app">
      <div className="app-bg" aria-hidden="true" />
      <div className="route" key={routeKey}>
        {page}
      </div>

      {opening && (
        <BookOpening
          book={opening.book}
          origin={opening.origin}
          ready={readerReady}
          onDone={() => setOpening(null)}
        />
      )}

      {showSplash && <Splash onDone={finishSplash} />}
    </div>
  )
}
