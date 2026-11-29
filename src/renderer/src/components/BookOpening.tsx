import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Book, BookMotion, ReaderTheme } from '@core/types'
import { bookGeometry } from '../lib/book-stage'
import { getBookMotionSpec } from '../lib/book-motion'
import { cancelAll, fadeRoot } from '../lib/book-motion-shared'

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
  /** 打开时选中的开合样式；在挂载时冻结，避免动画途中被设置页换掉 */
  motion: BookMotion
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
 * 开书过场：点中一本书之后，从书架卡片位置开始播当前样式的入场时间线
 * （paper 是"弹起、飞到正中掀开封面、纸页铺满全屏"），铺满后切到阅读器。
 *
 * 时间线不属于本组件：由 lib/book-motion.ts 注册表里当前样式的 playOpen 提供。
 * 本组件只负责几何、定时器、reduced 降级与揭幕——这些对每套样式都一样。
 */
function BookOpening({
  book,
  origin,
  motion,
  ready,
  targetTheme = 'light',
  onCovered,
  onRevealing,
  onDone
}: BookOpeningProps): React.JSX.Element {
  // 挂载时冻结样式：书已经在飞的时候设置页不可能打开，但冻结能保证
  // 舞台 DOM 和正在跑的时间线永远属于同一套样式。
  const [activeMotion] = useState(motion)
  const spec = useMemo(() => getBookMotionSpec(activeMotion), [activeMotion])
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
    const duration = reduced ? REDUCED_REVEAL_MS : spec.open.revealFor
    const root = rootRef.current
    if (root) {
      // 样式没实现自己的揭幕时，退回"整块舞台淡出"（paper 就是这条路径）
      const reveal = spec.playReveal?.(root, duration) ?? []
      if (!reveal.length) fadeRoot(root, duration)
    }
    // 揭幕用定时器收尾：动画被节流 / 取消时也不会把舞台卡在屏幕上
    timersRef.current.push(
      window.setTimeout(() => onDoneRef.current(), duration + 48)
    )
  }, [reduced, spec])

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

    // 减少动效时舞台走纯 CSS 分支（纸色直接铺满），不需要 WAAPI 时间线
    if (!reduced) animsRef.current = spec.playOpen(root, geometry)

    timersRef.current.push(
      window.setTimeout(cover, reduced ? REDUCED_COVER_AT : spec.open.filledAt)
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
  }, [origin, cover, reduced, spec])

  useEffect(() => {
    if (ready && filledRef.current) leave()
  }, [ready, leave])

  const Stage = spec.Stage

  return (
    <Stage
      title={book.title}
      author={book.author}
      coverSrc={origin.coverSrc}
      theme={targetTheme}
      motion={spec.id}
      phase="open"
      label={`正在打开《${book.title}》`}
      rootRef={rootRef}
      reduced={reduced}
      timing={{
        total: spec.open.total,
        filledAt: spec.open.filledAt,
        revealFor: spec.open.revealFor
      }}
      onPointerDown={() => {
        // 阅读器已经就绪、只是还在等铺满时，点一下可以提前揭幕
        if (readyRef.current && filledRef.current) leave()
      }}
    />
  )
}

export default BookOpening
