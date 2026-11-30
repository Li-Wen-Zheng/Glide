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
 * 网页 / iOS 没有 capturePage：退回一层纸色"扫过"，内容在被盖住时切换，全程只动 transform。
 * 跨章时整屏都会换，单张纸页盖不住，改用纸幕等新章节排好。
 *
 * 性能红线：动画里只改 transform / opacity，不碰 filter、不碰 mix-blend-mode——
 * 这两个在 1000×600 的层上每帧重算，实测能把一次翻页拖出 400ms 的掉帧。
 */

export interface TurnSnapshot {
  /** 书 + 章节 + 页 + 排版 + 视口；任何一项变了就不该复用 */
  key: string
  bitmap: ImageBitmap
}

export type TurnKind = 'veil' | 'sheet' | 'slide'

export function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

/**
 * 截图期间临时藏掉书页两侧翻页键的类名（加在 `.reader__stage` 上，见 reader.css）。
 *
 * 为什么必须藏：`capturePage` 截的是窗口的最终合成结果，翻页键是舞台里和 host 平级的
 * 兄弟节点，会被一起烘进这张"旧页"图里，翻页时两个按钮就跟着纸页一起滑。
 */
const CAPTURE_HIDE_CLASS = 'reader__stage--capturing'

/** 同一块舞台可能同时有预取和首翻两路截图在跑：等最后一个恢复时才把按钮放回来 */
const captureDepth = new WeakMap<Element, number>()

function beginHideCaptureChrome(host: HTMLElement): () => void {
  const stage = host.closest('.reader__stage')
  if (!stage) return () => {}
  captureDepth.set(stage, (captureDepth.get(stage) ?? 0) + 1)
  stage.classList.add(CAPTURE_HIDE_CLASS)
  let restored = false
  return () => {
    if (restored) return
    restored = true
    const depth = Math.max(0, (captureDepth.get(stage) ?? 1) - 1)
    captureDepth.set(stage, depth)
    if (!depth) stage.classList.remove(CAPTURE_HIDE_CLASS)
  }
}

/**
 * 手动按住"翻页键隐藏"直到调用恢复函数。
 *
 * 给"现截一张、紧接着就起翻页动画"的路径用：如果只让 captureStage 自己恢复，按钮会在
 * 截图结束和动画开始之间闪回来一帧再淡出；按住不放，等动画把 `.reader__host--turning`
 * （按钮 opacity 0）挂上之后再放，就完全看不到这一下。
 */
export function holdPageButtonsHidden(host: HTMLElement): () => void {
  return beginHideCaptureChrome(host)
}

/** 等两帧：让"按钮已隐藏"的画面真的提交到合成器；窗口被遮挡时 rAF 可能停，带超时兜底 */
function nextPaint(): Promise<void> {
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

/** 截阅读舞台；失败返回 null（窗口最小化、被遮挡、截图超时等） */
export async function captureStage(host: HTMLElement): Promise<ImageBitmap | null> {
  const capture = window.api.reader?.capturePage
  if (!capture) return null

  const rect = host.getBoundingClientRect()
  if (rect.width < 120 || rect.height < 120) return null

  const left = Math.round(rect.left)
  const top = Math.round(rect.top)
  const width = Math.round(rect.width)
  const height = Math.round(rect.height)

  /*
   * 先藏翻页键、等两帧，再真正截图；恢复放在 finally 里，截图失败也不会把按钮留在隐藏态。
   * 代价：预取时这两个半透明按钮会消失两三帧。要截一张"没有按钮"的干净旧页没有别的办法
   * （capturePage 截的是窗口合成结果，没有"排除某层"的接口）。
   */
  const restore = beginHideCaptureChrome(host)
  let bytes: Uint8Array | null = null
  try {
    await nextPaint()
    bytes = await capture({ x: left, y: top, width, height })
  } catch {
    bytes = null
  } finally {
    restore()
  }
  if (!bytes?.byteLength) return null

  try {
    // 复制一份：IPC 回来的可能是 Buffer，直接塞 Blob 在 TS 严格模式下不认
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    return await createImageBitmap(new Blob([copy.buffer], { type: 'image/png' }))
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
  /** 整屏截图；没有时只能走 veil */
  bitmap?: ImageBitmap | null
  /** 舞台 CSS 尺寸 */
  width: number
  height: number
  /** 触发真正的翻页；player 决定在哪一刻调用 */
  nav: () => Promise<unknown> | unknown
  /** 跨章：新页要等一会儿才出现，收尾要等它 */
  crossSection?: boolean
}

/** 一张画着截图的画布；bitmap 画完立刻 close，调用方不用管内存 */
function canvasFrom(bitmap: ImageBitmap): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width))
  canvas.height = Math.max(1, Math.round(bitmap.height))
  const context = canvas.getContext('2d')
  if (context) context.drawImage(bitmap, 0, 0)
  return canvas
}

/**
 * 一个翻页覆盖层的生命周期。同一时间只应该存在一个；
 * 调用 play 前会自动清掉上一次的 DOM 和动画。
 */
export class PageTurnPlayer {
  #layer: HTMLElement
  #animations: Animation[] = []
  /** 每次 play/dispose 递增；旧动画的回调不能清掉新动画 */
  #generation = 0

