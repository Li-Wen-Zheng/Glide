/**
 * 从一段文字里找出"光标所在的那一句"。
 *
 * 产品定义：**一句话到一个句号算一段**。用户 Ctrl+点击时，要的是光标所在的那个句子，
 * 而不是整个 <p>（一个段落里往往有好几句）。
 *
 * 这里是纯函数，不碰 DOM：所有壳必须给出完全一致的结果。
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

/** 左边最近一个句末标点的下标；没有返回 -1 */
function lastTerminatorBefore(text: string, index: number): number {
  for (let i = index - 1; i >= 0; i--) {
    if (isSentenceEnd(text, i)) return i
  }
  return -1
}

/**
 * 以 terminator 结尾的这句从哪里开始（返回起点下标）。
 *
 * 上一句末尾的收尾引号属于上一句，起点必须跳过它们：英文对话
 * `"Are you sure?" "Yes, I'm sure."` 从第二句取句时，前导的 `"` 是上一句的
 * 收尾符，不能带进本句（只吞收尾符，后面开新句的引号要保留）。
 */
function sentenceStartFor(text: string, terminator: number): number {
  for (let i = terminator - 1; i >= 0; i--) {
    if (isSentenceEnd(text, i)) return closersEnd(text, i + 1)
  }
  return 0
}

/** 句末标点之后紧跟的收尾引号/括号一起算进本句，返回吞完后的结束下标 */
function closersEnd(text: string, from: number): number {
  let end = from
  while (end < text.length && CLOSERS.has(text[end])) end++
  return end
}

/**
 * 找到 offset 所在的句子。
 *
 * 找不到合适的边界（整段没有标点）时返回整段，保证永远有东西可发。
 *
 * 两种"光标停在句末标点之后"的情况要归到**左边那一句**，不能往后找下一句：
 * - 段末的收尾引号/空白（用户截图 4：整段高亮）；向后已经找不到句末标点；
 * - 英文对话里句号后的收尾引号（`"I'm fine." She turned.`）：停在 `”` 上时要的是
 *   `"I'm fine."`，不是 `She turned.`。
 */
export function findSentenceAt(text: string, offset: number): SentenceSpan {
  const length = text.length
  const clamped = Math.max(0, Math.min(offset, length))

  // 光标正好停在收尾引号/括号上，且它和左边最近的句末标点之间只有收尾符/标点/空白：
  // 这一格属于左边那一句。
  let preferLeftEnd = -1
  if (clamped > 0 && CLOSERS.has(text[clamped] ?? '')) {
    const leftEnd = lastTerminatorBefore(text, clamped)
    if (leftEnd >= 0 && /^[^A-Za-z0-9]*$/.test(text.slice(leftEnd + 1, clamped))) {
      preferLeftEnd = leftEnd
    }
  }

  let start = 0
  let end = -1

  if (preferLeftEnd >= 0) {
    start = sentenceStartFor(text, preferLeftEnd)
    end = closersEnd(text, preferLeftEnd + 1)
  } else {
    // 向前找上一句的结束：起点要跳过上一句的收尾引号/括号，否则会带进前导 `"`
    for (let i = clamped - 1; i >= 0; i--) {
      if (isSentenceEnd(text, i)) {
        start = closersEnd(text, i + 1)
        break
      }
    }
    // 向后找本句的结束；句末标点后紧跟的收尾引号/括号吞进本句
    for (let i = clamped; i < length; i++) {
      if (isSentenceEnd(text, i)) {
        end = closersEnd(text, i + 1)
        break
      }
    }
  }

  if (end < 0) {
    // 向后没有句末标点：回到左边最近的那个，取以它结束的整句（含收尾引号）
    const lastEnd = lastTerminatorBefore(text, clamped)
    if (lastEnd >= 0) {
      start = sentenceStartFor(text, lastEnd)
      end = closersEnd(text, lastEnd + 1)
    } else {
      end = length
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

export interface SplitSentenceItem {
  text: string
  start: number
  end: number
}

/**
 * 把一段可能包含多句或换行的原文切成独立句子列表（复用 isSentenceEnd 规则）。
 *
 * 用于从整段 AI 解释的原文里定位某个词/词组实际出自哪一句，
 * 避免长段落把整段都塞进复习卡片的原句字段。
 */
export function splitSentences(text: string): SplitSentenceItem[] {
  const raw = text ?? ''
  if (!raw.trim()) return []

  const results: SplitSentenceItem[] = []
  let segStart = 0

  const pushSegment = (from: number, to: number): void => {
    let start = from
    let end = to
    while (start < end && /\s/.test(raw[start])) start += 1
    while (end > start && /\s/.test(raw[end - 1])) end -= 1
    if (end <= start) return
    const normalized = normalizeWhitespace(raw.slice(start, end))
    if (!normalized) return
    results.push({ text: normalized, start, end })
  }

  let i = 0
  while (i < raw.length) {
    // 连续换行（分段）直接断开
    if (raw[i] === '\n' && raw[i + 1] === '\n') {
      pushSegment(segStart, i)
      while (i < raw.length && /\s/.test(raw[i])) i += 1
      segStart = i
      continue
    }
    if (isSentenceEnd(raw, i)) {
      const end = closersEnd(raw, i + 1)
      pushSegment(segStart, end)
      segStart = end
      i = end
      continue
    }
    i += 1
  }

  if (segStart < raw.length) {
    pushSegment(segStart, raw.length)
  }

  return results
}
