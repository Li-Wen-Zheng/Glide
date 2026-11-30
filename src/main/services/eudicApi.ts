import type {
  EudicAddFailCode,
  EudicAddResult,
  EudicCategory,
  EudicConfig,
  EudicConfigInput,
  EudicNoteMode,
  EudicNoteOutcome,
  EudicVerifyResult
} from '@core/types'
import { buildNoteMessages } from '@core/ai/prompt'
import { completeChat } from '@core/ai/stream'
import { buildEudicNote, normalizeSentence } from '@core/eudic/note'
import { readSetting, writeSetting } from '../db/repositories/settings'
import { getAiConfig } from './ai'
import { loadApiKey, loadEudicToken, saveEudicToken, clearEudicToken } from './secrets'
import { sanitizeWord } from './eudic'

/**
 * 欧路词典官方 OpenAPI 客户端。
 *
 * 只做「写」：加生词本、写笔记。查词不在这里——官方没有任意新词的释义接口，
 * 查词一律交给本机客户端（见 eudic.ts）。
 *
 * 文档：https://my.eudic.net/doc/api_study.md 、https://my.eudic.net/doc/api_note.md
 * 认证：Authorization: NIS <token>（用户自己在 my.eudic.net/OpenAPI/Authorization 复制）
 * 限流：官方 30 次/分钟、500 次/30 分钟，超限封 1 小时 / 24 小时。
 *       这里把阈值压到 28 / 480，宁可提前拒绝也不去撞封停。
 */

const API_BASE = 'https://api.frdic.com/api/open/v1'
const LANGUAGE = 'en'
// 官方示例统一用这个 UA；不要伪装成客户端 App，避免被当成私有 API 流量
const USER_AGENT = 'Mozilla/5.0'

const REQUEST_TIMEOUT_MS = 10_000
const NOTE_AI_TIMEOUT_MS = 12_000
const FORBIDDEN_COOLDOWN_MS = 5 * 60_000

const KEY_CATEGORY = 'eudic.categoryId'
const KEY_STAR = 'eudic.star'
const KEY_CONTEXT = 'eudic.sendContext'
const KEY_NOTE_MODE = 'eudic.noteMode'

const DEFAULT_CATEGORY = '0'
const DEFAULT_STAR = 2
const DEFAULT_NOTE_MODE: EudicNoteMode = 'missing'

const LIMIT_PER_MINUTE = 28
const LIMIT_PER_HALF_HOUR = 480
const MINUTE_MS = 60_000
const HALF_HOUR_MS = 30 * 60_000

const RATE_MESSAGE = '请求太频繁了，稍等一下再试（欧路限制 30 次/分钟）'

class EudicError extends Error {
  readonly code: EudicAddFailCode
  readonly status: number

  constructor(code: EudicAddFailCode, message: string, status = 0) {
    super(message)
    this.code = code
    this.status = status
  }
}

// ---------------------------------------------------------------- 限流

/** 请求时间戳（滑动窗口）；只在主进程内存里，重启即清零 */
let requestStamps: number[] = []
let cooldownUntil = 0

/**
 * 尝试占用一次请求额度。返回 false 时调用方直接给用户提示，不发请求。
 * 时间窗按 30 分钟保留，分钟窗口在上限内单独计数。
 */
function takeRequestSlot(): boolean {
  const now = Date.now()
  if (now < cooldownUntil) return false

  requestStamps = requestStamps.filter((stamp) => now - stamp < HALF_HOUR_MS)
  const lastMinute = requestStamps.filter((stamp) => now - stamp < MINUTE_MS).length
  if (lastMinute >= LIMIT_PER_MINUTE || requestStamps.length >= LIMIT_PER_HALF_HOUR) {
    return false
  }

  requestStamps.push(now)
  return true
}

// ---------------------------------------------------------------- 基础请求

/** 用户可能只复制了 `NIS` 后面的串，也可能连前缀一起复制：统一规范成一个空格 */
function normalizeToken(raw: string): string {
  const trimmed = raw.trim()
  if (/^NIS\b/i.test(trimmed)) return `NIS ${trimmed.replace(/^NIS\s*/i, '').trim()}`
  return `NIS ${trimmed}`
}

