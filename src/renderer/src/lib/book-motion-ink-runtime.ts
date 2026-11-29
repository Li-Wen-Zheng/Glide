/**
 * 开书 / 合书样式 ·「墨染」(ink) —— 可倒放的入场时间线 runtime
 *
 * 设计要点（与 task-6 revision 3 对齐）：
 *   - 只做一条 OPEN 时间线：0 → 620ms，终点「整屏不透明纸面 + 墨全部退净」。
 *   - 合书 = 这条时间线的倒放：调用方把 buildInkOpen() 返回的所有动画
 *     seek 到 INK_OPEN_TOTAL 再 playbackRate = -1 播放，画面就从纸倒回书卡。
 *     因此这里**所有动画都必须是 duration = 620ms、delay = 0** 的同一条时间轴，
 *     不能把"晚开始"写成 delay，否则倒放时各层会从各自终点开始、节拍错乱。
 *   - buildInkOpen() 创建动画后立刻 pause()，绝不先闪播；调用方决定正放/倒放。
 *   - 所有可见状态变化都在 WAAPI 关键帧里（只动 transform / opacity），
 *     没有 setTimeout 改可见属性；定时器只用于 unmount 清理与纹理缓存回收。
 *   - 尺寸全部从传入的 scene 推：不读 window.innerWidth / innerHeight / matchMedia；
 *     主题从 root 的 .book-stage--theme-* 与 --s-* CSS 变量解析。
 *
 * 结构（全部 canvas 预渲染位图，加载期烘一次）：
 *   - 墨 = 5 张整屏墨迹阶段图（覆盖 18/45/72/92/100%），按 84/148/214/278/338ms
 *     交叉淡入；后一张几乎盖满时前一张淡出，任一时刻屏幕上最多 2~3 张整屏墨迹。
 *   - 纸 = 3 张整屏纸面阶段图（30/65/100%），380/448/508ms 交叉淡入；
 *     100% 那张颜色 = 阅读页纸色，终点帧与阅读页同色。
 *   - 雾：2 张低透明度淡墨云，只在洗纸段出现，620ms 前淡净。
 *   - 封面替身：预解码 canvas（优先从真实书卡里已 decode 的 <img> 直接画），
 *     第 0 帧与 Scene.card 像素级重合。
 */

/* ==========================================================================
 * 0. 类型 / 时间钩子
 * ========================================================================== */

export interface InkViewport {
  width: number
  height: number
}

export interface InkCard {
  left: number
  top: number
  width: number
  height: number
}

/** 舞台需要的全部输入；viewport / card 由调用方按同一份几何算好传进来 */
export interface InkScene {
  viewport: InkViewport
  card: InkCard
  coverSrc: string | null
  title: string
}

/** 与真实应用 BookGeometry 结构兼容的最小几何输入（不 import，避免环形依赖） */
export interface InkGeometryInput {
  vw: number
  vh: number
  cardLeft: number
  cardTop: number
  cardWidth: number
  cardHeight: number
}

/** 入场时间线总长 = filledAt：调用方在这一刻切路由 / 揭幕 */
export const INK_OPEN_TOTAL = 620
/** 入场总长（同上，语义别名，供注册表 timing 直接用） */
export const INK_OPEN_FILLED_AT = INK_OPEN_TOTAL
/** 阅读器就绪后的揭幕时长（由 BookOpening 统一淡掉根节点） */
export const INK_REVEAL_FOR = 180

const DESIGN_W = 1184
const DESIGN_H = 761
const DEFAULT_CARD_W = 170
const DEFAULT_CARD_H = 255

/* ==========================================================================
 * 1. 颜色 / 主题
 * ========================================================================== */

type Rgb = [number, number, number]

interface InkPalette {
  theme: InkTheme
  dark: boolean
  ink: Rgb
  ink2: Rgb
  ink3: Rgb
  paper: Rgb
  paper2: Rgb
  gold: Rgb
  vermilion: Rgb
  line: Rgb
  warm: Rgb
  brown: Rgb
}

type InkTheme = 'light' | 'sepia' | 'dark'

const FALLBACK_TOKENS: Record<
  InkTheme,
  { ink: Rgb; paper: Rgb; paper2: Rgb; gold: Rgb; vermilion: Rgb }
> = {
  light: {
    ink: [32, 36, 46],
    paper: [251, 247, 239],
    paper2: [245, 239, 227],
    gold: [217, 164, 65],
    vermilion: [169, 79, 43]
  },
  sepia: {
    ink: [69, 54, 40],
    paper: [243, 231, 209],
    paper2: [236, 223, 198],
    gold: [169, 118, 31],
    vermilion: [154, 79, 38]
  },
  dark: {
    ink: [5, 7, 12],
    paper: [20, 22, 27],
    paper2: [14, 16, 20],
    gold: [217, 164, 65],
    vermilion: [224, 160, 111]
  }
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t)
  ]
}

