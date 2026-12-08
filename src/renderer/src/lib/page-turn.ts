/**
 * 翻页动画：直接 / 平滑，两档共用一套覆盖层。
 *
 * 为什么还要截图：foliate 的整章在一个 iframe 里，"上一页"和"这一页"不可能同时出现在
 * 屏幕上（只有一块画布）。Electron 的 capturePage 能给出像素级准确的舞台截图，于是可以：
 *   1. 先把旧页贴到覆盖层上（此刻看起来和屏幕一模一样）；
 *   2. 让下面的新页就位（goRight/goLeft）；
 *   3. 旧页整张滑走（平滑）；
 *   4. 动画结束撤掉覆盖层，露出新页。
 *
 * 网页没有 capturePage：退回一层纸色"扫过"，内容在被盖住时切换，全程只动 transform。
 * 跨章时整屏都会换，单张纸页盖不住，改用纸幕等新章节排好。
 *
 * 性能红线：动画里只改 transform / opacity，不碰 filter、不碰 mix-blend-mode——
 * 这两个在 1000×600 的层上每帧重算，实测能把一次翻页拖出 400ms 的掉帧。
 */

import type { LatinFont, ReaderTheme } from '@core/types'
import type { FoliateViewElement } from './foliate'
import { PageCurlSurface } from './page-curl'
import { paintClippedSpreadRect } from './page-raster'
import { prefersReducedMotion } from './reduced-motion'
export { prefersReducedMotion }

export type TurnTexture = ImageBitmap | HTMLCanvasElement

export interface TurnSnapshot {
  /** 书 + 章节 + 页 + 排版 + 视口；任何一项变了就不该复用 */
  key: string
  bitmap: TurnTexture
}

/** ImageBitmap 要显式释放；光栅画布交给 GC */
export function releaseTurnTexture(texture: TurnTexture | null | undefined): void {
  if (!texture) return
  if (typeof ImageBitmap !== 'undefined' && texture instanceof ImageBitmap) texture.close()
}

export type TurnKind = 'veil' | 'sheet' | 'slide' | 'curl'

/** 等两帧：让刚刚撤销覆盖层后的底层书页真的提交到合成器；窗口被遮挡时 rAF 可能停，带超时兜底 */
export function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      resolve()
    }
    requestAnimationFrame(() => requestAnimationFrame(finish))
    window.setTimeout(finish, 120)
  })
}

export interface CaptureStageContext {
  view?: FoliateViewElement | null
  theme?: ReaderTheme
  latinFont?: LatinFont
  visibleRange?: Range | null
}

interface PatchRect {
  x: number
  y: number
  width: number
  height: number
}

function collectButtonPatches(host: HTMLElement, hostRect: DOMRect): PatchRect[] {
  const stage = host.closest('.reader__stage')
  const btns = stage ? Array.from(stage.querySelectorAll<HTMLElement>('.reader__page-btn')) : []
  if (!btns.length || hostRect.width < 1 || hostRect.height < 1) return []

  const patches: PatchRect[] = []
  const pad = 10
  for (const btn of btns) {
    const r = btn.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) continue
    const x0 = Math.max(0, Math.floor(r.left - hostRect.left - pad))
    const y0 = Math.max(0, Math.floor(r.top - hostRect.top - pad))
    const x1 = Math.min(hostRect.width, Math.ceil(r.right - hostRect.left + pad))
    const y1 = Math.min(hostRect.height, Math.ceil(r.bottom - hostRect.top + pad))
    if (x1 > x0 && y1 > y0) {
      patches.push({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 })
    }
  }
  return patches
}

/**
 * 在不隐藏界面翻页键的前提下，把截进纹理里的两个 34×86 悬浮翻页键矩形抹平还原：
 *   1. 直接在离屏 HTMLCanvasElement 上就地涂抹（省掉 raw -> canvas -> ImageBitmap 的二次 GPU 上传）；
 *   2. 若窄窗口导致书页正文/插画恰好延伸到了按钮区，再调用 paintClippedSpreadRect 按活 DOM 局部补回文字。
 */
