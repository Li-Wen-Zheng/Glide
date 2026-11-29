import { useEffect, useRef, useState } from 'react'
import { BrandMark, Wordmark } from './Brand'
import '../styles/splash.css'

interface SplashProps {
  onDone: () => void
}

/** 停留多久再拉开幕布；太短看不清标识，太长像卡住 */
const HOLD_MS = 1500
/** 上下幕布拉开的时长，要和 splash.css 里的 transition 对上 */
const EXIT_MS = 620
const REDUCED_HOLD_MS = 650
const REDUCED_EXIT_MS = 220

/** 浮尘的位置/大小/延迟全部写死，避免每次启动随机构图不一样 */
const MOTES = [
  { x: 16, y: 28, s: 3, d: 0 },
  { x: 27, y: 68, s: 2, d: 1.4 },
  { x: 43, y: 18, s: 2, d: 2.2 },
  { x: 61, y: 33, s: 3, d: 0.7 },
  { x: 78, y: 63, s: 2, d: 1.9 },
  { x: 86, y: 22, s: 2, d: 2.8 },
  { x: 70, y: 80, s: 2, d: 3.4 }
]

export default function Splash({ onDone }: SplashProps): React.JSX.Element {
  const [leaving, setLeaving] = useState(false)
  const doneRef = useRef(false)
  const leavingRef = useRef(false)
  const onDoneRef = useRef(onDone)
  onDoneRef.current = onDone

  useEffect(() => {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    const hold = reduced ? REDUCED_HOLD_MS : HOLD_MS
    const exit = reduced ? REDUCED_EXIT_MS : EXIT_MS
    const startedAt = Date.now()

    const finish = (): void => {
      if (doneRef.current) return
      doneRef.current = true
      onDoneRef.current()
    }

    const leave = (): void => {
      if (leavingRef.current || doneRef.current) return
      leavingRef.current = true
      setLeaving(true)
      window.setTimeout(finish, exit)
    }

    const skip = (): void => {
      // 刚出现就误触跳过，会看不清品牌；350ms 之后再接受
      if (Date.now() - startedAt < 350) return
      leave()
    }

    const timer = window.setTimeout(leave, hold)
    window.addEventListener('pointerdown', skip)
    window.addEventListener('keydown', skip)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('pointerdown', skip)
      window.removeEventListener('keydown', skip)
    }
  }, [])

  return (
    <div className={`splash${leaving ? ' splash--leaving' : ''}`} role="presentation">
      <div className="splash__half splash__half--top" />
      <div className="splash__half splash__half--bottom" />

      <div className="splash__ambient" aria-hidden="true">
        <span className="splash__motes">
          {MOTES.map((mote, index) => (
            <i
              key={index}
              style={
                {
                  '--x': `${mote.x}%`,
                  '--y': `${mote.y}%`,
                  '--s': `${mote.s}px`,
                  '--d': `${mote.d}s`
                } as React.CSSProperties
              }
            />
          ))}
        </span>
      </div>

      <div className="splash__content">
        <div className="splash__mark">
          <BrandMark size={112} variant="line" animated />
        </div>
        <Wordmark tone="dark" size="lg" />
        <p className="splash__tagline">在文字里，遇见另一个世界</p>
        <div className="splash__progress" aria-hidden="true">
          <span />
        </div>
        <p className="splash__hint">正在整理书页 · 点击任意处进入</p>
      </div>

      <span className="splash__seam" aria-hidden="true" />
    </div>
  )
}
