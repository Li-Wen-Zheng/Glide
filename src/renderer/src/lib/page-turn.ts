/**
 * 翻页动画：直接 / 平滑 / 仿真 三种，共用一套覆盖层。
 *
 * 为什么还要截图：foliate 的整章在一个 iframe 里，"上一页"和"这一页"不可能同时出现在
 * 屏幕上（只有一块画布）。Electron 的 capturePage 能给出像素级准确的舞台截图，于是可以：
 *   1. 先把旧页贴到覆盖层上（此刻看起来和屏幕一模一样）；
 *   2. 让下面的新页就位（goRight/goLeft）；
 *   3. 旧页滑走（平滑）/ 被翻走的那半页绕书脊转走（仿真）；
 *   4. 动画结束撤掉覆盖层，露出新页。
 *
 * 网页 / iOS 没有 capturePage：退回一层纸色"扫过"，内容在被盖住时切换，全程只动 transform。
 *
 * 性能红线：动画里只改 transform / opacity，不碰 filter、不碰 mix-blend-mode——
 * 这两个在 1000×600 的层上每帧重算，实测能把一次翻页拖出 400ms 的掉帧。
 */

export interface TurnSnapshot {
  /** 书 + 章节 + 页 + 排版 + 视口；任何一项变了就不该复用 */
  key: string
  bitmap: ImageBitmap
}

export type TurnKind = 'veil' | 'sheet' | 'slide' | 'curl'

export function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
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

  try {
    const bytes = await capture({ x: left, y: top, width, height })
    if (!bytes?.byteLength) return null
    // 复制一份：IPC 回来的可能是 Buffer，直接塞 Blob 在 TS 严格模式下不认
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    return await createImageBitmap(new Blob([copy.buffer], { type: 'image/png' }))
  } catch {
    return null
  }
}

/** 仿真：下一页 520ms、上一页 480ms——翻回来的动作在真书里也更快一点点 */
const CURL_MS = 520
const CURL_BACK_MS = 480
/** 平滑：整屏纸页推走 */
const SLIDE_MS = 400
/** 跨章：新章节要等一会儿，先用纸幕盖住，等它就位再揭开 */
const SHEET_MS = 260
/** 没有截图时的纸色扫过 */
const WIPE_MS = 420
/** 没有截图又跨章：整屏纸幕 */
const VEIL_IN_MS = 180

/** 所有动画统一用同一条收尾曲线，手感才一致 */
const EASE_OUT = 'cubic-bezier(0.16, 1, 0.3, 1)'
const EASE_TURN = 'cubic-bezier(0.33, 0, 0.22, 1)'

export interface TurnOptions {
  kind: TurnKind
  dir: 1 | -1
  /** 整屏截图；没有时只能走 wipe / veil */
  bitmap?: ImageBitmap | null
  /** 舞台 CSS 尺寸 */
  width: number
  height: number
  /** 仿真：被翻走的那一页在舞台里的位置（单页模式下就是整块舞台） */
  leaf?: { left: number; width: number; side: 'left' | 'right' }
  /** 触发真正的翻页；player 决定在哪一刻调用 */
  nav: () => Promise<unknown> | unknown
  /** 跨章：新页要等一会儿才出现，收尾要等它 */
  crossSection?: boolean
}

