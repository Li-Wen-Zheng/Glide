/**
 * 划词解释的提示词模板。
 *
 * 放在 core/ 的理由：输出结构是产品的一部分（用户看到的三段式），
 * 将来 iOS 必须完全一致，否则同一段文字在两端长得不一样。
 *
 * 结构（与用户确认过的样式一致）：
 *   原文 + 翻译
 *   1. 结构分析
 *   2. 分句逐层拆解（含逐词/短语解析）
 *   3. 整体结构
 */
import type { ExplainRequest } from '../types'

/** 模板版本号：改模板时必须一起改它，否则旧缓存会被当成新答案复用 */
export const EXPLAIN_TEMPLATE_ID = 'explain.v2'

export const EXPLAIN_SYSTEM_PROMPT = `你是一位面向中文母语学习者的英语精读老师。用户会给你一段英文原文（可能是一个短语、一个句子或一段话），可能附带上下文。

你必须严格按下面的 Markdown 结构输出，不要有任何开场白、结尾总结或额外建议：

**原文**
> 逐字复制用户给你的原文，不改动任何单词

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
