/**
 * 把 foliate-js 解析出的 book 对象里的元数据，规整成我们自己能存的数据。
 *
 * EPUB 的元数据有三种常见形态：
 *   title: "书名"  |  { en: "Book", zh: "书" }
 *   author: "作者" |  { name: "作者" } | [ { name: "A" }, { name: "B" } ]
 * 这里一次性拍平，避免每个调用方各写一遍。
 */
import type { BookMeta } from '../types'

type LanguageMap = Record<string, string>

function languageMapToText(value: unknown): string | null {
  if (!value) return null
  if (typeof value === 'string') return value.trim() || null
  if (Array.isArray(value)) {
    for (const item of value) {
      const text = languageMapToText(item)
      if (text) return text
    }
    return null
  }
  if (typeof value === 'object') {
    const map = value as LanguageMap
    for (const key of Object.keys(map)) {
      const text = languageMapToText(map[key])
      if (text) return text
    }
  }
  return null
}

function contributorToText(value: unknown): string | null {
  if (!value) return null
  if (typeof value === 'string') return value.trim() || null
  if (Array.isArray(value)) {
    const names = value.map(contributorToText).filter((x): x is string => !!x)
    return names.length ? names.join('、') : null
  }
  if (typeof value === 'object') {
    const obj = value as { name?: unknown }
    if (obj.name) return contributorToText(obj.name)
    return languageMapToText(value)
  }
  return null
}

/** foliate-js 的 book 只保证有 metadata，其余字段都可能缺席 */
export interface FoliateBookLike {
  metadata?: {
    title?: unknown
    author?: unknown
    language?: unknown
    publisher?: unknown
    description?: unknown
  }
}

export function normalizeMeta(book: FoliateBookLike): BookMeta {
  const m = book.metadata ?? {}
  return {
    title: languageMapToText(m.title),
    author: contributorToText(m.author),
    language: languageMapToText(m.language),
    publisher: contributorToText(m.publisher),
    description: languageMapToText(m.description)
  }
}
