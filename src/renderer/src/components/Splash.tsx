import { useEffect, useRef, useState } from 'react'
import { BrandMark, Wordmark } from './Brand'
import '../styles/splash.css'

interface SplashProps {
  onLeaving?: () => void
  onDone: () => void
}

/**
 * 深墨起手 → 书页唤醒 → 暖纸光晕铺满整屏 → 书库从中浮出。
 * 总时长约 1.48s（停留 920ms + 退场 560ms），支持 200ms 后点按或按键跳过。
 */
const HOLD_MS = 880
const EXIT_MS = 560
const REDUCED_HOLD_MS = 260
const REDUCED_EXIT_MS = 160
const SKIP_AFTER_MS = 200

export default function Splash({ onLeaving, onDone }: SplashProps): React.JSX.Element {
  const [leaving, setLeaving] = useState(false)
  const doneRef = useRef(false)
  const leavingRef = useRef(false)
  const onLeavingRef = useRef(onLeaving)
  const onDoneRef = useRef(onDone)
  onLeavingRef.current = onLeaving
  onDoneRef.current = onDone

  useEffect(() => {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    const hold = reduced ? REDUCED_HOLD_MS : HOLD_MS
    const exit = reduced ? REDUCED_EXIT_MS : EXIT_MS
    const startedAt = Date.now()
    let exitTimer = 0

    const finish = (): void => {
      if (doneRef.current) return
      doneRef.current = true
      onDoneRef.current()
    }

    const leave = (): void => {
      if (leavingRef.current || doneRef.current) return
      leavingRef.current = true
      setLeaving(true)
      onLeavingRef.current?.()
      exitTimer = window.setTimeout(finish, exit)
    }

    const skip = (): void => {
      if (Date.now() - startedAt < SKIP_AFTER_MS) return
      leave()
    }

    const timer = window.setTimeout(leave, hold)
    window.addEventListener('pointerdown', skip)
    window.addEventListener('keydown', skip)
    return () => {
      window.clearTimeout(timer)
      if (exitTimer) window.clearTimeout(exitTimer)
      window.removeEventListener('pointerdown', skip)
      window.removeEventListener('keydown', skip)
    }
  }, [])

  return (
    <div className={`splash${leaving ? ' splash--leaving' : ''}`} role="presentation">
      <div className="splash__backdrop" aria-hidden="true" />
      <div className="splash__drift" aria-hidden="true" />
      <div className="splash__aura" aria-hidden="true" />
      <div className="splash__paper" aria-hidden="true" />
      <div className="splash__content">
        <div className="splash__mark">
          <span className="splash__ring" aria-hidden="true" />
          <BrandMark size={132} variant="line" animated />
        </div>
        <div className="splash__word">
          <Wordmark tone="dark" size="lg" />
        </div>
      </div>
      <div className="splash__grain" aria-hidden="true" />
    </div>
  )
}