function patchButtonsOnCanvas(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  patches: PatchRect[],
  host: HTMLElement,
  hostRect: DOMRect,
  ctxInfo?: CaptureStageContext
): HTMLCanvasElement {
  const sx = canvas.width / hostRect.width
  const sy = canvas.height / hostRect.height

  for (const p of patches) {
    const px = p.x * sx
    const py = p.y * sy
    const pw = p.width * sx
    const ph = p.height * sy
    const topSrcY = Math.max(0, Math.round(py - 4 * sy))
    const botSrcY = Math.min(canvas.height - Math.max(2, Math.round(3 * sy)), Math.round(py + ph + 2 * sy))
    const bandH = Math.max(2, Math.round(2 * sy))
    const halfH = ph * 0.5
    ctx.drawImage(canvas, px, topSrcY, pw, bandH, px, py, pw, halfH + 1)
    ctx.drawImage(canvas, px, botSrcY, pw, bandH, px, py + halfH, pw, ph - halfH)
  }

  if (ctxInfo?.view && ctxInfo.theme) {
    // 只有书页内容文档真正与翻页按钮矩形相交时才补绘文字，避免无意义的 DOM 遍历
    const contents = ctxInfo.view.renderer?.getContents?.() ?? []
    const doc = contents[0]?.doc ?? ctxInfo.view.renderer?.document
    const frameEl = doc?.defaultView?.frameElement as HTMLElement | null
    const frameRect = frameEl?.getBoundingClientRect()
    const overlappingPatches = frameRect
      ? patches.filter((p) => {
          const px0 = hostRect.left + p.x
          const py0 = hostRect.top + p.y
          return (
            px0 < frameRect.right &&
            px0 + p.width > frameRect.left &&
            py0 < frameRect.bottom &&
            py0 + p.height > frameRect.top
          )
        })
      : patches
    if (overlappingPatches.length) {
      ctx.save()
      ctx.scale(sx, sy)
      for (const p of overlappingPatches) {
        paintClippedSpreadRect(ctx, {
          host,
          view: ctxInfo.view,
          rect: p,
          theme: ctxInfo.theme,
          latinFont: ctxInfo.latinFont,
          visibleRange: ctxInfo.visibleRange
        })
      }
      ctx.restore()
    }
  }

  return canvas
}

const GLBM_MAGIC = 0x4d424c47

function decodeGlbmImageData(bytes: Uint8Array): ImageData | null {
  if (bytes.byteLength <= 12) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, 12)
  if (view.getUint32(0, true) !== GLBM_MAGIC) return null
  const width = view.getUint32(4, true)
  const height = view.getUint32(8, true)
  const expected = width * height * 4
  if (width <= 0 || height <= 0 || bytes.byteLength !== 12 + expected) return null

  const rgba = new Uint8ClampedArray(expected)
  // IPC 传输进来的 TypedArray 偏移量+12 未必按 4 字节对齐；不对齐时切片保证 Uint32Array 不抛 RangeError
  const src =
    (bytes.byteOffset + 12) % 4 === 0
      ? new Uint32Array(bytes.buffer, bytes.byteOffset + 12, expected / 4)
      : new Uint32Array(bytes.slice(12).buffer)
  const dst = new Uint32Array(rgba.buffer)
  // BGRA (little-endian 0xAARRGGBB) -> RGBA (0xAABBGGRR)
  for (let i = 0; i < src.length; i += 1) {
    const px = src[i]
    dst[i] = (px & 0xff00ff00) | ((px & 0x000000ff) << 16) | ((px >>> 16) & 0x000000ff)
  }
  return new ImageData(rgba, width, height)
}

