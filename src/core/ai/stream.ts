/**
 * OpenAI 兼容协议的流式对话。
 *
 * 为什么放在 core/：这段代码要同时服务 Electron 主进程与浏览器预览（`dev:web`），
 * 后者没有"主进程"，流式请求必须在网页里发。两边若是各写一份 SSE 解析，迟早会分叉——
 * 一边认 reasoning_content、另一边不认，同一段回答在两种壳里长得不一样。
 *
 * 依赖限制：只用 fetch / TextDecoder / AbortSignal，这三样在 Node 与浏览器里都有，
 * 所以这里不引任何 Node 内置模块，两种壳可以共用。
 */
import type { AiTestResult } from '../types'
import type { ChatMessage } from './prompt'

/**
 * 兼容多种写法：
 *   https://tokenhub.tencentmaas.com/v1 → /v1/chat/completions（默认服务商）
 *   https://api.deepseek.com            → /chat/completions
 *   https://api.openai.com/v1           → /v1/chat/completions
 *   https://xxx/v1/chat/completions     → 原样
 * 返回候选地址，404 时依次重试（不同厂商对 /v1 的要求不一样）。
 */
export function candidateEndpoints(baseUrl: string): string[] {
  const base = baseUrl.replace(/\/+$/, '')
  if (/\/chat\/completions$/.test(base)) return [base]
  if (/\/v1$/.test(base)) return [`${base}/chat/completions`]
  return [`${base}/chat/completions`, `${base}/v1/chat/completions`]
}

export interface AiHttpErrorContext {
  baseUrl?: string
  model?: string
}

function extractApiErrorDetail(rawBody: string): { detail: string; code: string } {
  const trimmed = rawBody.trim()
  if (!trimmed) return { detail: '', code: '' }
  try {
    const parsed = JSON.parse(trimmed) as {
      error?: string | { message?: unknown; code?: unknown; type?: unknown }
      message?: unknown
      error_msg?: unknown
      code?: unknown
    }
    let detail = ''
    let code = ''
    if (typeof parsed.error === 'string') {
      detail = parsed.error
    } else if (parsed.error && typeof parsed.error === 'object') {
      if (typeof parsed.error.message === 'string') detail = parsed.error.message
      if (parsed.error.code !== undefined && parsed.error.code !== null) {
        code = String(parsed.error.code)
      }
    }
    if (!detail && typeof parsed.message === 'string') detail = parsed.message
    if (!detail && typeof parsed.error_msg === 'string') detail = parsed.error_msg
    if (!code && parsed.code !== undefined && parsed.code !== null) code = String(parsed.code)
    if (detail) return { detail: detail.trim().slice(0, 420), code }
  } catch {
    // 非 JSON 响应体，直接回退截断原文
  }
  return { detail: trimmed.slice(0, 300), code: '' }
}

/**
 * 把 OpenAI 兼容接口的 HTTP 错误格式化成可读中文提示（保留解码后的原始信息，避免截断半截 JSON）。
 */
export function formatAiHttpError(
  status: number,
  rawBody: string,
  context?: AiHttpErrorContext
): string {
  const { detail, code } = extractApiErrorDetail(rawBody)
  const lower = detail.toLowerCase()
  const isTokenHub = (context?.baseUrl ?? '').toLowerCase().includes('tokenhub.tencentmaas.com')
  const tail = detail ? `\n原始信息：${detail}` : ''

  if (
    status === 402 ||
    code === '401008' ||
    lower.includes('free trial quota') ||
    lower.includes('postpaid billing') ||
    lower.includes('insufficient_quota') ||
    lower.includes('insufficient balance')
  ) {
    if (lower.includes('free trial quota') || lower.includes('postpaid billing') || code === '401008') {
      const planHint = isTokenHub
        ? '；若使用 Token Plan 订阅 Key（sk-tp- 开头），请将接口地址改为 https://tokenhub.tencentmaas.com/plan/v3'
        : ''
      return `免费试用额度已用完且未开启后付费（HTTP ${status}）：请前往服务商控制台开启按量后付费或充值${planHint}，也可尝试换用仍有额度的模型。${tail}`
    }
    return `账户余额不足或额度已用完（HTTP ${status}）：请前往服务商控制台检查余额、套餐或计费状态。${tail}`
  }

  if (status === 401) {
    return `API Key 无效、已过期或与当前接口地址不匹配（HTTP 401）。${tail}`
  }
  if (status === 403) {
    const modelPart = context?.model ? `「${context.model}」` : '该模型'
    return `当前账号或 API Key 无权调用${modelPart}（HTTP 403）。${tail}`
  }
  if (status === 429) {
    return `请求过于频繁或触发配额/限流限制（HTTP 429），请稍后重试。${tail}`
  }
  if (status === 404) {
    return detail
      ? `接口地址或模型不存在（HTTP 404）：${detail}`
      : '接口地址不存在（HTTP 404），请检查接口地址与模型名称。'
  }
  if (status === 400) {
    return `请求参数或模型名称不被接口接受（HTTP 400）${detail ? `：${detail}` : '。'}`
  }
  if (status >= 500) {
    return `模型服务暂时异常（HTTP ${status}），请稍后重试。${tail}`
  }
  return `接口返回 HTTP ${status}：${detail || '未知错误'}`
}