function extractMessage(body: unknown): string {
  if (body && typeof body === 'object') {
    const record = body as Record<string, unknown>
    if (typeof record.message === 'string' && record.message.trim()) return record.message.trim()
    if (typeof record.status === 'string' && record.status.trim()) return record.status.trim()
  }
  return ''
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'AbortError' || error.name === 'TimeoutError')
  )
}

async function requestOnce(
  path: string,
  init: RequestInit,
  token: string
): Promise<{ status: number; body: unknown }> {
  // 每个真实请求（含重试）都占一格额度；宁可本地拒绝，也不去撞欧路的封停
  if (!takeRequestSlot()) throw new EudicError('rate_limited', RATE_MESSAGE)

  let response: Response
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers: {
        Authorization: token,
        'User-Agent': USER_AGENT,
        'Content-Type': 'application/json'
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
  } catch (error) {
    if (isAbortError(error)) {
      throw new EudicError('network', '连不上欧路服务器（超时），请检查网络')
    }
    throw new EudicError('network', '连不上欧路服务器，请检查网络')
  }

  const text = await response.text().catch(() => '')
  let body: unknown = null
  if (text) {
    try {
      body = JSON.parse(text)
    } catch {
      body = text
    }
  }

  if (response.ok) return { status: response.status, body }

  const message = extractMessage(body)
  if (response.status === 401) {
    throw new EudicError(
      'unauthorized',
      '欧路授权码无效或已过期，请到「设置 → 词典配置」重新获取',
      401
    )
  }
  if (response.status === 403) {
    cooldownUntil = Date.now() + FORBIDDEN_COOLDOWN_MS
    throw new EudicError(
      'rate_limited',
      '欧路已临时限制访问（约 1 小时），过一会儿再试',
      403
    )
  }
  if (response.status === 400) {
    throw new EudicError('invalid_word', message || '欧路认为参数不正确', 400)
  }
  throw new EudicError('server', message || `欧路返回 HTTP ${response.status}`, response.status)
}

/**
 * 带 token 与重试的请求。网络失败重试一次（写接口本身幂等：
 * 重复加词只是更新、重复写笔记是覆盖），HTTP 错误不重试。
 */
async function apiFetch(
  path: string,
  init: RequestInit = {},
  tokenOverride?: string
): Promise<{ status: number; body: unknown }> {
  const token = normalizeToken(tokenOverride ?? (await loadEudicToken()) ?? '')
  if (!token || token === 'NIS ') {
    throw new EudicError('no_token', '还没有填写欧路授权码')
  }

  try {
    return await requestOnce(path, init, token)
  } catch (error) {
    if (error instanceof EudicError && error.code === 'network') {
      await new Promise((resolve) => setTimeout(resolve, 400))
      return requestOnce(path, init, token)
    }
    throw error
  }
}

// ---------------------------------------------------------------- 配置

function clampStar(value: unknown): number {
  const numeric = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(numeric)) return DEFAULT_STAR
  // 0 在欧路里是「删除该词收藏」，绝不能当默认值发出去
  return Math.min(5, Math.max(1, Math.round(numeric)))
}

function normalizeNoteMode(value: unknown): EudicNoteMode {
  return value === 'off' || value === 'overwrite' || value === 'missing'
    ? value
    : DEFAULT_NOTE_MODE
}

let categoryCache: { at: number; list: EudicCategory[] } | null = null
const CATEGORY_CACHE_MS = 5 * 60_000

function parseCategories(body: unknown): EudicCategory[] {
  if (!body || typeof body !== 'object') return []
  const data = (body as Record<string, unknown>).data
  if (!Array.isArray(data)) return []
  return data
    .map((item): EudicCategory | null => {
      if (!item || typeof item !== 'object') return null
      const record = item as Record<string, unknown>
      const id = typeof record.id === 'string' ? record.id : String(record.id ?? '')
      if (!id) return null
      return {
        id,
        language: typeof record.language === 'string' ? record.language : LANGUAGE,
        name: typeof record.name === 'string' && record.name ? record.name : '我的生词本'
      }
    })
    .filter((item): item is EudicCategory => item !== null)
}

async function fetchCategories(force = false): Promise<EudicCategory[]> {
  const now = Date.now()
  if (!force && categoryCache && now - categoryCache.at < CATEGORY_CACHE_MS) {
    return categoryCache.list
  }
  const { body } = await apiFetch(`/studylist/category?language=${LANGUAGE}`)
  const list = parseCategories(body)
  categoryCache = { at: now, list }
  return list
}

