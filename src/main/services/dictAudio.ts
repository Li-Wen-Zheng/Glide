import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { DictAudioMode, DictAudioResult, DictAudioStats } from '@core/types'
import { readSetting, writeSetting } from '../db/repositories/settings'
import log from '../logger'
import { errorMessage } from '../utils/errors'
import { normalizeQuery } from './dict'
import { pickLatestVersionedDb, resolveResourceDir } from './packDir'

/**
 * 离线词包（resources/dict-audio/dict_audio_v*.db，构建见 docs/20 §9 / scripts/build-dict-audio.mjs）。
 *
 * - 只读、懒加载；缺包或缺表一律返回 available:false，不抛异常（词包是可选的）；
 * - 命中是缓存 PreparedStatement 单行查找 + Uint8Array 二进制 IPC 直传，LRU 256 条；
 * - 统计信息基于只读包缓存一次，避免每次打开设置都扫描 165MB+ BLOB 列；
 * - 词包版本与词库版本不一致时照常按词命中，设置页只做提示。
 */

type AudioStatement = ReturnType<DatabaseSync['prepare']>

interface AudioHandle {
  db: DatabaseSync
  version: string
  file: string
  stmtLookup: AudioStatement
  cachedStats: DictAudioStats | null
}

const LRU_MAX = 256

let handle: AudioHandle | null = null
let failed: string | null = null
let metaCache: Record<string, string> | null = null
const lru = new Map<string, DictAudioResult>()

const PREF_KEY = 'dict.audioMode'

function open(): AudioHandle | null {
  if (handle) return handle
  if (failed) return null
  const dir = resolveResourceDir('dict-audio')
  const file = pickLatestVersionedDb(dir, /^dict_audio_v\d+\.\d+\.\d+\.db$/)
  if (!file) {
    failed = '词包文件不存在（resources/dict-audio/dict_audio_v*.db）'
    log.warn('[dict-audio]', failed)
    return null
  }
  try {
    const db = new DatabaseSync(file, { readOnly: true })
    const version = (db.prepare("SELECT value FROM meta WHERE key = 'pack_version'").get() as
      | { value: string }
      | undefined)?.value
    handle = {
      db,
      version: version ?? file.match(/dict_audio_(v[\d.]+)\.db/)?.[1] ?? 'unknown',
      file,
      stmtLookup: db.prepare(
        'SELECT word, opus, mime, duration_ms, voice, license FROM audio WHERE word = ?'
      ),
      cachedStats: null
    }
    log.info('[dict-audio] 已加载', file, handle.version)
    return handle
  } catch (error) {
    failed = errorMessage(error)
    log.warn('[dict-audio] 打开失败', failed)
    return null
  }
}

function readMeta(h: AudioHandle): Record<string, string> {
  if (metaCache) return metaCache
  const out: Record<string, string> = {}
  try {
    for (const row of h.db.prepare('SELECT key, value FROM meta').all() as Array<{
      key: string
      value: string
    }>) {
      out[row.key] = row.value
    }
  } catch {
    /* meta 表缺失：按空处理 */
  }
  metaCache = out
  return out
}

/** 查一个词的离线发音；词不在包里返回 ok:false（界面据此回退 TTS） */
export function audio(raw: string): DictAudioResult {
  const started = performance.now()
  const word = normalizeQuery(raw)
  if (!word) return { ok: false, error: '没有要发音的词' }

  const cached = lru.get(word)
  if (cached) {
    lru.delete(word)
    lru.set(word, cached)
    return { ...cached, ms: Math.round(performance.now() - started) }
  }

  const h = open()
  if (!h) return { ok: false, error: failed ?? '词包不可用' }
  try {
    const row = h.stmtLookup.get(word) as
      | { word: string; opus: Uint8Array; mime: string; duration_ms: number; voice: string; license: string }
      | undefined
    if (!row) return { ok: false, word, error: '词包未收录' }
    const result: DictAudioResult = {
      ok: true,
      word: row.word,
      bytes: new Uint8Array(row.opus),
      mime: row.mime || 'audio/ogg',
      durationMs: row.duration_ms,
      voice: row.voice,
      license: row.license,
      ms: Math.round(performance.now() - started)
    }
    if (lru.size >= LRU_MAX) lru.delete(lru.keys().next().value as string)
    lru.set(word, result)
    return result
  } catch (error) {
    return { ok: false, word, error: errorMessage(error) }
  }
}

export function stats(): DictAudioStats {
  const h = open()
  if (!h) {
    return { available: false, version: null, words: 0, bytes: 0, error: failed ?? '词包不可用' }
  }
  if (h.cachedStats) return h.cachedStats
  try {
    const meta = readMeta(h)
    const metaWords = Number(meta.word_count ?? meta.words ?? meta.entry_count)
    const metaBytes = Number(meta.total_bytes ?? meta.audio_bytes ?? meta.bytes)
    const words =
      Number.isFinite(metaWords) && metaWords > 0
        ? metaWords
        : (h.db.prepare('SELECT count(*) AS c FROM audio').get() as { c: number }).c
    const bytes =
      Number.isFinite(metaBytes) && metaBytes > 0
        ? metaBytes
        : (h.db.prepare('SELECT coalesce(sum(length(opus)), 0) AS b FROM audio').get() as { b: number }).b
    h.cachedStats = {
      available: true,
      version: h.version,
      words,
      bytes,
      voice: meta.voice,
      engine: meta.engine,
      license: meta.license
    }
    return h.cachedStats
  } catch (error) {
    return {
      available: false,
      version: h.version,
      words: 0,
      bytes: 0,
      error: errorMessage(error)
    }
  }
}

export function licenseText(): string {
  const file = join(resolveResourceDir('dict-audio'), 'LICENSE')
  try {
    return existsSync(file) ? readFileSync(file, 'utf8').trim() : ''
  } catch {
    return ''
  }
}

export function getAudioPref(): DictAudioMode {
  const saved = readSetting(PREF_KEY)
  return saved === 'pack-only' || saved === 'tts-only' ? saved : 'pack-first'
}

export function setAudioPref(mode: DictAudioMode): DictAudioMode {
  const next: DictAudioMode =
    mode === 'pack-only' || mode === 'tts-only' ? mode : 'pack-first'
  writeSetting(PREF_KEY, next)
  return next
}

/** 退出 / 卸载时释放句柄（Windows 上文件被占用会影响升级） */
export function closeDictAudio(): void {
  lru.clear()
  metaCache = null
  handle?.db.close()
  handle = null
  failed = null
}
