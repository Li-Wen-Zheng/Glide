import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Book, ReaderTheme } from '@core/types'
import { bytesToBlob } from '../lib/foliate'
import { bookGeometry, centerBookSize } from '../lib/book-stage'
import {
  CLOSE_TIMING,
  cancelAll,
  fadeStage,
  playCloseStage,
  readStageElements
} from '../lib/book-motion'
import BookStage from './BookStage'

interface BookClosingProps {
  bookId: string
  cachedBook?: Book
  cachedCoverSrc?: string | null
  fromTheme?: ReaderTheme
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
 * 合书过场：退出阅读页时纸页从满屏收拢、封面合上，再 Q 弹落回书架原位。
 *
 * 它就是 BookOpening 那条时间线的反放（lib/book-motion.ts），
 * 所以"点开时书怎么飞到正中、封面怎么掀开"和"返回时怎么合上、怎么飞回去"
 * 在几何上是同一组数字，不会一边改了另一边忘了。
 *
 * 目标书卡在退出当帧就已挂载（书库恢复滚动位置），因此 useLayoutEffect 里
 * 能直接量到精确矩形，整段动作没有中间停顿。
 */
export default function BookClosing({
  bookId,
  cachedBook,
  cachedCoverSrc,
  fromTheme = 'light',
  onDone
}: BookClosingProps): React.JSX.Element {
  const [book, setBook] = useState<Book | null>(cachedBook ?? null)
  const [cover, setCover] = useState<string | null>(cachedCoverSrc ?? null)

  const rootRef = useRef<HTMLDivElement | null>(null)
  const coverUrlRef = useRef<string | null>(null)
  const animsRef = useRef<Animation[]>([])
  const timersRef = useRef<number[]>([])
  const doneRef = useRef(false)
  const onDoneRef = useRef(onDone)
  onDoneRef.current = onDone
  const reduced = useMemo(
    () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
    []
  )

  const finish = useCallback(() => {
    if (doneRef.current) return
    doneRef.current = true
    onDoneRef.current()
  }, [])

  // 后台补拉元数据（找不到缓存书卡时也要能把书做出来）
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
      if (!cachedCoverSrc && found?.hasCover) {
        try {
          const bytes = await window.api.books.getCover(bookId)
          if (bytes && !cancelled) {
            const url = URL.createObjectURL(bytesToBlob(bytes.bytes, bytes.mime))
            coverUrlRef.current = url
            setCover(url)
          }
        } catch {
          // 没有封面就退回首字母，不挡动画
        }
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
  }, [bookId, cachedBook, cachedCoverSrc])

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

    const els = readStageElements(root)
    let duration = CLOSE_TIMING.total
    if (reduced || !els) {
      duration = REDUCED_MS
      if (els) fadeStage(els, duration)
    } else {
      // 量得到书卡才做「落位当帧换回真卡片」；量不到时书只能原地淡出
      animsRef.current = playCloseStage(els, geometry, Boolean(rect))
    }
    timersRef.current.push(window.setTimeout(finish, duration + 40))

    return () => {
      for (const timer of timersRef.current) window.clearTimeout(timer)
      timersRef.current = []
      cancelAll(animsRef.current)
      animsRef.current = []
      // StrictMode 会把 effect 跑两遍：标记复位后第二遍才会重新播，
      // 否则合书会变成"书卡一片空白、没有动画"（这一版之前的真实故障）
      doneRef.current = false
    }
  }, [bookId, finish, reduced])

  const title = book?.title ?? ''

  return (
    <BookStage
      title={title}
      author={book?.author}
      coverSrc={cover}
      theme={fromTheme}
      label={title ? `正在合上《${title}》` : '正在回到书架'}
      rootRef={rootRef}
      reduced={reduced}
    />
  )
}
