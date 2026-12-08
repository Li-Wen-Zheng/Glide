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
      lastError = new Error(`接口地址不存在（404）：${endpoint}`)
      continue
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(`接口返回 HTTP ${response.status}：${text.slice(0, 300)}`)
    }
    return readSse(response, options)
  }

  throw lastError ?? new Error('没有可用的接口地址')
}

/**
 * 一次性（非流式）对话，给「不需要边打字边看」的短任务用。
 *
 * 目前只有复习卡补全（句中释义 + 整句翻译，D85）用它：调用方要的是完整 JSON，
 * 流式反而要在外面再拼一次。其余协议细节与 streamChat 保持一致。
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
      lastError = new Error(`接口地址不存在（404）：${endpoint}`)
      continue
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(`接口返回 HTTP ${response.status}：${text.slice(0, 300)}`)
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>
      usage?: { prompt_tokens?: number; completion_tokens?: number }
    }
    return {
      content: data.choices?.[0]?.message?.content ?? '',
      inputTokens: data.usage?.prompt_tokens,
      outputTokens: data.usage?.completion_tokens
    }
  }

  throw lastError ?? new Error('没有可用的接口地址')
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
