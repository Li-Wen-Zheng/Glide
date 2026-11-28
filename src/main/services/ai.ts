import type { AiConfig, AiConfigInput, AiTestResult } from '@core/types'
import type { ChatMessage } from '@core/ai/prompt'
import { readSetting, writeSetting } from '../db/repositories/settings'
import { loadApiKey, saveApiKey } from './secrets'

const KEY_BASE_URL = 'ai_base_url'
const KEY_MODEL = 'ai_model'
const KEY_THINKING = 'ai_thinking'

const DEFAULT_BASE_URL = 'https://api.deepseek.com'
const DEFAULT_MODEL = 'deepseek-flash'

export async function getAiConfig(): Promise<AiConfig> {
  const apiKey = await loadApiKey()
  return {
    baseUrl: readSetting(KEY_BASE_URL) ?? DEFAULT_BASE_URL,
    model: readSetting(KEY_MODEL) ?? DEFAULT_MODEL,
    thinking: readSetting(KEY_THINKING) === '1',
    hasKey: !!apiKey
  }
}

export async function saveAiConfig(input: AiConfigInput): Promise<AiConfig> {
  const baseUrl = (input.baseUrl ?? '').trim().replace(/\/+$/, '') || DEFAULT_BASE_URL
  const model = (input.model ?? '').trim() || DEFAULT_MODEL
  writeSetting(KEY_BASE_URL, baseUrl)
  writeSetting(KEY_MODEL, model)
  writeSetting(KEY_THINKING, input.thinking ? '1' : '0')
  // apiKey 为 undefined 表示"不动原来的 Key"；空字符串表示"清除"
  if (input.apiKey !== undefined) await saveApiKey(input.apiKey)
  return getAiConfig()
}

export async function testAiConnection(): Promise<AiTestResult> {
  const apiKey = await loadApiKey()
  if (!apiKey) return { ok: false, message: '还没有配置 API Key' }
  const config = await getAiConfig()
  const url = `${config.baseUrl}/models`
  try {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(15000)
    })
    if (!response.ok) {
      const body = await response.text()
      return { ok: false, message: `接口返回 HTTP ${response.status}：${body.slice(0, 200)}` }
    }
    const data = (await response.json()) as { data?: Array<{ id?: string }> }
    const models = (data.data ?? []).map((m) => m.id).filter((id): id is string => !!id)
    if (models.length && !models.includes(config.model)) {
      return { ok: true, message: `连接正常，但模型列表里没有 ${config.model}（可用：${models.join('、')}）` }
    }
    return { ok: true, message: `连接正常（${models.join('、') || '未返回模型列表'}）` }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, message: `连接失败：${message}` }
  }
}

/**
 * 兼容多种写法：
 *   https://api.deepseek.com            → /chat/completions
 *   https://api.openai.com/v1           → /v1/chat/completions
 *   https://xxx/v1/chat/completions     → 原样
 * 返回候选地址，404 时依次重试（不同厂商对 /v1 的要求不一样）。
 */
function candidateEndpoints(baseUrl: string): string[] {
  const base = baseUrl.replace(/\/+$/, '')
  if (/\/chat\/completions$/.test(base)) return [base]
  if (/\/v1$/.test(base)) return [`${base}/chat/completions`]
  return [`${base}/chat/completions`, `${base}/v1/chat/completions`]
}

export interface StreamChatOptions {
  config: AiConfig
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

export async function streamChat(options: StreamChatOptions): Promise<StreamChatResult> {
  const body: Record<string, unknown> = {
    model: options.config.model,
    messages: options.messages,
    stream: true,
    temperature: 0.3,
    max_tokens: 4000
  }
  // DeepSeek V4 默认会"思考"，思考 token 计入 max_tokens 且显著拖慢首字；
  // 精读解释不需要思考过程，除非用户在设置里主动打开。
  if (!options.config.thinking) body.thinking = { type: 'disabled' }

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
