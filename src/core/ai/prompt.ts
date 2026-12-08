/**
 * 划词解释的提示词模板。
 *
 * 放在 core/ 的理由：输出结构是产品的一部分（用户看到的三段式），
 * 必须稳定一致，否则同一段文字在桌面版和浏览器预览里长得不一样。
 *
 * 结构（与用户确认过的样式一致）：
 *   翻译（原文由面板顶部固定区展示，答案不再复述）
 *   1. 结构分析
 *   2. 固定搭配与常用表达
 *   3. 分句逐层拆解（含逐词/短语解析）
 *   4. 整体结构
 */
import type { AiPromptKind, AiPromptOverrides, ExplainRequest } from '../types'

/** 单条自定义系统提示词的最大字符数，防止误粘贴超大文本撑爆请求 */
export const AI_PROMPT_MAX_CHARS = 12_000

/** 模板版本号：改模板时必须一起改它，否则旧缓存会被当成新答案复用 */
export const EXPLAIN_TEMPLATE_ID = 'explain.v4'

export const EXPLAIN_SYSTEM_PROMPT = `你是一位面向中文母语学习者的英语精读老师。用户会给你一段英文原文（可能是一个短语、一个句子或一段话），可能附带上下文。

你必须严格按下面的 Markdown 结构输出，不要有任何开场白、结尾总结或额外建议：

**翻译**
> 这段原文的中文翻译，通顺准确，不加额外解释

## 1. 结构分析

用一两句话说明这段原文的整体语法结构。开头用"这是一个……"的句式，例如："这是一个由 and 连接的动词短语（主谓结构），承前省略了主语（应为 I）。"

## 2. 固定搭配与常用表达

列出这段原文中出现的固定搭配、动词短语、介词短语、习语或高频句型结构（尽量写出通用原型，如 \`take ... for granted\`、\`in terms of\`；若原句用了变形可在括号内注明原文形式）。每条按下面格式写：
- **英文搭配**："中文意思"，简明用法说明（如常接名词 / doing / to do，或在本句中的语境作用）

如果原文确实非常简短且没有明显的固定搭配，只写一句"本句无明显固定搭配。"即可，不要硬凑。

## 3. 分句逐层拆解（含逐词/短语解析）

- **第一层片段（按原文顺序）**
  - 词或短语：词性与语法成分，"中文释义"，必要的补充说明（如承前省略、指代对象）
  - 该片段内的其余词或短语，同样格式

如果原文有多层结构，用缩进表示层级。

## 4. 整体结构

> 用斜杠分隔的整体结构，例如：and / meant / it

补充要求：
- 原文已经显示在阅读面板顶部，不要在回答里复述原文；回答从 **翻译** 直接开始。
- 全部用中文讲解，英文只出现在被解析的词句和固定搭配里。
- 拆解顺序与原文从左到右一致，不要遗漏功能词。
- 不要举原文之外的例句，不要写"希望对你有帮助"这类客套话。
- 原文很短（一两个词）时，第 3 部分就逐个词拆；原文是整段时，先切分句子再拆词。`

export interface ChatMessage {
  /** assistant 只为「同一张卡片里的追问」回放上一轮答案而存在 */
  role: 'system' | 'user' | 'assistant'
  content: string
}

// ---------------------------------------------------------------- 整句：主干拆解

/**
 * 整句模式的快捷指令「拆分句子主干」用的独立模板。
 *
 * 为什么单独一个 id：这是同一段原文的另一种答案（只要骨架、不要翻译），
 * 让它和 `explain.v4` 共用缓存会让用户点了按钮却看到上一次的整段解释。
 * 改模板时同样要升版本号。
 */
export const BACKBONE_TEMPLATE_ID = 'explain.backbone.v1'

