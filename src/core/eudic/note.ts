/**
 * 把「示意 / 原句 / 译文」拼成欧路笔记。
 *
 * 为什么是 HTML 片段而不是 Markdown：
 *   欧路解释页的 main.js 对笔记做的是 `e.innerHTML = note`；只有当内容里出现
 *   `#`、`*`、```、`![`、`| ` 时才先走 `marked.parse(..., {breaks:true})`。
 *   我们只产出 `<br>` 和 `<b>`，且不写裸换行，两条分支下都能稳定显示。
 *
 * 安全：书里的句子是外部内容，先按 HTML 转义，再由我们插入自己的标签；
 * 单词加黑只包住原句里真正匹配到的那一段。
 */

export interface EudicNoteParts {
  word: string
  sentence: string
  gloss: string
  translation: string
}

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 去掉控制字符、压空白、trim；句子最长 300 字（加词 / 笔记链路的最长句长） */
export function normalizeSentence(value: string): string {
  return Array.from(
    (value ?? '')
      .replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  )
    .slice(0, 300)
    .join('')
}

/**
 * 在原句里把单词包成 <b>。先试词边界，再退到不区分大小写的普通子串；
 * 都找不到就不加粗（宁可少个强调，也不要把别的词标错）。
 */
function highlightWord(word: string, sentence: string): string {
  const target = word.trim()
  if (!target || !sentence) return escapeHtml(sentence)

  let start = -1
  let length = target.length
  try {
    const match = new RegExp(`\\b${escapeRegExp(target)}\\b`, 'i').exec(sentence)
    if (match && match.index >= 0) {
      start = match.index
      length = match[0].length
    }
  } catch {
    // 正则构造失败（极端字符）时走下面的普通查找
  }
  if (start < 0) {
    start = sentence.toLowerCase().indexOf(target.toLowerCase())
  }
  if (start < 0) return escapeHtml(sentence)

  return (
    escapeHtml(sentence.slice(0, start)) +
    '<b>' +
    escapeHtml(sentence.slice(start, start + length)) +
    '</b>' +
    escapeHtml(sentence.slice(start + length))
  )
}

/**
 * 拼接最终 note 字段。任意一段为空时仍返回可用的两行/一行，
 * 调用方负责决定“没有示意或译文就不写”（见 eudicApi.addWord）。
 */
export function buildEudicNote(parts: EudicNoteParts): string {
  const sentence = normalizeSentence(parts.sentence)
  const gloss = (parts.gloss ?? '').replace(/\s+/g, ' ').trim()
  const translation = (parts.translation ?? '').replace(/\s+/g, ' ').trim()

  return [
    escapeHtml(gloss),
    highlightWord(parts.word, sentence),
    escapeHtml(translation)
  ]
    .filter((line) => line.length > 0)
    .join('<br>')
}
