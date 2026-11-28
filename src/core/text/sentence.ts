/**
 * 从一段文字里找出"光标所在的那一句"。
 *
 * 产品定义：**一句话到一个句号算一段**。用户 Ctrl+点击时，要的是光标所在的那个句子，
 * 而不是整个 <p>（一个段落里往往有好几句）。
 *
 * 这里是纯函数，不碰 DOM：将来 iOS 端必须给出完全一致的结果。
 */

const TERMINATORS = new Set(['.', '!', '?', '。', '！', '？', '…', '‥'])

/** 句末标点后面可能跟着的收尾符号，它们属于同一句 */
const CLOSERS = new Set(['"', "'", '”', '’', '»', '」', '』', '）', ')', '】', ']', '》'])

/**
 * 英文里带句点的常见缩写：不能在这里断句。
 * 只收真正高频的，宁缺毋滥——收太多会把正常句号当缩写，反而切不断。
 */
const ABBREVIATIONS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'st', 'jr', 'sr', 'vs', 'etc',
  'eg', 'ie', 'am', 'pm', 'no', 'fig', 'vol', 'ch', 'pp', 'cf',
  'al', 'inc', 'ltd', 'co', 'dept', 'est', 'approx', 'dept'
])

/** 点号前的单词（去掉内部点，e.g. → eg） */
function wordBefore(text: string, dotIndex: number): string {
  let i = dotIndex - 1
  while (i >= 0 && /[A-Za-z.\-']/.test(text[i])) i--
  return text.slice(i + 1, dotIndex).replace(/\./g, '').toLowerCase()
}

/** 句点后第一个"有意义"的字符（跳过空白和收尾引号） */
function nextMeaningful(text: string, from: number): string | null {
  for (let i = from; i < text.length; i++) {
    const ch = text[i]
    if (/\s/.test(ch)) continue
    if (CLOSERS.has(ch)) continue
    return ch
  }
  return null
}

function isSentenceEnd(text: string, index: number): boolean {
  const ch = text[index]
  if (!TERMINATORS.has(ch)) return false

  // 中文标点永远是句末，没有缩写歧义
  if (ch !== '.') return true

  if (ABBREVIATIONS.has(wordBefore(text, index))) return false

  // 单个大写字母 + 点是姓名缩写（J. K. Rowling），不是句末
  const word = wordBefore(text, index)
  if (word.length === 1 && /^[a-z]$/.test(word)) {
    // 但要放过 "I." 这种真的结束？还是按缩写处理更安全
    return false
  }

  // 英文句号后面通常跟大写字母、数字或引号；跟小写说明还在句子里
  const next = nextMeaningful(text, index + 1)
  if (next === null) return true
  return /[A-Z0-9]/.test(next) || /[“"‘'（【《]/.test(next)
}

export interface SentenceSpan {
  /** 在原文中的起始下标（含） */
  start: number
  /** 结束下标（不含） */
  end: number
}

/**
 * 找到 offset 所在的句子。
 * 找不到合适的边界（整段没有标点）时返回整段，保证永远有东西可发。
 */
export function findSentenceAt(text: string, offset: number): SentenceSpan {
  const length = text.length
  const clamped = Math.max(0, Math.min(offset, length))

  // 向前找上一句的结束
  let start = 0
  for (let i = clamped - 1; i >= 0; i--) {
    if (isSentenceEnd(text, i)) {
      start = i + 1
      break
    }
  }

  // 向后找本句的结束
  let end = length
  for (let i = clamped; i < length; i++) {
    if (isSentenceEnd(text, i)) {
      end = i + 1
      // 把紧随其后的收尾引号/括号吞进本句
      while (end < length && CLOSERS.has(text[end])) end++
      break
    }
  }

  // 修剪两端空白
  while (start < end && /\s/.test(text[start])) start++
  while (end > start && /\s/.test(text[end - 1])) end--

  // 切出来的太短（光标正好落在标点附近，或这段没有标点）→ 退回整段
  if (end - start < 6) {
    let wholeStart = 0
    while (wholeStart < length && /\s/.test(text[wholeStart])) wholeStart++
    let wholeEnd = length
    while (wholeEnd > wholeStart && /\s/.test(text[wholeEnd - 1])) wholeEnd--
    return { start: wholeStart, end: wholeEnd }
  }

  return { start, end }
}

/** 把连续空白压成单个空格，便于送给模型和展示 */
export function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}
