/**
 * 开书 / 合书样式 ·「穿页」(dive) —— 可倒放的入场时间线 runtime
 *
 * 设计（与 task-8 对齐，接口和「墨染」ink 完全一致）：
 *   - 只做一条 OPEN 时间线：0 → 560ms，终点「整屏不透明纸面」。
 *   - 合书 = 这条时间线的倒放：BookClosing 把 buildDiveOpen() 返回的所有动画
 *     seek 到 560ms 再 playbackRate = -1 播放，画面就从纸倒回书卡。
 *     因此这里**所有动画都必须是 duration = 560ms、delay = 0 的同一条时间轴**，
 *     不能把"晚开始"写成 delay，否则倒放时各层会从各自终点开始、节拍错乱。
 *   - buildDiveOpen() 创建动画后立刻 pause()，绝不先闪播；调用方决定正放/倒放。
 *   - 所有可见状态变化都在 WAAPI 关键帧里（只动 transform / opacity），
 *     没有 setTimeout 改可见属性；定时器只用于封面异步 decode 兜底与 unmount 清理。
 *   - 尺寸全部从传入的 scene 推：不读 window.innerWidth / innerHeight / matchMedia；
 *     主题从 root 的 .book-stage--theme-* 与 --s-* CSS 变量解析。
 *
 * 结构（纯 DOM + CSS 渐变，挂载时只烘一张 32px 噪点 tile）：
 *   - 封面替身：预解码 canvas（优先从真实书卡里已 decode 的 <img> 直接画），
 *     布局 = 卡尺寸 ×2.6、动画 scale 只走 1/2.6 → 1（视觉 1→2.6× 但始终不糊）；
 *     容器里同时复刻书卡右侧的纸页叠层，开书时（真卡 frame visibility:hidden）首帧不缺口。
 *   - 纸面：会长的那张（布局 = 卡尺寸 ×2.6，缩放便宜）+ 静态全屏纸面（只做 opacity），
 *     330–400ms 交叉淡化交接；全屏纸面颜色 = 阅读页纸色，终点帧与阅读页同色。
 *   - 速度层：7 条放射光线 + 8 颗尘埃 + 2 道纸浪；暗角用一层 shade（在封面/纸页之下，
 *     只压暗背景，封面始终是画面里唯一亮面）。
 */

/* ==========================================================================
 * 0. 类型 / 时间钩子
 * ========================================================================== */

export interface DiveViewport {
  width: number
  height: number
}

export interface DiveCard {
  left: number
  top: number
  width: number
  height: number
}

/** 舞台需要的全部输入；viewport / card 由调用方按同一份几何算好传进来 */
export interface DiveScene {
  viewport: DiveViewport
  card: DiveCard
  coverSrc: string | null
  title: string
}

/** 与真实应用 BookGeometry 结构兼容的最小几何输入（不 import，避免环形依赖） */
export interface DiveGeometryInput {
  vw: number
  vh: number
  cardLeft: number
  cardTop: number
  cardWidth: number
  cardHeight: number
}

/** 入场时间线总长 = filledAt：调用方在这一刻切路由 / 揭幕 */
export const DIVE_OPEN_TOTAL = 560
/** 入场总长（同上，语义别名，供注册表 timing 直接用） */
export const DIVE_OPEN_FILLED_AT = DIVE_OPEN_TOTAL
/** 阅读器就绪后的揭幕时长（由 BookOpening 统一淡掉根节点） */
export const DIVE_REVEAL_FOR = 180

/** 封面替身布局倍数：布局 = 卡尺寸 ×K，动画 scale 走 1/K → 1，永远不放大位图 */
const COVER_K = 2.6
/** 封面 canvas 相对布局尺寸的超采样倍数（最大视觉 2.6× 时仍有余量） */
const COVER_DPR = 1.5
/** 书卡封面圆角（和 library.css 的 .book-card__frame / .book-cover 一致） */
const CARD_RADIUS = { tl: 5, tr: 9, br: 9, bl: 5 }

const DESIGN_W = 1184
const DESIGN_H = 761
const DEFAULT_CARD_W = 170
const DEFAULT_CARD_H = 255

const RAY_COUNT = 7
const MOTE_COUNT = 8
const ECHO_COUNT = 3

/* 缓动：关键帧里各自写（track 统一 linear，逐段 easing 写在起始关键帧上） */
const EASE_INHALE = 'cubic-bezier(0.4, 0, 0.2, 1)'
const EASE_PAN = 'cubic-bezier(0.22, 0.75, 0.3, 1)'
const EASE_PUSH = 'cubic-bezier(0.55, 0, 0.85, 0.35)'
const EASE_DISSOLVE = 'cubic-bezier(0.6, 0, 0.9, 0.4)'
const EASE_WASH = 'cubic-bezier(0.45, 0, 0.75, 1)'
const EASE_SOFT = 'cubic-bezier(0.3, 0.9, 0.35, 1)'
const EASE_SETTLE = 'cubic-bezier(0.22, 1, 0.32, 1)'
const EASE_SLIDE = 'cubic-bezier(0.3, 0.6, 0.4, 1)'
const EASE_FILL = 'cubic-bezier(0.3, 0, 0.4, 1)'
const EASE_WIPE = 'cubic-bezier(0.4, 0, 0.5, 1)'

/* ==========================================================================
 * 1. 颜色 / 主题（与 ink runtime 同一套解析方式）
 * ========================================================================== */

type Rgb = [number, number, number]
type DiveTheme = 'light' | 'sepia' | 'dark'

interface DivePalette {
  theme: DiveTheme
  dark: boolean
  ink: Rgb
  paper: Rgb
  paper2: Rgb
  gold: Rgb
  vermilion: Rgb
  scrim: Rgb
}

const FALLBACK_TOKENS: Record<
  DiveTheme,
  { ink: Rgb; paper: Rgb; paper2: Rgb; gold: Rgb; vermilion: Rgb; scrim: Rgb }
