import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts'
import type {
  SelectionUnit,
  TtsCacheInfo,
  TtsConfig,
  TtsConfigInput,
  TtsEngine,
  TtsPrepareResult,
  TtsSpeakResult,
  TtsTestResult,
  TtsWord
} from '@core/types'
import { readSetting, writeSetting } from '../db/repositories/settings'
import { ttsCacheDir } from '../paths'
import { clearTtsKey, loadTtsKey, saveTtsKey } from './secrets'

/**
 * 朗读（TTS）。
 *
 * 两个引擎：
 *   - edge  ：复刻 Edge 浏览器「大声朗读」的 WebSocket 协议，免 Key、免费；
 *             代价是非官方接口、要联网、微软改协议就得跟着修。
 *             **能拿逐词时间戳**：开启 wordBoundary metadata 后，服务端会在音频流之间
 *             插 `Path:audio.metadata` 帧，字段是 ticks(100ns) 的 Offset/Duration + 词文本。
 *   - azure ：官方 REST 接口（同一批神经网络音色），要 Key + 区域；
 *             每月 50 万字符免费，超出约 ¥107/百万字符。**REST 没有词边界**，
 *             所以 Azure 档只能整句高亮（要逐词得换 Speech SDK，见 D52）。
 *
 * 缓存：按（引擎 + 音色 + 语速 + 文本）哈希落 mp3，200MB 上限，按最近播放淘汰。
 * 逐词时间戳和音频同 key 落 `<key>.words.json` sidecar —— 否则缓存命中后只能句级。
 * 同一个 key 正在合成时后来的请求直接等它 —— 预取和点播撞车不会合成两遍。
 *
 * 只有主进程碰 Key；渲染进程拿到的永远是 mp3 的 base64 + 词边界数组。
 */

const CACHE_MAX_BYTES = 200 * 1024 * 1024
/** 改了清洗/分句规则就升这个版本，旧缓存自动失效 */
const TEXT_VERSION = 'tts-v1'
/** sidecar 格式版本；只影响词边界的解析，不影响音频缓存复用 */
const WORDS_VERSION = 1

const KEY_ENGINE = 'tts_engine'
const KEY_VOICE = 'tts_voice'
const KEY_RATE = 'tts_rate'
const KEY_AZURE_REGION = 'tts_azure_region'

const DEFAULT_VOICE = 'en-US-AvaMultilingualNeural'
const DEFAULT_AZURE_REGION = 'eastasia'

/** 单词读慢一点，句子/选区/整段正常速度；用户倍率再乘上去 */
const UNIT_RATE: Record<SelectionUnit, number> = {
  word: 0.82,
  sentence: 0.98,
  selection: 0.98,
  paragraph: 0.98
}

/** 合成结果：音频字节 + 词边界（Azure / 协议没给时为 null） */
interface SynthResult {
  buffer: Buffer
  words: TtsWord[] | null
}

interface AudioResult extends SynthResult {
  hit: boolean
}

function clampRate(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.min(1.3, Math.max(0.7, value))
}

function sanitizeEngine(value: unknown): TtsEngine {
  return value === 'azure' ? 'azure' : 'edge'
}

function sanitizeVoice(value: unknown): string {
  const voice = typeof value === 'string' ? value.trim() : ''
  return voice || DEFAULT_VOICE
}

function sanitizeRegion(value: unknown): string {
  const region = typeof value === 'string' ? value.trim() : ''
  // 区域只保留小写字母/数字/连字符，避免拼出奇怪的 URL
  return region.replace(/[^a-z0-9-]/gi, '').toLowerCase() || DEFAULT_AZURE_REGION
}

function readRawConfig(): Omit<TtsConfig, 'hasAzureKey'> {
  return {
    engine: sanitizeEngine(readSetting(KEY_ENGINE) ?? undefined),
    voice: sanitizeVoice(readSetting(KEY_VOICE) ?? undefined),
    rate: clampRate(Number(readSetting(KEY_RATE) ?? '1')),
    azureRegion: sanitizeRegion(readSetting(KEY_AZURE_REGION) ?? undefined)
  }
}

export async function getConfig(): Promise<TtsConfig> {
  const key = await loadTtsKey()
  return { ...readRawConfig(), hasAzureKey: Boolean(key) }
}