async function readConfig(withCategories = true): Promise<EudicConfig> {
  const token = await loadEudicToken()
  const ai = await getAiConfig()
  const storedCategory = readSetting(KEY_CATEGORY)
  const noteMode = normalizeNoteMode(readSetting(KEY_NOTE_MODE))

  // 没配 token 就不要发请求探测分组；配了但探测失败也只是「暂时没分组」，
  // 不能因为网络问题让整个设置页报错。
  // withCategories=false 用于加词：分组名从 5 分钟缓存里取，不为一个名字多花一次请求。
  const categories = token
    ? withCategories
      ? await fetchCategories().catch(() => categoryCache?.list ?? [])
      : (categoryCache?.list ?? [])
    : []

  return {
    hasToken: Boolean(token),
    categories,
    categoryId: storedCategory ?? DEFAULT_CATEGORY,
    star: clampStar(readSetting(KEY_STAR) ?? DEFAULT_STAR),
    sendContext: (readSetting(KEY_CONTEXT) ?? '1') !== '0',
    noteMode,
    hasAi: ai.hasKey
  }
}

export async function getEudicConfig(): Promise<EudicConfig> {
  return readConfig()
}

export async function saveEudicConfig(input: EudicConfigInput): Promise<EudicConfig> {
  if (input.token !== undefined) {
    const cleaned = input.token.trim()
    if (cleaned) {
      await saveEudicToken(normalizeToken(cleaned))
    } else {
      await clearEudicToken()
    }
    // 换号后旧分组列表作废
    categoryCache = null
  }
  if (input.categoryId !== undefined) {
    writeSetting(KEY_CATEGORY, input.categoryId.trim() || DEFAULT_CATEGORY)
  }
  if (input.star !== undefined) writeSetting(KEY_STAR, String(clampStar(input.star)))
  if (input.sendContext !== undefined) writeSetting(KEY_CONTEXT, input.sendContext ? '1' : '0')
  if (input.noteMode !== undefined) writeSetting(KEY_NOTE_MODE, normalizeNoteMode(input.noteMode))
  return readConfig()
}

/**
 * 验证授权码。传了 token 就验这个（允许「先验证再保存」），
 * 没传就验已经存下的那个。
 */
export async function verifyEudicToken(token?: string): Promise<EudicVerifyResult> {
  const candidate = (token ?? (await loadEudicToken()) ?? '').trim()
  if (!candidate) return { ok: false, message: '还没有填写欧路授权码', categories: [] }

  try {
    const { body } = await apiFetch(`/studylist/category?language=${LANGUAGE}`, {}, candidate)
    const list = parseCategories(body)
    categoryCache = { at: Date.now(), list }
    return { ok: true, message: `已授权：${list.length} 个生词本`, categories: list }
  } catch (error) {
    return { ok: false, message: describeError(error), categories: [] }
  }
}

function describeError(error: unknown): string {
  if (error instanceof EudicError) return error.message
  return error instanceof Error ? error.message : String(error)
}

// ---------------------------------------------------------------- 笔记

interface NotePayload {
  gloss: string
  translation: string
}

/** 容忍 ```json 围栏与前后多写的解释文字，只取第一个 JSON 对象 */
function parseNotePayload(content: string): NotePayload {
  let text = content.trim()
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  if (fence) text = fence[1].trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) text = text.slice(start, end + 1)

  try {
    const parsed = JSON.parse(text) as { gloss?: unknown; translation?: unknown }
    return {
      gloss: typeof parsed.gloss === 'string' ? parsed.gloss.trim() : '',
      translation: typeof parsed.translation === 'string' ? parsed.translation.trim() : ''
    }
  } catch {
    return { gloss: '', translation: '' }
  }
}

async function fetchNote(word: string): Promise<string | null> {
  try {
    const { body } = await apiFetch(
      `/studylist/note?language=${LANGUAGE}&word=${encodeURIComponent(word)}`
    )
    if (!body || typeof body !== 'object') return null
    const data = (body as Record<string, unknown>).data
    if (!data || typeof data !== 'object') return null
    const note = (data as Record<string, unknown>).note
    return typeof note === 'string' ? note : null
  } catch (error) {
    // 官方文档的语义是「笔记不存在返回 404」；这不是失败，而是「可以写」。
    if (error instanceof EudicError && error.status === 404) return null
    throw error
  }
}