> = {
  light: {
    ink: [32, 36, 46],
    paper: [251, 247, 239],
    paper2: [245, 239, 227],
    gold: [217, 164, 65],
    vermilion: [169, 79, 43],
    scrim: [28, 22, 16]
  },
  sepia: {
    ink: [69, 54, 40],
    paper: [243, 231, 209],
    paper2: [236, 223, 198],
    gold: [169, 118, 31],
    vermilion: [154, 79, 38],
    scrim: [43, 32, 20]
  },
  dark: {
    ink: [5, 7, 12],
    paper: [20, 22, 27],
    paper2: [14, 16, 20],
    gold: [217, 164, 65],
    vermilion: [224, 160, 111],
    scrim: [3, 4, 7]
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
        const num = piece.includes('%') ? (parseFloat(piece) * 255) / 100 : parseFloat(piece)
        if (Number.isNaN(num)) return null
        out.push(Math.round(clamp(num, 0, 255)))
      }
      return [out[0], out[1], out[2]]
    }
  }
  return null
}

function readTheme(root: HTMLElement): DiveTheme {
  if (root.classList.contains('book-stage--theme-dark')) return 'dark'
  if (root.classList.contains('book-stage--theme-sepia')) return 'sepia'
  return 'light'
}

function readToken(style: CSSStyleDeclaration, name: string, fallback: Rgb): Rgb {
  return parseRgb(style.getPropertyValue(name)) ?? fallback
}

function resolvePalette(root: HTMLElement): DivePalette {
  const theme = readTheme(root)
  const fallback = FALLBACK_TOKENS[theme]
  const style = getComputedStyle(root)
  return {
    theme,
    dark: theme === 'dark',
    ink: readToken(style, '--s-ink', fallback.ink),
    paper: readToken(style, '--s-paper', fallback.paper),
    paper2: readToken(style, '--s-paper2', fallback.paper2),
    gold: readToken(style, '--s-gold', fallback.gold),
    vermilion: readToken(style, '--s-vermilion', fallback.vermilion),
    scrim: readToken(style, '--s-scrim', fallback.scrim)
  }
}

function applyPaletteVars(mount: HTMLElement, palette: DivePalette): void {
  const set = (name: string, value: string): void => mount.style.setProperty(name, value)
  set('--d-ink-rgb', channels(palette.ink))
  set('--d-paper-rgb', channels(palette.paper))
  set('--d-paper2-rgb', channels(palette.paper2))
  set('--d-paper-hi-rgb', channels(mix(palette.paper, [255, 255, 255], palette.dark ? 0.1 : 0.55)))
  set('--d-gold-rgb', channels(palette.gold))
  set('--d-vermilion-rgb', channels(palette.vermilion))
  set('--d-scrim-rgb', channels(palette.scrim))
  set('--d-gold-soft-rgb', channels(mix(palette.gold, palette.paper, 0.45)))
  set('--d-warm-rgb', channels(mix(palette.paper, palette.gold, 0.22)))
  set('--d-fiber-rgb', channels(mix(palette.ink, palette.paper, 0.35)))
  set('--d-pages-light', `rgb(${channels(mix(palette.paper, [255, 255, 255], 0.25))})`)
  set('--d-pages-dark', `rgb(${channels(mix(palette.scrim, palette.paper, 0.32))})`)
}

/* ==========================================================================
 * 2. 噪点纹理（32px tile，按主题缓存；挂载时烘一次）
 * ========================================================================== */

function makeCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  return canvas
}

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  return canvas.getContext('2d')
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const GRAIN_SIZE = 32
const grainCache = new Map<DiveTheme, string>()
const textureStats = { lastBuildMs: 0, builds: 0 }

/** 32×32 稀疏噪点 tile：纸纹 / 尘埃质感，比整屏位图便宜两个数量级 */
function buildGrainTile(palette: DivePalette): string {
  const start = typeof performance !== 'undefined' ? performance.now() : 0
  const canvas = makeCanvas(GRAIN_SIZE, GRAIN_SIZE)
  const ctx = context2d(canvas)
  if (!ctx) return ''
  const random = mulberry32(0x5eed2026)
  const rgb = palette.dark
    ? mix(palette.paper, [255, 255, 255], 0.55)
    : mix(palette.ink, [90, 72, 48], 0.22)
  const image = ctx.createImageData(GRAIN_SIZE, GRAIN_SIZE)
  const data = image.data
  for (let i = 0; i < GRAIN_SIZE * GRAIN_SIZE; i += 1) {
    const roll = random()
    // 稀疏多层：深 20 / 中 11 / 浅 6 / 极浅 3（full-screen 静态纸面上也够淡）
    let alpha = 0
    if (roll < 0.1) alpha = palette.dark ? 14 : 20
    else if (roll < 0.2) alpha = palette.dark ? 9 : 11
    else if (roll < 0.31) alpha = palette.dark ? 5 : 6
    else if (roll < 0.4) alpha = palette.dark ? 3 : 3
    const offset = i * 4
    data[offset] = rgb[0]
    data[offset + 1] = rgb[1]
    data[offset + 2] = rgb[2]
    data[offset + 3] = alpha
  }
  ctx.putImageData(image, 0, 0)
  const url = canvas.toDataURL('image/png')
  const end = typeof performance !== 'undefined' ? performance.now() : 0
  textureStats.lastBuildMs = Math.round((end - start) * 100) / 100
  textureStats.builds += 1
  return url
}

function acquireGrain(palette: DivePalette): string {
  const cached = grainCache.get(palette.theme)
  if (cached) return cached
  const tile = buildGrainTile(palette)
  if (tile) grainCache.set(palette.theme, tile)
  return tile
}

/** 供调试 / 集成自测：噪点纹理最近一次烘焙耗时与次数 */
export function diveTextureStats(): { lastBuildMs: number; builds: number } {
  return { ...textureStats }
}

/* ==========================================================================
 * 3. 几何
 * ========================================================================== */

