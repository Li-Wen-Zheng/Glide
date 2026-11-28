/**
 * 从 AI 的三段式答案里抽出"原文 / 翻译"两块，供生词本当释义用。
 *
 * 理由：收藏时用户要的是一句话的释义，而不是整篇解释。整篇留给 note。
 * 纯字符串处理，放 core/ 便于两端一致。
 */

export interface ExtractedAnswer {
  original: string | null
  translation: string | null
}

/** 把 ``` / > / ** 之类的外壳去掉，得到可直接当释义展示的纯文本 */
export function toPlainText(text: string): string {
  return text
    .replace(/^```[a-z]*$/gim, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^#+\s*/gm, '')
    .trim()
}

/**
 * 解析形如：
 *   **原文**
 *   > xxxx
 *   **翻译**
 *   > yyyy
 *   ## 1. 结构分析
 * 的答案。找不到就返回 null，调用方自己决定降级方式。
 */
export function extractOriginalAndTranslation(markdown: string): ExtractedAnswer {
  const result: ExtractedAnswer = { original: null, translation: null }

  // 用标题把文档切成若干段，再挑出"原文""翻译"两段
  const lines = markdown.split(/\r?\n/)
  let current: 'original' | 'translation' | null = null
  const buckets: Record<'original' | 'translation', string[]> = {
    original: [],
    translation: []
  }

  for (const line of lines) {
    const trimmed = line.trim()

    // 形如 "**原文**"、"## 翻译"、"原文：" 的小标题。
    // 注意不能用 \b 收尾：中文字符在正则里不算 word 字符，`原文\b` 永远不成立。
    const heading = trimmed
      .match(/^(?:\*\*|#{1,6}\s*)?\s*(原文|翻译|译文|original|translation)\s*(?:\*\*)?\s*[:：]?\s*$/i)?.[1]
      ?.toLowerCase()
    if (heading) {
      current = heading === '原文' || heading === 'original' ? 'original' : 'translation'
      continue
    }
    // 遇到下一个编号小节（## 1. 结构分析）就结束当前段
    if (/^#{1,6}\s*\d+[.、]/.test(trimmed) || /^\d+[.、]\s*\S/.test(trimmed)) {
      current = null
      continue
    }
    if (current) buckets[current].push(line)
  }

  const original = toPlainText(buckets.original.join('\n'))
  const translation = toPlainText(buckets.translation.join('\n'))

  if (original) result.original = original
  if (translation) result.translation = translation
  return result
}

/**
 * 从答案里取"该当释义的那一句"。
 * 整句精读模板给的是「翻译」，词模式给的是「在此处的意思」，两种都要认。
 */
export function extractDefinition(markdown: string): string | null {
  const { translation } = extractOriginalAndTranslation(markdown)
  if (translation) return translation

  const text = markdown.replace(/\r\n?/g, '\n')
  const wordMode = text.match(/\*\*在此处的意思\*\*[^\n]*\n+\s*>(.*?)(?:\n\s*\n|\n\*\*|$)/s)
  if (wordMode?.[1]) {
    const value = toPlainText(wordMode[1])
    if (value) return value
  }

  // 最后兜底：答案里的第一段引用
  const quote = text.match(/^\s*>\s*(.+)$/m)
  return quote?.[1] ? toPlainText(quote[1]) : null
}

/**
 * 生成去重键：同一句反复收藏只留一条。
 * 归一化掉空白与大小写，避免"同一句、多个空格"被当成两条。
 */
export function normalizeTerm(term: string): string {
  return term.replace(/\s+/g, ' ').trim().toLowerCase()
}
