import { createHash } from 'node:crypto'
import type {
  AiTestResult,
  FreeTranslateConfig,
  TranslateSentenceRequest,
  TranslateSentenceResult
} from '@core/types'
import {
  DEFAULT_FREE_TRANSLATE,
  isFreeTranslateProvider,
  normalizeFreeTranslateConfig
} from '@core/types'
import {
  FREE_TRANSLATE_PROVIDER_LABEL,
  detectTargetLanguage,
  parseBingAuthTokens,
  parseBingTranslateResponse,
  parseYoudaoTranslateResponse,
  splitTranslateChunks,
  type BingAuthTokens
} from '@core/translate'
import { getCachedAnswer, saveCachedAnswer } from '../db/repositories/ai'
import { readSetting, writeSetting } from '../db/repositories/settings'
import log from '../logger'
import { errorMessage } from '../utils/errors'

/**
 * 免 Key 免费句子翻译服务（中国境内直连）。
 *
 * - 微软必应翻译（cn.bing.com）：支持中英长短句，自动缓存页面会话令牌 15 分钟，遇令牌失效自动重取一次；
 * - 网易有道翻译（dict.youdao.com）：无状态单次请求，支持中英句段翻译；
 * - `auto` 模式按「必应优先 + 有道兜底」调度，结果写入本地 `ai_requests` 缓存，二次查询 0ms 返回。
 */

const KEY_ENABLED = 'free_translate_enabled'
const KEY_PROVIDER = 'free_translate_provider'
const KEY_PREFER_OVER_AI = 'free_translate_prefer_over_ai'

const TRANSLATE_TEMPLATE_ID = 'translate.free.v1'
const MAX_SOURCE_CHARS = 3000
const BING_CHUNK_CHARS = 900
const YOUDAO_CHUNK_CHARS = 450
const REQUEST_TIMEOUT_MS = 12_000
const BING_TOKEN_TTL_MS = 15 * 60_000

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

type ConcreteProvider = 'bing' | 'youdao'

interface BingSession extends BingAuthTokens {
  cookie: string
  expiresAt: number
}

let bingSession: BingSession | null = null
let bingSessionPromise: Promise<BingSession> | null = null

export function getFreeTranslateConfig(): FreeTranslateConfig {
  const rawEnabled = readSetting(KEY_ENABLED)
  const rawProvider = readSetting(KEY_PROVIDER)
  const rawPrefer = readSetting(KEY_PREFER_OVER_AI)
  return normalizeFreeTranslateConfig({
    enabled: rawEnabled === null ? DEFAULT_FREE_TRANSLATE.enabled : rawEnabled !== '0',
    provider: isFreeTranslateProvider(rawProvider) ? rawProvider : DEFAULT_FREE_TRANSLATE.provider,
    preferOverAi: rawPrefer === '1'
  })
}

export function saveFreeTranslateConfig(
  input: Partial<FreeTranslateConfig>
): FreeTranslateConfig {
  const current = getFreeTranslateConfig()
  const next = normalizeFreeTranslateConfig({ ...current, ...input })
  writeSetting(KEY_ENABLED, next.enabled ? '1' : '0')
  writeSetting(KEY_PROVIDER, next.provider)
  writeSetting(KEY_PREFER_OVER_AI, next.preferOverAi ? '1' : '0')
  return next
}

async function fetchBingSession(forceRefresh = false): Promise<BingSession> {
  if (!forceRefresh && bingSession && Date.now() < bingSession.expiresAt) {
    return bingSession
  }
  if (bingSessionPromise) return bingSessionPromise

  bingSessionPromise = (async () => {
    const response = await fetch('https://cn.bing.com/translator', {
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
    if (!response.ok) {
      throw new Error(`必应页面握手失败（HTTP ${response.status}）`)
    }
    const setCookies =
      typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []
    const cookie = setCookies.map((item) => item.split(';')[0]).filter(Boolean).join('; ')
    const html = await response.text()
    const tokens = parseBingAuthTokens(html)
    if (!tokens) {
      throw new Error('未能从必应页面解析翻译令牌')
    }
    const session: BingSession = {
      ...tokens,
      cookie,
      expiresAt: Date.now() + BING_TOKEN_TTL_MS
    }
    bingSession = session
    return session
  })()

  try {
    return await bingSessionPromise
  } finally {
    bingSessionPromise = null
  }
}

async function translateChunkWithBing(
  chunk: string,
  to: 'zh-Hans' | 'en',
  allowRetry = true
): Promise<string> {
  const session = await fetchBingSession(false)
  const body = new URLSearchParams({
    fromLang: 'auto-detect',
    to,
    text: chunk,
    token: session.token,
    key: session.key,
    tryFetchingGenderDebiasedTranslations: 'true'
  })
  const url = `https://cn.bing.com/ttranslatev3?isVertical=1&IG=${encodeURIComponent(
    session.ig
  )}&IID=translator.5028.1`

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': BROWSER_UA,
      Referer: 'https://cn.bing.com/translator',
      ...(session.cookie ? { Cookie: session.cookie } : {})
    },
    body,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })

  if (!response.ok) {
    if (allowRetry && (response.status === 401 || response.status === 403)) {
      bingSession = null
      await fetchBingSession(true)
      return translateChunkWithBing(chunk, to, false)
    }
    throw new Error(`必应翻译接口返回 HTTP ${response.status}`)
  }

  const json = (await response.json()) as unknown
  const parsed = parseBingTranslateResponse(json)
  if (!parsed) {
    if (allowRetry) {
      bingSession = null
      await fetchBingSession(true)
      return translateChunkWithBing(chunk, to, false)
    }
    throw new Error('必应翻译未返回有效译文')
  }
  return parsed
}