interface DiveGeometry {
  vw: number
  vh: number
  card: DiveCard
  /** 卡中心 / 视口中心 */
  cx: number
  cy: number
  vcx: number
  vcy: number
  /** 把卡中心搬到画面中心需要的屏幕像素平移 */
  pushX: number
  pushY: number
  /** 封面替身的布局尺寸 = 卡尺寸 ×COVER_K */
  coverW: number
  coverH: number
  /** 卡矩形在封面布局里的偏移（(coverW - cardW) / 2） */
  cardOffsetX: number
  cardOffsetY: number
  /** 长的那张纸长到满屏时的 scale */
  coverFull: number
  glowSize: number
}

function diveGeometry(scene: DiveScene): DiveGeometry {
  const card: DiveCard = {
    left: scene.card.left,
    top: scene.card.top,
    width: Math.max(1, scene.card.width),
    height: Math.max(1, scene.card.height)
  }
  const vw = Math.max(1, scene.viewport.width)
  const vh = Math.max(1, scene.viewport.height)
  const cx = card.left + card.width / 2
  const cy = card.top + card.height / 2
  const coverW = card.width * COVER_K
  const coverH = card.height * COVER_K
  return {
    vw,
    vh,
    card,
    cx,
    cy,
    vcx: vw / 2,
    vcy: vh / 2,
    pushX: vw / 2 - cx,
    pushY: vh / 2 - cy,
    coverW,
    coverH,
    cardOffsetX: (coverW - card.width) / 2,
    cardOffsetY: (coverH - card.height) / 2,
    coverFull: vw / coverW,
    glowSize: card.width * 2.5
  }
}

/* ==========================================================================
 * 4. scene 构造（给 Stage 组件 / 注册表适配用）
 * ========================================================================== */