async function writeNote(word: string, note: string): Promise<void> {
  await apiFetch('/studylist/note', {
    method: 'POST',
    body: JSON.stringify({ language: LANGUAGE, word, note })
  })
}

/**
 * 按设置决定要不要、以及怎么写入三行笔记。
 * 返回的是「笔记这一步的结果」，不影响加词是否成功。
 */
async function writeNoteIfNeeded(
  word: string,
  context: string,
  config: EudicConfig
): Promise<EudicNoteOutcome> {
  if (config.noteMode === 'off') return 'off'
  // 没有原句就凑不齐三行，宁可不写
  if (!context) return 'off'
  if (!config.hasAi) return 'skipped-no-ai'

  if (config.noteMode === 'missing') {
    // 查不到（网络/授权失败）时不要贸然覆盖：直接放弃这次笔记
    let existing: string | null
    try {
      existing = await fetchNote(word)
    } catch {
      return 'failed'
    }
    if (existing && existing.trim()) return 'skipped-existing'
  }

  const apiKey = await loadApiKey()
  if (!apiKey) return 'skipped-no-ai'

  let payload: NotePayload
  try {
    const aiConfig = await getAiConfig()
    const { content } = await completeChat({
      // 这条请求只要两个字段，不需要"思考"过程：即便全局开了 thinking 也压掉，
      // 否则一次加词要等好几秒才出笔记。
      config: { baseUrl: aiConfig.baseUrl, model: aiConfig.model, thinking: false },
      apiKey,
      messages: buildNoteMessages(word, context),
      signal: AbortSignal.timeout(NOTE_AI_TIMEOUT_MS),
      maxTokens: 220,
      temperature: 0.2
    })
    payload = parseNotePayload(content)
  } catch {
    return 'failed'
  }

  if (!payload.gloss || !payload.translation) return 'failed'

  const note = buildEudicNote({
    word,
    sentence: context,
    gloss: payload.gloss,
    translation: payload.translation
  })
  if (!note) return 'failed'

  try {
    await writeNote(word, note)
    return 'written'
  } catch {
    return 'failed'
  }
}

// ---------------------------------------------------------------- 加词

export async function addEudicWord(word: string, context?: string): Promise<EudicAddResult> {
  const cleaned = sanitizeWord(word)
  if (!cleaned) return { ok: false, code: 'invalid_word', message: '没有要加入的词' }

  const config = await readConfig(false)
  if (!config.hasToken) {
    return {
      ok: false,
      code: 'no_token',
      message: '还没有填写欧路授权码，去「设置 → 词典配置」填一个'
    }
  }

  // 查词永远只发单词（见 eudic.ts），这里的原句只服务于「加词」：
  // sendContext 决定是否把原句作为 context_line 一并上传；
  // 笔记第二行也用它——关掉 sendContext 不会把笔记功能一起关掉。
  const sentence = normalizeSentence(context ?? '')
  const contextLine = config.sendContext ? sentence : ''

  try {
    await apiFetch('/studylist/word', {
      method: 'POST',
      body: JSON.stringify({
        language: LANGUAGE,
        word: cleaned,
        star: config.star,
        ...(contextLine ? { context_line: contextLine } : {}),
        // 默认分组用数字 0（官方示例写法）；自定义分组 id 超过 JS 安全整数，
        // 必须按字符串发，否则会被精度截断成另一个 id。
        category_ids: [config.categoryId === '0' ? 0 : config.categoryId]
      })
    })
  } catch (error) {
    if (error instanceof EudicError) {
      return { ok: false, code: error.code, message: error.message }
    }
    return { ok: false, code: 'server', message: describeError(error) }
  }

  // 分组名只作 toast 点缀：缓存里有就用，没有就别瞎猜（自定义分组不能冒充「我的生词本」）
  const matchedCategory = config.categories.find((category) => category.id === config.categoryId)
  const categoryName = matchedCategory?.name ?? (config.categoryId === '0' ? '我的生词本' : undefined)
  const note = await writeNoteIfNeeded(cleaned, sentence, config)

  return { ok: true, categoryName, note }
}
