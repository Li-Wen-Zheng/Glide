import { useEffect, useMemo, useRef, useState } from 'react'
import type { Book } from '@core/types'
import { BrandMark } from './Brand'
import '../styles/book-opening.css'

export interface BookOpenOrigin {
  left: number
  top: number
  width: number
  height: number
  coverSrc: string | null
}

interface BookOpeningProps {
  book: Book
  origin: BookOpenOrigin
  /** 阅读器是否已经渲染出第一页；没就绪时保持“正在打开”，避免露出白屏 */
  ready: boolean
  onDone: () => void
}

const EXIT_MS = 540
const MIN_TOTAL_MS = 1150
const FALLBACK_MS = 8000

/**
 * 点击书卡后的过场：封面从书架上飞起来 → 书页向两侧展开 → 淡出到阅读器。
 * 这层同时盖住阅读器的加载时间，避免“点开—白屏—跳一下”。
 */
export default function BookOpening({
  book,
  origin,
  ready,
  onDone
}: BookOpeningProps): React.JSX.Element {
  const reduced = useMemo(
    () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
    []
  )
  const [phase, setPhase] = useState<'fly' | 'open' | 'leave'>('fly')
  const leavingRef = useRef(false)
  const timersRef = useRef<number[]>([])
  const onDoneRef = useRef(onDone)
  onDoneRef.current = onDone
  const startedAtRef = useRef(performance.now())

  const geometry = useMemo(() => {
    const vw = window.innerWidth
    const vh = window.innerHeight
    const toW = Math.max(196, Math.min(292, vw * 0.22))
    const toH = toW * 1.5
    const pageW = toW * 0.9
    const bookW = toW + pageW - 2
    const left = Math.round((vw - bookW) / 2)
    const top = Math.round((vh - toH) / 2)
    return {
      fromLeft: origin.left,
      fromTop: origin.top,
      fromWidth: origin.width,
      fromHeight: origin.height,
      coverLeft: left,
      coverTop: top,
      coverW: toW,
      coverH: toH,
      pageLeft: left + toW - 2,
      pageTop: top,
      pageW,
      pageH: toH
    }
  }, [origin])

  const schedule = (fn: () => void, ms: number): void => {
    const id = window.setTimeout(fn, ms)
    timersRef.current.push(id)
  }

  useEffect(() => {
    schedule(() => setPhase('open'), reduced ? 20 : 500)
    schedule(
      () => {
        // 兜底：无论阅读器有没有回调，过场都不能把用户关在外面
        if (!leavingRef.current) leave()
      },
      reduced ? 600 : FALLBACK_MS
    )
    return () => {
      for (const id of timersRef.current) window.clearTimeout(id)
      timersRef.current = []
    }
    // 只在挂载时执行一次；leave 通过 ref 语义保持最新即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const leave = (): void => {
    if (leavingRef.current) return
    leavingRef.current = true
    setPhase('leave')
    schedule(
      () => {
        onDoneRef.current()
      },
      reduced ? 160 : EXIT_MS
    )
  }

  useEffect(() => {
    if (!ready) return
    const elapsed = performance.now() - startedAtRef.current
    const wait = Math.max(0, (reduced ? 120 : MIN_TOTAL_MS) - elapsed)
    schedule(() => leave(), wait)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, reduced])

  const style = {
    '--from-left': `${geometry.fromLeft}px`,
    '--from-top': `${geometry.fromTop}px`,
    '--from-w': `${geometry.fromWidth}px`,
    '--from-h': `${geometry.fromHeight}px`,
    '--cover-left': `${geometry.coverLeft}px`,
    '--cover-top': `${geometry.coverTop}px`,
    '--cover-w': `${geometry.coverW}px`,
    '--cover-h': `${geometry.coverH}px`,
    '--page-left': `${geometry.pageLeft}px`,
    '--page-top': `${geometry.pageTop}px`,
    '--page-w': `${geometry.pageW}px`,
    '--page-h': `${geometry.pageH}px`
  } as React.CSSProperties

  return (
    <div
      className={`book-open book-open--${phase}`}
      style={style}
      role="status"
      aria-live="polite"
      aria-label={`正在打开《${book.title}》`}
      onPointerDown={() => {
        if (ready) leave()
      }}
    >
      <div className="book-open__veil" />

      <div className="book-open__glow" aria-hidden="true">
        <BrandMark size={128} variant="line" animated />
      </div>

      <div className="book-open__page" aria-hidden="true">
        <div className="book-open__page-inner">
          <span className="book-open__eyebrow">AYREADER · 正在打开</span>
          <p className="book-open__book-title">{book.title}</p>
          <p className="book-open__book-author">{book.author ?? '未知作者'}</p>
          <span className="book-open__rule" />
          <p className="book-open__loading">
            正在铺开书页
            <i />
            <i />
            <i />
          </p>
          {book.percent > 0 && (
            <p className="book-open__resume">
              将回到上次读到的 {Math.max(1, Math.round(book.percent * 100))}%
            </p>
          )}
        </div>
        <span className="book-open__page-edge" />
      </div>

      <div className={`book-open__cover${origin.coverSrc ? '' : ' book-open__cover--empty'}`}>
        {origin.coverSrc ? (
          <img src={origin.coverSrc} alt="" draggable={false} />
        ) : (
          <span className="book-open__initial">{book.title.slice(0, 1)}</span>
        )}
        <span className="book-open__cover-shine" />
        <span className="book-open__spine" />
      </div>

      <span className="book-open__footnote">
        {ready ? '书页已就绪 · 点击任意处进入' : '书页正在展开'}
      </span>
    </div>
  )
}
