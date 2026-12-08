// 词包构建的共用工具：CPU（build-dict-audio.mjs）与 GPU（gpu-app/main.mjs）两边都用
//
// 这里只放「与运行方式无关」的部分：音标规划、载句、裁切、削静音、响度、Opus、进度读写。
// 参数一律显式传入，不读 CLI。

import { existsSync, readFileSync, readdirSync, appendFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { dirname, join, basename } from 'node:path'
import { isUsableIpa } from './kokoro-ipa.mjs'
import { decodeWav, encodeWav, cropSamples, peakDbfs, rmsDbfs, silenceEdges, findWordSpan } from './wav.mjs'

export { decodeWav, encodeWav, cropSamples, peakDbfs, rmsDbfs, silenceEdges, findWordSpan }

export const sha1 = (s) => createHash('sha1').update(s).digest('hex')

/**
 * 一个词怎么念。
 *
 * 默认走**文本 G2P**：Kokoro(Misaki) 里 CMUdict + 规则会做弱读与音节压缩，
 * `comfortable` 读成 KUMF-ter-bul；实测把词库 IPA 逐音节直读会变成
 * com-for-ta-bul，听感明显不对（A/B 试听确认）。词库音标只留作记录与人工复核，
 * 不再喂给模型；同形异音（read/live）也交给文本 G2P 的固定读法。
 */
export function planFor(lemma, us, uk) {
  const ipa = isUsableIpa(us) ? us : isUsableIpa(uk) ? uk : ''
  return { kind: 'text', ipa, phonemes: '', dropped: [] }
}

/**
 * 载句 B（A/B/C 试听选定）：不加任何前导文字，直接「300ms 静音 + 词 + 句点」。
 *
 * 试听对比：整段音频只有载句 A 的 52%（12 词 12.1s vs 21.7s），合成耗时同比例下降；
 * 音质与 A 持平，没有孤立词的尾部赘音。300ms 间隔既隔开前后词，也保证批量时
 * 能按 break 空 token 精确切词。
 */
export function buildInput(lemma, plan) {
  const body =
    plan.kind === 'phonetic'
      ? { type: 'phonetic', value: plan.phonemes + ' ', subtitles: `${lemma} ` }
      : lemma
  return [{ type: 'break', value: 300 }, body, '.']
}

/** 削掉首尾静音（相对峰值 -45dB，保留 padMs 边距） */
export function trimSilence(samples, sampleRate, { thresholdDb = -45, windowMs = 5, padMs = 20 } = {}) {
  const edges = silenceEdges(samples, sampleRate, { thresholdDb, windowMs })
  const pad = Math.round(padMs)
  const lead = Math.max(0, Math.round(edges.leadingMs) - pad)
  const trail = Math.max(0, Math.round(edges.trailingMs) - pad)
  const from = Math.min(samples.length, Math.round((lead / 1000) * sampleRate))
  const to = Math.max(from, samples.length - Math.round((trail / 1000) * sampleRate))
  const out = samples.slice(from, to)
  return { samples: out, trimmedLeadingMs: lead, trimmedTrailingMs: trail }
}

/** 按响度加增益：目标 RMS -20dBFS，峰值不超过 -1dBFS，增益限幅 [-6, +12]dB */
export function normalizeGain(samples) {
  const peak = peakDbfs(samples)
  const rms = rmsDbfs(samples)
  if (!Number.isFinite(rms)) return { samples, gainDb: 0, peakDb: peak, rmsDb: rms }
  let gainDb = Math.max(-6, Math.min(12, -20 - rms))
  const peakAfter = peak + gainDb
  if (peakAfter > -1) gainDb -= peakAfter + 1
  const factor = Math.pow(10, gainDb / 20)
  const out = new Int16Array(samples.length)
  for (let i = 0; i < samples.length; i++) {
    const v = Math.round(samples[i] * factor)
    out[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v
  }
  return { samples: out, gainDb, peakDb: peakDbfs(out), rmsDb: rmsDbfs(out) }
}

/**
 * 在窗口里找第一个/最后一个活跃区（10ms 窗，阈值 = 峰值 - floorDb）。
 * 返回样本下标区间（含头不含尾）；全静音返回 null。
 */
export function detectActiveRange(samples, sampleRate, { windowMs = 10, floorDb = -45 } = {}) {
  if (!samples.length) return null
  let peak = 0
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i])
    if (v > peak) peak = v
  }
  if (!peak) return null
  const threshold = 20 * Math.log10(peak / 32768) + floorDb
  const win = Math.max(1, Math.round((windowMs / 1000) * sampleRate))
  const loud = (start) => {
    const end = Math.min(samples.length, start + win)
    if (end <= start) return false
    let sum = 0
    for (let i = start; i < end; i++) sum += Math.abs(samples[i])
    return 20 * Math.log10(sum / (end - start) / 32768) > threshold
  }
  let from = 0
  while (from < samples.length && !loud(from)) from += win
  if (from >= samples.length) return null
  let to = samples.length - win
  while (to > 0 && !loud(to)) to -= win
  to = Math.min(samples.length, to + win)
  return { from, to }
}