function rgbaStr(rgb: Rgb, alpha: number): string {
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`
}

function channels(rgb: Rgb): string {
  return `${rgb[0]} ${rgb[1]} ${rgb[2]}`
}

function parseRgb(raw: string): Rgb | null {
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
        const num = piece.includes('%')
          ? (parseFloat(piece) * 255) / 100
          : parseFloat(piece)
        if (Number.isNaN(num)) return null
        out.push(Math.round(clamp(num, 0, 255)))
      }
      return [out[0], out[1], out[2]]
    }
  }
  return null
}

function readTheme(root: HTMLElement): InkTheme {
  if (root.classList.contains('book-stage--theme-dark')) return 'dark'
  if (root.classList.contains('book-stage--theme-sepia')) return 'sepia'
  return 'light'
}

function readToken(style: CSSStyleDeclaration, name: string, fallback: Rgb): Rgb {
  const parsed = parseRgb(style.getPropertyValue(name))
  return parsed ?? fallback
}

interface TokenSet {
  ink: Rgb
  paper: Rgb
  paper2: Rgb
  gold: Rgb
  vermilion: Rgb
}

function buildPalette(theme: InkTheme, tokens: TokenSet): InkPalette {
  const { ink, paper, paper2, gold, vermilion } = tokens
  const dark = theme === 'dark'
  return {
    theme,
    dark,
    ink,
    ink2: mix(ink, paper, dark ? 0.18 : 0.14),
    ink3: mix(ink, [0, 0, 0], 0.42),
    paper,
    paper2,
    gold,
    vermilion,
    line: mix(gold, ink, 0.28),
    warm: mix(paper, gold, 0.22),
    brown: mix(ink, gold, 0.16)
  }
}

function paletteFromFallback(theme: InkTheme): InkPalette {
  return buildPalette(theme, FALLBACK_TOKENS[theme])
}

function resolvePalette(root: HTMLElement): InkPalette {
  const theme = readTheme(root)
  const fallback = FALLBACK_TOKENS[theme]
  const style = getComputedStyle(root)
  return buildPalette(theme, {
    ink: readToken(style, '--s-ink', fallback.ink),
    paper: readToken(style, '--s-paper', fallback.paper),
    paper2: readToken(style, '--s-paper2', fallback.paper2),
    gold: readToken(style, '--s-gold', fallback.gold),
    vermilion: readToken(style, '--s-vermilion', fallback.vermilion)
  })
}

function applyPaletteVar(mount: HTMLElement, palette: InkPalette): void {
  mount.style.setProperty('--s-ink-rgb', channels(palette.ink))
  mount.style.setProperty('--s-ink2-rgb', channels(palette.ink2))
  mount.style.setProperty('--s-ink3-rgb', channels(palette.ink3))
  mount.style.setProperty('--s-paper-rgb', channels(palette.paper))
  mount.style.setProperty('--s-paper2-rgb', channels(palette.paper2))
  mount.style.setProperty('--s-gold-rgb', channels(palette.gold))
  mount.style.setProperty('--s-vermilion-rgb', channels(palette.vermilion))
  mount.style.setProperty('--s-line-rgb', channels(palette.line))
}

/* ==========================================================================
 * 2. 位图预渲染（模块级按主题缓存，unmount 时按引用计数延迟释放）
 * ========================================================================== */

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(w))
  canvas.height = Math.max(1, Math.round(h))
  return canvas
}

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  return canvas.getContext('2d')
}

/** 椭圆径向渐变：cx/cy 是画布比例；fx/fy 是「半宽的倍数」（1 = 到画布边缘） */
function inkEllipse(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  cx: number,
  cy: number,
  fx: number,
  fy: number,
  rot: number,
  stops: Array<[number, string]>
): void {
  ctx.save()
  ctx.translate(cx * w, cy * h)
  if (rot) ctx.rotate(rot)
  ctx.scale(Math.max(0.0001, (fx * w) / 2), Math.max(0.0001, (fy * h) / 2))
  const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
  for (const [offset, color] of stops) gradient.addColorStop(offset, color)
  ctx.fillStyle = gradient
  ctx.beginPath()
  ctx.arc(0, 0, 1, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return (): number => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 低频纸纤维：稀疏长弧线，避免高密度 1px 纹理（截图 / JPEG 友好） */
function drawFibers(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  color: Rgb,
  alpha: number,
  count: number,
  seed: number
): void {
  const rnd = mulberry32(seed)
  ctx.save()
  ctx.strokeStyle = rgbaStr(color, alpha)
  ctx.lineWidth = 1
  ctx.beginPath()
  for (let i = 0; i < count; i += 1) {
    const x = rnd() * w
    const y = rnd() * h
    const len = (0.06 + rnd() * 0.26) * w
    const angle = -0.22 + (rnd() - 0.5) * 0.7
    const bend = (rnd() - 0.5) * len * 0.45
    const x2 = x + Math.cos(angle) * len
    const y2 = y + Math.sin(angle) * len
    ctx.moveTo(x, y)
    ctx.quadraticCurveTo(
      (x + x2) / 2 - Math.sin(angle) * bend,
      (y + y2) / 2 + Math.cos(angle) * bend,
      x2,
      y2
    )
  }
  ctx.stroke()
  ctx.restore()
}

/** 不规则闭合轮廓：多频正弦扰动 + 随机抖动，保证不是圆 */
function wobblyPath(
  w: number,
  h: number,
  cx: number,
  cy: number,
  radius: number,
  aspect: number,
  seed: number,
  points: number,
  amplitude: number
): Path2D {
  const rnd = mulberry32(Math.imul(seed, 2654435761))
  const p1 = rnd() * Math.PI * 2
  const p2 = rnd() * Math.PI * 2
  const p3 = rnd() * Math.PI * 2
  const path = new Path2D()
  for (let i = 0; i <= points; i += 1) {
    const angle = (i / points) * Math.PI * 2
    const wobble =
      1 +
      amplitude *
        (Math.sin(angle * 3 + p1) * 0.5 +
          Math.sin(angle * 5 + p2) * 0.3 +
          Math.sin(angle * 9 + p3) * 0.2) +
      (rnd() - 0.5) * 0.24
    const r = radius * Math.max(0.35, wobble)
    const x = cx + Math.cos(angle) * r
    const y = cy + Math.sin(angle) * r * aspect
    if (i === 0) path.moveTo(x, y)
    else path.lineTo(x, y)
  }
  path.closePath()
  return path
}

/** 沿一圈随机方向甩出的椭圆斑，让轮廓有凸起 */
function drawSatellites(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  cx: number,
  cy: number,
  radius: number,
  seed: number,
  count: number,
  tone: Rgb,
  alpha: number,
  aspect: number
): void {
  const rnd = mulberry32(seed * 40503 + 17)
  for (let i = 0; i < count; i += 1) {
    const angle = rnd() * Math.PI * 2
    const dist = radius * (0.35 + rnd() * 0.55)
    const r = radius * (0.16 + rnd() * 0.34)
    const sx = cx + Math.cos(angle) * dist
    const sy = cy + Math.sin(angle) * dist * aspect
    inkEllipse(ctx, w, h, sx / w, sy / h, (r * 2) / w, (r * 2 * (0.7 + rnd() * 0.5)) / h, rnd() * 1.2 - 0.6, [
      [0, rgbaStr(tone, alpha)],
      [0.52, rgbaStr(tone, alpha * 0.8)],
      [0.78, rgbaStr(tone, alpha * 0.35)],
      [1, rgbaStr(tone, 0)]
    ])
  }
}

interface StageSpec {
  cover: number
  seed: number
  splat: number
  streak: number
}

const STAGE_SPECS: StageSpec[] = [
  { cover: 0.18, seed: 11, splat: 7, streak: 3 },
  { cover: 0.45, seed: 23, splat: 9, streak: 4 },
  { cover: 0.72, seed: 37, splat: 10, streak: 5 },
  { cover: 0.92, seed: 53, splat: 11, streak: 5 },
  { cover: 1.0, seed: 71, splat: 8, streak: 5 }
]

/**
 * 一整屏的墨迹阶段图。墨心 = 画布中心（元素以书卡中心定位、尺寸决定铺多大）。
 * 轮廓 = 多频扰动墨心 + 甩出的墨团 + 飞溅点 + 干笔刷痕（canvas blur 只在烘焙时用一次）；
 * 内部 = 深墨 / 主墨 / 淡墨 / 暖褐 + 涡纹 + 飞白。
 */
function drawInkStage(
  canvas: HTMLCanvasElement,
  palette: InkPalette,
  spec: StageSpec,
  index: number,
  fullBleed = false
): void {
  const ctx = context2d(canvas)
  if (!ctx) return
  const w = canvas.width
  const h = canvas.height
  const rnd = mulberry32(spec.seed * 7919)
  const ox = w / 2
  const oy = h / 2
  const dark = palette.dark
  const { ink, ink2, ink3, paper, brown } = palette
  const radius = fullBleed ? w * 0.52 : w * 0.41

  // 整屏全幅墨底：先铺满不透明墨色，保证这一层任何时刻都能盖住全屏
  if (fullBleed) {
    const field = ctx.createLinearGradient(0, 0, w, h)
    field.addColorStop(0, rgbaStr(ink2, 1))
    field.addColorStop(0.5, rgbaStr(ink, 1))
    field.addColorStop(1, rgbaStr(ink3, 1))
    ctx.fillStyle = field
    ctx.fillRect(0, 0, w, h)
  }

  const mainPath = wobblyPath(w, h, ox, oy, radius, 0.78, spec.seed, 128, 0.22)

  // ---- 1. 软边轮廓底：主团 + 甩出的墨团，blur 晕开 ----
  ctx.save()
  try {
    ctx.filter = `blur(${Math.max(2, radius * 0.035).toFixed(1)}px)`
  } catch {
    /* 个别环境不支持 canvas filter：直接画 */
  }
  const base = ctx.createRadialGradient(ox, oy, radius * 0.05, ox, oy, radius * 1.12)
  base.addColorStop(0, rgbaStr(ink2, dark ? 0.95 : 0.96))
  base.addColorStop(0.4, rgbaStr(ink, 0.97))
  base.addColorStop(0.72, rgbaStr(ink3, 0.96))
  base.addColorStop(1, rgbaStr(ink3, 0.9))
  ctx.fillStyle = base
  ctx.fill(mainPath)
  drawSatellites(ctx, w, h, ox, oy, radius, spec.seed, 5 + (spec.splat >> 2), ink, 0.92, 0.8)
  drawSatellites(ctx, w, h, ox, oy, radius * 0.72, spec.seed + 3, 3, ink2, 0.55, 0.8)
  ctx.restore()

  // ---- 2. 内部层次（裁剪在墨心轮廓里） ----
  ctx.save()
  ctx.clip(mainPath)
  for (let c = 0; c < 3; c += 1) {
    const cx = ox + (rnd() - 0.5) * radius * 1.1
    const cy = oy + (rnd() - 0.5) * radius * 0.9
    const rr = radius * (0.3 + rnd() * 0.42)
    inkEllipse(ctx, w, h, cx / w, cy / h, (rr * 2) / w, (rr * 1.7) / h, rnd() * 0.9 - 0.45, [
      [0, rgbaStr(ink2, 0.34 + rnd() * 0.2)],
      [0.55, rgbaStr(ink2, 0.14)],
      [1, rgbaStr(ink2, 0)]
    ])
  }
  for (let d = 0; d < 3; d += 1) {
    const cx = ox + (rnd() - 0.5) * radius * 1.2
    const cy = oy + (rnd() - 0.5) * radius
    const rr = radius * (0.24 + rnd() * 0.4)
    inkEllipse(ctx, w, h, cx / w, cy / h, (rr * 2) / w, (rr * 1.8) / h, rnd() * 1 - 0.5, [
      [0, rgbaStr(ink3, 0.36 + rnd() * 0.24)],
      [0.6, rgbaStr(ink3, 0.14)],
      [1, rgbaStr(ink3, 0)]
    ])
  }
  inkEllipse(ctx, w, h, ox / w, oy / h, (radius * 1.3) / w, (radius * 1.05) / h, 0, [
    [0, rgbaStr(brown, dark ? 0.16 : 0.2)],
    [0.6, rgbaStr(brown, 0.08)],
    [1, rgbaStr(brown, 0)]
  ])
  for (let s = 0; s < 3; s += 1) {
    const wx = ox + (rnd() - 0.5) * radius * 1.0
    const wy = oy + (rnd() - 0.5) * radius * 0.85
    const wr = radius * (0.4 + rnd() * 0.5)
    inkEllipse(ctx, w, h, wx / w, wy / h, (wr * 2) / w, (wr * 2 * (0.06 + rnd() * 0.05)) / h, rnd() * 1.4 - 0.7, [
      [0, rgbaStr(ink3, 0.5)],
      [0.4, rgbaStr(ink3, 0.26)],
      [1, rgbaStr(ink3, 0)]
    ])
  }
  // 飞白：浅色划痕（透明度低 + blur，不抢主体）
  for (let f = 0; f < 3; f += 1) {
    const angle = rnd() * Math.PI * 2
    const dist = radius * (0.35 + rnd() * 0.55)
    const fx = ox + Math.cos(angle) * dist
    const fy = oy + Math.sin(angle) * dist * 0.8
    const len = radius * (0.24 + rnd() * 0.4)
    inkEllipse(ctx, w, h, fx / w, fy / h, (len * 2) / w, (len * 0.08 * 2) / h, angle, [
      [0, rgbaStr(paper, 0)],
      [0.2, rgbaStr(paper, 0.14)],
      [0.5, rgbaStr(paper, 0.22)],
      [0.82, rgbaStr(paper, 0.07)],
      [1, rgbaStr(paper, 0)]
    ])
  }
  drawFibers(ctx, w, h, paper, dark ? 0.02 : 0.015, 12, 0x51ab + index * 977)
  ctx.restore()

  // ---- 3. 干笔刷痕：沿轮廓切向，低透明度 + blur ----
  for (let s = 0; s < spec.streak; s += 1) {
    const angle = rnd() * Math.PI * 2
    const dist = radius * (0.72 + rnd() * 0.42)
    const sx = ox + Math.cos(angle) * dist
    const sy = oy + Math.sin(angle) * dist * 0.8
    const len = radius * (0.25 + rnd() * 0.45)
    const stroke = rnd() > 0.5 ? paper : ink3
    const tangent = angle + Math.PI / 2 + (rnd() - 0.5) * 0.5
    inkEllipse(ctx, w, h, sx / w, sy / h, (len * 2) / w, (len * 0.06 * 2) / h, tangent, [
      [0, rgbaStr(stroke, 0)],
      [0.2, rgbaStr(stroke, 0.1)],
      [0.5, rgbaStr(stroke, 0.17)],
      [0.8, rgbaStr(stroke, 0.06)],
      [1, rgbaStr(stroke, 0)]
    ])
  }

  // ---- 4. 飞溅点 ----
  for (let sp = 0; sp < spec.splat; sp += 1) {
    const angle = rnd() * Math.PI * 2
    const dist = radius * (0.98 + rnd() * 0.75)
    const px = ox + Math.cos(angle) * dist
    const py = oy + Math.sin(angle) * dist * 0.8
    if (px < -24 || px > w + 24 || py < -24 || py > h + 24) continue
    const pr = Math.max(1.5, radius * (0.012 + rnd() * 0.05))
    const tone = sp % 5 === 0 ? ink2 : ink3
    inkEllipse(ctx, w, h, px / w, py / h, (pr * 2) / w, (pr * 2 * (0.7 + rnd() * 0.6)) / h, 0, [
      [0, rgbaStr(tone, 0.88)],
      [0.6, rgbaStr(tone, 0.6)],
      [1, rgbaStr(tone, 0)]
    ])
  }

  // ---- 5. 整屏墨底：补几团大墨云 + 暖光，避免最后一块死黑 ----
  if (fullBleed) {
    for (let i = 0; i < 4; i += 1) {
      const cx = 0.12 + rnd() * 0.76
      const cy = 0.14 + rnd() * 0.72
      inkEllipse(ctx, w, h, cx, cy, 0.66, 0.5, rnd() * 0.8 - 0.4, [
        [0, rgbaStr(i % 2 === 0 ? ink2 : ink3, 0.4)],
        [1, rgbaStr(i % 2 === 0 ? ink2 : ink3, 0)]
      ])
    }
    inkEllipse(ctx, w, h, 0.64, 0.36, 0.36, 0.28, 0.2, [
      [0, rgbaStr(paper, dark ? 0.1 : 0.06)],
      [1, rgbaStr(paper, 0)]
    ])
    inkEllipse(ctx, w, h, 0.7, 0.28, 0.42, 0.3, 0, [
      [0, rgbaStr(palette.gold, dark ? 0.09 : 0.05)],
      [1, rgbaStr(palette.gold, 0)]
    ])
    drawFibers(ctx, w, h, paper, dark ? 0.035 : 0.028, 42, 0x52ab)
  }

  // ---- 6. 暗色主题：墨缘补一圈金内光 ----
  if (dark) {
    inkEllipse(ctx, w, h, 0.5, 0.5, 0.98, 0.98, 0, [
      [0.78, rgbaStr(palette.gold, 0)],
      [0.94, rgbaStr(palette.gold, 0.12)],
      [1, rgbaStr(palette.gold, 0.24)]
    ])
  }
}

/**
 * 一页纸：以封面矩形的长宽比，从书卡位置向右/下铺开。
 * 边缘是 1~3% 振幅的平滑 deckle（正弦扰动，不是多边形锯齿），
 * 用 canvas blur 做屏幕 40~60px 的软过渡；外缘一层很淡的软阴影，不做细描边。
 * 颜色就是 --s-paper（= 阅读页纸色），不加任何白色发光叠加。
 */
function drawPaperSheet(
  canvas: HTMLCanvasElement,
  palette: InkPalette,
  geo: InkGeometry,
  coverage: number,
  seed: number
): void {
  const ctx = context2d(canvas)
  if (!ctx) return
  const w = canvas.width
  const h = canvas.height
  const sx = w / geo.vw
  const sy = h / geo.vh
  const { paper, paper2, ink3, gold } = palette
  const rnd = mulberry32(seed * 104729)
  const dark = palette.dark

  // ---- 100%：整屏暖纸 + 纸纹 + 极淡墨渍（倒放起点，不做过曝高光） ----
  if (coverage >= 1) {
    const fill = ctx.createLinearGradient(0, 0, w * 0.8, h)
    fill.addColorStop(0, rgbaStr(paper, 1))
    fill.addColorStop(0.55, rgbaStr(paper2, 1))
    fill.addColorStop(1, rgbaStr(paper, 1))
    ctx.fillStyle = fill
    ctx.fillRect(0, 0, w, h)
    inkEllipse(ctx, w, h, 0.28, 0.22, 0.9, 0.66, 0, [
      [0, rgbaStr(paper2, 0.24)],
      [1, rgbaStr(paper2, 0)]
    ])
    inkEllipse(ctx, w, h, 0.72, 0.78, 0.6, 0.5, 0, [
      [0, rgbaStr(paper2, 0.3)],
      [1, rgbaStr(paper2, 0)]
    ])
    inkEllipse(ctx, w, h, 0.16, 0.86, 0.34, 0.26, 0.2, [
      [0, rgbaStr(mix(paper, ink3, 0.12), 0.06)],
      [1, rgbaStr(paper, 0)]
    ])
    inkEllipse(ctx, w, h, 0.82, 0.3, 0.3, 0.24, -0.3, [
      [0, rgbaStr(mix(paper, ink3, 0.08), 0.05)],
      [1, rgbaStr(paper, 0)]
    ])
    inkEllipse(ctx, w, h, 0.9, 0.08, 0.3, 0.22, 0, [
      [0, rgbaStr(gold, dark ? 0.04 : 0.05)],
      [1, rgbaStr(gold, 0)]
    ])
    drawFibers(ctx, w, h, palette.ink, dark ? 0.022 : 0.016, 110, seed * 31 + 7)
    return
  }

  // ---- 部分覆盖：一页矩形纸，从书卡左上角向右下铺 ----
  const aspect = clamp(geo.ch / geo.cw, 1.15, 1.75)
  const area = coverage * geo.vw * geo.vh
  const sheetW = Math.sqrt(area / aspect)
  const sheetH = sheetW * aspect
  const x0 = geo.cardLeft * sx
  const y0 = geo.cardTop * sy
  const sw = sheetW * sx
  const sh = sheetH * sy
  const ampX = Math.max(2, sw * 0.016)
  const ampY = Math.max(2, sh * 0.012)
  const phase = rnd() * Math.PI * 2
  const x2 = x0 + sw
  const y2 = y0 + sh

  /** 平滑 deckle 矩形：每条边 4 个低频正弦波，峰值 1~3% */
  function decklePath(shiftX: number, shiftY: number, expand: number): Path2D {
    const steps = 20
    const x1 = x0 + shiftX - expand
    const y1 = y0 + shiftY - expand
    const x2i = x2 + shiftX + expand
    const y2i = y2 + shiftY + expand
    const path = new Path2D()
    path.moveTo(x1, y1)
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps
      path.lineTo(x1 + (x2i - x1) * t, y1 + Math.sin(t * Math.PI * 4 + phase) * ampY)
    }
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps
      path.lineTo(x2i + Math.sin(t * Math.PI * 4 + phase + 1.7) * ampX, y1 + (y2i - y1) * t)
    }
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps
      path.lineTo(x2i - (x2i - x1) * t, y2i + Math.sin(t * Math.PI * 4 + phase + 3.1) * ampY)
    }
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps
      path.lineTo(x1 + Math.sin(t * Math.PI * 4 + phase + 4.6) * ampX, y2i - (y2i - y1) * t)
    }
    path.closePath()
    return path
  }

  const sheet = decklePath(0, 0, 0)

  // ---- 2. 外缘一层很淡的软阴影（纸厚 / 投影），不是描边 ----
  ctx.save()
  try {
    ctx.filter = 'blur(14px)'
  } catch {
    /* 忽略 */
  }
  ctx.fillStyle = rgbaStr(ink3, dark ? 0.2 : 0.12)
  ctx.fill(decklePath(4, 7, 0))
  ctx.restore()

  // ---- 3. 纸面主体：40~60px 软过渡（源 592 宽铺到 1184，源约 22px ≈ 屏幕 44px） ----
  ctx.save()
  try {
    ctx.filter = 'blur(22px)'
  } catch {
    /* 忽略 */
  }
  const sheetFill = ctx.createLinearGradient(x0, y0, x2, y2)
  sheetFill.addColorStop(0, rgbaStr(paper, 1))
  sheetFill.addColorStop(0.6, rgbaStr(paper, 1))
  sheetFill.addColorStop(1, rgbaStr(paper2, 1))
  ctx.fillStyle = sheetFill
  ctx.fill(sheet)
  ctx.restore()

  // ---- 4. 纸纹 / 纸厚内缘（裁剪在纸面里，没有描边） ----
  ctx.save()
  ctx.clip(sheet)
  const edgeShade = ctx.createLinearGradient(x2 - 40, y2 - 40, x2, y2)
  edgeShade.addColorStop(0, rgbaStr(ink3, 0))
  edgeShade.addColorStop(1, rgbaStr(ink3, 0.07))
  ctx.fillStyle = edgeShade
  ctx.fillRect(x0, y0, sw, sh)
  inkEllipse(ctx, w, h, 0.3, 0.28, 0.9, 0.7, 0, [
    [0, rgbaStr(paper2, 0.22)],
    [1, rgbaStr(paper2, 0)]
  ])
  inkEllipse(ctx, w, h, 0.7, 0.7, 0.6, 0.5, 0.1, [
    [0, rgbaStr(paper2, 0.26)],
    [1, rgbaStr(paper2, 0)]
  ])
  inkEllipse(ctx, w, h, 0.2, 0.8, 0.3, 0.24, 0.2, [
    [0, rgbaStr(mix(paper, ink3, 0.1), 0.05)],
    [1, rgbaStr(paper, 0)]
  ])
  drawFibers(ctx, w, h, palette.ink, dark ? 0.02 : 0.014, 34, seed * 31 + 3)
  ctx.restore()
}

/** 3 张纸面阶段图：35% / 70% / 100%，在 build 时按当前书卡几何烘 */
function buildPaperSheets(palette: InkPalette, geo: InkGeometry): HTMLCanvasElement[] {
  const specs = [
    { coverage: 0.35, seed: 101 },
    { coverage: 0.7, seed: 211 },
    { coverage: 1, seed: 307 }
  ]
  return specs.map((spec) => {
    const canvas = makeCanvas(592, 380)
    drawPaperSheet(canvas, palette, geo, spec.coverage, spec.seed)
    return canvas
  })
}

/** 漂移的淡墨云（整屏低透明度） */
function drawCloudTexture(canvas: HTMLCanvasElement, palette: InkPalette, variant: number): void {
  const ctx = context2d(canvas)
  if (!ctx) return
  const w = canvas.width
  const h = canvas.height
  const tone = variant === 0 ? palette.ink2 : palette.ink3
  inkEllipse(ctx, w, h, 0.34, 0.36, 0.9, 0.6, 0.2, [
    [0, rgbaStr(tone, 0.55)],
    [0.45, rgbaStr(tone, 0.24)],
    [1, rgbaStr(tone, 0)]
  ])
  inkEllipse(ctx, w, h, 0.68, 0.58, 0.7, 0.5, -0.3, [
    [0, rgbaStr(tone, 0.4)],
    [1, rgbaStr(tone, 0)]
  ])
}

/** 书卡四周暖光 */
function drawGlowTexture(canvas: HTMLCanvasElement, palette: InkPalette): void {
  const ctx = context2d(canvas)
  if (!ctx) return
  const w = canvas.width
  const h = canvas.height
  const cream: Rgb = [255, 249, 231]
  inkEllipse(ctx, w, h, 0.5, 0.5, 1, 1, 0, [
    [0, rgbaStr(cream, 0.5)],
    [0.22, rgbaStr(palette.gold, 0.36)],
    [0.56, rgbaStr(palette.gold, 0.14)],
    [1, rgbaStr(palette.gold, 0)]
  ])
  inkEllipse(ctx, w, h, 0.5, 0.5, 1, 1, 0, [
    [0, rgbaStr(palette.gold, 0.16)],
    [0.45, rgbaStr(palette.gold, 0.06)],
    [1, rgbaStr(palette.gold, 0)]
  ])
}

/** 书卡大小的湿痕：四边往内洇的墨 + 墨点（烘进一张图） */
function drawWetCardTexture(canvas: HTMLCanvasElement, palette: InkPalette): void {
  const ctx = context2d(canvas)
  if (!ctx) return
  const w = canvas.width
  const h = canvas.height
  const { ink, ink3 } = palette
  const rnd = mulberry32(0x2f6a)
  inkEllipse(ctx, w, h, 0.5, 0.5, 2.4, 2.0, 0, [
    [0, rgbaStr(ink3, 0)],
    [0.72, rgbaStr(ink3, 0.12)],
    [0.9, rgbaStr(ink3, 0.5)],
    [1, rgbaStr(ink3, 0.82)]
  ])
  inkEllipse(ctx, w, h, 0.5, 1.02, 1.6, 0.9, 0, [
    [0, rgbaStr(ink, 0.5)],
    [0.45, rgbaStr(ink, 0.2)],
    [1, rgbaStr(ink, 0)]
  ])
  inkEllipse(ctx, w, h, 0.5, -0.02, 1.6, 0.9, 0, [
    [0, rgbaStr(ink, 0.42)],
    [0.5, rgbaStr(ink, 0.16)],
    [1, rgbaStr(ink, 0)]
  ])
  inkEllipse(ctx, w, h, -0.02, 0.5, 0.9, 1.6, 0, [
    [0, rgbaStr(ink, 0.38)],
    [0.5, rgbaStr(ink, 0.14)],
    [1, rgbaStr(ink, 0)]
  ])
  inkEllipse(ctx, w, h, 1.02, 0.5, 0.9, 1.6, 0, [
    [0, rgbaStr(ink, 0.34)],
    [0.5, rgbaStr(ink, 0.12)],
    [1, rgbaStr(ink, 0)]
  ])
  for (let i = 0; i < 9; i += 1) {
    const x = 0.12 + rnd() * 0.76
    const y = 0.1 + rnd() * 0.8
    const rr = 0.02 + rnd() * 0.045
    const alpha = 0.55 + rnd() * 0.35
    const tone = i % 3 === 0 ? ink3 : ink
    inkEllipse(ctx, w, h, x, y, rr * 2, rr * 2, 0, [
      [0, rgbaStr(tone, alpha)],
      [0.55, rgbaStr(tone, alpha * 0.8)],
      [1, rgbaStr(tone, 0)]
    ])
  }
  inkEllipse(ctx, w, h, 0.5, 0.52, 0.5, 0.44, 0, [
    [0, rgbaStr(ink, 0.8)],
    [0.4, rgbaStr(ink, 0.55)],
    [0.7, rgbaStr(ink, 0.22)],
    [1, rgbaStr(ink, 0)]
  ])
}

/** 阅读页暗角 / 残余暗角（合书倒放时由倒放入场帧自然出现，这里只留素材） */
function drawVignetteTexture(canvas: HTMLCanvasElement, palette: InkPalette, strength: number): void {
  const ctx = context2d(canvas)
  if (!ctx) return
  const w = canvas.width
  const h = canvas.height
  const ink3 = palette.ink3
  inkEllipse(ctx, w, h, 0.5, 0.5, 2.5, 2.3, 0, [
    [0, rgbaStr(ink3, 0)],
    [0.34, rgbaStr(ink3, 0)],
    [0.8, rgbaStr(ink3, 0.5 * strength)],
    [1, rgbaStr(ink3, 0.85 * strength)]
  ])
}

interface InkTextures {
  key: InkTheme
  stages: HTMLCanvasElement[]
  clouds: HTMLCanvasElement[]
  glow: HTMLCanvasElement
  wet: HTMLCanvasElement
  veil: HTMLCanvasElement
  residue: HTMLCanvasElement
}

function buildTextures(palette: InkPalette): InkTextures {
  const stages: HTMLCanvasElement[] = []
  for (let i = 0; i < STAGE_SPECS.length; i += 1) {
    // 前 4 张是「墨团」方形贴图，最后一张是整屏全幅墨底（便宜、可铺满全屏）
    const last = i === STAGE_SPECS.length - 1
    const canvas = last ? makeCanvas(592, 380) : makeCanvas(640, 640)
    drawInkStage(canvas, palette, STAGE_SPECS[i], i, last)
    stages.push(canvas)
  }
  const clouds: HTMLCanvasElement[] = []
  for (let i = 0; i < 2; i += 1) {
    const canvas = makeCanvas(480, 300)
    drawCloudTexture(canvas, palette, i)
    clouds.push(canvas)
  }
  const glow = makeCanvas(320, 320)
  drawGlowTexture(glow, palette)
  const wet = makeCanvas(320, 482)
  drawWetCardTexture(wet, palette)
  const veil = makeCanvas(512, 352)
  drawVignetteTexture(veil, palette, 0.55)
  const residue = makeCanvas(512, 352)
  drawVignetteTexture(residue, palette, 1)
  return { key: palette.theme, stages, clouds, glow, wet, veil, residue }
}

interface TextureCacheEntry {
  textures: InkTextures
  refs: number
}

const textureCache = new Map<InkTheme, TextureCacheEntry>()
let textureReleaseTimer: ReturnType<typeof setTimeout> | null = null
let lastTextureBuildMs = 0
let textureBuildCount = 0

function acquireTextures(palette: InkPalette): InkTextures {
  if (textureReleaseTimer !== null) {
    clearTimeout(textureReleaseTimer)
    textureReleaseTimer = null
  }
  let entry = textureCache.get(palette.theme)
  if (!entry || entry.textures.key !== palette.theme) {
    const started = performance.now()
    const textures = buildTextures(palette)
    lastTextureBuildMs = performance.now() - started
    textureBuildCount += 1
    entry = { textures, refs: 0 }
    textureCache.set(palette.theme, entry)
  }
  entry.refs += 1
  return entry.textures
}

function releaseTextures(theme: InkTheme): void {
  const entry = textureCache.get(theme)
  if (!entry) return
  entry.refs = Math.max(0, entry.refs - 1)
  if (entry.refs > 0) return
  // StrictMode 会把挂载跑两遍：延后回收，第二次 mount 能在缓存里直接复用
  if (textureReleaseTimer !== null) clearTimeout(textureReleaseTimer)
  textureReleaseTimer = setTimeout(() => {
    textureReleaseTimer = null
    for (const [key, value] of textureCache) {
      if (value.refs <= 0) textureCache.delete(key)
    }
  }, 800)
}

/** 供 notes / 验收读取的纹理烘焙耗时（毫秒；只统计真正烘焙的那一次） */
export function inkTextureStats(): { lastBuildMs: number; builds: number } {
  return { lastBuildMs: Math.round(lastTextureBuildMs * 10) / 10, builds: textureBuildCount }
}

/* ==========================================================================
 * 3. 几何 / 场景
 * ========================================================================== */

interface InkGeometry {
  vw: number
  vh: number
  u: number
  cardLeft: number
  cardTop: number
  cw: number
  ch: number
  cx: number
  cy: number
  far: number
}

function farthest(px: number, py: number, vw: number, vh: number): number {
  return Math.max(
    Math.hypot(px, py),
    Math.hypot(vw - px, py),
    Math.hypot(px, vh - py),
    Math.hypot(vw - px, vh - py)
  )
}

function inkGeometry(scene: InkScene): InkGeometry {
  const vw = Math.max(1, scene.viewport.width)
  const vh = Math.max(1, scene.viewport.height)
  const cw = Math.max(1, scene.card.width)
  const ch = Math.max(1, scene.card.height)
  const cx = scene.card.left + cw / 2
  const cy = scene.card.top + ch / 2
  return {
    vw,
    vh,
    u: Math.min(vw / DESIGN_W, vh / DESIGN_H),
    cardLeft: scene.card.left,
    cardTop: scene.card.top,
    cw,
    ch,
    cx,
    cy,
    far: farthest(cx, cy, vw, vh)
  }
}

/** 由真实应用的 BookGeometry 构造 InkScene（coverSrc/title 可缺省，build 时会与缓存合并） */
export function inkSceneFromGeometry(
  geometry: InkGeometryInput,
  extras: { coverSrc?: string | null; title?: string } = {}
): InkScene {
  return {
    viewport: { width: geometry.vw, height: geometry.vh },
    card: {
      left: geometry.cardLeft,
      top: geometry.cardTop,
      width: geometry.cardWidth,
      height: geometry.cardHeight
    },
    coverSrc: extras.coverSrc ?? null,
    title: extras.title ?? ''
  }
}

function fallbackCard(vw: number, vh: number): InkCard {
  const width = Math.min(DEFAULT_CARD_W, Math.max(90, vw * 0.22))
  const height = Math.min(DEFAULT_CARD_H, Math.max(140, vh * 0.42))
  return {
    left: vw / 2 - width / 2,
    top: vh / 2 - height / 2,
    width,
    height
  }
}

function measureCardEl(root: HTMLElement, el: Element): InkCard | null {
  const rect = el.getBoundingClientRect()
  if (rect.width < 2 || rect.height < 2) return null
  const rootRect = root.getBoundingClientRect()
  const stageW = root.clientWidth || 1
  const stageH = root.clientHeight || 1
  // 试看：舞台被 CSS scale 过，量出来的是物理像素，要按 root 的缩放比换回逻辑像素
  const scaleX = rootRect.width > 1 ? rootRect.width / stageW : 1
  const scaleY = rootRect.height > 1 ? rootRect.height / stageH : 1
  return {
    left: (rect.left - rootRect.left) / scaleX,
    top: (rect.top - rootRect.top) / scaleY,
    width: rect.width / scaleX,
    height: rect.height / scaleY
  }
}

/** 试看场景里没有真实书卡，直接读 mock 书卡的布局坐标（不受外层 scale 影响） */
function measurePreviewCard(root: HTMLElement): InkCard | null {
  const scene = root.closest('.motion-preview__scene')
  const poster = scene?.querySelector<HTMLElement>('.motion-preview__poster')
  if (!poster) return null
  const read = (value: string): number => Number.parseFloat(value)
  const left = read(poster.style.left)
  const top = read(poster.style.top)
  const width = read(poster.style.width)
  const height = read(poster.style.height)
  if (!Number.isFinite(left) || !Number.isFinite(top)) return null
  if (!Number.isFinite(width) || width < 2 || !Number.isFinite(height) || height < 2) return null
  return { left, top, width, height }
}

/**
 * 给 Stage 组件用：从舞台根 + props 量出 InkScene。
 * - 真实应用：找书库里正在开/合的那张 `.book-card__frame`（开书时它 visibility:hidden 但 layout 仍在）；
 * - 设置页试看：读 `.motion-preview__poster` 的 mock 布局；
 * - 都量不到时退回「视口正中 170×255」，与 BookOpening 自己的兜底一致。
 */
export function inkSceneFor(
  root: HTMLElement,
  extras: { coverSrc?: string | null; title?: string } = {}
): InkScene {
  const vw = root.clientWidth || DESIGN_W
  const vh = root.clientHeight || DESIGN_H
  let card: InkCard | null = null
  if (root.classList.contains('book-stage--preview')) {
    card = measurePreviewCard(root)
  }
  if (!card) {
    const el = root.ownerDocument.querySelector(
      '.book-card.is-opening .book-card__frame, .book-card.is-closing .book-card__frame'
    )
    if (el) card = measureCardEl(root, el)
  }
  if (!card) card = fallbackCard(vw, vh)
  return {
    viewport: { width: vw, height: vh },
    card,
    coverSrc: extras.coverSrc ?? null,
    title: extras.title ?? ''
  }
}

function mergeScene(primary: InkScene | null, cached: InkScene | null): InkScene {
  if (!primary) return cached ?? fallbackScene()
  if (!cached) return primary
  return {
    viewport: primary.viewport,
    card: primary.card,
    coverSrc: primary.coverSrc ?? cached.coverSrc,
    title: primary.title || cached.title
  }
}

function fallbackScene(): InkScene {
  const card = fallbackCard(DESIGN_W, DESIGN_H)
  return {
    viewport: { width: DESIGN_W, height: DESIGN_H },
    card,
    coverSrc: null,
    title: ''
  }
}

/* ==========================================================================
 * 4. DOM 构建
 * ========================================================================== */

function createDiv(className: string): HTMLDivElement {
  const el = document.createElement('div')
  el.className = className
  return el
}

function addDiv(parent: HTMLElement, className: string): HTMLDivElement {
  const el = createDiv(className)
  parent.appendChild(el)
  return el
}

/** 把预渲染 canvas 当作图层挂上去（纹理 canvas 同一时刻只被一个舞台复用，故直接 append） */
function bitmapLayer(
  parent: HTMLElement,
  className: string,
  canvas: HTMLCanvasElement,
  cssW: number,
  cssH: number,
  left: number,
  top: number
): HTMLCanvasElement {
  canvas.className = className
  canvas.style.width = `${cssW}px`
  canvas.style.height = `${cssH}px`
  canvas.style.left = `${left}px`
  canvas.style.top = `${top}px`
  parent.appendChild(canvas)
  return canvas
}

function applySceneVars(mount: HTMLElement, scene: InkScene, geo: InkGeometry): void {
  mount.style.setProperty('--vw', `${geo.vw}px`)
  mount.style.setProperty('--vh', `${geo.vh}px`)
  mount.style.setProperty('--u', `${geo.u.toFixed(4)}`)
  mount.style.setProperty('--cw', `${geo.cw}px`)
  mount.style.setProperty('--ch', `${geo.ch}px`)
  mount.style.setProperty('--kx', `${geo.cardLeft}px`)
  mount.style.setProperty('--ky', `${geo.cardTop}px`)
  mount.style.setProperty('--ccx', `${geo.cx}px`)
  mount.style.setProperty('--ccy', `${geo.cy}px`)
  mount.dataset.inkTitle = scene.title
}

interface OpenDom {
  book: HTMLElement
  cover: HTMLElement
  glow: HTMLCanvasElement
  wet: HTMLCanvasElement
  drops: HTMLElement[]
  ink: HTMLElement
  inkStages: HTMLCanvasElement[]
  inkWraps: HTMLElement[]
  paper: HTMLElement
  paperStages: HTMLCanvasElement[]
  paperWraps: HTMLElement[]
  clouds: HTMLCanvasElement[]
  tint: HTMLElement | null
}

function buildOpenDom(
  root: HTMLElement,
  mount: HTMLElement,
  scene: InkScene,
  geo: InkGeometry,
  state: InkState
): OpenDom | null {
  const textures = state.textures
  if (!textures) return null
  mount.replaceChildren()
  mount.dataset.inkPhase = 'open'

  const rnd = mulberry32(0x9e3779b9)

  // ---- 0. 书卡暖光 ----
  const glowSize = Math.max(geo.cw, geo.ch) * 3.6
  const glow = bitmapLayer(
    mount,
    'ink-glow',
    textures.glow,
    glowSize,
    glowSize,
    geo.cx - glowSize / 2,
    geo.cy - glowSize / 2
  )

  // ---- 1. 封面替身：第 0 帧与 Scene.card 像素级重合 ----
  const book = createDiv('ink-book')
  book.style.left = `${geo.cardLeft}px`
  book.style.top = `${geo.cardTop}px`
  book.style.width = `${geo.cw}px`
  book.style.height = `${geo.ch}px`
  const pages = addDiv(book, 'ink-pages')
  pages.setAttribute('aria-hidden', 'true')
  const cover = addDiv(book, 'ink-cover')
  cover.setAttribute('aria-hidden', 'true')
  if (state.coverCanvas) {
    const canvas = state.coverCanvas
    canvas.className = 'ink-cover-img'
    canvas.style.width = '100%'
    canvas.style.height = '100%'
    cover.appendChild(canvas)
  } else if (scene.coverSrc) {
    const img = document.createElement('img')
    img.className = 'ink-cover-img'
    img.src = scene.coverSrc
    img.alt = ''
    img.draggable = false
    img.decoding = 'async'
    cover.appendChild(img)
  }
  mount.appendChild(book)

  // ---- 2. 封面湿痕 ----
  const wet = bitmapLayer(
    mount,
    'ink-wet-card',
    textures.wet,
    geo.cw,
    geo.ch,
    geo.cardLeft,
    geo.cardTop
  )

  // ---- 3. 封面内 4 颗墨珠 ----
  const drops: HTMLElement[] = []
  for (let i = 0; i < 4; i += 1) {
    const size = (7 + rnd() * 9) * geo.u
    const left = geo.cardLeft + geo.cw * (0.2 + rnd() * 0.6)
    const top = geo.cardTop + geo.ch * (0.18 + rnd() * 0.64)
    const drop = addDiv(mount, 'ink-drop')
    drop.style.left = `${left}px`
    drop.style.top = `${top}px`
    drop.style.setProperty('--ds', `${size}px`)
    drop.style.setProperty(
      '--drop-rgb',
      channels(i === 2 ? state.palette!.vermilion : state.palette!.ink)
    )
    drops.push(drop)
  }

  // ---- 4. 墨：5 张整屏阶段图 + 淡墨云 ----
  const ink = addDiv(mount, 'ink-ink')
  const radii = inkStageRadii(geo)
  const inkStages: HTMLCanvasElement[] = []
  const inkWraps: HTMLElement[] = []
  for (let i = 0; i < textures.stages.length; i += 1) {
    const last = i === textures.stages.length - 1
    const wrap = addDiv(ink, 'ink-ink-stage')
    if (last) {
      // 最后一张是整屏全幅墨底：和视口同尺寸，绕书卡中心做 1→1.02 的微缩放
      wrap.style.left = '0px'
      wrap.style.top = '0px'
      wrap.style.width = `${geo.vw}px`
      wrap.style.height = `${geo.vh}px`
      wrap.style.transformOrigin = `${geo.cx}px ${geo.cy}px`
      inkWraps.push(wrap)
      inkStages.push(bitmapLayer(wrap, 'ink-ink-layer', textures.stages[i], geo.vw, geo.vh, 0, 0))
      continue
    }
    const radius = radii[i]
    wrap.style.left = `${geo.cx - radius}px`
    wrap.style.top = `${geo.cy - radius}px`
    wrap.style.width = `${radius * 2}px`
    wrap.style.height = `${radius * 2}px`
    inkWraps.push(wrap)
    inkStages.push(
      bitmapLayer(wrap, 'ink-ink-layer', textures.stages[i], radius * 2, radius * 2, 0, 0)
    )
  }

  // ---- 5. 纸：3 张整屏纸面阶段图（按当前书卡几何现烘：矩形纸从书卡位置铺开） ----
  const paper = addDiv(mount, 'ink-paper')
  const paperStages: HTMLCanvasElement[] = []
  const paperWraps: HTMLElement[] = []
  const paperSheets = buildPaperSheets(state.palette!, geo)
  for (let i = 0; i < paperSheets.length; i += 1) {
    const wrap = addDiv(paper, 'ink-paper-stage')
    wrap.style.transformOrigin = `${geo.cx}px ${geo.cy}px`
    paperWraps.push(wrap)
    paperStages.push(bitmapLayer(wrap, 'ink-paper-layer', paperSheets[i], geo.vw, geo.vh, 0, 0))
  }

  // ---- 6. 纸面上漂移的淡墨云 ----
  const cloudWrap = addDiv(mount, 'ink-cloud-wrap')
  const clouds: HTMLCanvasElement[] = []
  for (let i = 0; i < textures.clouds.length; i += 1) {
    clouds.push(bitmapLayer(cloudWrap, 'ink-cloud', textures.clouds[i], geo.vw, geo.vh, 0, 0))
  }

  const tint = root.querySelector<HTMLElement>('[data-stage="tint"]')
  return {
    book,
    cover,
    glow,
    wet,
    drops,
    ink,
    inkStages,
    inkWraps,
    paper,
    paperStages,
    paperWraps,
    clouds,
    tint
  }
}

/** 前 4 阶段的半径按覆盖面积估；第 5 阶段必须盖到最远角（乘 1.3 余量） */
function inkStageRadii(geo: InkGeometry): number[] {
  const covers = [0.18, 0.45, 0.72, 0.92]
  return covers.map((cover) => Math.sqrt((cover * geo.vw * geo.vh) / Math.PI) / 0.82)
}

/* ==========================================================================
 * 5. WAAPI 工具：一条时间轴（duration 固定 = 620ms），关键帧绝对时间 → offset
 * ========================================================================== */

interface TrackKey {
  /** 绝对毫秒（0..INK_OPEN_TOTAL） */
  t: number
  /** 关键帧属性：只允许 transform / opacity */
  props: Record<string, string | number>
  /** 从这一帧到下一帧的缓动（WAAPI 逐关键帧 easing） */
  easing?: string
}

const EASE_OUT = 'cubic-bezier(0.16, 0.82, 0.3, 1)'
const EASE_SOFT = 'cubic-bezier(0.4, 0, 0.6, 1)'
const EASE_INK = 'cubic-bezier(0.16, 0.78, 0.28, 1)'
const EASE_RISE = 'cubic-bezier(0.24, 0.7, 0.32, 1)'
const EASE_FILL = 'cubic-bezier(0.2, 0.72, 0.3, 1)'
const EASE_SPRING = 'cubic-bezier(0.18, 1.15, 0.34, 1)'

/**
 * 关键帧里的 easing 是「从本帧到下一帧」的曲线；最后一帧不需要 easing。
 * 这里把绝对时间换算成 offset，并强制补一帧 offset:1（倒放到 0 时状态完全确定）。
 */
function track(
  state: InkState,
  el: Element | null,
  keys: TrackKey[],
  label: string
): Animation | null {
  if (!el) return null
  const target = el as HTMLElement
  if (typeof target.animate !== 'function') return null
  if (!keys.length) return null
  const total = INK_OPEN_TOTAL
  const frames: Keyframe[] = keys.map((key, index) => {
    const frame: Keyframe = {
      offset: clamp(key.t / total, 0, 1),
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
    duration: total,
    delay: 0,
    easing: 'linear',
    fill: 'both'
  })
  // 关键：build 完立刻暂停在 0。调用方决定正放（play）还是倒放（620 + rate -1）。
  animation.pause()
  animation.currentTime = 0
  state.anims.push(animation)
  void label
  return animation
}

function cancelAnims(state: InkState): void {
  for (const animation of state.anims) {
    try {
      animation.cancel()
    } catch {
      /* 已取消/已结束的动画再 cancel 可能抛错，忽略 */
    }
  }
  state.anims = []
}

/* ==========================================================================
 * 6. OPEN 时间线（0 → 620ms，可整条倒放）
 * ========================================================================== */

/** 墨阶段交叉淡入：下一层几乎盖满时上一层淡出 */
function inkStageKeys(
  delay: number,
  duration: number,
  next: { delay: number; duration: number } | null
): { opacityKeys: TrackKey[]; scaleKeys: TrackKey[] } {
  const full = delay + duration * 0.4
  let fadeStart = INK_OPEN_TOTAL
  let fadeEnd = INK_OPEN_TOTAL
  if (next) {
    const nextFull = next.delay + next.duration * 0.4
    fadeStart = Math.max(full + 30, nextFull - 26)
    fadeEnd = Math.max(fadeStart + 48, nextFull + 36)
  }
  const opacityKeys: TrackKey[] = [
    { t: delay, props: { opacity: 0 }, easing: EASE_RISE },
    { t: full, props: { opacity: 1 }, easing: EASE_SOFT },
    { t: fadeStart, props: { opacity: 1 }, easing: EASE_SOFT }
  ]
  if (next) {
    opacityKeys.push(
      { t: Math.min(fadeEnd, INK_OPEN_TOTAL), props: { opacity: 0 } },
      // 终点必须是 0，保证倒放起点是干净纸面
      { t: INK_OPEN_TOTAL, props: { opacity: 0 } }
    )
  } else {
    // 最后一层（整屏墨底）：纸上来时被压暗并后退，620ms 前必须退净
    opacityKeys.length = 0
    opacityKeys.push(
      { t: delay, props: { opacity: 0 }, easing: EASE_RISE },
      { t: full, props: { opacity: 1 }, easing: EASE_SOFT },
      { t: 470, props: { opacity: 1 }, easing: EASE_SOFT },
      { t: 530, props: { opacity: 0.55 }, easing: EASE_SOFT },
      { t: 600, props: { opacity: 0 } },
      { t: INK_OPEN_TOTAL, props: { opacity: 0 } }
    )
  }
  const scaleKeys: TrackKey[] = [
    { t: delay, props: { transform: 'scale(1)' }, easing: EASE_RISE },
    { t: full, props: { transform: 'scale(1.008)' }, easing: EASE_SOFT },
    {
      t: next ? fadeStart : 520,
      props: { transform: next ? 'scale(1.014)' : 'scale(0.99)' },
      easing: EASE_SOFT
    },
    { t: INK_OPEN_TOTAL, props: { transform: next ? 'scale(1.02)' : 'scale(0.985)' } }
  ]
  return { opacityKeys, scaleKeys }
}

function buildInkOpenTimeline(dom: OpenDom, state: InkState, geo: InkGeometry): Animation[] {
  const started = state.anims.length
  const add = (el: Element | null, keys: TrackKey[], label: string): void => {
    track(state, el, keys, label)
  }

  // ---- 书卡暖光 / 呼吸 ----
  add(
    dom.glow,
    [
      { t: 0, props: { opacity: 0, transform: 'scale(0.8)' }, easing: EASE_OUT },
      { t: 100, props: { opacity: 0.5, transform: 'scale(0.94)' }, easing: EASE_SOFT },
      { t: 300, props: { opacity: 0.26, transform: 'scale(1.16)' }, easing: EASE_SOFT },
      { t: 540, props: { opacity: 0, transform: 'scale(1.42)' } },
      { t: INK_OPEN_TOTAL, props: { opacity: 0, transform: 'scale(1.42)' } }
    ],
    'ink-glow'
  )
  add(
    dom.book,
    [
      { t: 0, props: { transform: 'scale(1)' }, easing: EASE_OUT },
      { t: 130, props: { transform: 'scale(1.018)' }, easing: EASE_SOFT },
      { t: 290, props: { transform: 'scale(1.012)' }, easing: EASE_SOFT },
      { t: 430, props: { transform: 'scale(1.03)' } },
      { t: INK_OPEN_TOTAL, props: { transform: 'scale(1.03)' } }
    ],
    'ink-book'
  )
  add(
    dom.cover,
    [
      { t: 0, props: { opacity: 1 }, easing: EASE_SOFT },
      { t: 300, props: { opacity: 1 }, easing: EASE_SOFT },
      { t: 430, props: { opacity: 0 } },
      { t: INK_OPEN_TOTAL, props: { opacity: 0 } }
    ],
    'ink-cover'
  )
  add(
    dom.wet,
    [
      { t: 0, props: { opacity: 0, transform: 'scale(1)' }, easing: EASE_RISE },
      { t: 170, props: { opacity: 1, transform: 'scale(1)' }, easing: EASE_SOFT },
      { t: 282, props: { opacity: 1, transform: 'scale(1.01)' }, easing: EASE_SOFT },
      { t: 422, props: { opacity: 0, transform: 'scale(1.03)' } },
      { t: INK_OPEN_TOTAL, props: { opacity: 0, transform: 'scale(1.03)' } }
    ],
    'ink-wet'
  )

  // ---- 封面内 4 颗墨珠 ----
  for (let i = 0; i < dom.drops.length; i += 1) {
    const delay = 62 + i * 14
    add(
      dom.drops[i],
      [
        { t: 0, props: { transform: 'scale(0.16)', opacity: 0 }, easing: EASE_SPRING },
        { t: delay + 70, props: { transform: 'scale(1.12)', opacity: 1 }, easing: EASE_SOFT },
        { t: delay + 150, props: { transform: 'scale(1)', opacity: 0.95 }, easing: EASE_SOFT },
        { t: delay + 320, props: { transform: 'scale(1)', opacity: 0 } },
        { t: INK_OPEN_TOTAL, props: { transform: 'scale(1)', opacity: 0 } }
      ],
      'ink-drop'
    )
  }

  // ---- 墨：5 张整屏阶段图，交叉淡入 ----
  const inkSpecs = [
    { delay: 84, duration: 190 },
    { delay: 148, duration: 200 },
    { delay: 214, duration: 210 },
    { delay: 278, duration: 215 },
    { delay: 338, duration: 225 }
  ]
  for (let i = 0; i < dom.inkStages.length; i += 1) {
    const spec = inkSpecs[i]
    const next = inkSpecs[i + 1] ?? null
    const keys = inkStageKeys(spec.delay, spec.duration, next)
    add(dom.inkWraps[i], keys.scaleKeys, `ink-stage-${i}`)
    add(dom.inkStages[i], keys.opacityKeys, `ink-stage-fade-${i}`)
  }

  // ---- 纸面容器整体微推（倒放时收回） ----
  add(
    dom.paper,
    [
      { t: 0, props: { transform: 'scale(1)' }, easing: EASE_SOFT },
      { t: 560, props: { transform: 'scale(1)' }, easing: EASE_SOFT },
      { t: INK_OPEN_TOTAL, props: { transform: 'scale(1.004)' } }
    ],
    'ink-paper'
  )

  // ---- 纸：3 张整屏纸面阶段图，矩形纸一页页盖过来；反放就是滑回书卡 ----
  const paperSpecs = [
    { inStart: 380, inEnd: 470, outStart: 500, outEnd: 552 },
    { inStart: 440, inEnd: 520, outStart: 556, outEnd: 606 },
    { inStart: 500, inEnd: 575 }
  ]
  for (let i = 0; i < dom.paperStages.length; i += 1) {
    const spec = paperSpecs[i]
    const fadeIn: TrackKey[] = [
      { t: 0, props: { opacity: 0 }, easing: EASE_FILL },
      { t: spec.inStart, props: { opacity: 0 }, easing: EASE_FILL },
      { t: spec.inEnd, props: { opacity: 1 }, easing: EASE_SOFT }
    ]
    const scale: TrackKey[] = [
      { t: 0, props: { transform: 'scale(1)' }, easing: EASE_FILL },
      { t: spec.inStart, props: { transform: 'scale(1)' }, easing: EASE_FILL },
      { t: INK_OPEN_TOTAL, props: { transform: 'scale(1.03)' } }
    ]
    if (spec.outStart !== undefined && spec.outEnd !== undefined) {
      fadeIn.push(
        { t: spec.outStart, props: { opacity: 1 }, easing: EASE_SOFT },
        { t: spec.outEnd, props: { opacity: 0 } },
        { t: INK_OPEN_TOTAL, props: { opacity: 0 } }
      )
    } else {
      fadeIn.push({ t: INK_OPEN_TOTAL, props: { opacity: 1 } })
    }
    add(dom.paperWraps[i], scale, `ink-paper-stage-${i}`)
    add(dom.paperStages[i], fadeIn, `ink-paper-fade-${i}`)
  }

  // ---- 淡墨云：只在洗纸段，620ms 前淡净 ----
  for (let i = 0; i < dom.clouds.length; i += 1) {
    add(
      dom.clouds[i],
      [
        {
          t: 0,
          props: { opacity: 0, transform: 'translate(0%, 0%) rotate(0deg)' },
          easing: EASE_SOFT
        },
        {
          t: 500 + i * 40,
          props: { opacity: 0, transform: 'translate(0%, 0%) rotate(0deg)' },
          easing: EASE_SOFT
        },
        {
          t: 560 + i * 30,
          props: {
            opacity: i === 0 ? 0.2 : 0.15,
            transform: 'translate(1.2%, -0.8%) rotate(1.2deg)'
          },
          easing: EASE_SOFT
        },
        {
          t: INK_OPEN_TOTAL,
          props: { opacity: 0, transform: 'translate(2.4%, -1.6%) rotate(2.4deg)' }
        }
      ],
      `ink-cloud-${i}`
    )
  }

  // ---- 阅读主题纸色 tint：终点必须铺满（倒放起点的「不透明纸」） ----
  if (dom.tint) {
    add(
      dom.tint,
      [
        { t: 0, props: { opacity: 0 } },
        { t: 520, props: { opacity: 0 }, easing: EASE_SOFT },
        { t: INK_OPEN_TOTAL, props: { opacity: 1 } }
      ],
      'ink-tint'
    )
  }

  return state.anims.slice(started)
}

function staticStart(spec: { delay: number }): number {
  return Math.max(0, spec.delay)
}

/* ==========================================================================
 * 7. 状态管理：ensure / build / unmount
 * ========================================================================== */

interface InkState {
  root: HTMLElement
  mount: HTMLElement
  scene: InkScene
  palette: InkPalette
  textures: InkTextures | null
  anims: Animation[]
  coverCanvas: HTMLCanvasElement | null
  coverSrc: string | null
  coverLoading: boolean
  coverToken: number
  timers: Array<ReturnType<typeof setTimeout>>
}

const states = new WeakMap<HTMLElement, InkState>()

function clearTimers(state: InkState): void {
  for (const id of state.timers) clearTimeout(id)
  state.timers = []
}

/** 从真实书卡里已 decode 的 <img> 直接画封面位图：保证第 0 帧不缺图 */
function captureCoverFromDom(root: HTMLElement, card: InkCard): HTMLCanvasElement | null {
  const doc = root.ownerDocument
  const candidates = doc.querySelectorAll<HTMLImageElement>(
    '.book-card.is-opening img.book-cover, .book-card.is-closing img.book-cover'
  )
  for (const img of Array.from(candidates)) {
    if (!img.complete || !img.naturalWidth || !img.naturalHeight) continue
    try {
      const scale = 2
      const canvas = makeCanvas(card.width * scale, card.height * scale)
      const ctx = context2d(canvas)
      if (!ctx) return null
      const iw = img.naturalWidth
      const ih = img.naturalHeight
      const fit = Math.max(canvas.width / iw, canvas.height / ih)
      const dw = iw * fit
      const dh = ih * fit
      ctx.drawImage(img, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh)
      return canvas
    } catch {
      return null
    }
  }
  return null
}

function loadCoverAsync(state: InkState, src: string): void {
  if (typeof Image === 'undefined') return
  state.coverLoading = true
  const token = state.coverToken
  const img = new Image()
  img.decoding = 'async'
  img.onload = () => {
    if (state.coverToken !== token) return
    state.coverLoading = false
    try {
      const scale = 2
      const canvas = makeCanvas(state.scene.card.width * scale, state.scene.card.height * scale)
      const ctx = context2d(canvas)
      if (!ctx) return
      const iw = img.naturalWidth || 1
      const ih = img.naturalHeight || 1
      const fit = Math.max(canvas.width / iw, canvas.height / ih)
      const dw = iw * fit
      const dh = ih * fit
      ctx.drawImage(img, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh)
      state.coverCanvas = canvas
    } catch {
      state.coverCanvas = null
    }
  }
  img.onerror = () => {
    if (state.coverToken === token) state.coverLoading = false
  }
  img.src = src
}

/**
 * 幂等挂载：建 DOM 容器、解析主题、烘纹理、准备封面位图。
 * 重复调用不重复建 DOM / 不重复烘纹理；主题或封面变了才更新。
 */
export function ensureInkMounted(root: HTMLElement, scene: InkScene): void {
  let mount = root.querySelector<HTMLElement>('[data-ink-mount]')
  if (!mount) {
    mount = createDiv('book-motion-ink')
    mount.dataset.inkMount = ''
    root.appendChild(mount)
  }
  const theme = readTheme(root)
  let state = states.get(root)
  if (!state) {
    state = {
      root,
      mount,
      scene,
      palette: resolvePalette(root),
      textures: null,
      anims: [],
      coverCanvas: null,
      coverSrc: null,
      coverLoading: false,
      coverToken: 0,
      timers: []
    }
    states.set(root, state)
    state.palette = resolvePalette(root)
    state.textures = acquireTextures(state.palette)
  } else {
    state.mount = mount
    clearTimers(state)
    if (state.palette.theme !== theme) {
      // 主题变了：换一套位图（旧引用计数由 unmount 统一回收）
      if (state.textures) releaseTextures(state.palette.theme)
      state.palette = resolvePalette(root)
      state.textures = acquireTextures(state.palette)
    }
  }
  state.scene = mergeScene(scene, state.scene)
  const geo = inkGeometry(state.scene)
  applySceneVars(mount, state.scene, geo)
  applyPaletteVar(mount, state.palette)

  // 封面位图：优先从真实书卡里已 decode 的 <img> 直接画（同步，保证首帧）
  const captured = captureCoverFromDom(root, state.scene.card)
  if (captured) {
    state.coverCanvas = captured
    state.coverSrc = state.scene.coverSrc
  } else {
    const src = state.scene.coverSrc
    if (src && src !== state.coverSrc && !state.coverLoading) {
      state.coverSrc = src
      state.coverToken += 1
      loadCoverAsync(state, src)
    }
  }
}

/**
 * 构建 open 时间线（创建后立刻 pause 在 0）。
 * 调用方决定播放方式：
 *   - 开书：所有动画 `.play()`
 *   - 合书：所有动画 `currentTime = INK_OPEN_TOTAL; playbackRate = -1; play()`，
 *     再把舞台根 opacity 0 → 1 淡入 180ms；末帧就是书卡原位。
 */
export function buildInkOpen(root: HTMLElement, scene: InkScene): Animation[] {
  let state = states.get(root)
  if (!state) {
    ensureInkMounted(root, scene)
    state = states.get(root)
  }
  if (!state) return []
  state.scene = mergeScene(scene, state.scene)
  // 同一舞台重复 build（StrictMode）：先清掉上一次的 DOM/动画
  cancelAnims(state)
  clearTimers(state)
  const geo = inkGeometry(state.scene)
  applySceneVars(state.mount, state.scene, geo)
  applyPaletteVar(state.mount, state.palette)
  if (!state.textures) state.textures = acquireTextures(state.palette)
  const dom = buildOpenDom(root, state.mount, state.scene, geo, state)
  if (!dom) return []
  return buildInkOpenTimeline(dom, state, geo)
}

/** 卸载：取消动画与定时器、清 DOM、按引用计数释放纹理 / 封面 canvas */
export function unmountInk(root: HTMLElement): void {
  const state = states.get(root)
  if (!state) return
  states.delete(root)
  cancelAnims(state)
  clearTimers(state)
  if (state.textures) releaseTextures(state.palette.theme)
  state.textures = null
  state.coverCanvas = null
  state.coverToken += 1
  try {
    state.mount.replaceChildren()
  } catch {
    /* 节点可能已经随组件卸载移除 */
  }
}

/** 供调试 / 集成自测：当前舞台是否已经挂载 */
export function isInkMounted(root: HTMLElement): boolean {
  return states.has(root)
}


/* ==========================================================================
 * 8. 加载期预热
 *    Canvas 2D 位图第一次进入合成器时有一次性的初始化 / 光栅化成本（headless 实测
 *    可到 ~300ms）。它只发生一次，但如果拖到动画第一帧，会让开/合书顿一下。
 *    这里在模块加载时就按 light 令牌把位图烘进缓存（绝大多数用户是 light 主题）；
 *    sepia / dark 仍按需在第一次挂载时烘（代价同样被缓存吸收）。
 * ========================================================================== */

function warmInkTextures(): void {
  if (typeof document === 'undefined') return
  const theme: InkTheme = 'light'
  if (textureCache.has(theme)) return
  const started = performance.now()
  const textures = buildTextures(paletteFromFallback(theme))
  lastTextureBuildMs = performance.now() - started
  textureBuildCount += 1
  textureCache.set(theme, { textures, refs: 0 })
}

try {
  warmInkTextures()
} catch {
  /* 预热失败不影响功能：第一次挂载时还会再烘一次 */
}
