/**
 * foliate-js 的接入点：所有对第三方渲染内核的依赖都收敛在这个文件。
 * 升级 foliate-js 时，只需要按这里暴露的接口做适配。
 */
import 'foliate-js'
import type { FoliateBook } from 'foliate-js'

export type { FoliateBook, TocItem } from 'foliate-js'
export { makeBook } from 'foliate-js'

export interface RelocateDetail {
  cfi?: string
  /** 全书进度（0..1） */
  fraction?: number
  /** 当前章节在 spine 里的下标 */
  index?: number
  tocItem?: { label?: string; href?: string } | null
  /** 由 SectionProgress 给出：章节序号与本章内进度 */
  section?: { current: number; total: number }
  location?: { current: number; next: number; total: number }
  pageItem?: { label?: string } | null
  /** 当前这一页（双页摊开时就是一整屏两栏）在书页文档里的 Range；书签标识靠它判页 */
  range?: Range
}

export interface FoliateRenderer extends HTMLElement {
  setStyles?: (css: string) => void
  render?: () => void
  /** 当前章节的 iframe document；字体加载/测量时要用 */
  readonly document?: Document
  /** 翻页模式下当前是本章第几页（1 起） */
  readonly page?: number
  /** 本章总列数，含首尾两个虚拟页，正文页数是 pages - 2 */
  readonly pages?: number
  /** 翻页视口的宽度（CSS px）：一屏两栏时就是两页的总宽 */
  readonly size?: number
  /** 本章已经翻到头（再往前就换章） */
  readonly atEnd?: boolean
  /** 本章已经翻到头（再往前就换章，往回走） */
  readonly atStart?: boolean
  /** 本章的 iframe 文档；`document` 拿不到时的兜底 */
  getContents?(): ReadonlyArray<{ doc?: Document; index?: number }>
}

/** <foliate-view> 的可用方法（只列出本项目用到的） */
export interface FoliateViewElement extends HTMLElement {
  open(book: File | Blob | string | ArrayBuffer): Promise<void>
  init(options: { lastLocation?: string; showTextStart?: boolean }): Promise<void>
  close(): void
  goLeft(): Promise<void>
  goRight(): Promise<void>
  goTo(target: string | number): Promise<void>
  goToFraction(fraction: number): Promise<void>
  next(): Promise<void>
  prev(): Promise<void>
  /** 把某个 section 内的 Range 转成 EPUB CFI，用于精确回跳 */
  getCFI(index: number, range?: Range): string
  /** CFI → { section 下标, anchor(doc) → Range/Element }；解析失败由调用方兜底 */
  resolveCFI(cfi: string): { index: number; anchor: (doc: Document) => unknown } | null
  book: FoliateBook
  renderer: FoliateRenderer
}

export function createFoliateView(): FoliateViewElement {
  const el = document.createElement('foliate-view')
  return el as unknown as FoliateViewElement
}

/**
 * 给渲染器加一层"重排保护"。
 *
 * 背景：foliate-js 的 paginator 用 ResizeObserver 监听容器尺寸，尺寸一变就重排。
 * 但切换章节时，新 iframe 的文档可能还没解析出 `document.body`，
 * 此时重排会在 `setStylesImportant(doc.body, …)` 处抛
 * `TypeError: Cannot destructure property 'style' of 'el' as it is null`。
 * 这个异常从 ResizeObserver 回调里抛出，会直接冒到全局，控制台一片红。
 *
 * 做法：实例上覆盖 render，失败时等一拍再试一次（文档就绪后就能成功）。
 * **不改 vendor 里的 foliate-js**，保持它锁 commit、可整体升级。
 */
export function guardRendererAgainstEarlyRender(view: FoliateViewElement): void {
  const renderer = view.renderer as FoliateRenderer & { render?: () => void }
  const original = renderer.render?.bind(renderer)
  if (!original) return

  let retryScheduled = false
  renderer.render = (): void => {
    try {
      original()
    } catch {
      if (retryScheduled) return
      retryScheduled = true
      // 文档仍在加载：等它解析完再排一次，而不是把异常丢给全局
      setTimeout(() => {
        retryScheduled = false
        try {
          original()
        } catch {
          // 还是不行就放弃，下一次正常布局变化会再触发
        }
      }, 150)
    }
  }
}

/**
 * Uint8Array → ArrayBuffer。
 * 不能直接把 Uint8Array 塞进 Blob/File：TS 与部分运行时对 SharedArrayBuffer 视图不友好，
 * 复制一份既避免别名问题，也保证 Blob 持有独立内存。
 */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

export function bytesToBlob(bytes: Uint8Array, mime: string): Blob {
  return new Blob([toArrayBuffer(bytes)], { type: mime })
}

/** foliate 的 label 可能是字符串，也可能是语言映射对象 */
export function tocLabel(label: unknown): string {
  if (typeof label === 'string') return label
  if (label && typeof label === 'object') {
    const first = Object.values(label as Record<string, unknown>)[0]
    if (typeof first === 'string') return first
  }
  return '未命名章节'
}

/** 标题等字段同样可能是字符串或语言映射 */
export function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object') {
    const first = Object.values(value as Record<string, unknown>)[0]
    if (typeof first === 'string') return first
  }
  return ''
}
