import { clamp } from '@core/utils'

/**
 * 开书 / 合书画布动效（「墨染」ink / 「穿页」dive）共用的基础设施：
 * 主题色彩解析、伪随机生成器、DOM/Canvas 工具、封面截取与 WAAPI 轨道构建。
 */

export type Rgb = [number, number, number]
export type StageMotionTheme = 'light' | 'sepia' | 'dark'

export interface MotionRectScene {
  viewport: { width: number; height: number }
  card: { left: number; top: number; width: number; height: number }
  coverSrc: string | null
  title: string
}

export interface MotionTrackKey {
  t: number
  props: Keyframe
  easing?: string
}

export function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t)
  ]
}

export function rgbaStr(rgb: Rgb, alpha: number): string {
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`
}

export function rgbChannels(rgb: Rgb): string {
  return `${rgb[0]} ${rgb[1]} ${rgb[2]}`
}

export function parseRgb(raw: string): Rgb | null {
  const value = raw.trim().toLowerCase()
  if (!value || value === 'transparent' || value === 'none' || value === 'initial') return null
  if (value.startsWith('#')) {
    const hex = value.slice(1)
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16)
      const g = parseInt(hex[1] + hex[1], 16)
      const b = parseInt(hex[2] + hex[2], 16)
      return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : [r, g, b]
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16)
      const g = parseInt(hex.slice(2, 4), 16)
      const b = parseInt(hex.slice(4, 6), 16)
      return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : [r, g, b]
    }
    return null
  }
  const match = value.match(/^rgba?\(([^)]+)\)$/)
  if (match) {
    const parts = match[1].split(/[,/\s]+/).filter((part) => part !== '')
    if (parts.length >= 3) {
      const out: number[] = []
      for (let i = 0; i < 3; i += 1) {
        const piece = parts[i]
        const num = piece.includes('%') ? (parseFloat(piece) * 255) / 100 : parseFloat(piece)
        if (Number.isNaN(num)) return null
        out.push(Math.round(clamp(num, 0, 255)))
      }
      return [out[0], out[1], out[2]]
    }
  }
  return null
}

export function readStageTheme(root: HTMLElement): StageMotionTheme {
  if (root.classList.contains('book-stage--theme-dark')) return 'dark'
  if (root.classList.contains('book-stage--theme-sepia')) return 'sepia'
  return 'light'
}

export function readCssRgbToken(style: CSSStyleDeclaration, name: string, fallback: Rgb): Rgb {
  return parseRgb(style.getPropertyValue(name)) ?? fallback
}

export function makeCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  return canvas
}

export function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  return canvas.getContext('2d')
}

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function createDiv(className: string): HTMLDivElement {
  const el = document.createElement('div')
  el.className = className
  return el
}

export function addDiv(parent: HTMLElement, className: string): HTMLDivElement {
  const el = createDiv(className)
  parent.appendChild(el)
  return el
}

export function mergeMotionScene<T extends MotionRectScene>(
  primary: T | null,
  cached: T | null,
  fallback: () => T
): T {
  if (!primary) return cached ?? fallback()
  if (!cached) return primary
  return {
    ...primary,
    coverSrc: primary.coverSrc ?? cached.coverSrc,
    title: primary.title || cached.title
  }
}

/** 按 object-fit: cover 比例将图像源画入指定 canvas。 */
export function drawCoverToCanvas(
  canvas: HTMLCanvasElement,
  source: CanvasImageSource,
  sourceW: number,
  sourceH: number
): boolean {
  const ctx = context2d(canvas)
  if (!ctx || sourceW < 1 || sourceH < 1) return false
  try {
    const fit = Math.max(canvas.width / sourceW, canvas.height / sourceH)
    const drawW = sourceW * fit
    const drawH = sourceH * fit
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(source, (canvas.width - drawW) / 2, (canvas.height - drawH) / 2, drawW, drawH)
    return true
  } catch {
    return false
  }
}

/** 从真实书卡已 decode 的 `<img>` 直接绘出封面替身，保证首帧不闪缺。 */
export function captureCoverCanvasFromDom(
  root: HTMLElement,
  targetW: number,
  targetH: number
): HTMLCanvasElement | null {
  const doc = root.ownerDocument
  const candidates = doc.querySelectorAll<HTMLImageElement>(
    '.book-card.is-opening img.book-cover, .book-card.is-closing img.book-cover'
  )
  for (const img of Array.from(candidates)) {
    if (!img.complete || !img.naturalWidth || !img.naturalHeight) continue
    const canvas = makeCanvas(targetW, targetH)
    if (drawCoverToCanvas(canvas, img, img.naturalWidth, img.naturalHeight)) return canvas
  }
  return null
}

/** 统一 WAAPI 时间轴轨道创建：总长固定、delay=0、创建即 pause 在 0，便于任意整条倒放。 */
export function createWaapiTrack(
  anims: Animation[],
  el: Element | null,
  keys: MotionTrackKey[],
  totalMs: number
): Animation | null {
  if (!el) return null
  const target = el as HTMLElement
  if (typeof target.animate !== 'function' || !keys.length) return null
  const frames: Keyframe[] = keys.map((key, index) => {
    const frame: Keyframe = {
      offset: clamp(key.t / totalMs, 0, 1),
      ...key.props
    }
    if (index < keys.length - 1 && key.easing) frame.easing = key.easing
    return frame
  })
  if (frames[frames.length - 1].offset !== 1) {
    const last = keys[keys.length - 1]
    frames.push({ offset: 1, ...last.props })
  }
  const animation = target.animate(frames, {
    duration: totalMs,
    delay: 0,
    easing: 'linear',
    fill: 'both'
  })
  animation.pause()
  animation.currentTime = 0
  anims.push(animation)
  return animation
}
