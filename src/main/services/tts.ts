import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts'
import { clamp } from '@core/utils'
import type {
  SelectionUnit,
  TtsCacheInfo,
  TtsConfig,
  TtsConfigInput,
  TtsEngine,
  TtsPrepareResult,
  TtsPreviewResult,
  TtsSpeakResult,
  TtsTestResult,
  TtsWord
} from '@core/types'
import { DEFAULT_TTS_CACHE_MAX_MB } from '@core/types'
import { readSetting, writeSetting } from '../db/repositories/settings'
import { ttsCacheDir } from '../paths'
import { errorMessage } from '../utils/errors'

/**
 * 朗读（TTS · Edge 神经网络语音）。
 *
 * - 复刻 Edge「大声朗读」WebSocket 协议，免 Key 免费并支持逐词时间戳（wordBoundary metadata）；
 * - 音频按 `(引擎 + 音色 + 语速 + 文本)` SHA-1 落盘，逐词时间戳同 key 存 `<key>.words.json` sidecar；
 * - 调度采用高低优先级双队列：用户主动点读（high）可插队到后台预取（low）之前；
 * - 返回原始 `Uint8Array`（IPC 二进制直传），省去 Base64 编码与 33% 体积膨胀。
 */

const CACHE_MAX_MB_MIN = 100
const CACHE_MAX_MB_MAX = 50 * 1024
/** 改了清洗/分句规则就升这个版本，旧缓存自动失效 */
const TEXT_VERSION = 'tts-v1'
/** sidecar 格式版本；只影响词边界的解析，不影响音频缓存复用 */
const WORDS_VERSION = 1

const KEY_ENGINE = 'tts_engine'
const KEY_VOICE = 'tts_voice'
const KEY_RATE = 'tts_rate'
const KEY_CACHE_MAX_MB = 'tts_cache_max_mb'

const DEFAULT_VOICE = 'en-US-AvaMultilingualNeural'

/** 单词读慢一点，句子/选区/整段正常速度；用户倍率再乘上去 */
const UNIT_RATE: Record<SelectionUnit, number> = {
  word: 0.82,
  sentence: 0.98,
  selection: 0.98,
  paragraph: 0.98
}

/** 目录清理节流：至少新写入 2MB 或间隔超过 5 分钟再扫描目录 */
const PRUNE_WRITE_THRESHOLD_BYTES = 2 * 1024 * 1024
const PRUNE_INTERVAL_MS = 5 * 60 * 1000

interface SynthResult {
  buffer: Buffer
  mime: string
  words: TtsWord[] | null
}

interface AudioResult extends SynthResult {
  hit: boolean
}

function clampRate(value: number): number {
  if (!Number.isFinite(value)) return 1
  return clamp(value, 0.7, 1.3)
}

function sanitizeEngine(_value: unknown): TtsEngine {
  return 'edge'
}

function sanitizeVoice(value: unknown): string {
  const voice = typeof value === 'string' ? value.trim() : ''
  return voice || DEFAULT_VOICE
}

function sanitizeCacheMaxMb(value: unknown): number {
  if (value === null || value === undefined || value === '') return DEFAULT_TTS_CACHE_MAX_MB
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TTS_CACHE_MAX_MB
  return Math.round(clamp(n, CACHE_MAX_MB_MIN, CACHE_MAX_MB_MAX))
}

function readRawConfig(): TtsConfig {
  return {
    engine: sanitizeEngine(readSetting(KEY_ENGINE) ?? undefined),
    voice: sanitizeVoice(readSetting(KEY_VOICE) ?? undefined),
    rate: clampRate(Number(readSetting(KEY_RATE) ?? '1')),
    cacheMaxMb: sanitizeCacheMaxMb(readSetting(KEY_CACHE_MAX_MB))
  }
}

export async function getConfig(): Promise<TtsConfig> {
  return readRawConfig()
}

