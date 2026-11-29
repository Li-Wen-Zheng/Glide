import { useCallback, useEffect, useRef, useState } from 'react'
import type { BookMotion, ReaderTheme } from '@core/types'
import { BOOK_MOTION_ORDER, BOOK_MOTION_SPECS } from '../lib/book-motion'
import BookMotionPreview from './BookMotionPreview'
import { Icon } from './Icon'
import '../styles/settings.css'

interface BookMotionPickerProps {
  selected: BookMotion
  theme: ReaderTheme
  reduced: boolean
  /** 本次弹窗会话是否还没自动播过；由 SettingsDialog 记着，切回来不重复播 */
  autoPlay: boolean
  onAutoPlayed: () => void
  onSelect: (motion: BookMotion) => void
}

interface PreviewState {
  id: BookMotion
  nonce: number
}

/**
 * 开合样式卡片。
 *
 * 一套样式同时决定开书和合书（合书是开书的倒放），所以这里只有一组卡片，
 * 不再分开选。试看同一时刻只播一个：点/悬停新卡片会直接接管，旧预览的
 * playing 变 false，它自己的 effect cleanup 会取消动画与定时器，不会出现
 * 两本书同时飞。鼠标进入延迟 140ms——只是从卡片上扫过去不该触发一段动画。
 */
export default function BookMotionPicker({
  selected,
  theme,
  reduced,
  autoPlay,
  onAutoPlayed,
  onSelect
}: BookMotionPickerProps): React.JSX.Element {
  const [preview, setPreview] = useState<PreviewState | null>(null)
  const hoverTimerRef = useRef<number | null>(null)
  const autoTimerRef = useRef<number | null>(null)
  const autoDoneRef = useRef(false)
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  const onAutoPlayedRef = useRef(onAutoPlayed)
  onAutoPlayedRef.current = onAutoPlayed

  const clearHoverTimer = (): void => {
    if (hoverTimerRef.current) {
      window.clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
  }

  const startPreview = useCallback(
    (id: BookMotion, force = false): void => {
      if (reduced) return
      clearHoverTimer()
      if (autoTimerRef.current) {
        window.clearTimeout(autoTimerRef.current)
        autoTimerRef.current = null
      }
      setPreview((prev) =>
        prev?.id === id && !force ? prev : { id, nonce: (prev?.nonce ?? 0) + 1 }
      )
    },
    [reduced]
  )

  const schedulePreview = useCallback(
    (id: BookMotion): void => {
      if (reduced) return
      clearHoverTimer()
      hoverTimerRef.current = window.setTimeout(() => {
        hoverTimerRef.current = null
        startPreview(id)
      }, 140)
    },
    [reduced, startPreview]
  )

  // 首次进入界面页自动播一次；同一弹窗会话里切走再回来不重播。
  // 用 ref 读 selected，避免用户改选后 effect 重跑又自动播一次。
  useEffect(() => {
    if (!autoPlay || autoDoneRef.current) return
    autoDoneRef.current = true
    onAutoPlayedRef.current()
    if (reduced) return
    autoTimerRef.current = window.setTimeout(() => {
      autoTimerRef.current = null
      startPreview(selectedRef.current, true)
    }, 450)
  }, [autoPlay, reduced, startPreview])

  useEffect(
    () => () => {
      if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current)
      if (autoTimerRef.current) window.clearTimeout(autoTimerRef.current)
    },
    []
  )

  return (
    <div className="motion-list">
      {BOOK_MOTION_ORDER.map((id) => {
        const spec = BOOK_MOTION_SPECS[id]
        const text = spec.text
        const isSelected = selected === id
        return (
          <label
            key={id}
            className={`motion-card${isSelected ? ' is-selected' : ''}`}
            data-motion={id}
            onMouseEnter={() => schedulePreview(id)}
            onMouseLeave={clearHoverTimer}
            onFocus={() => startPreview(id)}
            onClick={(event) => {
              // 卡片可能在滚动区下方：先让它进入视野，再播试看
              event.currentTarget.scrollIntoView({
                block: 'nearest',
                behavior: reduced ? 'auto' : 'smooth'
              })
              startPreview(id, true)
            }}
          >
            <input
              className="motion-card__radio"
              type="radio"
              name="ayreader-book-motion"
              value={id}
              checked={isSelected}
              onChange={() => onSelect(id)}
            />

            <BookMotionPreview
              motion={id}
              theme={theme}
              reduced={reduced}
              playing={preview?.id === id}
              playToken={preview?.id === id ? preview.nonce : 0}
              onDone={() => setPreview((prev) => (prev?.id === id ? null : prev))}
            />

            <div className="motion-card__body">
              <div className="motion-card__title-row">
                <span className="motion-card__name">{spec.name}</span>
                {id === 'paper' && <span className="motion-card__badge">默认</span>}
                <span className="motion-card__duration">{text.durationLabel}</span>
              </div>
              <p className="motion-card__tagline">{text.tagline}</p>
              <p className="motion-card__desc">{text.description}</p>
              <span className="motion-card__hint">
                {reduced ? '减少动态效果已开启，试看保持静态' : '悬停或点击试看整套开合'}
              </span>
            </div>

            <span className="motion-card__check" aria-hidden="true">
              <Icon name="check" size={12} />
            </span>
          </label>
        )
      })}
    </div>
  )
}