  constructor(layer: HTMLElement) {
    this.#layer = layer
  }

  play(options: TurnOptions): Promise<void> {
    this.dispose()
    const generation = ++this.#generation
    const { kind, bitmap } = options

    // 没有截图时统一退成纸幕（跨章等待 / 网页与 iOS 的保底），翻页永不卡住
    if (!bitmap) return this.#playVeil(options, generation)
    if (kind === 'sheet') return this.#playSheet(options, bitmap, generation)
    return this.#playSlide(options, bitmap, generation)
  }

  /** 撤掉覆盖层和动画；重复调用安全 */
  dispose(): void {
    this.#generation += 1
    for (const animation of this.#animations) {
      try {
        animation.cancel()
      } catch {
        // 已经 finish 的动画取消会抛，忽略
      }
    }
    this.#animations = []
    this.#layer.replaceChildren()
  }

  #animate(element: Element, frames: Keyframe[], timing: KeyframeAnimationOptions): Animation {
    const animation = element.animate(frames, { fill: 'forwards', ...timing })
    this.#animations.push(animation)
    return animation
  }

  /** 等一个动画结束；被取消也照常返回，绝不让翻页锁卡住 */
  #settle(animation: Animation): Promise<void> {
    return new Promise((resolve) => {
      animation.addEventListener('finish', () => resolve(), { once: true })
      animation.addEventListener('cancel', () => resolve(), { once: true })
    })
  }

  #document(kind: TurnKind, dir: 1 | -1): HTMLElement {
    const root = document.createElement('div')
    root.className = `turn turn--${kind} turn--${dir > 0 ? 'next' : 'prev'}`
    this.#layer.replaceChildren(root)
    return root
  }

  // ---------------------------------------------------------------- 平滑

  #playSlide(options: TurnOptions, bitmap: ImageBitmap, generation: number): Promise<void> {
    const { dir, width, height } = options
    const root = this.#document('slide', dir)

    const page = document.createElement('div')
    page.className = 'turn__sheet'
    page.style.width = `${width}px`
    page.style.height = `${height}px`
    page.append(canvasFrom(bitmap))
    bitmap.close()
    root.append(page)

    // 新页先就位：滑动过程里被旧页盖着，看不到
    void Promise.resolve(options.nav()).catch(() => undefined)

    const animation = this.#animate(
      page,
      [
        { transform: 'translate3d(0, 0, 0)', opacity: 1, offset: 0, easing: EASE_TURN },
        { transform: `translate3d(${dir > 0 ? '-58%' : '58%'}, 0, 0)`, opacity: 1, offset: 0.72 },
        { transform: `translate3d(${dir > 0 ? '-100%' : '100%'}, 0, 0)`, opacity: 0.98 }
      ],
      { duration: SLIDE_MS }
    )

    return this.#settle(animation).then(() => {
      if (generation === this.#generation) this.dispose()
    })
  }

  // ---------------------------------------------------------------- 跨章

  #playSheet(options: TurnOptions, bitmap: ImageBitmap, generation: number): Promise<void> {
    const { width, height } = options
    const root = this.#document('sheet', options.dir)

    const page = document.createElement('div')
    page.className = 'turn__sheet'
    page.style.width = `${width}px`
    page.style.height = `${height}px`
    page.append(canvasFrom(bitmap))
    bitmap.close()

    // 纸幕：盖住"旧页已翻走、新章节还没排好"的空档
    const veil = document.createElement('div')
    veil.className = 'turn__veil'
    root.append(page, veil)

    const nav = Promise.resolve(options.nav())
    const navResult = this.#animate(veil, [{ opacity: 0 }, { opacity: 1 }], {
      duration: SHEET_MS,
      easing: EASE_OUT
    })

    return Promise.all([this.#settle(navResult), nav.catch(() => undefined)]).then(() => {
      if (generation !== this.#generation) return
      const fade = this.#animate(page, [{ opacity: 1 }, { opacity: 0 }], {
        duration: 220,
        easing: EASE_OUT
      })
      const clear = this.#animate(veil, [{ opacity: 1 }, { opacity: 0 }], {
        duration: 220,
        easing: EASE_OUT
      })
      return Promise.all([this.#settle(fade), this.#settle(clear)]).then(() => {
        if (generation === this.#generation) this.dispose()
      })
    })
  }

  // ---------------------------------------------------------------- 跨章（无截图）

  #playVeil(options: TurnOptions, generation: number): Promise<void> {
    const root = this.#document('veil', options.dir)

    const veil = document.createElement('div')
    veil.className = 'turn__veil'
    root.append(veil)

    const nav = Promise.resolve(options.nav()).catch(() => undefined)
    const veilIn = this.#animate(veil, [{ opacity: 0 }, { opacity: 1 }], {
      duration: VEIL_IN_MS,
      easing: EASE_OUT
    })

    return Promise.all([this.#settle(veilIn), nav]).then(() => {
      if (generation !== this.#generation) return
      const veilOut = this.#animate(veil, [{ opacity: 1 }, { opacity: 0 }], {
        duration: 240,
        easing: EASE_OUT
      })
      return this.#settle(veilOut).then(() => {
        if (generation === this.#generation) this.dispose()
      })
    })
  }
}