export async function saveConfig(input: TtsConfigInput): Promise<TtsConfig> {
  if (input.engine !== undefined) writeSetting(KEY_ENGINE, sanitizeEngine(input.engine))
  if (input.voice !== undefined) writeSetting(KEY_VOICE, sanitizeVoice(input.voice))
  if (input.rate !== undefined) writeSetting(KEY_RATE, String(clampRate(input.rate)))
  if (input.azureRegion !== undefined) writeSetting(KEY_AZURE_REGION, sanitizeRegion(input.azureRegion))
  // azureKey: undefined = 不动；'' = 清除
  if (input.azureKey !== undefined) {
    const key = input.azureKey.trim()
    if (key) await saveTtsKey(key)
    else await clearTtsKey()
  }
  return getConfig()
}

// ---------------------------------------------------------------- 文本与缓存

/** 拖选常带引号、标点、换行；喂给引擎前先规整掉，否则会被读出来 */
export function normalizeText(text: string): string {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s"'“”‘’()[\]{}<>《》〈〉,，.。;；:：!！?？—–\-…·]+/u, '')
    .replace(/[\s"'“”‘’()[\]{}<>《》〈〉,，。;；:：!！?？—–\-…·]+$/u, '')
    .trim()
    .slice(0, 800)
}

function rateForUnit(unit: SelectionUnit, userRate: number): number {
  const base = UNIT_RATE[unit] ?? 0.98
  return Math.min(1.6, Math.max(0.6, base * clampRate(userRate)))
}

function cacheKey(engine: TtsEngine, voice: string, rate: number, text: string): string {
  return createHash('sha1')
    .update([TEXT_VERSION, engine, voice, rate.toFixed(2), text].join('\u0000'))
    .digest('hex')
}

function cacheFile(key: string): string {
  return `${ttsCacheDir()}/${key}.mp3`
}

function wordsFile(key: string): string {
  return `${ttsCacheDir()}/${key}.words.json`
}

async function touch(file: string): Promise<void> {
  const now = new Date()
  try {
    await utimes(file, now, now)
  } catch {
    // 文件被删就算了
  }
}

/** 读缓存的 mp3；不存在/空文件返回 null */
async function readCachedAudio(file: string): Promise<Buffer | null> {
  try {
    const buffer = await readFile(file)
    return buffer.length ? buffer : null
  } catch {
    return null
  }
}

/**
 * 读词边界 sidecar。
 * `found` 区分「文件不存在」（旧缓存，Edge 档可以懒回填）和「文件在但没有词」
 * （协议变化/服务端不给，别反复重合成）。
 */
async function readWords(key: string): Promise<{ found: boolean; words: TtsWord[] | null }> {
  try {
    const raw = await readFile(wordsFile(key), 'utf8')
    const parsed = JSON.parse(raw) as { words?: unknown }
    const words = sanitizeWords(parsed?.words)
    return { found: true, words: words.length ? words : null }
  } catch {
    return { found: false, words: null }
  }
}

function sanitizeWords(value: unknown): TtsWord[] {
  if (!Array.isArray(value)) return []
  const words: TtsWord[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const rec = item as { offsetMs?: unknown; durationMs?: unknown; text?: unknown }
    if (typeof rec.offsetMs !== 'number' || !Number.isFinite(rec.offsetMs)) continue
    if (typeof rec.text !== 'string' || !rec.text.trim()) continue
    words.push({
      offsetMs: Math.max(0, Math.round(rec.offsetMs)),
      durationMs:
        typeof rec.durationMs === 'number' && Number.isFinite(rec.durationMs)
          ? Math.max(0, Math.round(rec.durationMs))
          : 0,
      text: rec.text
    })
  }
  words.sort((a, b) => a.offsetMs - b.offsetMs)
  return words
}

async function writeAtomic(file: string, data: Buffer | string): Promise<void> {
  await writeFile(`${file}.tmp`, data)
  await rename(`${file}.tmp`, file)
}

/** sidecar 只是高亮的附产物：写失败不能影响音频播放 */
async function writeWords(key: string, words: TtsWord[], meta: { engine: TtsEngine; voice: string; rate: number }): Promise<void> {
  try {
    await writeAtomic(
      wordsFile(key),
      JSON.stringify({
        version: WORDS_VERSION,
        engine: meta.engine,
        voice: meta.voice,
        rate: meta.rate,
        words
      })
    )
  } catch {
    // 忽略：下次命中会因为没有 sidecar 再试一次
  }
}

/** 超过上限就从最久没播的删起；扫目录对几万个文件也是毫秒级 */
async function pruneCache(): Promise<void> {
  let names: string[]
  try {
    names = await readdir(ttsCacheDir())
  } catch {
    return
  }
  const files: Array<{ file: string; key: string; size: number; mtime: number }> = []
  for (const name of names) {
    if (!name.endsWith('.mp3')) continue
    const file = `${ttsCacheDir()}/${name}`
    try {
      const info = await stat(file)
      const key = name.slice(0, -'.mp3'.length)
      let sidecarBytes = 0
      try {
        sidecarBytes = (await stat(wordsFile(key))).size
      } catch {
        // 没有 sidecar
      }
      files.push({ file, key, size: info.size + sidecarBytes, mtime: info.mtimeMs })
    } catch {
      // 忽略
    }
  }
  let total = files.reduce((sum, item) => sum + item.size, 0)
  if (total <= CACHE_MAX_BYTES) return
  files.sort((a, b) => a.mtime - b.mtime)
  for (const item of files) {
    if (total <= CACHE_MAX_BYTES) break
    try {
      await unlink(item.file)
      // sidecar 跟着 mp3 一起删，避免留下没有音频的孤儿时间轴
      await unlink(wordsFile(item.key)).catch(() => undefined)
      total -= item.size
    } catch {
      // 忽略
    }
  }
}

// ---------------------------------------------------------------- 引擎

/** XML 转义：Edge 的 SSML 是文本注入，书里的 & < > 不转义会让整段合成失败 */
function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** 服务端回传的词文本是 XML 转义形态（&amp; 会原样回来），对齐前要还原 */
function unescapeXml(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/** 把 `Path:audio.metadata` 里的 Metadata[] 解析成毫秒词边界 */
function parseWordBoundaries(items: unknown[]): TtsWord[] | null {
  const words: TtsWord[] = []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const rec = item as { Type?: unknown; Data?: unknown }
    if (rec.Type !== 'WordBoundary') continue
    const data = rec.Data as
      | { Offset?: unknown; Duration?: unknown; text?: { Text?: unknown } | null }
      | undefined
    const offsetTicks = Number(data?.Offset)
    const durationTicks = Number(data?.Duration)
    const rawText = data?.text?.Text
    if (!Number.isFinite(offsetTicks) || typeof rawText !== 'string') continue
    const text = unescapeXml(rawText).trim()
    if (!text) continue
    words.push({
      offsetMs: Math.max(0, Math.round(offsetTicks / 10000)),
      durationMs: Number.isFinite(durationTicks) ? Math.max(0, Math.round(durationTicks / 10000)) : 0,
      text
    })
  }
  if (!words.length) return null
  // 服务端按发送顺序到达，句边界还会夹在词边界中间；统一按 offset 排好
  words.sort((a, b) => a.offsetMs - b.offsetMs)
  return words
}

/**
 * Edge：开词边界 metadata，音频和 metadata 在同一个 WebSocket 里交错到达。
 *
 * 注意两点（实测）：
 * 1. `metadataStream` 不发 `end`，必须以 audioStream 的 end 作为收尾；
 *    但服务端保证 turn.end 在最后，audio 'end' 触发时 metadata 帧已经全部 push 完。
 * 2. 文本必须 XML 转义，否则书里出现 `&`/`<` 时服务端直接断链（没有错误文本）。
 */
async function synthesizeEdge(text: string, voice: string, rate: number): Promise<SynthResult> {
  const tts = new MsEdgeTTS()
  try {
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3, {
      wordBoundaryEnabled: true,
      sentenceBoundaryEnabled: false
    })
    const { audioStream, metadataStream } = tts.toStream(escapeXml(text), { rate })
    const chunks: Buffer[] = []
    const metadataItems: unknown[] = []
    metadataStream?.on('data', (chunk: Buffer) => {
      try {
        const parsed = JSON.parse(chunk.toString()) as { Metadata?: unknown }
        if (Array.isArray(parsed.Metadata)) metadataItems.push(...parsed.Metadata)
      } catch {
        // 单个坏帧忽略，不影响音频
      }
    })
    await new Promise<void>((resolve, reject) => {
      audioStream.on('data', (chunk: Buffer) => chunks.push(chunk))
      audioStream.on('end', () => resolve())
      audioStream.on('error', (error: Error) => reject(error))
    })
    const buffer = Buffer.concat(chunks)
    if (!buffer.length) throw new Error('Edge 没有返回音频')
    return { buffer, words: parseWordBoundaries(metadataItems) }
  } finally {
    tts.close()
  }
}

/** en-US-AvaMultilingualNeural → en-US */
function langOf(voice: string): string {
  const match = /^([a-z]{2,3}-[A-Za-z]{2,4})/.exec(voice)
  return match ? match[1] : 'en-US'
}

async function synthesizeAzure(
  text: string,
  voice: string,
  rate: number,
  region: string,
  key: string
): Promise<SynthResult> {
  const percent = Math.round((rate - 1) * 100)
  const prosodyRate = `${percent >= 0 ? '+' : ''}${percent}%`
  const ssml =
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${langOf(voice)}">` +
    `<voice name="${escapeXml(voice)}"><prosody rate="${prosodyRate}">${escapeXml(text)}</prosody></voice></speak>`

  const response = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    method: 'POST',
    headers: {
      'Ocp-Apim-Subscription-Key': key,
      'Content-Type': 'application/ssml+xml',
      'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
      'User-Agent': 'AYreader'
    },
    body: ssml,
    signal: AbortSignal.timeout(20_000)
  }).catch((error: unknown) => {
    throw new Error(`连不上 Azure（检查网络/区域）：${error instanceof Error ? error.message : String(error)}`)
  })

  if (!response.ok) {
    const body = (await response.text().catch(() => '')).slice(0, 200)
    const hint =
      response.status === 401
        ? 'Key 无效或区域填错了'
        : response.status === 403
          ? 'Key 没有语音权限或额度用完了'
          : response.status === 429
            ? '请求太频繁，稍后再试'
            : 'Azure 返回错误'
    throw new Error(`${hint}（HTTP ${response.status}）${body ? `：${body}` : ''}`)
  }
  const buffer = Buffer.from(await response.arrayBuffer())
  if (!buffer.length) throw new Error('Azure 没有返回音频')
  // Azure REST 一次请求只有音频，没有词边界；逐词要换 Speech SDK（D52）
  return { buffer, words: null }
}

