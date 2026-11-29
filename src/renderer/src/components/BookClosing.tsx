import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Book, BookMotion, ReaderTheme } from '@core/types'
import { bytesToBlob } from '../lib/foliate'
import { bookGeometry, centerBookSize } from '../lib/book-stage'
import { getBookMotionSpec, playReverseClose } from '../lib/book-motion'
import { cancelAll, fadeRoot } from '../lib/book-motion-shared'

interface BookClosingProps {
  bookId: string
  cachedBook?: Book
  cachedCoverSrc?: string | null
  fromTheme?: ReaderTheme
  /** 合书时选中的开合样式；挂载时冻结 */
  motion: BookMotion
  /** 纸幕已经盖住阅读页，可以卸载 Reader 了；由时间线决定时机，不写死 95ms */
  onCovered?: () => void
  onDone: () => void
}

const REDUCED_MS = 140
const DEFAULT_ASPECT = 2 / 3

function measureCardRect(bookId: string): DOMRect | null {
  const safeId = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(bookId) : bookId
  const target = document.querySelector(
    `[data-book-id="${safeId}"] .book-card__frame`
  ) as HTMLElement | null
  if (!target) return null
  const rect = target.getBoundingClientRect()
  const vw = window.innerWidth || 1184
  const vh = window.innerHeight || 761
  const visible =
    rect.width > 8 &&
    rect.bottom > 8 &&
    rect.top < vh - 8 &&
    rect.right > 8 &&
    rect.left < vw - 8
  return visible ? rect : null
}

/**
 * 合书过场：退出阅读页时把「开书」反过来放——paper 用它自己调好的那条独立编舞
 * （纸页收回、封面合上、弹回书架），新样式则直接倒放 open 时间线：舞台淡入
 * 盖住阅读页，再从满屏那一帧倒着放回书卡。
 *
 * 时间线不属于本组件：paper 走 spec.playClose，倒放样式走 spec.buildOpen，
 * 由 lib/book-motion.ts 的 playReverseClose 统一编排。本组件只负责几何、
 * 量目标书卡、封面补拉、定时器与 Reader 的卸载时机。
 *
 * 目标书卡在退出当帧就已挂载（书库恢复滚动位置），因此 useLayoutEffect 里
 * 能直接量到精确矩形，整段动作没有中间停顿。
 */