export async function saveConfig(input: TtsConfigInput): Promise<TtsConfig> {
  if (input.engine !== undefined) writeSetting(KEY_ENGINE, sanitizeEngine(input.engine))
  if (input.voice !== undefined) writeSetting(KEY_VOICE, sanitizeVoice(input.voice))
  if (input.rate !== undefined) writeSetting(KEY_RATE, String(clampRate(input.rate)))
  if (input.cacheMaxMb !== undefined) {
    writeSetting(KEY_CACHE_MAX_MB, String(sanitizeCacheMaxMb(input.cacheMaxMb)))
    await pruneCache()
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
  return clamp(base * clampRate(userRate), 0.6, 1.6)
}

function cacheKey(engine: TtsEngine, voice: string, rate: number, text: string): string {
  return createHash('sha1')
    .update([TEXT_VERSION, engine, voice, rate.toFixed(2), text].join('\u0000'))
    .digest('hex')
}

function cacheFile(key: string): string {
  return `${ttsCacheDir()}/${key}.mp3`
}

function isAudioName(name: string): boolean {
  return name.endsWith('.mp3') || name.endsWith('.wav')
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

async function readCachedAudio(file: string): Promise<Buffer | null> {
  try {
    const buffer = await readFile(file)
    return buffer.length ? buffer : null
  } catch {
    return null
  }
}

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
  await mkdir(ttsCacheDir(), { recursive: true })
  await writeFile(`${file}.tmp`, data)
  await rename(`${file}.tmp`, file)
}

async function writeWords(
  key: string,
  words: TtsWord[],
  meta: { engine: TtsEngine; voice: string; rate: number }
): Promise<void> {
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

let bytesWrittenSincePrune = 0
let lastPruneAt = 0

async function pruneCache(): Promise<void> {
  bytesWrittenSincePrune = 0
  lastPruneAt = Date.now()
  let names: string[]
  try {
    names = await readdir(ttsCacheDir())
  } catch {
    return
  }
  const files: Array<{ file: string; key: string; size: number; mtime: number }> = []
  for (const name of names) {
    if (!isAudioName(name)) continue
    const file = `${ttsCacheDir()}/${name}`
    try {
      const info = await stat(file)
      const key = name.replace(/\.(mp3|wav)$/, '')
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
  const maxBytes = readRawConfig().cacheMaxMb * 1024 * 1024
  let total = files.reduce((sum, item) => sum + item.size, 0)
  if (total <= maxBytes) return
  files.sort((a, b) => a.mtime - b.mtime)
  for (const item of files) {
    if (total <= maxBytes) break
    try {
      await unlink(item.file)
      await unlink(wordsFile(item.key)).catch(() => undefined)
      total -= item.size
    } catch {
      // 忽略
    }
  }
}

let pruning: Promise<void> | null = null
function pruneCacheSoon(addedBytes: number): void {
  bytesWrittenSincePrune += addedBytes
  const now = Date.now()
  if (
    bytesWrittenSincePrune < PRUNE_WRITE_THRESHOLD_BYTES &&
    now - lastPruneAt < PRUNE_INTERVAL_MS
  ) {
    return
  }
  if (pruning) return
  pruning = pruneCache()
    .catch(() => undefined)
    .finally(() => {
      pruning = null
    })
}

// ---------------------------------------------------------------- Edge 引擎

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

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
  words.sort((a, b) => a.offsetMs - b.offsetMs)
  return words
}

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
    return { buffer, mime: 'audio/mpeg', words: parseWordBoundaries(metadataItems) }
  } finally {
    tts.close()
  }
}

// ---------------------------------------------------------------- 双优先级队列 / 去重

interface QueuedTask {
  key: string | null
  run: () => Promise<void>
}

const highQueue: QueuedTask[] = []
const lowQueue: QueuedTask[] = []
let queueRunning = false

function drainQueue(): void {
  if (queueRunning) return
  const next = highQueue.shift() ?? lowQueue.shift()
  if (!next) return
  queueRunning = true
  void next
    .run()
    .catch(() => undefined)
    .finally(() => {
      queueRunning = false
      drainQueue()
    })
}

/** 交互朗读走 high 队列，后台预取走 low 队列；命中同 key 时允许把等待中的预取提升到 high */
function enqueue<T>(priority: 'high' | 'low', key: string | null, task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const item: QueuedTask = {
      key,
      run: async () => {
        try {
          resolve(await task())
        } catch (error) {
          reject(error)
        }
      }
    }
    if (priority === 'high') highQueue.push(item)
    else lowQueue.push(item)
    drainQueue()
  })
}

function promoteQueuedKey(key: string): void {
  const index = lowQueue.findIndex((item) => item.key === key)
  if (index < 0) return
  const [promoted] = lowQueue.splice(index, 1)
  highQueue.unshift(promoted)
}

const inflight = new Map<string, Promise<AudioResult>>()

interface SynthOptions {
  text: string
  voice: string
  rate: number
  key: string
  priority: 'high' | 'low'
}