async function synthesize(
  engine: TtsEngine,
  text: string,
  voice: string,
  rate: number,
  region: string
): Promise<SynthResult> {
  if (engine === 'azure') {
    const key = await loadTtsKey()
    if (!key) throw new Error('还没配置 Azure 语音 Key：去「设置 → 朗读」填一个，或先切回 Edge')
    return synthesizeAzure(text, voice, rate, region, key)
  }
  return synthesizeEdge(text, voice, rate)
}

// ---------------------------------------------------------------- 排队 / 去重

let chain: Promise<unknown> = Promise.resolve()
function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = chain.then(task, task)
  chain = run.catch(() => undefined)
  return run
}

const inflight = new Map<string, Promise<AudioResult>>()

async function ensureAudio(
  engine: TtsEngine,
  text: string,
  voice: string,
  rate: number,
  region: string,
  key: string
): Promise<AudioResult> {
  const file = cacheFile(key)
  const cached = await readCachedAudio(file)
  if (cached) {
    const sidecar = await readWords(key)
    // Azure 没有 sidecar 是正常的；Edge 的 sidecar 存在（哪怕是空数组）才算完整命中
    if (sidecar.found || engine !== 'edge') {
      await touch(file)
      return { buffer: cached, words: sidecar.words, hit: true }
    }
    // Edge 老缓存（启用逐词之前落的 mp3）：下面懒回填一次 sidecar，失败就退回无高亮
  }

  let job = inflight.get(key)
  if (!job) {
    const created = enqueue(async (): Promise<AudioResult> => {
      // 排队期间可能已被另一个请求写好
      const again = await readCachedAudio(file)
      if (again) {
        const sidecar = await readWords(key)
        if (sidecar.found || engine !== 'edge') {
          await touch(file)
          return { buffer: again, words: sidecar.words, hit: true }
        }
      }
      const fresh = await synthesize(engine, text, voice, rate, region)
      await writeAtomic(file, fresh.buffer)
      // Edge 就算这一轮没拿到词也写空数组：避免每次命中都重合成
      if (engine === 'edge') await writeWords(key, fresh.words ?? [], { engine, voice, rate })
      await pruneCache()
      return { buffer: fresh.buffer, words: fresh.words, hit: false }
    })
    inflight.set(key, created)
    void created.finally(() => inflight.delete(key))
    job = created
  }

  try {
    return await job
  } catch (error) {
    // 懒回填失败：旧音频还能播，只是没有逐词高亮
    if (cached) {
      await touch(file)
      return { buffer: cached, words: null, hit: true }
    }
    throw error
  }
}

