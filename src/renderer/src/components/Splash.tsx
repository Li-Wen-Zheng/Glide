import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { BrandMark } from './Brand'
import { prefersReducedMotion } from '../lib/reduced-motion'
import '../styles/splash.css'

interface SplashProps {
  onLeaving?: () => void
  onDone: () => void
}

/**
 * 星河溯源（Celestial Trace）开屏动画：
 * 深蓝夜空 + 天文制图弧线 → Canvas 金色星尘沿溯源河道上升 → 书页展开点亮山巅四芒星
 * → 衬线字标逐字浮现 → 星芒光圈门扉绽开进入书库。
 * 总时长约 1.84s（停留 1280ms + 退场 560ms），支持 200ms 后点按或按键跳过。
 *
 * 性能约束：退场阶段与书库 .app--splash-revealing 同时运行，因此退场立即停掉 Canvas rAF，
 * 且全程仅使用 compositor-only 的 transform / opacity（禁用全屏 filter / shadowBlur / mix-blend-mode）。
 */
const HOLD_MS = 1280
const EXIT_MS = 560
const REDUCED_HOLD_MS = 260
const REDUCED_EXIT_MS = 160
const SKIP_AFTER_MS = 200

const BRAND_LETTERS = ['G', 'l', 'i', 'd', 'e'] as const

interface StarParticle {
  x: number
  y: number
  r: number
  phase: number
  warm: boolean
}

interface MoteParticle {
  t: number
  spread: number
  r: number
  spd: number
}

/** 预烘焙单张 32×32 暖金微尘贴图，替代昂贵的 ctx.shadowBlur */
function createMoteSprite(): HTMLCanvasElement {
  const size = 32
  const sprite = document.createElement('canvas')
  sprite.width = size
  sprite.height = size
  const sctx = sprite.getContext('2d')
  if (sctx) {
    const half = size / 2
    const grad = sctx.createRadialGradient(half, half, 0, half, half, half)
    grad.addColorStop(0, 'rgba(255, 248, 220, 1)')
    grad.addColorStop(0.28, 'rgba(255, 224, 134, 0.85)')
    grad.addColorStop(0.62, 'rgba(246, 198, 92, 0.28)')
    grad.addColorStop(1, 'rgba(246, 198, 92, 0)')
    sctx.fillStyle = grad
    sctx.fillRect(0, 0, size, size)
  }
  return sprite
}