async function ensureAudio(options: SynthOptions): Promise<AudioResult> {
  const { text, voice, rate, key, priority } = options
  const file = cacheFile(key)
  const cached = await readCachedAudio(file)
  if (cached) {
    const sidecar = await readWords(key)
    if (sidecar.found) {
      await touch(file)
      return { buffer: cached, mime: 'audio/mpeg', words: sidecar.words, hit: true }
    }
  }

  let job = inflight.get(key)
  if (job) {
    // 预取任务尚在低优队列排队时被交互点读命中：立即提升到高优队列插队执行
    if (priority === 'high') promoteQueuedKey(key)
  } else {
    const created = enqueue(priority, key, async (): Promise<AudioResult> => {
      const again = await readCachedAudio(file)
      if (again) {
        const sidecar = await readWords(key)
        if (sidecar.found) {
          await touch(file)
          return { buffer: again, mime: 'audio/mpeg', words: sidecar.words, hit: true }
        }
      }
      const fresh = await synthesizeEdge(text, voice, rate)
      await writeAtomic(file, fresh.buffer)
      await writeWords(key, fresh.words ?? [], { engine: 'edge', voice, rate })
      pruneCacheSoon(fresh.buffer.length)
      return { buffer: fresh.buffer, mime: fresh.mime, words: fresh.words, hit: false }
    })
    inflight.set(key, created)
    void created.finally(() => inflight.delete(key))
    job = created
  }

  try {
    return await job
  } catch (error) {
    if (cached) {
      await touch(file)
      return { buffer: cached, mime: 'audio/mpeg', words: null, hit: true }
    }
    throw error
  }
}

function toUint8Array(buffer: Buffer): Uint8Array {
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
}

// ---------------------------------------------------------------- 对外接口

export async function prepare(text: string, unit: SelectionUnit): Promise<TtsPrepareResult> {
  const startedAt = Date.now()
  const clean = normalizeText(text)
  if (!clean) return { ok: false, hit: false, ms: 0, error: '没有要读的文字' }

  const config = readRawConfig()
  const rate = rateForUnit(unit, config.rate)
  const key = cacheKey(config.engine, config.voice, rate, clean)
  try {
    const { words, hit } = await ensureAudio({
      text: clean,
      voice: config.voice,
      rate,
      key,
      priority: 'low'
    })
    return { ok: true, hit, ms: Date.now() - startedAt, hasWords: Boolean(words?.length) }
  } catch (error) {
    return {
      ok: false,
      hit: false,
      ms: Date.now() - startedAt,
      error: errorMessage(error)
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
    const { buffer, words, mime, hit } = await ensureAudio({
      text: clean,
      voice: config.voice,
      rate,
      key,
      priority: 'high'
    })
    return {
      ok: true,
      source: hit ? 'cache' : 'network',
      ms: Date.now() - startedAt,
      bytes: toUint8Array(buffer),
      mime,
      playbackRate: 1,
      words: words ?? null,
      engine: 'edge'
    }
  } catch (error) {
    return {
      ok: false,
      ms: Date.now() - startedAt,
      error: errorMessage(error)
    }
  }
}

const PREVIEW_SAMPLE = 'Hello, this is Glide speaking. This is how I sound when reading a book.'

export async function preview(voiceInput?: string): Promise<TtsPreviewResult> {
  const config = readRawConfig()
  const voice = voiceInput?.trim() || config.voice
  try {
    const { buffer, mime } = await enqueue('high', null, () =>
      synthesizeEdge(PREVIEW_SAMPLE, voice, 1)
    )
    return { ok: true, bytes: toUint8Array(buffer), mime, voice }
  } catch (error) {
    return { ok: false, voice, message: errorMessage(error) }
  }
}

export async function test(): Promise<TtsTestResult> {
  const config = readRawConfig()
  const startedAt = Date.now()
  try {
    const { buffer } = await enqueue('high', null, () =>
      synthesizeEdge(PREVIEW_SAMPLE, config.voice, config.rate)
    )
    return {
      ok: true,
      engine: 'edge',
      message: `读出来了：${Math.max(1, Math.round(buffer.length / 1024))} KB，用时 ${Date.now() - startedAt}ms（${config.voice}）`
    }
  } catch (error) {
    return {
      ok: false,
      engine: 'edge',
      message: errorMessage(error)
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
    if (!isAudioName(name)) continue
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
    if (!isAudioName(name) && !name.endsWith('.tmp') && !name.endsWith('.words.json')) continue
    try {
      await unlink(`${ttsCacheDir()}/${name}`)
    } catch {
      // 忽略
    }
  }
  bytesWrittenSincePrune = 0
  return cacheInfo()
}