// ---------------------------------------------------------------- 对外

export async function prepare(text: string, unit: SelectionUnit): Promise<TtsPrepareResult> {
  const startedAt = Date.now()
  const clean = normalizeText(text)
  if (!clean) return { ok: false, hit: false, ms: 0, error: '没有要读的文字' }

  const config = readRawConfig()
  const rate = rateForUnit(unit, config.rate)
  const key = cacheKey(config.engine, config.voice, rate, clean)
  try {
    const { words, hit } = await ensureAudio(
      config.engine,
      clean,
      config.voice,
      rate,
      config.azureRegion,
      key
    )
    return { ok: true, hit, ms: Date.now() - startedAt, hasWords: Boolean(words?.length) }
  } catch (error) {
    return {
      ok: false,
      hit: false,
      ms: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function speak(text: string, unit: SelectionUnit): Promise<TtsSpeakResult> {
  const startedAt = Date.now()
  const clean = normalizeText(text)
  if (!clean) return { ok: false, error: '没有要读的文字' }

  const config = readRawConfig()
  const rate = rateForUnit(unit, config.rate)
  const key = cacheKey(config.engine, config.voice, rate, clean)
  try {
    const { buffer, words, hit } = await ensureAudio(
      config.engine,
      clean,
      config.voice,
      rate,
      config.azureRegion,
      key
    )
    return {
      ok: true,
      source: hit ? 'cache' : 'network',
      ms: Date.now() - startedAt,
      data: buffer.toString('base64'),
      words: words ?? null,
      engine: config.engine
    }
  } catch (error) {
    return {
      ok: false,
      ms: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

/** 设置页的「测试」：用当前引擎读一句，顺便验证 Key / 网络 */
export async function test(): Promise<TtsTestResult> {
  const config = readRawConfig()
  const startedAt = Date.now()
  try {
    const { buffer } = await synthesize(
      config.engine,
      'Hello, this is AYreader speaking.',
      config.voice,
      config.rate,
      config.azureRegion
    )
    return {
      ok: true,
      engine: config.engine,
      message: `读出来了：${Math.max(1, Math.round(buffer.length / 1024))} KB，用时 ${Date.now() - startedAt}ms（${config.voice}）`
    }
  } catch (error) {
    return {
      ok: false,
      engine: config.engine,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function cacheInfo(): Promise<TtsCacheInfo> {
  await mkdir(ttsCacheDir(), { recursive: true })
  let names: string[] = []
  try {
    names = await readdir(ttsCacheDir())
  } catch {
    // 忽略
  }
  let files = 0
  let bytes = 0
  for (const name of names) {
    if (!name.endsWith('.mp3')) continue
    try {
      const info = await stat(`${ttsCacheDir()}/${name}`)
      files += 1
      bytes += info.size
    } catch {
      // 忽略
    }
  }
  return { files, bytes }
}

export async function clearCache(): Promise<TtsCacheInfo> {
  let names: string[] = []
  try {
    names = await readdir(ttsCacheDir())
  } catch {
    // 忽略
  }
  for (const name of names) {
    if (!name.endsWith('.mp3') && !name.endsWith('.tmp') && !name.endsWith('.words.json')) continue
    try {
      await unlink(`${ttsCacheDir()}/${name}`)
    } catch {
      // 忽略
    }
  }
  return cacheInfo()
}