export default function Splash({ onLeaving, onDone }: SplashProps): React.JSX.Element {
  const [leaving, setLeaving] = useState(false)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const doneRef = useRef(false)
  const leavingRef = useRef(false)
  const stopCanvasRef = useRef<(() => void) | null>(null)
  const onLeavingRef = useRef(onLeaving)
  const onDoneRef = useRef(onDone)
  onLeavingRef.current = onLeaving
  onDoneRef.current = onDone

  useEffect(() => {
    const reduced = prefersReducedMotion()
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
      // 退场瞬间冻结星尘帧并停掉 Canvas 重绘，把 GPU 带宽完整让给退场与书库入场
      stopCanvasRef.current?.()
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

  useEffect(() => {
    if (prefersReducedMotion()) return
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const moteSprite = createMoteSprite()

    const stars: StarParticle[] = Array.from({ length: 42 }, () => ({
      x: Math.random(),
      y: Math.random(),
      r: 0.6 + Math.random() * 1.25,
      phase: Math.random() * Math.PI * 2,
      warm: Math.random() > 0.35
    }))

    const motes: MoteParticle[] = Array.from({ length: 24 }, (_, i) => ({
      t: -0.15 - (i / 24) * 0.78,
      spread: (Math.random() - 0.5) * 26,
      r: 1.1 + Math.random() * 1.9,
      spd: 0.44 + Math.random() * 0.32
    }))

    let width = 0
    let height = 0

    const resize = (): void => {
      const rect = canvas.getBoundingClientRect()
      width = Math.max(1, rect.width)
      height = Math.max(1, rect.height)
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
      canvas.width = Math.floor(width * dpr)
      canvas.height = Math.floor(height * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }

    resize()
    window.addEventListener('resize', resize)

    const start = performance.now()
    let rafId = 0
    let stopped = false

    const stopLoop = (): void => {
      if (stopped) return
      stopped = true
      if (rafId) {
        window.cancelAnimationFrame(rafId)
        rafId = 0
      }
    }
    stopCanvasRef.current = stopLoop

    const tick = (now: number): void => {
      if (stopped) return
      const tSec = (now - start) / 1000
      ctx.clearRect(0, 0, width, height)

      // 静谧星空微烁
      const starAlpha = Math.min(1, tSec / 0.5)
      for (const s of stars) {
        const twinkle = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(tSec * 2.4 + s.phase))
        ctx.fillStyle = s.warm
          ? `rgba(255, 234, 180, ${0.44 * twinkle * starAlpha})`
          : `rgba(198, 220, 255, ${0.34 * twinkle * starAlpha})`
        ctx.beginPath()
        ctx.arc(s.x * width, s.y * height, s.r, 0, Math.PI * 2)
        ctx.fill()
      }

      // 溯源金色星尘：用预烘焙发光贴图绘制，零 shadowBlur 开销
      const cx = width * 0.5
      const yBot = height * 0.64
      const yTop = height * 0.29
      const swayScale = Math.min(width * 0.032, 34)
      const spreadScale = Math.min(width / 900, 1.3)

      for (const m of motes) {
        const p = m.t + tSec * m.spd * 0.68
        if (p < 0 || p > 1.05) continue
        const env = Math.sin(Math.min(1, p) * Math.PI)
        const sway = Math.sin(p * Math.PI * 2.1) * swayScale * (1 - p * 0.55)
        const px = cx + sway + m.spread * (1 - p * 0.7) * spreadScale
        const py = yBot + (yTop - yBot) * p
        const drawSize = m.r * (1 - p * 0.25) * 6.4
        ctx.globalAlpha = 0.9 * env
        ctx.drawImage(moteSprite, px - drawSize * 0.5, py - drawSize * 0.5, drawSize, drawSize)
      }
      ctx.globalAlpha = 1

      rafId = window.requestAnimationFrame(tick)
    }

    rafId = window.requestAnimationFrame(tick)

    return () => {
      stopLoop()
      stopCanvasRef.current = null
      window.removeEventListener('resize', resize)
    }
  }, [])

  return (
    <div className={`splash${leaving ? ' splash--leaving' : ''}`} role="presentation">
      <div className="splash__backdrop" aria-hidden="true" />
      <canvas ref={canvasRef} className="splash__canvas" aria-hidden="true" />
      <svg
        className="splash__guides"
        viewBox="0 0 800 500"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
      >
        <circle className="splash__guide-arc" cx="400" cy="214" r="146" />
        <circle className="splash__guide-arc splash__guide-arc--dashed" cx="400" cy="214" r="200" />
        <line className="splash__guide-line" x1="150" y1="214" x2="650" y2="214" />
      </svg>
      <div className="splash__drift" aria-hidden="true" />
      <div className="splash__aura" aria-hidden="true" />
      <div className="splash__content">
        <div className="splash__mark">
          <span className="splash__flare" aria-hidden="true" />
          <BrandMark size={152} variant="line" animated />
        </div>
        <div className="splash__word">
          <div className="splash__en">
            {BRAND_LETTERS.map((ch, idx) => (
              <span
                key={idx}
                className="splash__char"
                style={{ '--char-i': idx } as CSSProperties}
              >
                {ch}
              </span>
            ))}
          </div>
          <span className="splash__rule" aria-hidden="true" />
          <div className="splash__zh">通阅溯源</div>
        </div>
      </div>
      <div className="splash__iris-ring" aria-hidden="true" />
    </div>
  )
}
