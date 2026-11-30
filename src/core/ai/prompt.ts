/**
 * 划词解释的提示词模板。
 *
 * 放在 core/ 的理由：输出结构是产品的一部分（用户看到的三段式），
 * 将来 iOS 必须完全一致，否则同一段文字在两端长得不一样。
 *
 * 结构（与用户确认过的样式一致）：
 *   翻译（原文由面板顶部固定区展示，答案不再复述）
 *   1. 结构分析
 *   2. 分句逐层拆解（含逐词/短语解析）
 *   3. 整体结构
 */
import type { ExplainRequest } from '../types'

/** 模板版本号：改模板时必须一起改它，否则旧缓存会被当成新答案复用 */
export const EXPLAIN_TEMPLATE_ID = 'explain.v3'

export const EXPLAIN_SYSTEM_PROMPT = `你是一位面向中文母语学习者的英语精读老师。用户会给你一段英文原文（可能是一个短语、一个句子或一段话），可能附带上下文。

你必须严格按下面的 Markdown 结构输出，不要有任何开场白、结尾总结或额外建议：

**翻译**
> 这段原文的中文翻译，通顺准确，不加额外解释

## 1. 结构分析

用一两句话说明这段原文的整体语法结构。开头用"这是一个……"的句式，例如："这是一个由 and 连接的动词短语（主谓结构），承前省略了主语（应为 I）。"

## 2. 分句逐层拆解（含逐词/短语解析）

- **第一层片段（按原文顺序）**
  - 词或短语：词性与语法成分，"中文释义"，必要的补充说明（如承前省略、指代对象）
  - 该片段内的其余词或短语，同样格式

如果原文有多层结构，用缩进表示层级。

## 3. 整体结构

> 用斜杠分隔的整体结构，例如：and / meant / it

补充要求：
- 原文已经显示在阅读面板顶部，不要在回答里复述原文；回答从 **翻译** 直接开始。
- 全部用中文讲解，英文只出现在被解析的词句里。
- 拆解顺序与原文从左到右一致，不要遗漏功能词。
- 不要举原文之外的例句，不要写"希望对你有帮助"这类客套话。
- 原文很短（一两个词）时，第 2 部分就逐个词拆；原文是整段时，先切分句子再拆词。`

export interface ChatMessage {
  role: 'system' | 'user'
  content: string
}

/** 上下文只用于帮助理解，明确告诉模型不要解析上下文本身 */
function contextBlock(label: string, value?: string): string {
  const text = (value ?? '').trim()
  if (!text) return ''
  return `\n${label}：${text}`
}

export function buildExplainUserContent(req: ExplainRequest): string {
  const title = req.bookTitle ? `（出自《${req.bookTitle}》）` : ''
  return [
    `原文${title}：`,
    req.text.trim(),
    contextBlock('前一句', req.contextBefore),
    contextBlock('后一句', req.contextAfter)
  ]
    .filter(Boolean)
    .join('\n')
}

export function buildExplainMessages(req: ExplainRequest): ChatMessage[] {
  return [
    { role: 'system', content: EXPLAIN_SYSTEM_PROMPT },
    { role: 'user', content: buildExplainUserContent(req) }
  ]
}

// ---------------------------------------------------------------- 词模式

/**
 * 「问 AI：这个词在上下文里什么意思」用的模板。
 *
 * 与整句精读的区别：用户点的是一个词，最想知道的是**它在这一句里的意思**，
 * 而不是整句的语法结构。所以结构换成：词 → 此处含义 → 用法 → 整句翻译。
 */
export const WORD_TEMPLATE_ID = 'word.v1'

export const WORD_SYSTEM_PROMPT = `你是一位面向中文母语学习者的英语精读老师。用户会给你一个英文单词（或短语）以及它所在的句子。

你必须严格按下面的 Markdown 结构输出，不要有任何开场白或结尾总结：

**词**
> 用户选中的这个词（原样）

**在此处的意思**
> 结合上下文，这个词在这句话里最准确的中文意思（一句话说清，不要罗列词典所有义项）

**词性与用法**
- 词性 + 在这里充当什么成分
- 为什么是这个意思（语境依据，例如搭配、前后文）
- 常见搭配 1–2 个

**整句翻译**
> 把含有这个词的整句翻译成通顺的中文

补充要求：
- 全部用中文讲解，英文只出现在被解释的词和例句里。
- 如果这个词在句中不是它的常见义，要点明这一点。
- 不要展开讲整句的语法结构，那是"整句精读"模板的事。`

export function buildWordUserContent(req: ExplainRequest): string {
  const title = req.bookTitle ? `（出自《${req.bookTitle}》）` : ''
  return [
    `词：${(req.word ?? '').trim()}`,
    `所在句${title}：${req.text.trim()}`,
    contextBlock('前一句', req.contextBefore),
    contextBlock('后一句', req.contextAfter)
  ]
    .filter(Boolean)
    .join('\n')
}

export function buildWordMessages(req: ExplainRequest): ChatMessage[] {
  return [
    { role: 'system', content: WORD_SYSTEM_PROMPT },
    { role: 'user', content: buildWordUserContent(req) }
  ]
}

/** 根据请求选择模板：词模式走 word.v1，其余走整句精读 */
export function buildMessagesFor(req: ExplainRequest): {
  messages: ChatMessage[]
  templateId: string
} {
  if (req.mode === 'word' && req.word?.trim()) {
    return { messages: buildWordMessages(req), templateId: WORD_TEMPLATE_ID }
  }
  return { messages: buildExplainMessages(req), templateId: EXPLAIN_TEMPLATE_ID }
}

// ---------------------------------------------------------------- 欧路笔记

/**
 * 加生词本时顺手写进欧路「我的笔记」的三行：示意 / 原句 / 译文。
 *
 * 只要两个字段，不要解释、不要 Markdown：这条回答会被拼成 HTML 片段
 * （见 core/eudic/note.ts），任何多余文本都会污染笔记。
 */
export const NOTE_TEMPLATE_ID = 'eudic.note.v1'

export const NOTE_SYSTEM_PROMPT = `你是一位面向中文母语学习者的词典编辑。用户会给你一个英文单词和它所在的句子。

请只输出一个 JSON 对象，不要代码块、不要解释、不要多余文字：
{"gloss":"这个单词在当前句子里的中文示意，一行，不超过 40 字，必要时带词性","translation":"整句通顺的中文翻译"}

要求：
- gloss 必须贴合当前语境，不要罗列词典所有义项。
- translation 是整句翻译，不要逐词直译。
- 两个字段都是纯文本，不要包含 HTML 标签或 Markdown 记号。`

export function buildNoteMessages(word: string, sentence: string): ChatMessage[] {
  return [
    { role: 'system', content: NOTE_SYSTEM_PROMPT },
    { role: 'user', content: `单词：${word.trim()}\n句子：${sentence.trim()}` }
  ]
}