async function decodeAndStripTexture(
  bytes: Uint8Array,
  host: HTMLElement,
  hostRect: DOMRect,
  ctxInfo?: CaptureStageContext
): Promise<TurnTexture> {
  const patches = collectButtonPatches(host, hostRect)
  const glbm = decodeGlbmImageData(bytes)
  if (glbm) {
    if (!patches.length) return createImageBitmap(glbm)
    const canvas = document.createElement('canvas')
    canvas.width = glbm.width
    canvas.height = glbm.height
    const ctx = canvas.getContext('2d')
    if (!ctx) return createImageBitmap(glbm)
    ctx.putImageData(glbm, 0, 0)
    return patchButtonsOnCanvas(canvas, ctx, patches, host, hostRect, ctxInfo)
  }

  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const rawBitmap = await createImageBitmap(new Blob([copy.buffer], { type: 'image/png' }))
  if (!patches.length) return rawBitmap

  const canvas = document.createElement('canvas')
  canvas.width = rawBitmap.width
  canvas.height = rawBitmap.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return rawBitmap
  ctx.drawImage(rawBitmap, 0, 0)
  rawBitmap.close()
  return patchButtonsOnCanvas(canvas, ctx, patches, host, hostRect, ctxInfo)
}

/** 截阅读舞台（不隐藏左右翻页键，免闪烁、零等待）；失败返回 null */
export async function captureStage(
  host: HTMLElement,
  ctxInfo?: CaptureStageContext
): Promise<TurnTexture | null> {
  const capture = window.api.reader?.capturePage
  if (!capture) return null

  const rect = host.getBoundingClientRect()
  if (rect.width < 120 || rect.height < 120) return null

  let bytes: Uint8Array | null = null
  try {
    bytes = await capture({
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height)
    })
  } catch {
    bytes = null
  }
  if (!bytes?.byteLength) return null

  try {
    return await decodeAndStripTexture(bytes, host, rect, ctxInfo)
  } catch {
    return null
  }
}

/** 平滑：整屏纸页推走 */
const SLIDE_MS = 400
/** 跨章：新章节要等一会儿，先用纸幕盖住，等它就位再揭开 */
const SHEET_MS = 260
/** 没有截图又跨章：整屏纸幕 */
const VEIL_IN_MS = 180

/** 所有动画统一用同一条收尾曲线，手感才一致 */
const EASE_OUT = 'cubic-bezier(0.16, 1, 0.3, 1)'
const EASE_TURN = 'cubic-bezier(0.33, 0, 0.22, 1)'

export interface TurnOptions {
  kind: TurnKind
  dir: 1 | -1
  /** 整屏纹理；没有时只能走 veil */
  bitmap?: TurnTexture | null
  /** 舞台 CSS 尺寸 */
  width: number
  height: number
  /** 触发真正的翻页；player 决定在哪一刻调用 */
  nav: () => Promise<unknown> | unknown
  /** 跨章：新页要等一会儿才出现，收尾要等它 */
  crossSection?: boolean
  /** 纸色主题（用于仿真纸背与阴影匹配） */
  theme?: ReaderTheme
  /** 点击触发 Y 坐标（CSS 像素，决定卷角从靠上还是靠下掀起） */
  grabY?: number
  /** 自定义动画时长（毫秒）：连点快速连续翻页时可传入较短时长 */
  durationMs?: number
  /** 分栏数：双栏从中间书脊翻页，单栏从侧边翻页 */
  columns?: 1 | 2
  /** 书页版心在舞台中的左右边界（CSS px）；缺省铺满舞台 */
  bookLeft?: number
  bookRight?: number
  /** nav() 完成后调用，返回纸张另一面要渲染的半页画布/截图 */
  resolveBackPage?: () => HTMLCanvasElement | ImageBitmap | null
}

export interface CurlDragOptions {
  dir: 1 | -1
  bitmap: TurnTexture
  width: number
  height: number
  theme: ReaderTheme
  grabY: number
  columns?: 1 | 2
  bookLeft?: number
  bookRight?: number
  crossSection?: boolean
  nav: () => Promise<unknown> | unknown
  resolveBackPage?: () => HTMLCanvasElement | ImageBitmap | null
}

export interface CurlDragController {
  update: (pointerX: number, pointerY: number) => number
  settle: (
    commit: boolean,
    velocityPxMs?: number,
    restoreNav?: () => Promise<unknown> | unknown
  ) => Promise<boolean>
  dispose: () => void
}

/** 一张画着纹理的画布；未挂载的离屏 Canvas 直接复用，避免多余整屏拷贝 */
function canvasFrom(texture: TurnTexture): HTMLCanvasElement {
  if (
    typeof HTMLCanvasElement !== 'undefined' &&
    texture instanceof HTMLCanvasElement &&
    !texture.isConnected &&
    !texture.parentElement
  ) {
    return texture
  }
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(texture.width))
  canvas.height = Math.max(1, Math.round(texture.height))
  const context = canvas.getContext('2d')
  if (context) context.drawImage(texture, 0, 0)
  return canvas
}