async function translateWithBing(text: string): Promise<string> {
  const to = detectTargetLanguage(text)
  const chunks = splitTranslateChunks(text, BING_CHUNK_CHARS)
  const translated: string[] = []
  for (const chunk of chunks) {
    translated.push(await translateChunkWithBing(chunk, to))
  }
  return translated.join('\n').trim()
}

async function translateChunkWithYoudao(chunk: string): Promise<string> {
  const body = new URLSearchParams({
    doctype: 'json',
    jsonversion: '4',
    q: chunk
  })
  const response = await fetch('https://dict.youdao.com/jsonapi_s', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': BROWSER_UA
    },
    body,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (!response.ok) {
    throw new Error(`有道翻译接口返回 HTTP ${response.status}`)
  }
  const json = (await response.json()) as unknown
  const parsed = parseYoudaoTranslateResponse(json, chunk)
  if (!parsed) {
    throw new Error('有道翻译未返回有效译文')
  }
  return parsed
}

async function translateWithYoudao(text: string): Promise<string> {
  const chunks = splitTranslateChunks(text, YOUDAO_CHUNK_CHARS)
  const translated: string[] = []
  for (const chunk of chunks) {
    translated.push(await translateChunkWithYoudao(chunk))
  }
  return translated.join('\n').trim()
}

function providerOrder(pref: FreeTranslateConfig['provider']): ConcreteProvider[] {
  if (pref === 'bing') return ['bing']
  if (pref === 'youdao') return ['youdao']
  return ['bing', 'youdao']
}

function cacheHash(provider: FreeTranslateConfig['provider'], targetLang: string, text: string): string {
  return createHash('sha1')
    .update([TRANSLATE_TEMPLATE_ID, provider, targetLang, text].join('\u0000'))
    .digest('hex')
}

function parseCachedPayload(
  raw: string
): { translation: string; provider: ConcreteProvider } | null {
  try {
    const parsed = JSON.parse(raw) as { translation?: unknown; provider?: unknown }
    if (typeof parsed?.translation === 'string' && parsed.translation.trim()) {
      const provider: ConcreteProvider = parsed.provider === 'youdao' ? 'youdao' : 'bing'
      return { translation: parsed.translation.trim(), provider }
    }
  } catch {
    if (raw.trim()) return { translation: raw.trim(), provider: 'bing' }
  }
  return null
}

export async function translateSentence(
  req: TranslateSentenceRequest
): Promise<TranslateSentenceResult> {
  const text = String(req.text ?? '').trim().slice(0, MAX_SOURCE_CHARS)
  const config = getFreeTranslateConfig()
  const preferred: ConcreteProvider = config.provider === 'youdao' ? 'youdao' : 'bing'
  if (!text) {
    return {
      ok: false,
      translation: '',
      provider: preferred,
      providerLabel: FREE_TRANSLATE_PROVIDER_LABEL[preferred],
      fromCache: false,
      message: '没有可翻译的句子'
    }
  }

  const targetLang = detectTargetLanguage(text)
  const key = cacheHash(config.provider, targetLang, text)

  if (!req.bypassCache) {
    const cachedRaw = getCachedAnswer(key)
    const cached = cachedRaw ? parseCachedPayload(cachedRaw) : null
    if (cached) {
      return {
        ok: true,
        translation: cached.translation,
        provider: cached.provider,
        providerLabel: FREE_TRANSLATE_PROVIDER_LABEL[cached.provider],
        fromCache: true
      }
    }
  }

  const startedAt = Date.now()
  const order = providerOrder(config.provider)
  const errors: string[] = []

  for (const provider of order) {
    try {
      const translation =
        provider === 'bing' ? await translateWithBing(text) : await translateWithYoudao(text)
      if (!translation) throw new Error('译文为空')
      const latencyMs = Date.now() - startedAt
      saveCachedAnswer({
        promptHash: key,
        bookId: req.bookId ?? null,
        cfi: req.cfi ?? null,
        templateId: TRANSLATE_TEMPLATE_ID,
        model: `free:${provider}`,
        responseText: JSON.stringify({ translation, provider }),
        latencyMs
      })
      return {
        ok: true,
        translation,
        provider,
        providerLabel: FREE_TRANSLATE_PROVIDER_LABEL[provider],
        fromCache: false,
        latencyMs
      }
    } catch (error) {
      const msg = errorMessage(error)
      errors.push(`${FREE_TRANSLATE_PROVIDER_LABEL[provider]}：${msg}`)
      log.warn(`[translate] ${provider} 失败`, msg)
    }
  }

  return {
    ok: false,
    translation: '',
    provider: preferred,
    providerLabel: FREE_TRANSLATE_PROVIDER_LABEL[preferred],
    fromCache: false,
    message: errors[0] ?? '免费句子翻译失败，请检查网络连接'
  }
}

export async function testFreeTranslation(): Promise<AiTestResult> {
  const sample = 'The morning mist lingered along the harbor as the bell rang.'
  const res = await translateSentence({ text: sample, bypassCache: true })
  if (!res.ok) {
    return {
      ok: false,
      message: `连接失败：${res.message ?? '未知错误'}`
    }
  }
  const time = typeof res.latencyMs === 'number' ? ` · ${res.latencyMs}ms` : ''
  return {
    ok: true,
    message: `连接正常（${res.providerLabel}${time}）：${res.translation}`
  }
}
