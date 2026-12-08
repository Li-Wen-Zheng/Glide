import { createHash } from 'node:crypto'
import { CARD_CONTENT_TEMPLATE_ID, buildCardMessages, parseCardContent } from '@core/ai/prompt'
import type { CardContentPayload } from '@core/ai/prompt'
import { completeChat } from '@core/ai/stream'
import { readSetting, writeSetting } from '../db/repositories/settings'
import { getCachedAnswer, saveCachedAnswer } from '../db/repositories/ai'
import { getAiConfig } from './ai'
import { loadApiKey } from './secrets'
import { lookup } from './dict'
import { getFreeTranslateConfig, translateSentence } from './translate'
import log from '../logger'

/**
 * 复习卡的「句中意思 + 整句翻译」生成（docs/15 §10）。
 *
 * 两道防线（D72 的教训：不许「跑完再看账单」）：
 *   1. prompt-hash 缓存——同一句再怎么点都是 0 次调用；
 *   2. 每日调用闸门——单卡最多 1 次调用，当日累计超上限直接拒绝开跑，
 *      返回可读的失败原因，卡片照常入队（§8.1「建卡不阻塞」）。
 * 应用内**没有**批量补全入口：要批量生成走 scripts/ 的批处理脚本（D72 三道闸门）。
 */
export const REVIEW_AI_MAX_CALLS_PER_DAY = 300
const CONTENT_AI_TIMEOUT_MS = 20_000
const GATE_KEY = 'review_ai_gate'

interface GateState {
  day: string
  calls: number
  promptTokens: number
}

/**
 * 本地日期的 YYYY-MM-DD。docs/18 §3.1 的稿子用的是 toISOString（UTC 日），
 * 那样中国用户每天 08:00 才重置额度，与界面说的「今日」对不上，这里按本地日算。
 */