interface TurnSlot {
  root: HTMLElement
  animations: Animation[]
  curl: PageCurlSurface | null
  dead: boolean
  resolve: () => void
  promise: Promise<void>
}

/**
 * 一个翻页覆盖层的生命周期。
 *
 * 连点连翻时屏幕上可以同时存在好几层纸页：新纸页垫到旧纸页下面，
 * 旧页继续滑走/卷走，露出的正好是这张新页——看起来就是多页同时在翻。
 * 每层自己结束、自己移除；拖拽接管或组件卸载时才一次清空全部。
 */
export class PageTurnPlayer {
  #layer: HTMLElement
  #slots = new Set<TurnSlot>()

  constructor(layer: HTMLElement) {
    this.#layer = layer
  }

  /** 当前在翻的纸页层数 */
  get activeCount(): number {
    return this.#slots.size
  }

  play(options: TurnOptions): Promise<void> {
    const slot = this.#createSlot(options.kind, options.dir)
    const { kind, bitmap } = options
    const task = !bitmap
      ? this.#playVeil(slot, options)
      : kind === 'curl'
        ? this.#playCurl(slot, options, bitmap)
        : kind === 'sheet'
          ? this.#playSheet(slot, options, bitmap)
          : this.#playSlide(slot, options, bitmap)
    void task.catch((error) => {
      console.error('[page-turn] 翻页动画出错', error)
      this.#retire(slot)
    })
    return slot.promise
  }

