/**
 * foliate-js 没有官方类型声明，这里只声明我们实际用到的那一小部分接口。
 * 别名 'foliate-js' 在 electron.vite.config.ts 里指向 vendor/foliate-js/view.js。
 */
declare module 'foliate-js' {
  export interface TocItem {
    label: string
    href: string
    subitems?: TocItem[]
  }

  export interface FoliateMetadata {
    title?: unknown
    author?: unknown
    language?: unknown
    publisher?: unknown
    description?: unknown
  }

  export interface FoliateBook {
    metadata?: FoliateMetadata
    toc?: TocItem[]
    sections: unknown[]
    dir?: 'ltr' | 'rtl'
    resolveHref?(href: string): { index?: number } | Promise<{ index?: number }> | undefined
    getCover?(): Promise<Blob | null>
    destroy?(): void
  }

  export function makeBook(source: File | Blob | string | ArrayBuffer): Promise<FoliateBook>

  export const View: CustomElementConstructor
}