/** 一张画着截图的画布；bitmap 画完立刻 close，调用方不用管内存 */
function canvasFrom(bitmap: ImageBitmap, source?: { x: number; y: number; w: number; h: number }): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  const sw = source?.w ?? bitmap.width
  const sh = source?.h ?? bitmap.height
  canvas.width = Math.max(1, Math.round(sw))
  canvas.height = Math.max(1, Math.round(sh))
  const context = canvas.getContext('2d')
  if (context) {
    if (source) {
      context.drawImage(bitmap, source.x, source.y, source.w, source.h, 0, 0, canvas.width, canvas.height)
    } else {
      context.drawImage(bitmap, 0, 0)
    }
  }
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
    if (kind === 'curl') return this.#playCurl(options, bitmap, generation)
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

  // ---------------------------------------------------------------- 仿真

  #playCurl(options: TurnOptions, bitmap: ImageBitmap, generation: number): Promise<void> {
    const { dir, width, height } = options
    const leafBox = options.leaf ?? {
      left: dir > 0 ? Math.round(width / 2) : 0,
      width: Math.round(width / 2),
      side: (dir > 0 ? 'right' : 'left') as 'left' | 'right'
    }
    const halfWidth = Math.max(1, Math.round(leafBox.width))
    const scale = bitmap.width / Math.max(1, width)

    const root = this.#document('curl', dir)

    // 投在新页上的影子：纸页扫过时新页被压暗，这是"有东西在上面"的主要线索
    const cast = document.createElement('div')
    cast.className = 'turn__cast'

    const leaf = document.createElement('div')
    leaf.className = `turn__leaf turn__leaf--${leafBox.side}`
    leaf.style.width = `${halfWidth}px`
    leaf.style.height = `${height}px`
    leaf.style.left = `${Math.round(leafBox.left)}px`

    // 正面：被翻走的那一页（截图按设备像素比裁出来）
    const crop = {
      x: Math.round(leafBox.left * scale),
      y: 0,
      w: Math.round(halfWidth * scale),
      h: bitmap.height
    }
    const front = document.createElement('div')
    front.className = 'turn__face turn__face--front'
    front.append(canvasFrom(bitmap, crop))

    // 背面：纸。真纸背面的字会隐隐透过来，所以正面镜像一层极淡的墨
    const back = document.createElement('div')
    back.className = 'turn__face turn__face--back'
    const bleed = document.createElement('div')
    bleed.className = 'turn__bleed'
    bleed.append(canvasFrom(bitmap, crop))
    bitmap.close()

    const sheen = document.createElement('div')
    sheen.className = 'turn__sheen'

    const edge = document.createElement('div')
    edge.className = 'turn__edge'

    leaf.append(front, back, sheen, edge)
    root.append(cast, leaf)

    const duration = dir > 0 ? CURL_MS : CURL_BACK_MS
    const nav = Promise.resolve(options.nav())
    void nav.catch(() => undefined)

    // 目标角度：翻完这一页时纸页正好侧对读者（90°），没有透视就没有必要继续转到背面
    const target = dir > 0 ? -90 : 90
    const turn = this.#animate(
      leaf,
      [
        { transform: 'rotateY(0deg) translateZ(0)', opacity: 1, offset: 0, easing: 'cubic-bezier(0.4, 0, 0.7, 1)' },
        {
          transform: `rotateY(${target * 0.52}deg) translateZ(0)`,
          opacity: 1,
          offset: 0.55,
          easing: 'cubic-bezier(0.3, 0, 0.5, 1)'
        },
        { transform: `rotateY(${target}deg) translateZ(0)`, opacity: 0.92, offset: 0.94 },
        { transform: `rotateY(${target}deg) translateZ(0)`, opacity: 0 }
      ],
      { duration, easing: 'linear' }
    )

    // 折痕高光：越接近侧对，纸面越背光
    this.#animate(
      sheen,
      [{ opacity: 0 }, { opacity: 0.5, offset: 0.6 }, { opacity: 0.85 }],
      { duration, easing: 'linear' }
    )

    // 新页上的影子：先淡入，转到一半最重，最后随纸页一起收干净
    this.#animate(
      cast,
      [
        { opacity: 0, offset: 0 },
        { opacity: 0.34, offset: 0.32 },
        { opacity: 0.26, offset: 0.7 },
        { opacity: 0 }
      ],
      { duration, easing: EASE_TURN }
    )

    // 自由边的一道亮线：纸被光照到的那侧
    this.#animate(edge, [{ opacity: 0 }, { opacity: 0.5, offset: 0.35 }, { opacity: 0.1 }], {
      duration,
      easing: 'linear'
    })

    return this.#settle(turn).then(() => {
      if (generation === this.#generation) this.dispose()
    })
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