/**
 * 按「时间戳 ± margin 的窗口」裁词，再在窗口内用能量边界收紧首尾。
 *
 * 实测 HeadTTS 的 wtimes 比真实音频晚 60–100ms：固定 40ms 边距会切掉词首，
 * 并把句尾残响带进来。这里把窗口放宽到 ±150ms（词间有 300ms 间隔，安全），
 * 再用能量检测取真正的第一/最后一个活跃点，前后各留 padMs。
 */
export function cropWordWindow(wav, startMs, endMs, { floorDb = -45, windowMs = 10, padMs = 25 } = {}) {
  const channels = wav.channels || 1
  const totalMs = (wav.samples.length / channels / wav.sampleRate) * 1000
  const fromMs = Math.max(0, Math.min(totalMs, startMs))
  const toMs = Math.max(fromMs, Math.min(totalMs, endMs))
  const crop = cropSamples(wav, fromMs, toMs)
  const range = detectActiveRange(crop.samples, wav.sampleRate, { floorDb, windowMs })
  if (!range) {
    return {
      samples: crop.samples,
      durationMs: Math.round(crop.durationMs),
      cropMs: Math.round(crop.durationMs),
      trimmedLeadingMs: 0,
      trimmedTrailingMs: 0
    }
  }
  const pad = Math.round((padMs / 1000) * wav.sampleRate) * channels
  const from = Math.max(0, range.from - pad)
  const to = Math.min(crop.samples.length, range.to + pad)
  const samples = crop.samples.slice(from, to)
  return {
    samples,
    durationMs: Math.round((samples.length / channels / wav.sampleRate) * 1000),
    cropMs: Math.round(crop.durationMs),
    trimmedLeadingMs: Math.round((from / channels / wav.sampleRate) * 1000),
    trimmedTrailingMs: Math.round(((crop.samples.length - to) / channels / wav.sampleRate) * 1000)
  }
}

