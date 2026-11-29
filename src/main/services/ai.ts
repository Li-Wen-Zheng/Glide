import type { AiConfig, AiConfigInput, AiTestResult } from '@core/types'
import { readSetting, writeSetting } from '../db/repositories/settings'
import { loadApiKey, saveApiKey } from './secrets'

/**
 * AI 配置与连通性检查。
 *
 * 真正的流式请求在 core/ai/stream.ts —— iOS 上没有主进程，
 * 这段逻辑必须能被 WebView 直接复用，所以它不在这里。
 */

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
