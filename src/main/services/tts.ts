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
  TtsTestResult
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
 *   - azure ：官方 REST 接口（同一批神经网络音色），要 Key + 区域；
 *             每月 50 万字符免费，超出约 ¥107/百万字符。
 *
 * 缓存：按（引擎 + 音色 + 语速 + 文本）哈希落 mp3，200MB 上限，按最近播放淘汰。
 * 同一个 key 正在合成时后来的请求直接等它 —— 预取和点播撞车不会合成两遍。
 *
 * 只有主进程碰 Key；渲染进程拿到的永远是 mp3 的 base64。
 */

const CACHE_MAX_BYTES = 200 * 1024 * 1024
/** 改了清洗/分句规则就升这个版本，旧缓存自动失效 */
const TEXT_VERSION = 'tts-v1'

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
    .replace(/[\s"'“”‘’()[\]{}<>《》〈〉,，.。;；:：!！?？—–\-…·]+$/u, '')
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

async function touch(file: string): Promise<void> {
  const now = new Date()
  try {
    await utimes(file, now, now)
  } catch {
    // 文件被删就算了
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
  const files: Array<{ file: string; size: number; mtime: number }> = []
  for (const name of names) {
    if (!name.endsWith('.mp3')) continue
    const file = `${ttsCacheDir()}/${name}`
    try {
      const info = await stat(file)
      files.push({ file, size: info.size, mtime: info.mtimeMs })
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
      total -= item.size
    } catch {
      // 忽略
    }
  }
}

// ---------------------------------------------------------------- 引擎

async function synthesizeEdge(text: string, voice: string, rate: number): Promise<Buffer> {
  const tts = new MsEdgeTTS()
  try {
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3)
    const { audioStream } = tts.toStream(text, { rate })
    const chunks: Buffer[] = []
    await new Promise<void>((resolve, reject) => {
      audioStream.on('data', (chunk: Buffer) => chunks.push(chunk))
      audioStream.on('end', () => resolve())
      audioStream.on('error', (error: Error) => reject(error))
    })
    const buffer = Buffer.concat(chunks)
    if (!buffer.length) throw new Error('Edge 没有返回音频')
    return buffer
  } finally {
    tts.close()
  }
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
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
): Promise<Buffer> {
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
  return buffer
}

async function synthesize(
  engine: TtsEngine,
  text: string,
  voice: string,
  rate: number,
  region: string
): Promise<Buffer> {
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

const inflight = new Map<string, Promise<Buffer>>()

async function ensureAudio(
  engine: TtsEngine,
  text: string,
  voice: string,
  rate: number,
  region: string,
  key: string
): Promise<{ buffer: Buffer; hit: boolean }> {
  const file = cacheFile(key)
  try {
    const buffer = await readFile(file)
    if (buffer.length) {
      await touch(file)
      return { buffer, hit: true }
    }
  } catch {
    // 未命中
  }

  let job = inflight.get(key)
  if (!job) {
    job = enqueue(async () => {
      // 排队期间可能已被另一个请求写好
      try {
        const buffer = await readFile(file)
        if (buffer.length) {
          await touch(file)
          return buffer
        }
      } catch {
        // 未命中
      }
      const buffer = await synthesize(engine, text, voice, rate, region)
      await writeFile(`${file}.tmp`, buffer)
      await rename(`${file}.tmp`, file)
      await pruneCache()
      return buffer
    })
    inflight.set(key, job)
    void job.finally(() => inflight.delete(key))
  }
  return { buffer: await job, hit: false }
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
    const { hit } = await ensureAudio(config.engine, clean, config.voice, rate, config.azureRegion, key)
    return { ok: true, hit, ms: Date.now() - startedAt }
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
    const { buffer, hit } = await ensureAudio(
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
      data: buffer.toString('base64')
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
    const buffer = await synthesize(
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
    if (!name.endsWith('.mp3') && !name.endsWith('.tmp')) continue
    try {
      await unlink(`${ttsCacheDir()}/${name}`)
    } catch {
      // 忽略
    }
  }
  return cacheInfo()
}