/** ffmpeg：16-bit 24kHz mono WAV → Ogg Opus 24kbps */
export function encodeOpus(ffmpeg, wavBuffer) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'wav',
      '-i',
      'pipe:0',
      '-ac',
      '1',
      '-ar',
      '24000',
      '-c:a',
      'libopus',
      '-b:a',
      '24k',
      '-application',
      'audio',
      '-frame_duration',
      '20',
      '-map_metadata',
      '-1',
      '-fflags',
      '+bitexact',
      '-f',
      'ogg',
      'pipe:1'
    ])
    const chunks = []
    const errs = []
    child.stdout.on('data', (c) => chunks.push(c))
    child.stderr.on('data', (c) => errs.push(c))
    child.on('error', (e) => reject(new Error(`ffmpeg 启动失败：${e.message}`)))
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg 退出 ${code}：${Buffer.concat(errs).toString().slice(0, 300)}`))
      if (!chunks.length) return reject(new Error('ffmpeg 没有输出'))
      resolve(Buffer.concat(chunks))
    })
    child.stdin.end(wavBuffer)
  })
}

/** 从 words/wtimes/wdurations 里裁出目标词，返回 WAV 与统计（GPU 返回整批时按 span 逐词裁） */
export function cropWord(wav, words, wtimes, wdurations, lemma, margin = 40) {
  const span = findWordSpan(words ?? [], lemma)
  if (!span) return null
  const startMs = Math.max(0, wtimes[span.start] - margin)
  const endMs = wtimes[span.end] + wdurations[span.end] + margin
  const crop = cropSamples(wav, startMs, endMs)
  const trimmed = trimSilence(crop.samples, wav.sampleRate)
  const normalized = normalizeGain(trimmed.samples)
  return {
    samples: normalized.samples,
    sampleRate: wav.sampleRate,
    durationMs: Math.round((normalized.samples.length / wav.sampleRate) * 1000),
    cropMs: Math.round(crop.durationMs),
    trimmedLeadingMs: trimmed.trimmedLeadingMs,
    trimmedTrailingMs: trimmed.trimmedTrailingMs,
    gainDb: normalized.gainDb,
    peakDb: normalized.peakDb,
    rmsDb: normalized.rmsDb,
    span
  }
}

/** 进度文件：scripts/.cache/dict-audio/<voice>-<dtype>/progress*.jsonl */
export function progressPaths(cacheRoot, voice, dtype) {
  const dir = join(cacheRoot, `${voice}-${dtype}`)
  return {
    dir,
    opusDir: join(dir, 'opus'),
    progressPrefix: join(dir, 'progress')
  }
}

export function loadProgress(prefix) {
  const done = new Map()
  const dir = dirname(prefix)
  if (!existsSync(dir)) return done
  // 载句 B + 能量边界裁切（cropV=2）的行才算最新；更早的音频一律重跑
  const weight = (r) =>
    !r.ok ? 0 : r.cropV === 2 ? 5 : r.carrier === 'B' ? 4 : r.kind === 'text' ? 3 : r.kind === 'phonetic' ? 2 : 1
  for (const f of readdirSync(dir)) {
    if (!f.startsWith(basename(prefix) + '-') || !f.endsWith('.jsonl')) continue
    let text = ''
    try {
      text = readFileSync(join(dir, f), 'utf8')
    } catch {
      continue
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const row = JSON.parse(line)
        if (!row?.word) continue
        const prev = done.get(row.word)
        if (!prev || weight(row) >= weight(prev)) done.set(row.word, row)      } catch {
        /* 坏行忽略 */
      }
    }
  }
  return done
}

export function appendProgress(file, row) {
  appendFileSync(file, JSON.stringify(row) + '\n')
}

/** 单个进度行：成功时带 key（Opus 文件名）、时长、电平等 */
export function makeRow({ word, key, rank, plan, durationMs, bytes, cropMs, trimmed, normalized, synthMs, voice, dtype, extra }) {
  return {
    word,
    key,
    rank: rank ?? null,
    kind: plan.kind,
    ipa: plan.ipa,
    phonemes: plan.phonemes,
    dropped: plan.dropped,
    synthMs: Math.round(synthMs),
    durationMs,
    bytes,
    cropMs,
    trimmedLeadingMs: trimmed.trimmedLeadingMs,
    trimmedTrailingMs: trimmed.trimmedTrailingMs,
    gainDb: Number((normalized.gainDb ?? 0).toFixed(1)),
    peakDb: Number((normalized.peakDb ?? 0).toFixed(1)),
    rmsDb: Number((normalized.rmsDb ?? 0).toFixed(1)),
    voice,
    dtype,
    ...extra
  }
}