export const BACKBONE_SYSTEM_PROMPT = `你是面向中文母语学习者的英语语法老师。用户会给你一个英文句子（可能是长难句），你只做一件事：先把**主干**摘出来，再说清从句与修饰成分挂在哪里。

必须严格按下面的 Markdown 结构输出，不要开场白、不要结尾总结、不要整句翻译：

**主干**
> 主语 + 谓语 + 宾语 / 表语（用原文里的英文词，词后用括号给中文意思）

**从句与修饰**
- 从句或修饰成分：它修饰谁、起什么作用（定语从句 / 状语从句 / 同位语 / 插入语 / 补语…）
- 有嵌套就按层级缩进，一层一层写；简单句只有一条时也要写

**一句话**
> 用一句中文说清这句话的骨架和主要修饰关系

补充要求：
- 原文已经显示在面板顶部，不要复述原文，也不要逐词翻译。
- 主干里的词必须来自原句，不要换成同义词。
- 原句有省略（如承前省略主语、祈使句）时，主干里如实标注省略了什么。
- 全部用中文讲解，英文只出现在被拆解的句子成分里。`

/**
 * 追问的附加系统指令（接在基础 system 后面）。
 *
 * 追问是"同一张卡片里接着问一句"，用户已经看过完整解释：
 * 再输出一遍三段式既费 token 又打断阅读，所以这里明确要求只答这一次的问题。
 */
const FOLLOW_UP_RULE = `这是一次追问：用户已经在上面看过这段原文的完整解释，现在只问其中一个点。
要求：
- 只回答这一次问的问题，不要重讲整段原文，不要复述上面已经说过的内容，也不要重新输出「翻译 / 结构分析 / 固定搭配 / 逐词拆解」这些段落。
- 先给结论（一两句），必要再补一句依据；整段回答控制在 200 字以内。
- 不要开场白、不要"希望能帮到你"这类客套话。
- 问题涉及原文之外的信息（语感、常见用法）时，先说明这是基于语法或语感的推断。
- 继续用中文回答，英文只出现在被讨论的词句上。`

/** 追问历史只回放最近两轮：再多对回答没有帮助，只会把 token 推高 */
const FOLLOW_UP_HISTORY_MAX_MESSAGES = 4
/** 单条历史消息的硬上限：防止上一轮答案异常长把这次请求撑爆 */
const FOLLOW_UP_MESSAGE_MAX_CHARS = 4000

/** 追问模板 id 后缀：同一句的解释与追问不能共用缓存 */
const FOLLOW_UP_TEMPLATE_SUFFIX = '.followup'

