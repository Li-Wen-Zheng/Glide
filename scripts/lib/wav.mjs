// 极小的 WAV 工具：头解析 / 编码 / 裁切 / 电平
//
// M0（headtts-spike.mjs）与 M3（build-dict-audio.mjs）都要「用时间戳把词从载句里裁出来」，
// 所以这里只做 16-bit PCM 的最小实现，不引第三方库，也不依赖 ffmpeg（ffmpeg 只在压缩 Opus 时用）。
// 输入输出都是 mono 24kHz，但解析保留 channels/sampleRate，避免把立体声当单声道裁。

/** @typedef {{ sampleRate:number, channels:number, bitsPerSample:number, samples:Int16Array, dataBytes:number, chunkCount:number }} Wav */

/** 解析 16-bit PCM WAV */
export function decodeWav(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('不是 WAV（缺 RIFF/WAVE）')
  }
  let offset = 12
  let fmt = null
  let data = null
  let chunkCount = 0
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ') {
      fmt = {
        audioFormat: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bitsPerSample: buf.readUInt16LE(body + 14)
      }
    } else if (id === 'data') {
      data = buf.subarray(body, Math.min(body + size, buf.length))
    }
    chunkCount++
    offset = body + size + (size % 2) // 块按偶数字节对齐
    if (!id || size < 0) break
  }
  if (!fmt) throw new Error('WAV 缺 fmt 块')
  if (!data) throw new Error('WAV 缺 data 块')
  if (fmt.bitsPerSample !== 16) throw new Error(`只支持 16-bit PCM，实际 ${fmt.bitsPerSample}-bit`)
  if (fmt.audioFormat !== 1) throw new Error(`只支持 PCM，实际 format=${fmt.audioFormat}`)
  const samples = new Int16Array(data.buffer, data.byteOffset, Math.floor(data.length / 2))
  return { sampleRate: fmt.sampleRate, channels: fmt.channels, bitsPerSample: 16, samples, dataBytes: data.length, chunkCount }
}

/** 编码 16-bit PCM WAV */
export function encodeWav(samples, sampleRate, channels = 1) {
  const dataBytes = samples.length * 2
  const buf = Buffer.alloc(44 + dataBytes)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + dataBytes, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(channels, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * channels * 2, 28)
  buf.writeUInt16LE(channels * 2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(dataBytes, 40)
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(samples[i], 44 + i * 2)
  return buf
}

export const msToSamples = (ms, sampleRate) => Math.round((ms / 1000) * sampleRate)
export const samplesToMs = (n, sampleRate) => (n / sampleRate) * 1000

/** 按毫秒裁切（越界自动夹紧），返回新的 Int16Array */
export function cropSamples(wav, startMs, endMs) {
  const ch = wav.channels
  const totalFrames = Math.floor(wav.samples.length / ch)
  const from = Math.max(0, Math.min(totalFrames, msToSamples(startMs, wav.sampleRate)))
  const to = Math.max(from, Math.min(totalFrames, msToSamples(endMs, wav.sampleRate)))
  const out = new Int16Array((to - from) * ch)
  out.set(wav.samples.subarray(from * ch, to * ch))
  return { samples: out, startFrame: from, endFrame: to, durationMs: samplesToMs(to - from, wav.sampleRate) }
}

/** 峰值 dBFS（-Infinity 表示静音） */
export function peakDbfs(samples) {
  let peak = 0
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i])
    if (v > peak) peak = v
  }
  return peak === 0 ? -Infinity : 20 * Math.log10(peak / 32768)
}

/** RMS dBFS（整段/指定区间） */
export function rmsDbfs(samples) {
  if (!samples.length) return -Infinity
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  const rms = Math.sqrt(sum / samples.length)
  return rms === 0 ? -Infinity : 20 * Math.log10(rms / 32768)
}

/**
 * 数开头/结尾的静音时长（按 5ms 窗口、相对峰值的阈值判断）。
 * 用来发现「裁切后仍带前赘音」或「尾音被切掉」。
 */
export function silenceEdges(samples, sampleRate, { thresholdDb = -45, windowMs = 5 } = {}) {
  if (!samples.length) return { leadingMs: 0, trailingMs: 0 }
  const peak = peakDbfs(samples)
  const floor = peak + thresholdDb // 相对峰值
  const win = Math.max(1, msToSamples(windowMs, sampleRate))
  const isLoud = (start) => {
    let sum = 0
    const end = Math.min(samples.length, start + win)
    for (let i = start; i < end; i++) sum += Math.abs(samples[i])
    const avg = sum / (end - start)
    return avg > 0 && 20 * Math.log10(avg / 32768) > floor
  }
  let first = 0
  while (first < samples.length && !isLoud(first)) first += win
  let last = samples.length - win
  while (last >= 0 && !isLoud(last)) last -= win
  const leadingMs = samplesToMs(Math.min(first, samples.length), sampleRate)
  const trailingMs = samplesToMs(Math.max(0, samples.length - (last + win)), sampleRate)
  return { leadingMs: Math.round(leadingMs * 10) / 10, trailingMs: Math.round(trailingMs * 10) / 10 }
}

/** 词在 words 数组里的下标：按 subtitles/文本归一化匹配，容忍大小写与标点 */
export function findWordIndex(words, target) {
  const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9'’-]/g, '')
  const t = norm(target)
  if (!t) return -1
  const exact = words.findIndex((w) => norm(w) === t)
  if (exact >= 0) return exact
  return words.findIndex((w) => norm(w).includes(t))
}

/**
 * 多词短语（hot dog、ice cream）在 words 里是分开的，返回连续匹配的起止下标。
 * 单字词退化为 start === end。
 */
export function findWordSpan(words, target) {
  const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9'’-]/g, '')
  const parts = String(target ?? '')
    .trim()
    .split(/\s+/)
    .map(norm)
    .filter(Boolean)
  if (!parts.length) return null
  const tokens = words.map(norm)
  for (let i = 0; i + parts.length <= tokens.length; i++) {
    let hit = true
    for (let j = 0; j < parts.length; j++) {
      if (tokens[i + j] !== parts[j]) {
        hit = false
        break
      }
    }
    if (hit) return { start: i, end: i + parts.length - 1 }
  }
  // 复合词再退一步：整串出现在某个 token 里
  const joined = parts.join('')
  const single = tokens.findIndex((t) => t === joined || t.includes(joined))
  return single >= 0 ? { start: single, end: single } : null
}