export interface StreamChatConfig {
  baseUrl: string
  model: string
  thinking: boolean
}

export interface StreamChatOptions {
  config: StreamChatConfig
  apiKey: string
  messages: ChatMessage[]
  signal: AbortSignal
  onReasoning?: (delta: string) => void
  onContent: (delta: string) => void
}

export interface StreamChatResult {
  content: string
  inputTokens?: number
  outputTokens?: number
}

/**
 * 「关思考」各家没有统一开关，而且乱发私有字段会被有些网关整个请求 400，
 * 所以按模型家族精确发，其他家不发（就当标准 OpenAI 包用）：
 *   DeepSeek                 → thinking: { type: 'disabled' }   （DeepSeek 扩展字段）
 *   混元 Hy4 / Hy4 flash     → reasoning_effort: 'no_think'     （官方：high | no_think）
 *   混元 Hy4 preview / Hy3   → reasoning_effort: 'none'         （官方：high | none）
 *   其他                     → 不发，吃各家默认
 * 开思考时一律不发：DeepSeek 默认会想，Hy 系默认 high，正好符合预期。
 * 注意思考模型的推理和回答共用 max_tokens——复习卡补全（释义/译文）把上限放宽到 400 就是防这个。
 */
function applyThinking(body: Record<string, unknown>, config: StreamChatConfig): void {
  if (config.thinking) return
  const model = config.model.toLowerCase()
  if (model.includes('deepseek') || config.baseUrl.toLowerCase().includes('deepseek')) {
    body.thinking = { type: 'disabled' }
  } else if (model.includes('hy4-preview') || /(^|[/])hy3/.test(model)) {
    body.reasoning_effort = 'none'
  } else if (model.includes('hy4')) {
    body.reasoning_effort = 'no_think'
  }
}

export async function streamChat(options: StreamChatOptions): Promise<StreamChatResult> {
  const body: Record<string, unknown> = {
    model: options.config.model,
    messages: options.messages,
    stream: true,
    temperature: 0.3,
    max_tokens: 4000
  }
  // 精读解释不需要思考过程（又慢又贵），除非用户在设置里主动打开。
  applyThinking(body, options.config)

  let lastError: Error | null = null
  const errorContext: AiHttpErrorContext = {
    baseUrl: options.config.baseUrl,
    model: options.config.model
  }

  for (const endpoint of candidateEndpoints(options.config.baseUrl)) {
    let response: Response
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${options.apiKey}`
        },
        body: JSON.stringify(body),
        signal: options.signal
      })
    } catch (error) {
      if (options.signal.aborted) throw error
      throw new Error(`无法连接 ${endpoint}：${error instanceof Error ? error.message : String(error)}`)
    }

    if (response.status === 404) {
      const text = await response.text().catch(() => '')
      lastError = new Error(formatAiHttpError(404, text, errorContext))
      continue
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(formatAiHttpError(response.status, text, errorContext))
    }
    return readSse(response, options)
  }

  throw lastError ?? new Error('没有可用的接口地址')
}

/**
 * 一次性（非流式）对话，给「不需要边打字边看」的短任务用。
 *
 * 用于复习卡补全（句中释义 + 整句翻译，D85）与连通性实测（probeAiConnection）：
 * 协议细节与 streamChat 保持一致。
 */
export interface CompleteChatOptions {
  config: StreamChatConfig
  apiKey: string
  messages: ChatMessage[]
  signal: AbortSignal
  maxTokens?: number
  temperature?: number
}

export interface CompleteChatResult {
  content: string
  inputTokens?: number
  outputTokens?: number
}

export async function completeChat(options: CompleteChatOptions): Promise<CompleteChatResult> {
  const body: Record<string, unknown> = {
    model: options.config.model,
    messages: options.messages,
    stream: false,
    temperature: options.temperature ?? 0.2,
    max_tokens: options.maxTokens ?? 220
  }
  applyThinking(body, options.config)

  let lastError: Error | null = null
  const errorContext: AiHttpErrorContext = {
    baseUrl: options.config.baseUrl,
    model: options.config.model
  }

  for (const endpoint of candidateEndpoints(options.config.baseUrl)) {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${options.apiKey}`
      },
      body: JSON.stringify(body),
      signal: options.signal
    }).catch((error: unknown) => {
      if (options.signal.aborted) throw error
      throw new Error(
        `无法连接 ${endpoint}：${error instanceof Error ? error.message : String(error)}`
      )
    })

    if (response.status === 404) {
      const text = await response.text().catch(() => '')
      lastError = new Error(formatAiHttpError(404, text, errorContext))
      continue
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(formatAiHttpError(response.status, text, errorContext))
    }

    const rawText = await response.text().catch(() => '')
    let data: {
      error?: unknown
      choices?: Array<{ message?: { content?: string | null } }>
      usage?: { prompt_tokens?: number; completion_tokens?: number }
    }
    try {
      data = JSON.parse(rawText) as typeof data
    } catch {
      throw new Error('接口返回了非 JSON 响应，请检查接口地址是否正确')
    }
    if (data.error && !data.choices?.length) {
      throw new Error(formatAiHttpError(200, rawText, errorContext))
    }
    if (!Array.isArray(data.choices) || data.choices.length === 0) {
      throw new Error('接口未返回有效的模型回复，请检查接口地址与模型名称')
    }
    return {
      content: data.choices[0]?.message?.content ?? '',
      inputTokens: data.usage?.prompt_tokens,
      outputTokens: data.usage?.completion_tokens
    }
  }

  throw lastError ?? new Error('没有可用的接口地址')
}