export default function BookClosing({
  bookId,
  cachedBook,
  cachedCoverSrc,
  fromTheme = 'light',
  motion,
  onCovered,
  onDone
}: BookClosingProps): React.JSX.Element {
  const [book, setBook] = useState<Book | null>(cachedBook ?? null)
  const [cover, setCover] = useState<string | null>(cachedCoverSrc ?? null)
  // 幕布盖住阅读页后把点击交还书库：合书层还挂在屏幕上，但不该吃掉书库的点击
  const [passive, setPassive] = useState(false)

  // 与 BookOpening 同理：舞台 DOM 和正在跑的时间线必须属于同一套样式
  const [activeMotion] = useState(motion)
  const spec = useMemo(() => getBookMotionSpec(activeMotion), [activeMotion])
  const rootRef = useRef<HTMLDivElement | null>(null)
  const coverUrlRef = useRef<string | null>(null)
  const animsRef = useRef<Animation[]>([])
  const timersRef = useRef<number[]>([])
  const doneRef = useRef(false)
  const coveredRef = useRef(false)
  const onDoneRef = useRef(onDone)
  onDoneRef.current = onDone
  const onCoveredRef = useRef(onCovered)
  onCoveredRef.current = onCovered
  const reduced = useMemo(
    () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
    []
  )

  /** 纸幕盖住阅读页后通知 App 卸载 Reader，并把点击交还书库；只通知一次 */
  const markCovered = useCallback(() => {
    if (coveredRef.current) return
    coveredRef.current = true
    setPassive(true)
    onCoveredRef.current?.()
  }, [])

  const finish = useCallback(() => {
    if (doneRef.current) return
    doneRef.current = true
    markCovered()
    onDoneRef.current()
  }, [markCovered])

  // 后台补拉元数据与封面（找不到缓存书卡时也要能把书做出来）
  useEffect(() => {
    let cancelled = false
    const hydrateMeta = async (): Promise<void> => {
      let found: Book | null = cachedBook ?? null
      if (!found) {
        try {
          const list = await window.api.books.list()
          found = list.find((item) => item.id === bookId) ?? null
          if (cancelled) return
          if (found) setBook(found)
        } catch {
          found = null
        }
      }
      if (!found?.hasCover) return
      try {
        // Library 卸载 30s 后会 revoke 它缓存的封面 blob URL；cachedCoverSrc 只当
        // 立即兜底（书卡/舞台第一帧先有图），这里必须再拉一份新的 blob，
        // 否则读书超过 30s 再合书，封面会裂成一块空白。
        const bytes = await window.api.books.getCover(bookId)
        if (cancelled || !bytes) return
        const url = URL.createObjectURL(bytesToBlob(bytes.bytes, bytes.mime))
        const previous = coverUrlRef.current
        coverUrlRef.current = url
        setCover(url)
        if (previous) URL.revokeObjectURL(previous)
      } catch {
        // 没有封面就退回缓存的 URL / 首字母，不挡动画
      }
    }
    void hydrateMeta()
    return () => {
      cancelled = true
      if (coverUrlRef.current) {
        URL.revokeObjectURL(coverUrlRef.current)
        coverUrlRef.current = null
      }
    }
  }, [bookId, cachedBook])

  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) return
    const vw = window.innerWidth || 1184
    const vh = window.innerHeight || 761
    const rect = reduced ? null : measureCardRect(bookId)
    // 书卡被搜索过滤掉 / 滚出视野时：在画面正中原地合上再淡出，不做假飞行
    const fallback = centerBookSize(DEFAULT_ASPECT)
    const card = rect
      ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
      : {
          left: vw / 2 - fallback.width / 2,
          top: vh / 2 - fallback.height / 2,
          width: fallback.width,
          height: fallback.height
        }
    const geometry = bookGeometry(card)
    root.style.setProperty('--bw', `${geometry.cardWidth}px`)
    root.style.setProperty('--bh', `${geometry.cardHeight}px`)
    root.style.setProperty('--book-w', `${geometry.cardWidth}px`)
    // 取整余量交给布局补，替身才能和书卡落在同一个物理像素上（见 lib/book-stage.ts）
    root.style.setProperty('--book-shift-x', `${geometry.shiftX}px`)
    root.style.setProperty('--book-shift-y', `${geometry.shiftY}px`)

    // 合书有两条路：
    //   1. 倒放样式（reverseClose + buildOpen）：舞台淡入盖住阅读页 → open 时间线倒放回书卡；
    //   2. paper：用它自己那条独立编舞（playClose），落位当帧换回真卡片。
    // 量得到书卡（rect）才有 handoff；量不到时替身只能原地收拢/淡出。
    const handoff = Boolean(rect)
    const closeAnims = reduced
      ? []
      : spec.reverseClose && spec.buildOpen
        ? playReverseClose(root, geometry, spec, handoff)
        : spec.playClose
          ? spec.playClose(root, geometry, handoff)
          : []
    let duration = spec.close.total
    if (reduced || closeAnims.length === 0) {
      // 减少动效 / 老 WebView 不支持 WAAPI / 舞台元素缺失：原地淡出收尾
      duration = REDUCED_MS
      fadeRoot(root, duration)
    } else {
      animsRef.current = closeAnims
    }
    // 阅读器什么时候可以撤掉由当前样式的舞台覆盖点决定，不再是写死的 95ms：
    // paper 是纸幕压上来（95ms），倒放样式是舞台淡入完成（= revealFor）
    timersRef.current.push(
      window.setTimeout(markCovered, reduced || closeAnims.length === 0 ? 0 : spec.close.readerCoverMs)
    )
    timersRef.current.push(window.setTimeout(finish, duration + 40))

    return () => {
      for (const timer of timersRef.current) window.clearTimeout(timer)
      timersRef.current = []
      cancelAll(animsRef.current)
      animsRef.current = []
      // StrictMode 会把 effect 跑两遍：标记复位后第二遍才会重新播，
      // 否则合书会变成"书卡一片空白、没有动画"（这一版之前的真实故障）
      doneRef.current = false
      coveredRef.current = false
    }
  }, [bookId, finish, markCovered, reduced, spec])

  const title = book?.title ?? ''
  const Stage = spec.Stage

  return (
    <Stage
      title={title}
      author={book?.author}
      coverSrc={cover}
      theme={fromTheme}
      motion={spec.id}
      phase="close"
      label={title ? `正在合上《${title}》` : '正在回到书架'}
      rootRef={rootRef}
      reduced={reduced}
      passive={passive}
      timing={{
        total: spec.close.total,
        readerCoverMs: spec.close.readerCoverMs,
        landedAt: spec.close.landedAt
      }}
    />
  )
}