/** 由真实应用的 BookGeometry 构造 DiveScene（coverSrc/title 可缺省，build 时会与缓存合并） */
export function diveSceneFromGeometry(
  geometry: DiveGeometryInput,
  extras: { coverSrc?: string | null; title?: string } = {}
): DiveScene {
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

function fallbackCard(vw: number, vh: number): DiveCard {
  const width = Math.min(DEFAULT_CARD_W, Math.max(90, vw * 0.22))
  const height = Math.min(DEFAULT_CARD_H, Math.max(140, vh * 0.42))
  return { left: vw / 2 - width / 2, top: vh / 2 - height / 2, width, height }
}

function measureCardEl(root: HTMLElement, el: Element): DiveCard | null {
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
function measurePreviewCard(root: HTMLElement): DiveCard | null {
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
 * 给 Stage 组件用：从舞台根 + props 量出 DiveScene。
 * - 真实应用：找书库里正在开/合的那张 `.book-card__frame`（开书时它 visibility:hidden 但 layout 仍在）；
 * - 设置页试看：读 `.motion-preview__poster` 的 mock 布局；
 * - 都量不到时退回「视口正中 170×255」，与 BookOpening 自己的兜底一致。
 */
export function diveSceneFor(
  root: HTMLElement,
  extras: { coverSrc?: string | null; title?: string } = {}
): DiveScene {
  const vw = root.clientWidth || DESIGN_W
  const vh = root.clientHeight || DESIGN_H
  let card: DiveCard | null = null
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

function fallbackScene(): DiveScene {
  return {
    viewport: { width: DESIGN_W, height: DESIGN_H },
    card: fallbackCard(DESIGN_W, DESIGN_H),
    coverSrc: null,
    title: ''
  }
}

function mergeScene(primary: DiveScene | null, cached: DiveScene | null): DiveScene {
  if (!primary) return cached ?? fallbackScene()
  if (!cached) return primary
  return {
    viewport: primary.viewport,
    card: primary.card,
    coverSrc: primary.coverSrc ?? cached.coverSrc,
    title: primary.title || cached.title
  }
}

/* ==========================================================================
 * 5. DOM 构建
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

const num = (value: number): number => Math.round(value * 1000) / 1000

function px(value: number): string {
  return `${num(value)}px`
}

function fmt(value: number): string {
  return value.toFixed(6)
}

function translateScale(x: number, y: number, scale: number): string {
  return `translate(${px(x)}, ${px(y)}) scale(${fmt(scale)})`
}

function translateRotateScale(x: number, y: number, rotate: number, scale: number): string {
  return `translate(${px(x)}, ${px(y)}) rotate(${num(rotate)}deg) scale(${fmt(scale)})`
}

/** 元素绝对定位（相对挂载点 = 舞台根，逻辑像素） */
function place(
  el: HTMLElement,
  left: number,
  top: number,
  width: number,
  height: number
): void {
  el.style.left = px(left)
  el.style.top = px(top)
  el.style.width = px(width)
  el.style.height = px(height)
}

interface DiveEcho {
  el: HTMLDivElement
  rotate: number
  offsetX: number
  offsetY: number
  ratio: number
  opacity: number
  to: number
  fadeEnd: number
}

interface DiveRay {
  el: HTMLDivElement
  angle: number
}

interface DiveMote {
  el: HTMLDivElement
  dx: number
  dy: number
  norm: number
}

interface DiveOpenDom {
  shade: HTMLDivElement
  glow: HTMLDivElement
  echoes: DiveEcho[]
  paper: HTMLDivElement
  paperFull: HTMLDivElement
  cover: HTMLDivElement
  coverCanvas: HTMLCanvasElement
  frame: HTMLDivElement
  sweeps: HTMLDivElement[]
  rays: DiveRay[]
  motes: DiveMote[]
}

const ECHO_SPECS = [
  { ratio: 1.02, rotate: 1.2, offsetX: 3, offsetY: 2, opacity: 0.42, to: 3.7, fadeEnd: 540 },
  { ratio: 1.035, rotate: -0.85, offsetX: -4, offsetY: 3, opacity: 0.3, to: 3.9, fadeEnd: 550 },
  { ratio: 1.05, rotate: 0.55, offsetX: 5, offsetY: -3, opacity: 0.22, to: 4.1, fadeEnd: 560 }
]

function buildCoverCanvas(geo: DiveGeometry): HTMLCanvasElement {
  const canvas = makeCanvas(geo.coverW * COVER_DPR, geo.coverH * COVER_DPR)
  canvas.className = 'dive-cover__canvas'
  canvas.width = Math.max(1, Math.round(geo.coverW * COVER_DPR))
  canvas.height = Math.max(1, Math.round(geo.coverH * COVER_DPR))
  return canvas
}

/** 把封面源画进 canvas（object-fit: cover 的同一套算法），保持和书卡封面一致的裁切 */
function drawCover(canvas: HTMLCanvasElement, source: CanvasImageSource, sourceW: number, sourceH: number): boolean {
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

function buildOpenDom(
  mount: HTMLElement,
  scene: DiveScene,
  geo: DiveGeometry,
  state: DiveState,
  phase: 'open' | 'close'
): DiveOpenDom {
  mount.replaceChildren()
  const card = geo.card

  const shade = addDiv(mount, 'dive-shade')

  const glow = addDiv(mount, 'dive-glow')
  place(glow, geo.cx - geo.glowSize / 2, geo.cy - geo.glowSize / 2, geo.glowSize, geo.glowSize)

  const echoes: DiveEcho[] = ECHO_SPECS.map((spec, index) => {
    const el = addDiv(mount, 'dive-echo')
    el.style.zIndex = String(7 - index)
    el.style.setProperty('--d-echo-rotate', `${num(spec.rotate)}deg`)
    place(el, card.left, card.top, card.width, card.height)
    return {
      el,
      rotate: spec.rotate,
      offsetX: spec.offsetX,
      offsetY: spec.offsetY,
      ratio: spec.ratio,
      opacity: spec.opacity,
      to: spec.to,
      fadeEnd: spec.fadeEnd
    }
  })

  const paper = addDiv(mount, 'dive-paper')
  addDiv(paper, 'dive-paper__edge')
  place(paper, geo.cx - geo.coverW / 2, geo.cy - geo.coverH / 2, geo.coverW, geo.coverH)

  const paperFull = addDiv(mount, 'dive-paper-full')

  // 封面替身：布局 = 卡尺寸 ×K；canvas 铺满布局，容器 scale 1/K 时视觉正好是书卡
  const cover = addDiv(mount, 'dive-cover')
  place(cover, geo.cx - geo.coverW / 2, geo.cy - geo.coverH / 2, geo.coverW, geo.coverH)
  const coverCanvas = buildCoverCanvas(geo)
  cover.appendChild(coverCanvas)
  // 书卡右侧的纸页叠层（开书时真卡 frame 被 visibility:hidden，替身必须自带这一条）
  const pages = createDiv('dive-cover__pages')
  // 容器视觉范围 = 书卡；书卡内 1px = 布局 COVER_K px。
  // 真书卡纸页叠层：right:-6px / width:7px / top:bottom:7px → 视觉上从封面右缘 -1px 处伸出去 6px。
  place(pages, (card.width - 1) * COVER_K, 7 * COVER_K, 7 * COVER_K, Math.max(1, (card.height - 14) * COVER_K))
  cover.appendChild(pages)
  // 封面初始字（没有封面图时兜底：书名首字，和书库 .book-cover--empty 一致）
  const initial = createDiv('dive-cover__initial')
  initial.textContent = (scene.title || '书').slice(0, 1)
  cover.appendChild(initial)
  addDiv(cover, 'dive-cover__sheen')
  addDiv(cover, 'dive-cover__wash')
  addDiv(cover, 'dive-cover__lumen')
  if (phase === 'close') {
    // 合书目标位置的真书卡还在（.is-closing 不隐身），外阴影由真卡提供，替身不重复投影
    cover.classList.add('dive-cover--on-card')
  }
  state.coverCanvasEl = coverCanvas
  state.coverEl = cover
  drawStoredCover(state)

  const inset = 0.034
  const frame = addDiv(mount, 'dive-frame')
  place(
    frame,
    card.left + card.width * inset,
    card.top + card.height * inset,
    card.width * (1 - inset * 2),
    card.height * (1 - inset * 2)
  )

  const sweepW = geo.vw * 0.85
  const sweepH = geo.vh * 0.85
  const sweeps = [0, 1].map(() => {
    const el = addDiv(mount, 'dive-sweep')
    place(el, geo.vcx - sweepW / 2, geo.vcy - sweepH / 2, sweepW, sweepH)
    return el
  })

  const rayRandom = mulberry32(0x5ee1)
  const rays: DiveRay[] = []
  for (let index = 0; index < RAY_COUNT; index += 1) {
    const angle = (index / RAY_COUNT) * 360 + (rayRandom() - 0.5) * 18
    const length = Math.hypot(geo.vw, geo.vh) * (0.34 + rayRandom() * 0.16)
    const thickness = 0.8 + rayRandom() * 0.7
    const el = addDiv(mount, 'dive-ray')
    place(el, geo.vcx, geo.vcy - thickness / 2, length, thickness)
    rays.push({ el, angle })
  }

  const moteRandom = mulberry32(0xbeef)
  const motes: DiveMote[] = []
  for (let index = 0; index < MOTE_COUNT; index += 1) {
    const size = 1 + moteRandom() * 1.4
    const el = addDiv(mount, 'dive-mote')
    place(el, geo.vcx - size / 2, geo.vcy - size / 2, size, size)
    const angle = moteRandom() * Math.PI * 2
    const norm = 0.16 + moteRandom() * 0.68
    const radius = Math.hypot(geo.vw, geo.vh) * 0.5 * norm
    motes.push({ el, dx: Math.cos(angle) * radius, dy: Math.sin(angle) * radius, norm })
  }

  return { shade, glow, echoes, paper, paperFull, cover, coverCanvas, frame, sweeps, rays, motes }
}

/* ==========================================================================
 * 6. 状态 / 封面
 * ========================================================================== */

interface DiveState {
  root: HTMLElement
  mount: HTMLElement
  scene: DiveScene
  palette: DivePalette
  grain: string
  anims: Animation[]
  coverCanvas: HTMLCanvasElement | null
  coverCanvasEl: HTMLCanvasElement | null
  coverEl: HTMLElement | null
  coverSrc: string | null
  coverLoading: boolean
  coverToken: number
  timers: Array<ReturnType<typeof setTimeout>>
}

const states = new WeakMap<HTMLElement, DiveState>()

function clearTimers(state: DiveState): void {
  for (const id of state.timers) clearTimeout(id)
  state.timers = []
}

function cancelAnims(state: DiveState): void {
  for (const animation of state.anims) {
    try {
      animation.cancel()
    } catch {
      /* 已取消/已结束的动画再 cancel 可能抛错，忽略 */
    }
  }
  state.anims = []
}

/** 从真实书卡里已 decode 的 <img> 直接画封面位图：保证第 0 帧不缺图 */
function captureCoverFromDom(root: HTMLElement, geo: DiveGeometry): HTMLCanvasElement | null {
  const doc = root.ownerDocument
  const candidates = doc.querySelectorAll<HTMLImageElement>(
    '.book-card.is-opening img.book-cover, .book-card.is-closing img.book-cover'
  )
  for (const img of Array.from(candidates)) {
    if (!img.complete || !img.naturalWidth || !img.naturalHeight) continue
    const canvas = makeCanvas(geo.coverW * COVER_DPR, geo.coverH * COVER_DPR)
    if (drawCover(canvas, img, img.naturalWidth, img.naturalHeight)) return canvas
  }
  return null
}

/** 异步兜底：Stage 挂载时书卡还没有 decode 好的 <img>，等图加载完再补画进 canvas */
function loadCoverAsync(state: DiveState, src: string): void {
  if (typeof Image === 'undefined') return
  state.coverLoading = true
  const token = state.coverToken
  const geo = diveGeometry(state.scene)
  const img = new Image()
  img.decoding = 'async'
  const settle = (): void => {
    if (state.coverToken !== token) return
    state.coverLoading = false
    const canvas = makeCanvas(geo.coverW * COVER_DPR, geo.coverH * COVER_DPR)
    if (drawCover(canvas, img, img.naturalWidth || 1, img.naturalHeight || 1)) {
      state.coverCanvas = canvas
      drawStoredCover(state)
    }
  }
  img.onload = settle
  img.onerror = () => {
    if (state.coverToken === token) state.coverLoading = false
  }
  img.src = src
  if (typeof img.decode === 'function') {
    img.decode().then(settle, () => {
      /* onload 里已经处理成功路径，decode 失败不额外动作 */
    })
  }
}

/** 把 state.coverCanvas 画进当前舞台的封面 canvas；没有图时给空卡兜底样式 */
function drawStoredCover(state: DiveState): void {
  const el = state.coverCanvasEl
  if (!el) return
  const ok = state.coverCanvas ? drawCover(el, state.coverCanvas, el.width, el.height) : false
  const cover = state.coverEl
  if (cover) cover.classList.toggle('is-empty', !ok)
}

function applySceneVars(mount: HTMLElement, scene: DiveScene, geo: DiveGeometry): void {
  mount.style.setProperty('--d-vw', px(geo.vw))
  mount.style.setProperty('--d-vh', px(geo.vh))
  mount.style.setProperty('--d-cw', px(geo.card.width))
  mount.style.setProperty('--d-ch', px(geo.card.height))
  mount.style.setProperty('--d-k', fmt(COVER_K))
  mount.style.setProperty('--d-cover-w', px(geo.coverW))
  mount.style.setProperty('--d-cover-h', px(geo.coverH))
  mount.style.setProperty('--d-cover-full', fmt(geo.coverFull))
  mount.dataset.diveTitle = scene.title
}

/**
 * 幂等挂载：建挂载点、解析主题、烘噪点纹理、准备封面位图；层由 buildDiveOpen 建。
 * 重复调用不重复建 DOM / 不重复烘纹理；主题或封面变了才更新。
 */
export function ensureDiveMounted(root: HTMLElement, scene: DiveScene): void {
  let mount = root.querySelector<HTMLElement>('[data-dive-mount]')
  if (!mount) {
    mount = createDiv('book-motion-dive')
    mount.dataset.diveMount = ''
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
      grain: '',
      anims: [],
      coverCanvas: null,
      coverCanvasEl: null,
      coverEl: null,
      coverSrc: null,
      coverLoading: false,
      coverToken: 0,
      timers: []
    }
    states.set(root, state)
    state.grain = acquireGrain(state.palette)
  } else {
    state.mount = mount
    if (state.palette.theme !== theme) {
      state.palette = resolvePalette(root)
      state.grain = acquireGrain(state.palette)
    }
  }
  state.scene = mergeScene(scene, state.scene)
  const geo = diveGeometry(state.scene)
  applySceneVars(mount, state.scene, geo)
  applyPaletteVars(mount, state.palette)
  if (state.grain) mount.style.setProperty('--d-grain', `url("${state.grain}")`)

  // 封面位图：优先从真实书卡里已 decode 的 <img> 直接画（同步，保证首帧）
  const captured = captureCoverFromDom(root, geo)
  if (captured) {
    state.coverCanvas = captured
    state.coverSrc = state.scene.coverSrc
    drawStoredCover(state)
    return
  }
  const src = state.scene.coverSrc
  if (src && src !== state.coverSrc && !state.coverLoading) {
    state.coverSrc = src
    state.coverToken += 1
    loadCoverAsync(state, src)
  }
}

/* ==========================================================================
 * 7. OPEN 时间线（0 → 560ms，可整条倒放）
 * ========================================================================== */

/** 绝对毫秒；track 负责换算成 offset，并强制补一帧 offset:1 */
interface TrackKey {
  t: number
  props: Keyframe
  easing?: string
}

/**
 * 把一个元素的关键帧交给 WAAPI：duration 统一 560ms、delay 0、easing linear、fill both。
 * 关键帧里的 easing 是「从本帧到下一帧」的曲线；最后一帧不需要 easing。
 * 创建后立刻 pause 在 0：调用方正放或倒放都从确定状态出发。
 */
function track(state: DiveState, el: Element | null, keys: TrackKey[], label: string): Animation | null {
  if (!el) return null
  const target = el as HTMLElement
  if (typeof target.animate !== 'function') return null
  if (!keys.length) return null
  const frames: Keyframe[] = keys.map((key, index) => {
    const frame: Keyframe = {
      offset: clamp(key.t / DIVE_OPEN_TOTAL, 0, 1),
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
    duration: DIVE_OPEN_TOTAL,
    delay: 0,
    easing: 'linear',
    fill: 'both'
  })
  animation.pause()
  animation.currentTime = 0
  state.anims.push(animation)
  void label
  return animation
}

function buildDiveTimeline(state: DiveState, dom: DiveOpenDom, geo: DiveGeometry): Animation[] {
  const started = state.anims.length
  const add = (el: Element | null, keys: TrackKey[], label: string): void => {
    track(state, el, keys, label)
  }
  const push = { x: geo.pushX, y: geo.pushY }
  const coverScale = (visual: number): number => visual / COVER_K

  // ---- 封面替身：吸气 → 摇到正中 → 纯推近（视觉 1 → 2.6×）→ 漂白淡出 ----
  const coverTransform = (x: number, y: number, visualScale: number): string =>
    translateScale(x, y, coverScale(visualScale))
  add(
    dom.cover,
    [
      { t: 0, props: { transform: coverTransform(0, 0, 1) }, easing: EASE_INHALE },
      { t: 80, props: { transform: coverTransform(0, 0, 1.05) }, easing: EASE_PAN },
      { t: 240, props: { transform: coverTransform(push.x, push.y, 1.95) }, easing: EASE_PUSH },
      { t: 400, props: { transform: coverTransform(push.x, push.y, 2.6) }, easing: EASE_SOFT },
      { t: DIVE_OPEN_TOTAL, props: { transform: coverTransform(push.x, push.y, 2.6) } }
    ],
    'cover-transform'
  )
  add(
    dom.cover,
    [
      { t: 0, props: { opacity: 1 }, easing: 'linear' },
      { t: 400, props: { opacity: 1 }, easing: EASE_DISSOLVE },
      { t: 480, props: { opacity: 0 } },
      { t: DIVE_OPEN_TOTAL, props: { opacity: 0 } }
    ],
    'cover-opacity'
  )

  // 漂白：纯纸色蒙层从 280 起盖住封面图，容器 480 前淡出，不留半透明灰雾
  const wash = dom.cover.querySelector<HTMLElement>('.dive-cover__wash')
  add(
    wash,
    [
      { t: 0, props: { opacity: 0 }, easing: EASE_WASH },
      { t: 280, props: { opacity: 0 }, easing: EASE_WASH },
      { t: 420, props: { opacity: 1 } },
      { t: DIVE_OPEN_TOTAL, props: { opacity: 1 } }
    ],
    'cover-wash'
  )

  const sheen = dom.cover.querySelector<HTMLElement>('.dive-cover__sheen')
  add(
    sheen,
    [
      { t: 0, props: { opacity: 0 }, easing: EASE_SOFT },
      { t: 120, props: { opacity: 0.14 }, easing: 'linear' },
      { t: 300, props: { opacity: 0.14 }, easing: EASE_DISSOLVE },
      { t: 430, props: { opacity: 0 } },
      { t: DIVE_OPEN_TOTAL, props: { opacity: 0 } }
    ],
    'cover-sheen'
  )

  const lumen = dom.cover.querySelector<HTMLElement>('.dive-cover__lumen')
  add(
    lumen,
    [
      { t: 0, props: { opacity: 0 }, easing: 'linear' },
      { t: 140, props: { opacity: 0 }, easing: EASE_SOFT },
      { t: 340, props: { opacity: 0.28 }, easing: EASE_DISSOLVE },
      { t: 470, props: { opacity: 0 } },
      { t: DIVE_OPEN_TOTAL, props: { opacity: 0 } }
    ],
    'cover-lumen'
  )

  // ---- 金色细框：跟封面一起摇/推，400ms 后冲到 4.2 像门框掠过 ----
  add(
    dom.frame,
    [
      { t: 0, props: { transform: translateScale(0, 0, 1) }, easing: EASE_INHALE },
      { t: 80, props: { transform: translateScale(0, 0, 1.05) }, easing: EASE_PAN },
      { t: 240, props: { transform: translateScale(push.x, push.y, 1.95) }, easing: EASE_PUSH },
      { t: 400, props: { transform: translateScale(push.x, push.y, 2.6) }, easing: EASE_SLIDE },
      {
        t: 480,
        props: { transform: translateScale(push.x * 1.06, push.y * 1.06, 4.2) }
      },
      {
        t: DIVE_OPEN_TOTAL,
        props: { transform: translateScale(push.x * 1.06, push.y * 1.06, 4.2) }
      }
    ],
    'frame-transform'
  )
  add(
    dom.frame,
    [
      { t: 0, props: { opacity: 0 }, easing: EASE_SOFT },
      { t: 80, props: { opacity: 0.3 }, easing: 'linear' },
      { t: 380, props: { opacity: 0.8 }, easing: EASE_WIPE },
      { t: 480, props: { opacity: 0 } },
      { t: DIVE_OPEN_TOTAL, props: { opacity: 0 } }
    ],
    'frame-opacity'
  )

  // ---- 纸页回声 ×3：贴着主体一起运镜，400 之后冲向镜头并淡出 ----
  for (const echo of dom.echoes) {
    const rot = ` rotate(${num(echo.rotate)}deg)`
    add(
      echo.el,
      [
        {
          t: 0,
          props: { transform: `translate(0px, 0px)${rot} scale(${fmt(echo.ratio)})` },
          easing: EASE_INHALE
        },
        {
          t: 80,
          props: { transform: `translate(0px, 0px)${rot} scale(${fmt(1.05 * echo.ratio)})` },
          easing: EASE_PAN
        },
        {
          t: 240,
          props: {
            transform:
              `translate(${px(push.x + echo.offsetX * 0.6)}, ${px(push.y + echo.offsetY * 0.6)})` +
              rot +
              ` scale(${fmt(1.95 * echo.ratio)})`
          },
          easing: EASE_PUSH
        },
        {
          t: 400,
          props: {
            transform:
              `translate(${px(push.x + echo.offsetX)}, ${px(push.y + echo.offsetY)})` +
              rot +
              ` scale(${fmt(2.6 * echo.ratio)})`
          },
          easing: EASE_SOFT
        },
        {
          t: 480,
          props: {
            transform:
              `translate(${px(push.x + echo.offsetX * 1.4)}, ${px(push.y + echo.offsetY * 1.4)})` +
              rot +
              ` scale(${fmt(3.05 * echo.ratio)})`
          },
          easing: EASE_FILL
        },
        {
          t: DIVE_OPEN_TOTAL,
          props: {
            transform:
              `translate(${px(push.x + echo.offsetX * 2)}, ${px(push.y + echo.offsetY * 2)})` +
              rot +
              ` scale(${fmt(echo.to)})`
          }
        }
      ],
      'echo-transform'
    )
    const echoOpacityKeys: TrackKey[] = [
      { t: 0, props: { opacity: 0 }, easing: EASE_SOFT },
      { t: 130, props: { opacity: 0 }, easing: 'linear' },
      { t: 260, props: { opacity: echo.opacity }, easing: 'linear' },
      { t: echo.fadeEnd - 60, props: { opacity: echo.opacity }, easing: EASE_DISSOLVE },
      { t: Math.min(echo.fadeEnd, DIVE_OPEN_TOTAL - 1), props: { opacity: 0 } }
    ]
    if (echo.fadeEnd < DIVE_OPEN_TOTAL) {
      echoOpacityKeys.push({ t: DIVE_OPEN_TOTAL, props: { opacity: 0 } })
    }
    add(echo.el, echoOpacityKeys, 'echo-opacity')
  }

  // ---- 长的那张纸：从卡矩形长到满屏（布局小，缩放便宜）----
  add(
    dom.paper,
    [
      { t: 0, props: { transform: translateScale(0, 0, 1 / COVER_K) } },
      {
        t: 150,
        props: { transform: translateScale(push.x * 0.35, push.y * 0.35, 0.5) }
      },
      {
        t: 250,
        props: { transform: translateScale(push.x * 0.75, push.y * 0.75, 1.2) },
        easing: EASE_PUSH
      },
      {
        t: 330,
        props: {
          transform: translateScale(push.x * 0.95, push.y * 0.95, geo.coverFull * 0.82)
        },
        easing: EASE_FILL
      },
      {
        t: 400,
        props: { transform: translateScale(push.x, push.y, geo.coverFull * 1.03) },
        easing: EASE_SETTLE
      },
      {
        t: 480,
        props: { transform: translateScale(push.x, push.y, geo.coverFull) }
      },
      {
        t: DIVE_OPEN_TOTAL,
        props: { transform: translateScale(push.x, push.y, geo.coverFull) }
      }
    ],
    'paper-transform'
  )
  add(
    dom.paper,
    [
      { t: 0, props: { opacity: 0 }, easing: 'linear' },
      { t: 240, props: { opacity: 0 }, easing: EASE_WIPE },
      { t: 320, props: { opacity: 1 } },
      { t: DIVE_OPEN_TOTAL, props: { opacity: 1 } }
    ],
    'paper-opacity'
  )

  // ---- 静态全屏纸面：只淡入（只栅格化一次），400ms 起完全不透明接管画面 ----
  add(
    dom.paperFull,
    [
      { t: 0, props: { opacity: 0 }, easing: 'linear' },
      { t: 320, props: { opacity: 0 }, easing: EASE_WIPE },
      { t: 400, props: { opacity: 1 } },
      { t: DIVE_OPEN_TOTAL, props: { opacity: 1 } }
    ],
    'paper-full-opacity'
  )

  // ---- 压暗 + 暗角（在封面/纸页下面，只压书架）----
  add(
    dom.shade,
    [
      { t: 0, props: { opacity: 0 } },
      { t: 110, props: { opacity: 0.56 } },
      { t: 240, props: { opacity: 0.8 } },
      { t: 340, props: { opacity: 0.95 } },
      { t: 450, props: { opacity: 0.78 } },
      { t: DIVE_OPEN_TOTAL, props: { opacity: 0.5 } }
    ],
    'shade'
  )

  // ---- 书卡暖光 ----
  add(
    dom.glow,
    [
      { t: 0, props: { opacity: 0 }, easing: EASE_SOFT },
      { t: 120, props: { opacity: 0.5 } },
      { t: 250, props: { opacity: 0.34 }, easing: EASE_SLIDE },
      { t: 420, props: { opacity: 0 } },
      { t: DIVE_OPEN_TOTAL, props: { opacity: 0 } }
    ],
    'glow-opacity'
  )
  add(
    dom.glow,
    [
      { t: 0, props: { transform: 'scale(1)' }, easing: EASE_SOFT },
      { t: 420, props: { transform: 'scale(1.5)' } },
      { t: DIVE_OPEN_TOTAL, props: { transform: 'scale(1.5)' } }
    ],
    'glow-transform'
  )

  // ---- 速度光线 ×7 ----
  for (const ray of dom.rays) {
    const rot = `rotate(${num(ray.angle)}deg)`
    add(
      ray.el,
      [
        {
          t: 0,
          props: { transform: `${rot} scaleX(0.14)`, opacity: 0 },
          easing: EASE_SOFT
        },
        { t: 110, props: { transform: `${rot} scaleX(0.2)`, opacity: 0 }, easing: EASE_SOFT },
        {
          t: 260,
          props: { transform: `${rot} scaleX(0.62)`, opacity: 0.55 },
          easing: 'linear'
        },
        {
          t: 420,
          props: { transform: `${rot} scaleX(0.92)`, opacity: 0.32 },
          easing: 'linear'
        },
        { t: 540, props: { transform: `${rot} scaleX(1.1)`, opacity: 0 } },
        { t: DIVE_OPEN_TOTAL, props: { transform: `${rot} scaleX(1.1)`, opacity: 0 } }
      ],
      'ray'
    )
  }

  // ---- 尘埃 ×8：从中心向外甩出，越靠边越慢越淡 ----
  dom.motes.forEach((mote, index) => {
    const start = 90 + index * 10 + mote.norm * 50
    const peakAt = start + 40 + mote.norm * 40
    const endAt = 470 + mote.norm * 60
    const peak = 0.72 - mote.norm * 0.32
    add(
      mote.el,
      [
        {
          t: 0,
          props: { transform: 'translate(0px, 0px) scale(1)', opacity: 0 },
          easing: 'cubic-bezier(0.1, 0.7, 0.3, 1)'
        },
        { t: start, props: { transform: 'translate(0px, 0px) scale(1)', opacity: 0 } },
        {
          t: peakAt,
          props: {
            transform: `translate(${px(mote.dx * 0.22)}, ${px(mote.dy * 0.22)}) scale(0.95)`,
            opacity: peak
          }
        },
        {
          t: endAt,
          props: {
            transform: `translate(${px(mote.dx)}, ${px(mote.dy)}) scale(0.45)`,
            opacity: 0
          }
        },
        {
          t: DIVE_OPEN_TOTAL,
          props: {
            transform: `translate(${px(mote.dx)}, ${px(mote.dy)}) scale(0.45)`,
            opacity: 0
          }
        }
      ],
      'mote'
    )
  })

  // ---- 纸浪 ×2：落定段扫过纸面 ----
  add(
    dom.sweeps[0],
    [
      {
        t: 0,
        props: { transform: `translate(${px(geo.vw * 0.52)}, ${px(geo.vh * 0.32)}) rotate(12deg)`, opacity: 0 },
        easing: EASE_SLIDE
      },
      { t: 340, props: { opacity: 0 }, easing: EASE_SLIDE },
      { t: 440, props: { opacity: 0.22 }, easing: 'linear' },
      {
        t: 540,
        props: {
          transform: `translate(${px(-geo.vw * 0.52)}, ${px(-geo.vh * 0.32)}) rotate(12deg)`,
          opacity: 0
        }
      },
      {
        t: DIVE_OPEN_TOTAL,
        props: {
          transform: `translate(${px(-geo.vw * 0.52)}, ${px(-geo.vh * 0.32)}) rotate(12deg)`,
          opacity: 0
        }
      }
    ],
    'sweep-a'
  )
  add(
    dom.sweeps[1],
    [
      {
        t: 0,
        props: {
          transform: `translate(${px(geo.vw * 0.52)}, ${px(-geo.vh * 0.28)}) rotate(-9deg)`,
          opacity: 0
        },
        easing: EASE_SLIDE
      },
      { t: 380, props: { opacity: 0 }, easing: EASE_SLIDE },
      { t: 480, props: { opacity: 0.16 }, easing: 'linear' },
      {
        t: DIVE_OPEN_TOTAL,
        props: {
          transform: `translate(${px(-geo.vw * 0.52)}, ${px(geo.vh * 0.28)}) rotate(-9deg)`,
          opacity: 0
        }
      }
    ],
    'sweep-b'
  )

  return state.anims.slice(started)
}

/* ==========================================================================
 * 8. 对外接口：ensure / build / unmount
 * ========================================================================== */

/**
 * 构建 open 时间线（创建后立刻 pause 在 0）。
 * 调用方决定播放方式：
 *   - 开书：所有动画 `.play()`
 *   - 合书：所有动画 `currentTime = DIVE_OPEN_TOTAL; playbackRate = -1; play()`，
 *     再把舞台根 opacity 0 → 1 淡入 DIVE_REVEAL_FOR；末帧就是书卡原位。
 */
export function buildDiveOpen(root: HTMLElement, scene: DiveScene): Animation[] {
  let state = states.get(root)
  if (!state) {
    ensureDiveMounted(root, scene)
    state = states.get(root)
  }
  if (!state) return []
  state.scene = mergeScene(scene, state.scene)
  // 同一舞台重复 build（StrictMode）：先清掉上一次的动画 / 图层
  cancelAnims(state)
  clearTimers(state)
  const geo = diveGeometry(state.scene)
  applySceneVars(state.mount, state.scene, geo)
  applyPaletteVars(state.mount, state.palette)
  if (state.grain) state.mount.style.setProperty('--d-grain', `url("${state.grain}")`)
  const phase: 'open' | 'close' = root.dataset.phase === 'close' ? 'close' : 'open'
  const dom = buildOpenDom(state.mount, state.scene, geo, state, phase)
  return buildDiveTimeline(state, dom, geo)
}

/** 卸载：取消动画与定时器、清 DOM、释放封面 canvas；噪点 tile 按主题缓存在模块级 */
export function unmountDive(root: HTMLElement): void {
  const state = states.get(root)
  if (!state) return
  states.delete(root)
  cancelAnims(state)
  clearTimers(state)
  state.coverCanvas = null
  state.coverCanvasEl = null
  state.coverEl = null
  state.coverToken += 1
  try {
    state.mount.replaceChildren()
  } catch {
    /* 节点可能已经随组件卸载移除 */
  }
}

/** 供调试 / 集成自测：当前舞台是否已经挂载 */
export function isDiveMounted(root: HTMLElement): boolean {
  return states.has(root)
}