export interface ProbeAiConnectionOptions {
  config: StreamChatConfig
  apiKey: string
  signal?: AbortSignal
}

/**
 * 真实探测 AI 配置是否可用（主进程与浏览器预览共用）。
 *
 * 不再只调 GET /models：很多网关（如腾讯云 TokenHub）允许拉取模型列表，
 * 但实际推理会因为免费试用额度用完/未开后付费（HTTP 402）、模型无权限（403）
 * 或路径/参数不兼容而失败。这里发一次极短的 chat/completions 实测，
 * 与真实精读走完全一致的端点尝试、思考参数与错误解析逻辑。
 */
export async function probeAiConnection(options: ProbeAiConnectionOptions): Promise<AiTestResult> {
  const signal = options.signal ?? AbortSignal.timeout(20_000)
  const startedAt = Date.now()
  try {
    await completeChat({
      config: options.config,
      apiKey: options.apiKey,
      messages: [{ role: 'user', content: 'Hi' }],
      signal,
      maxTokens: 16,
      temperature: 0
    })
    const latencyMs = Math.max(1, Date.now() - startedAt)
    return {
      ok: true,
      message: `连接正常，模型 ${options.config.model} 推理可用（耗时 ${latencyMs} ms）`
    }
  } catch (error) {
    if (signal.aborted) {
      return { ok: false, message: '连接超时，请检查网络或接口地址' }
    }
    const detail = error instanceof Error ? error.message : String(error)
    return { ok: false, message: detail }
  }
}

/** 逐块解析 SSE：`data: {...}` 每块是一个 delta，`[DONE]` 结束 */
async function readSse(response: Response, options: StreamChatOptions): Promise<StreamChatResult> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('接口没有返回流式响应')

  const decoder = new TextDecoder()
  let buffer = ''
  let content = ''
  let inputTokens: number | undefined
  let outputTokens: number | undefined

  const handleBlock = (block: string): void => {
    for (const line of block.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue
      const payload = line.slice(5).trim()
      if (!payload || payload === '[DONE]') continue

      let parsed: {
        usage?: { prompt_tokens?: number; completion_tokens?: number }
        choices?: Array<{ delta?: { content?: string | null; reasoning_content?: string | null } }>
      }
      try {
        parsed = JSON.parse(payload)
      } catch {
        continue
      }

      if (parsed.usage) {
        inputTokens = parsed.usage.prompt_tokens ?? inputTokens
        outputTokens = parsed.usage.completion_tokens ?? outputTokens
      }
      const delta = parsed.choices?.[0]?.delta
      if (!delta) continue
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
        options.onReasoning?.(delta.reasoning_content)
      }
      if (typeof delta.content === 'string' && delta.content) {
        content += delta.content
        options.onContent(delta.content)
      }
    }
  }

  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })

    let match = buffer.match(/\r?\n\r?\n/)
    while (match && match.index !== undefined) {
      const block = buffer.slice(0, match.index)
      buffer = buffer.slice(match.index + match[0].length)
      handleBlock(block)
      match = buffer.match(/\r?\n\r?\n/)
    }
  }
  if (buffer.trim()) handleBlock(buffer)

  return { content, inputTokens, outputTokens }
}
