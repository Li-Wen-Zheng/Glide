import {
  DEFAULT_AI_SYSTEM_PROMPTS,
  normalizeAiPromptOverride,
  normalizeAiPrompts
} from '@core/ai/prompt'
import { probeAiConnection } from '@core/ai/stream'
import type { AiConfig, AiConfigInput, AiPromptKind, AiTestResult } from '@core/types'
import { DEFAULT_AI_BASE_URL, DEFAULT_AI_MODEL, normalizeAiConfig } from '@core/types'
import { deleteSetting, readSetting, writeSetting } from '../db/repositories/settings'
import { loadApiKey, saveApiKey } from './secrets'

/**
 * AI 配置与连通性检查。
 *
 * 真正的流式请求在 core/ai/stream.ts —— 浏览器预览没有主进程，
 * 那段逻辑必须能被网页直接复用，所以它不在这里。
 */

const KEY_BASE_URL = 'ai_base_url'
const KEY_MODEL = 'ai_model'
const KEY_THINKING = 'ai_thinking'
const PROMPT_SETTING_KEYS: Record<AiPromptKind, string> = {
  explain: 'ai_prompt_explain',
  word: 'ai_prompt_word',
  backbone: 'ai_prompt_backbone'
}

function readNormalizedAiFields(): Omit<AiConfig, 'hasKey'> {
  return normalizeAiConfig({
    baseUrl: readSetting(KEY_BASE_URL) ?? DEFAULT_AI_BASE_URL,
    model: readSetting(KEY_MODEL) ?? DEFAULT_AI_MODEL,
    thinking: readSetting(KEY_THINKING) === '1',
    prompts: normalizeAiPrompts({
      explain: readSetting(PROMPT_SETTING_KEYS.explain),
      word: readSetting(PROMPT_SETTING_KEYS.word),
      backbone: readSetting(PROMPT_SETTING_KEYS.backbone)
    })
  })
}

/** 一次读取配置与解密后的 API Key，避免请求链路重复解密 `secrets.bin`。 */
export async function resolveAiRuntime(): Promise<{ config: AiConfig; apiKey: string | null }> {
  const apiKey = await loadApiKey()
  return {
    config: { ...readNormalizedAiFields(), hasKey: !!apiKey },
    apiKey
  }
}

export async function getAiConfig(): Promise<AiConfig> {
  return (await resolveAiRuntime()).config
}

export async function saveAiConfig(input: AiConfigInput): Promise<AiConfig> {
  const baseUrl = (input.baseUrl ?? '').trim().replace(/\/+$/, '') || DEFAULT_AI_BASE_URL
  const model = (input.model ?? '').trim() || DEFAULT_AI_MODEL
  writeSetting(KEY_BASE_URL, baseUrl)
  writeSetting(KEY_MODEL, model)
  writeSetting(KEY_THINKING, input.thinking ? '1' : '0')
  // prompts 未传表示"不动原来的提示词"；某项归一后为空表示恢复内置默认
  if (input.prompts) {
    for (const kind of ['explain', 'word', 'backbone'] as const) {
      if (input.prompts[kind] === undefined) continue
      const normalized = normalizeAiPromptOverride(
        input.prompts[kind],
        DEFAULT_AI_SYSTEM_PROMPTS[kind]
      )
      if (normalized) writeSetting(PROMPT_SETTING_KEYS[kind], normalized)
      else deleteSetting(PROMPT_SETTING_KEYS[kind])
    }
  }
  // apiKey 为 undefined 表示"不动原来的 Key"；空字符串表示"清除"
  if (input.apiKey !== undefined) await saveApiKey(input.apiKey)
  return getAiConfig()
}

export async function testAiConnection(): Promise<AiTestResult> {
  const { config, apiKey } = await resolveAiRuntime()
  if (!apiKey) return { ok: false, message: '还没有配置 API Key' }
  return probeAiConnection({ config, apiKey })
}
