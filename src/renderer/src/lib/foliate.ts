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
  fraction?: number
  index?: number
  tocItem?: { label?: string; href?: string } | null
}

export interface FoliateRenderer extends HTMLElement {
  setStyles?: (css: string) => void
  render?: () => void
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
  book: FoliateBook
  renderer: FoliateRenderer
}

export function createFoliateView(): FoliateViewElement {
  const el = document.createElement('foliate-view')
  return el as unknown as FoliateViewElement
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