/** 历史里可能混进空消息或意外角色（老数据/手写调用），这里统一洗一遍 */
function followUpHistory(
  history: Array<{ role: 'user' | 'assistant'; content: string }> | undefined
): ChatMessage[] {
  if (!Array.isArray(history)) return []
  return history
    .filter(
      (item) =>
        !!item &&
        (item.role === 'user' || item.role === 'assistant') &&
        typeof item.content === 'string' &&
        item.content.trim().length > 0
    )
    .slice(-FOLLOW_UP_HISTORY_MAX_MESSAGES)
    .map((item) => ({
      role: item.role,
      content: item.content.trim().slice(0, FOLLOW_UP_MESSAGE_MAX_CHARS)
    }))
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

/** 内置默认系统提示词映射表（供设置页展示默认模板与恢复默认使用） */
export const DEFAULT_AI_SYSTEM_PROMPTS: Record<AiPromptKind, string> = {
  explain: EXPLAIN_SYSTEM_PROMPT,
  word: WORD_SYSTEM_PROMPT,
  backbone: BACKBONE_SYSTEM_PROMPT
}

/**
 * 归一化单条自定义系统提示词：
 * - 统一换行符并裁剪首尾空白
 * - 留空或与内置默认完全一致时返回空字符串（视为使用内置默认）
 * - 超出长度上限时安全截断
 */
export function normalizeAiPromptOverride(raw: unknown, defaultPrompt: string): string {
  if (typeof raw !== 'string') return ''
  const normalized = raw.replace(/\r\n?/g, '\n').trim()
  if (!normalized) return ''
  const defaultNormalized = defaultPrompt.replace(/\r\n?/g, '\n').trim()
  if (normalized === defaultNormalized) return ''
  return normalized.slice(0, AI_PROMPT_MAX_CHARS)
}

/** 归一化整套自定义系统提示词覆盖表（兼容老数据 / 缺失键） */
export function normalizeAiPrompts(input: unknown): AiPromptOverrides {
  const raw = (input ?? {}) as Partial<Record<AiPromptKind, unknown>>
  return {
    explain: normalizeAiPromptOverride(raw.explain, EXPLAIN_SYSTEM_PROMPT),
    word: normalizeAiPromptOverride(raw.word, WORD_SYSTEM_PROMPT),
    backbone: normalizeAiPromptOverride(raw.backbone, BACKBONE_SYSTEM_PROMPT)
  }
}

/** 自定义提示词模板 id 后缀：与默认模板区分，便于缓存统计与排障 */
const CUSTOM_TEMPLATE_SUFFIX = '.custom'

/**
 * 组装一次解释请求的 messages，并给出缓存用的模板 id。
 *
 * **纯函数**：同样的 req + prompts 永远得到同样的 messages / templateId——prompt-hash 缓存
 * （ipc/ai.ts、web-api.ts）直接拿它算 key，这里一旦掺进时间、随机数或外部状态，
 * 缓存就永远不命中。
 *
 * 模式与 id 的对应：
 * - 整句精读 `explain.v4` / 主干拆解 `explain.backbone.v1` / 词义 `word.v1`
 * - 使用用户自定义提示词时在上述 id 后加 `.custom`
 * - 追问在这三个 id 后加 `.followup`：追问的答案只属于这一轮对话，
 *   不能和同一句的首次解释共用缓存。
 *
 * 追问的 messages 顺序固定为：system（基础模板 + 追问规则）→ 原始用户内容
 * （原文 + 前后句）→ 前几轮问答（user / assistant 交替）→ 本次问题。
 * 原始内容必须重新带上：主进程与浏览器预览都是无状态请求，
 * 少了它模型不知道"这里 / 这个时态"指的是哪句。
 */
export function buildMessagesFor(
  req: ExplainRequest,
  prompts?: Partial<AiPromptOverrides> | null
): {
  messages: ChatMessage[]
  templateId: string
} {
  const question = (req.followUp?.question ?? '').trim()
  const isFollowUp = question.length > 0
  // 主干拆解优先于词模式：instruction 是用户显式点的按钮，词模式界面不会给这个入口
  const isBackbone = req.instruction === 'backbone'
  const isWord = !isBackbone && req.mode === 'word' && Boolean(req.word?.trim())

  const kind: AiPromptKind = isBackbone ? 'backbone' : isWord ? 'word' : 'explain'
  const defaultTemplateId = isBackbone
    ? BACKBONE_TEMPLATE_ID
    : isWord
      ? WORD_TEMPLATE_ID
      : EXPLAIN_TEMPLATE_ID
  const defaultSystem = DEFAULT_AI_SYSTEM_PROMPTS[kind]
  const customSystem = normalizeAiPromptOverride(prompts?.[kind], defaultSystem)

  const baseTemplateId = customSystem
    ? `${defaultTemplateId}${CUSTOM_TEMPLATE_SUFFIX}`
    : defaultTemplateId
  const baseSystem = customSystem || defaultSystem

  const messages: ChatMessage[] = [
    { role: 'system', content: isFollowUp ? `${baseSystem}\n\n${FOLLOW_UP_RULE}` : baseSystem },
    { role: 'user', content: isWord ? buildWordUserContent(req) : buildExplainUserContent(req) }
  ]

  if (isFollowUp) {
    messages.push(...followUpHistory(req.followUp?.history))
    messages.push({ role: 'user', content: question })
  }

  return {
    messages,
    templateId: isFollowUp ? `${baseTemplateId}${FOLLOW_UP_TEMPLATE_SUFFIX}` : baseTemplateId
  }
}


// ---------------------------------------------------------------- 复习卡内容（docs/15 §10）

/**
 * 建卡时的「句中意思 + 整句翻译」一次生成（§10.1 / §10.2）。
 *
 * 这一条会给**义项列表**（我们自己词库的），AI 只负责
 * 「挑第几个 + 写一句 ≤20 字短语」，不是让模型自由发挥释义——义项划分是词典的
 * 事，模型只做语境判定（§2.4 的「作者 → 译者」降级，同一原则）。
 * 词库没有收录时不给义项列表，退化成自由短语，失败就留空给用户手填。
 */
export const CARD_CONTENT_TEMPLATE_ID = 'card.content.v1'

export const CARD_CONTENT_SYSTEM_PROMPT = `你是一位面向中文母语学习者的词典编辑。用户会给你一个英文单词（或词组）、它所在的句子，可能附带这个词的候选义项列表。

请只输出一个 JSON 对象，不要代码块、不要解释、不要多余文字：
{"senseIndex":候选义项的序号（从 1 开始；没有候选列表或都不合适时填 0）,"gloss":"这个词在当前句子里的意思，不超过 20 字","translation":"整句通顺的中文翻译"}

要求：
- gloss 是「句中意思」：从候选义项里挑最贴合当前语境的一个，用你自己的 ≤20 字短语表达；不要罗列多个义项，不要照抄候选全文。
- 没有候选列表，或候选都不合适时 senseIndex 填 0，gloss 按语境自己写。
- gloss 只写一行，纯文本，不超过 20 字。
- translation 是整句翻译，通顺自然，不要逐词直译；句子过长时只翻目标词所在的那一句。
- 两个字段都不要包含 HTML 或 Markdown 记号。`

export function buildCardMessages(
  word: string,
  sentence: string,
  senses: string[]
): ChatMessage[] {
  const lines = [`单词：${word.trim()}`, `句子：${sentence.trim()}`]
  if (senses.length) {
    lines.push(`候选义项：${senses.map((s, i) => `${i + 1}. ${s}`).join('；')}`)
  }
  return [
    { role: 'system', content: CARD_CONTENT_SYSTEM_PROMPT },
    { role: 'user', content: lines.join('\n') }
  ]
}

export interface CardContentPayload {
  gloss: string
  translation: string
  senseIndex: number | null
}

function parseCardJsonCandidate(raw: string): CardContentPayload | null {
  try {
    const parsed = JSON.parse(raw) as {
      gloss?: unknown
      translation?: unknown
      senseIndex?: unknown
    }
    if (!parsed || typeof parsed !== 'object') return null
    const gloss = typeof parsed.gloss === 'string' ? parsed.gloss.trim() : ''
    const translation = typeof parsed.translation === 'string' ? parsed.translation.trim() : ''
    const senseIndex =
      typeof parsed.senseIndex === 'number' && Number.isFinite(parsed.senseIndex)
        ? Math.max(0, Math.round(parsed.senseIndex))
        : null
    if (!gloss && !translation && senseIndex === null) return null
    return { gloss, translation, senseIndex }
  } catch {
    return null
  }
}

/** 从模型回包里抠出 JSON（容错：思考标签 / 代码块 / 前后废话都能抠） */
export function parseCardContent(content: string): CardContentPayload {
  const empty: CardContentPayload = { gloss: '', translation: '', senseIndex: null }
  if (!content) return empty
  const cleaned = content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  if (!cleaned) return empty

  const greedy = cleaned.match(/\{[\s\S]*\}/)
  if (greedy) {
    const direct = parseCardJsonCandidate(greedy[0])
    if (direct) return direct
  }

  // 若末尾客套话里恰好带了花括号，逐段从后往前找能解析的完整 JSON 对象
  let depth = 0
  let end = -1
  let inString = false
  let escaped = false
  for (let i = cleaned.length - 1; i >= 0; i -= 1) {
    const ch = cleaned[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === '}') {
      if (depth === 0) end = i
      depth += 1
    } else if (ch === '{' && depth > 0) {
      depth -= 1
      if (depth === 0 && end > i) {
        const candidate = parseCardJsonCandidate(cleaned.slice(i, end + 1))
        if (candidate) return candidate
        end = -1
      }
    }
  }
  return empty
}
