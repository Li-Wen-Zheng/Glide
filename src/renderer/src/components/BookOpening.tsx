import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type { Book, ReaderTheme } from '@core/types'
import BookStage from './BookStage'
import { bookGeometry } from '../lib/book-stage'
import {
  OPEN_TIMING,
  cancelAll,
  playOpenStage,
  readStageElements,
  revealStage
} from '../lib/book-motion'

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
  /** 阅读器是否已经渲染出第一页；没有就绪时留在满屏纸幕上等它 */
  ready: boolean
  /** 书本身的阅读主题：纸张展开过程中平滑对齐它，揭幕时不闪色 */
  targetTheme?: ReaderTheme
  /** 纸张已经铺满全屏（书库可以卸载、阅读器切为前台了） */
  onCovered: () => void
  /** 幕布开始揭开：让阅读器舞台同步做一次轻弹落位 */
  onRevealing?: () => void
  onDone: () => void
}

/** 阅读器再慢也不能让幕布一直挂着；到点直接揭幕 */
const FALLBACK_MS = 8000
/** 减少动效时，纸幕几乎立刻铺上，只留一帧给阅读器挂载 */
const REDUCED_COVER_AT = 40
const REDUCED_REVEAL_MS = 80

/**
 * 开书过场：点中一本书之后，一口气从书架卡片位置弹起、飞到正中掀开封面，
 * 再由这页纸自己摊开铺满全屏。整段是一条连续的 iOS 弹簧曲线，中间没有分段停顿。
 *
 * 时间线在 lib/book-motion.ts，合书是它的反放——两段共用一个舞台，改一边就是改两边。
 */
function BookOpening({
  book,
  origin,
  ready,
  targetTheme = 'light',
  onCovered,
  onRevealing,
  onDone
}: BookOpeningProps): React.JSX.Element {
  const reduced = useMemo(
    () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
    []
  )
  const rootRef = useRef<HTMLDivElement | null>(null)
  const animsRef = useRef<Animation[]>([])
  const timersRef = useRef<number[]>([])
  const filledRef = useRef(false)
  const leavingRef = useRef(false)
  const readyRef = useRef(ready)
  readyRef.current = ready
  const onCoveredRef = useRef(onCovered)
  onCoveredRef.current = onCovered
  const onRevealingRef = useRef(onRevealing)
  onRevealingRef.current = onRevealing
  const onDoneRef = useRef(onDone)
  onDoneRef.current = onDone

  const leave = useCallback(() => {
    if (leavingRef.current) return
    leavingRef.current = true
    onRevealingRef.current?.()
    const duration = reduced ? REDUCED_REVEAL_MS : OPEN_TIMING.revealFor
    const root = rootRef.current
    const els = root ? readStageElements(root) : null
    if (els) revealStage(els, duration)
    // 揭幕用定时器收尾：动画被节流 / 取消时也不会把舞台卡在屏幕上
    timersRef.current.push(
      window.setTimeout(() => onDoneRef.current(), duration + 48)
    )
  }, [reduced])

  const cover = useCallback(() => {
    if (filledRef.current) return
    filledRef.current = true
    onCoveredRef.current()
    if (readyRef.current) {
      leave()
      return
    }
    timersRef.current.push(
      window.setTimeout(() => {
        if (!leavingRef.current) leave()
      }, FALLBACK_MS)
    )
  }, [leave])

  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) return
    const card = {
      left: origin.left,
      top: origin.top,
      width: Math.max(1, origin.width),
      height: Math.max(1, origin.height)
    }
    const geometry = bookGeometry(card)
    // 舞台里的书始终按书卡尺寸排版，只靠 transform 缩放；字号跟着 --book-w 走
    root.style.setProperty('--bw', `${geometry.cardWidth}px`)
    root.style.setProperty('--bh', `${geometry.cardHeight}px`)
    root.style.setProperty('--book-w', `${geometry.cardWidth}px`)
    // 位移取整到整像素（保持合成层锐利），余量用布局补：起飞那一帧正好压在书卡上
    root.style.setProperty('--book-shift-x', `${geometry.shiftX}px`)
    root.style.setProperty('--book-shift-y', `${geometry.shiftY}px`)

    const els = readStageElements(root)
    // 减少动效时舞台走纯 CSS 分支（纸色直接铺满），不需要 WAAPI 时间线
    if (els && !reduced) animsRef.current = playOpenStage(els, geometry)

    timersRef.current.push(
      window.setTimeout(cover, reduced ? REDUCED_COVER_AT : OPEN_TIMING.filledAt)
    )

    return () => {
      for (const id of timersRef.current) window.clearTimeout(id)
      timersRef.current = []
      cancelAll(animsRef.current)
      animsRef.current = []
      // StrictMode 会把 effect 跑两遍：第一遍的动画会被上面取消，所以标记必须复位，
      // 否则第二遍会以为"已经铺满了"，整段过场就变成一张静止的纸
      filledRef.current = false
      leavingRef.current = false
    }
  }, [origin, cover, reduced])

  useEffect(() => {
    if (ready && filledRef.current) leave()
  }, [ready, leave])

  return (
    <BookStage
      title={book.title}
      author={book.author}
      coverSrc={origin.coverSrc}
      theme={targetTheme}
      label={`正在打开《${book.title}》`}
      rootRef={rootRef}
      reduced={reduced}
      onPointerDown={() => {
        // 阅读器已经就绪、只是还在等铺满时，点一下可以提前揭幕
        if (readyRef.current && filledRef.current) leave()
      }}
    />
  )
}

export default BookOpening