const today = (): string => {
  const now = new Date()
  const mm = String(now.getMonth() + 1).padStart(2, '0')
  const dd = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${mm}-${dd}`
}

/**
 * 读当日闸门（本地日期跨天自动清零）。
 *
 * 存在 settings 表而不是内存：主进程重启不该把今天的额度也清掉——
 * 一天里反复开关应用就能无限调用，闸门就没意义了。
 */
function readGate(): GateState {
  const raw = readSetting(GATE_KEY)
  if (!raw) return { day: today(), calls: 0, promptTokens: 0 }
  try {
    const parsed = JSON.parse(raw) as Partial<GateState>
    if (parsed.day !== today()) return { day: today(), calls: 0, promptTokens: 0 }
    return {
      day: parsed.day ?? today(),
      calls: Number(parsed.calls) || 0,
      promptTokens: Number(parsed.promptTokens) || 0
    }
  } catch {
    return { day: today(), calls: 0, promptTokens: 0 }
  }
}

function writeGate(gate: GateState): void {
  writeSetting(GATE_KEY, JSON.stringify(gate))
}

export interface CardContentRequest {
  surface: string
  sentence: string
  /** 我们自己词库的中文义项（≤4 个）；空数组 = 让模型自由写 */
  senses: string[]
  bookId?: string | null
  cfi?: string | null
}

export interface CardContentResult extends CardContentPayload {
  ok: boolean
  message?: string
  cached?: boolean
}

/**
 * 缓存键 = 模板版本 + 模型 + 词条 + 原句 + 候选义项。
 * 任何一项变了都必须重新答：换模型、改提示词、或者同一张卡换了语境（§8.1）。
 */
function cacheKey(req: CardContentRequest, model: string): string {
  return createHash('sha256')
    .update(
      [
        CARD_CONTENT_TEMPLATE_ID,
        model,
        req.surface.trim().toLowerCase(),
        req.sentence.trim(),
        req.senses.join('\n')
      ].join('|')
    )
    .digest('hex')
}

export async function generateCardContent(req: CardContentRequest): Promise<CardContentResult> {
  const empty: CardContentResult = { ok: false, gloss: '', translation: '', senseIndex: null }
  const surface = (req.surface ?? '').trim()
  const sentence = (req.sentence ?? '').trim()
  const senses = Array.isArray(req.senses) ? req.senses : []
  // 句子卡也会走这里，但只有「词条 + 原句」齐了才有意义；裸词卡（context 为空）在调用方就被挡掉
  if (!surface || !sentence) return { ...empty, message: '缺词条或原句' }

  const apiKey = await loadApiKey()
  const config = await getAiConfig()
  if (!apiKey || !config.hasKey) {
    // 未配 AI Key 时，若开启了免 Key 免费句子翻译，用它补齐整句译文
    if (getFreeTranslateConfig().enabled) {
      const freeRes = await translateSentence({ text: sentence, bookId: req.bookId, cfi: req.cfi })
      if (freeRes.ok && freeRes.translation) {
        return { ok: true, gloss: '', translation: freeRes.translation, senseIndex: null, cached: freeRes.fromCache }
      }
      return { ...empty, message: freeRes.message || '句子翻译失败，可以手填' }
    }
    return { ...empty, message: '还没有配置 AI' }
  }

  const key = cacheKey({ surface, sentence, senses }, config.model)
  const cached = getCachedAnswer(key)
  if (cached) {
    const payload = parseCardContent(cached)
    // 有原句但旧缓存缺失整句翻译时，当作不完整缓存穿透重查一次
    if (payload.translation) {
      return { ok: true, ...payload, cached: true }
    }
  }

  // 预算闸门：超限拒绝开跑，不是跑完再报（D72）
  const gate = readGate()
  if (gate.calls >= REVIEW_AI_MAX_CALLS_PER_DAY) {
    return {
      ...empty,
      message: `今日 AI 生成额度已用完（${gate.calls}/${REVIEW_AI_MAX_CALLS_PER_DAY}），可以手填`
    }
  }

  try {
    const started = Date.now()
    const { content, inputTokens, outputTokens } = await completeChat({
      config: { baseUrl: config.baseUrl, model: config.model, thinking: false },
      apiKey,
      messages: buildCardMessages(surface, sentence, senses),
      signal: AbortSignal.timeout(CONTENT_AI_TIMEOUT_MS),
      maxTokens: 600,
      temperature: 0.2
    })
    // 不管解析结果如何，这次调用的钱已经花了：先记账
    writeGate({
      day: today(),
      calls: gate.calls + 1,
      promptTokens: gate.promptTokens + (inputTokens ?? 0) + (outputTokens ?? 0)
    })
    const payload = parseCardContent(content)
    const usable = Boolean(payload.translation)
    // 与 docs/18 §3.1 的差异：只缓存**解析得出来**的回复。
    // 文档稿在解析前就写缓存，模型偶发返回坏格式时会把坏答案钉死，
    // 「翻译失败 · 重试」永远命中坏缓存，用户再也拿不到内容。
    if (usable) {
      saveCachedAnswer({
        promptHash: key,
        bookId: req.bookId ?? null,
        cfi: req.cfi ?? null,
        templateId: CARD_CONTENT_TEMPLATE_ID,
        model: config.model,
        responseText: content,
        inputTokens,
        outputTokens,
        latencyMs: Date.now() - started
      })
    }
    if (!usable) return { ...empty, message: 'AI 没按格式给出结果，可以手填' }
    return { ok: true, ...payload }
  } catch (error) {
    log.warn('[card-content] AI 生成失败', error instanceof Error ? error.message : error)
    return { ...empty, message: 'AI 请求失败（网络或 Key 可疑），可以手填' }
  }
}

/** 词库兜底的句中意思（§10.1「失败 → 退回 senses[0]，标 gloss_source='dict'」）。查不到返回空串，不报错。 */
export function dictGloss(word: string): { gloss: string; senses: string[] } {
  const result = lookup(word)
  if (!result.found || !result.entry) return { gloss: '', senses: [] }
  const senses = result.entry.senses
    .map((sense) => (sense.cn ?? '').trim())
    .filter((cn) => !!cn)
    .slice(0, 4)
  return { gloss: senses[0] ?? '', senses }
}