  /** 开启交互式跟手拖拽卷页；由调用方在 pointermove 更新坐标、pointerup 提交或取消 */
  beginCurlDrag(options: CurlDragOptions): CurlDragController {
    this.dispose()
    const slot = this.#createSlot('curl', options.dir)
    const { dir, grabY } = options
    const { surface, navDone } = this.#mountCurlSurface(slot, {
      dir,
      bitmap: options.bitmap,
      width: options.width,
      height: options.height,
      theme: options.theme,
      grabY,
      columns: options.columns,
      bookLeft: options.bookLeft,
      bookRight: options.bookRight,
      crossSection: options.crossSection,
      nav: options.nav,
      resolveBackPage: options.resolveBackPage
    })

    return {
      update: (pointerX, pointerY) => {
        if (slot.dead) return 0
        return surface.setDragPose(pointerX, pointerY, grabY)
      },
      settle: async (commit, velocityPxMs = 0, restoreNav) => {
        if (slot.dead) return false
        await surface.animateTo(commit ? 1 : 0, { velocityPxMs })
        if (slot.dead) return false
        if (commit) {
          await navDone
          await nextPaint()
          if (slot.dead) return false
          await surface.dissolveToDom(45)
        } else if (restoreNav) {
          // 此时表面已完全铺平回 0，先把底层书页翻回原处再揭开画布，零闪烁
          await navDone
          await Promise.resolve(restoreNav()).catch(() => undefined)
          await nextPaint()
          if (slot.dead) return false
          await surface.dissolveToDom(45)
        }
        this.#retire(slot)
        return commit
      },
      dispose: () => {
        this.#retire(slot)
      }
    }
  }

  /** 让最早的一层立刻收场：连点过密时它已翻到屏幕外，撤掉露出的正是正确的下一页 */
  retireOldest(): boolean {
    for (const slot of this.#slots) {
      this.#retire(slot)
      return true
    }
    return false
  }

  /** 撤掉所有覆盖层和动画；重复调用安全 */
  dispose(): void {
    for (const slot of [...this.#slots]) this.#retire(slot)
    this.#layer.replaceChildren()
  }

  #createSlot(kind: TurnKind, dir: 1 | -1): TurnSlot {
    const root = document.createElement('div')
    root.className = `turn turn--${kind} turn--${dir > 0 ? 'next' : 'prev'}`
    // 新纸页垫在最下面：旧纸页还在上层走，旧页翻走时露出这张新页
    this.#layer.prepend(root)
    let resolve: () => void = () => {}
    const promise = new Promise<void>((done) => {
      resolve = done
    })
    const slot: TurnSlot = { root, animations: [], curl: null, dead: false, resolve, promise }
    this.#slots.add(slot)
    return slot
  }

  #retire(slot: TurnSlot): void {
    if (slot.dead) return
    slot.dead = true
    for (const animation of slot.animations) {
      try {
        animation.cancel()
      } catch {
        // 已经 finish 的动画取消会抛，忽略
      }
    }
    slot.animations = []
    if (slot.curl) {
      slot.curl.dispose()
      slot.curl = null
    }
    slot.root.remove()
    this.#slots.delete(slot)
    slot.resolve()
  }

  #animate(
    slot: TurnSlot,
    element: Element,
    frames: Keyframe[],
    timing: KeyframeAnimationOptions
  ): Animation {
    const animation = element.animate(frames, { fill: 'forwards', ...timing })
    slot.animations.push(animation)
    return animation
  }

  /** 等一个动画结束；被取消也照常返回，绝不让翻页锁卡住 */
  #settle(animation: Animation): Promise<void> {
    return new Promise((resolve) => {
      animation.addEventListener('finish', () => resolve(), { once: true })
      animation.addEventListener('cancel', () => resolve(), { once: true })
    })
  }

  // ---------------------------------------------------------------- 仿真卷曲

  #mountCurlSurface(
    slot: TurnSlot,
    options: {
      dir: 1 | -1
      bitmap: TurnTexture
      width: number
      height: number
      theme?: ReaderTheme
      grabY?: number
      columns?: 1 | 2
      bookLeft?: number
      bookRight?: number
      crossSection?: boolean
      nav: () => Promise<unknown> | unknown
      resolveBackPage?: () => HTMLCanvasElement | ImageBitmap | null
    }
  ): { surface: PageCurlSurface; navDone: Promise<void> } {
    const {
      dir,
      bitmap,
      width,
      height,
      theme = 'light',
      grabY,
      columns = 2,
      bookLeft,
      bookRight,
      crossSection,
      resolveBackPage
    } = options
    const root = slot.root

    let backing: HTMLDivElement | null = null
    if (crossSection) {
      backing = document.createElement('div')
      backing.className = 'turn__curl-backing'
      root.append(backing)
    }

    const surface = new PageCurlSurface({
      bitmap,
      width,
      height,
      dir,
      columns,
      bookLeft,
      bookRight,
      theme,
      grabY
    })
    slot.curl = surface
    root.append(surface.canvas)

    const navDone = Promise.resolve(options.nav())
      .catch(() => undefined)
      .then(() => {
        if (slot.dead) return
        const back = resolveBackPage?.()
        if (back) surface.setBackTexture(back)
        if (backing) {
          void nextPaint().then(() => {
            if (backing && !slot.dead) backing.style.opacity = '0'
          })
        }
      })

    return { surface, navDone }
  }

  #playCurl(slot: TurnSlot, options: TurnOptions, texture: TurnTexture): Promise<void> {
    const { surface, navDone } = this.#mountCurlSurface(slot, {
      dir: options.dir,
      bitmap: texture,
      width: options.width,
      height: options.height,
      theme: options.theme,
      grabY: options.grabY,
      columns: options.columns,
      bookLeft: options.bookLeft,
      bookRight: options.bookRight,
      crossSection: options.crossSection,
      nav: options.nav,
      resolveBackPage: options.resolveBackPage
    })
    const curlDone = surface.playClick(options.durationMs ?? 460)
    return Promise.all([curlDone, navDone]).then(async () => {
      if (slot.dead) return
      await nextPaint()
      if (slot.dead) return
      await surface.dissolveToDom(45)
      if (!slot.dead) this.#retire(slot)
    })
  }

  // ---------------------------------------------------------------- 平滑

  #playSlide(slot: TurnSlot, options: TurnOptions, texture: TurnTexture): Promise<void> {
    const { dir, width, height } = options
    const root = slot.root

    // 底层柔影：新页从下方慢慢浮出明度，与滑走的旧页拉开景深（纯透明度，无滤镜）
    const underlay = document.createElement('div')
    underlay.className = 'turn__underlay'

    const page = document.createElement('div')
    page.className = 'turn__sheet'
    page.style.width = `${width}px`
    page.style.height = `${height}px`
    page.append(canvasFrom(texture))
    releaseTurnTexture(texture)

    const edge = document.createElement('div')
    edge.className = 'turn__edge'
    page.append(edge)

    root.append(underlay, page)

    const slideMs = options.durationMs ?? SLIDE_MS
    // 新页先就位：滑动过程里被旧页盖着，看不到
    void Promise.resolve(options.nav()).catch(() => undefined)

    this.#animate(slot, underlay, [{ opacity: 0.55 }, { opacity: 0 }], {
      duration: slideMs,
      easing: EASE_OUT
    })

    const animation = this.#animate(
      slot,
      page,
      [
        { transform: 'translate3d(0, 0, 0)', opacity: 1, offset: 0, easing: EASE_TURN },
        { transform: `translate3d(${dir > 0 ? '-58%' : '58%'}, 0, 0)`, opacity: 1, offset: 0.72 },
        { transform: `translate3d(${dir > 0 ? '-100%' : '100%'}, 0, 0)`, opacity: 0.98 }
      ],
      { duration: slideMs }
    )

    return this.#settle(animation).then(() => this.#retire(slot))
  }

  // ---------------------------------------------------------------- 跨章

  #playSheet(slot: TurnSlot, options: TurnOptions, texture: TurnTexture): Promise<void> {
    const { dir, width, height } = options
    const root = slot.root

    const page = document.createElement('div')
    page.className = 'turn__sheet'
    page.style.width = `${width}px`
    page.style.height = `${height}px`
    page.append(canvasFrom(texture))
    releaseTurnTexture(texture)

    // 纸幕：盖住"旧页已翻走、新章节还没排好"的空档
    const veil = document.createElement('div')
    veil.className = 'turn__veil'
    root.append(page, veil)

    const nav = Promise.resolve(options.nav())
    // 旧章节先轻滑让步并融入纸幕，跨章转换更有承接感
    this.#animate(
      slot,
      page,
      [
        { transform: 'translate3d(0, 0, 0) scale(1)', opacity: 1 },
        { transform: `translate3d(${dir > 0 ? '-10%' : '10%'}, 0, 0) scale(0.992)`, opacity: 0.7 }
      ],
      { duration: SHEET_MS, easing: EASE_OUT }
    )
    const navResult = this.#animate(slot, veil, [{ opacity: 0 }, { opacity: 1 }], {
      duration: SHEET_MS,
      easing: EASE_OUT
    })

    return Promise.all([this.#settle(navResult), nav.catch(() => undefined)]).then(() => {
      if (slot.dead) return
      const fade = this.#animate(slot, page, [{ opacity: 1 }, { opacity: 0 }], {
        duration: 220,
        easing: EASE_OUT
      })
      const clear = this.#animate(slot, veil, [{ opacity: 1 }, { opacity: 0 }], {
        duration: 220,
        easing: EASE_OUT
      })
      return Promise.all([this.#settle(fade), this.#settle(clear)]).then(() => {
        this.#retire(slot)
      })
    })
  }

  // ---------------------------------------------------------------- 跨章（无截图）

  #playVeil(slot: TurnSlot, options: TurnOptions): Promise<void> {
    const root = slot.root

    const veil = document.createElement('div')
    veil.className = 'turn__veil'
    root.append(veil)

    const nav = Promise.resolve(options.nav()).catch(() => undefined)
    const veilIn = this.#animate(slot, veil, [{ opacity: 0 }, { opacity: 1 }], {
      duration: VEIL_IN_MS,
      easing: EASE_OUT
    })

    return Promise.all([this.#settle(veilIn), nav]).then(() => {
      if (slot.dead) return
      const veilOut = this.#animate(slot, veil, [{ opacity: 1 }, { opacity: 0 }], {
        duration: 240,
        easing: EASE_OUT
      })
      return this.#settle(veilOut).then(() => {
        this.#retire(slot)
      })
    })
  }
}
