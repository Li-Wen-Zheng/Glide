// GPU 合成器 · 渲染层：HeadTTS（WebGPU/fp32）批量合成，主进程负责裁剪与落盘
//
// 单实例时 GPU 有一半时间在等主进程写盘（合成 5.8s / 写盘 4.5s）。这里做两件事：
//   1. 多个 HeadTTS 实例（默认 2 路）共享同一块 GPU，提高利用率；
//   2. 每路「合成下一批」与「提交上一批」重叠，写盘不再阻塞合成。
import { HeadTTS } from '/repo/scripts/.cache/kokoro/headtts/modules/headtts.mjs'

const params = new URLSearchParams(location.search)
const voice = params.get('voice') || 'af_heart'
const batchSize = Number(params.get('batch') || 8)
const dtype = params.get('dtype') || 'fp32'
const streams = Math.max(1, Math.min(4, Number(params.get('streams') || 2)))
const statusEl = document.getElementById('status')
const setStatus = (text) => {
  statusEl.textContent = text
}

const abs = (p) => new URL(p, location.href).href

function createClient() {
  return new HeadTTS({
    endpoints: ['webgpu', 'wasm'],
    languages: ['en-us'],
    voices: [voice],
    workerModule: abs('/repo/scripts/.cache/kokoro/headtts/modules/worker-tts.mjs'),
    transformersModule: abs(
      '/repo/scripts/.cache/kokoro/headtts/node_modules/@huggingface/transformers/dist/transformers.min.js'
    ),
    dictionaryURL: abs('/dict/'),
    voiceURL: abs('/voices/'),
    dtypeWebgpu: dtype === 'fp32' ? 'fp32' : 'fp16',
    dtypeWasm: 'q4',
    splitSentences: false,
    splitLength: 2000,
    trace: 0
  })
}

function buildInput(jobs) {
  const input = []
  for (const job of jobs) {
    input.push('The word is:', { type: 'break', value: 300 })
    input.push(
      job.kind === 'phonetic'
        ? { type: 'phonetic', value: `${job.phonemes} `, subtitles: `${job.lemma} ` }
        : job.lemma
    )
    input.push('.')
  }
  return input
}

function bytesToBase64(bytes) {
  let s = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(s)
}

function writeStr(view, offset, text) {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
}

/** AudioBuffer → 16-bit PCM mono WAV base64（主进程按 WAV 解码） */
function audioBufferToWav(buffer) {
  const channels = buffer.numberOfChannels
  const frames = buffer.length
  const sr = buffer.sampleRate
  const mono = new Float32Array(frames)
  for (let c = 0; c < channels; c++) {
    const data = buffer.getChannelData(c)
    for (let i = 0; i < frames; i++) mono[i] += data[i] / channels
  }
  const bytes = 44 + frames * 2
  const view = new DataView(new ArrayBuffer(bytes))
  writeStr(view, 0, 'RIFF')
  view.setUint32(4, bytes - 8, true)
  writeStr(view, 8, 'WAVE')
  writeStr(view, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sr, true)
  view.setUint32(28, sr * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeStr(view, 36, 'data')
  view.setUint32(40, frames * 2, true)
  let o = 44
  for (let i = 0; i < frames; i++) {
    const s = Math.max(-1, Math.min(1, mono[i]))
    view.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true)
    o += 2
  }
  return bytesToBase64(new Uint8Array(view.buffer))
}

async function toBase64(audio) {
  if (typeof audio === 'string') return audio
  if (typeof AudioBuffer !== 'undefined' && audio instanceof AudioBuffer) return audioBufferToWav(audio)
  if (typeof Blob !== 'undefined' && audio instanceof Blob) {
    return bytesToBase64(new Uint8Array(await audio.arrayBuffer()))
  }
  if (audio instanceof ArrayBuffer) return bytesToBase64(new Uint8Array(audio))
  if (ArrayBuffer.isView(audio)) return bytesToBase64(new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength))
  throw new Error(`未知 audio 类型：${Object.prototype.toString.call(audio)}`)
}

let audioLogged = false

async function audioSegments(messages) {
  const audioMsgs = messages.filter((m) => m.type === 'audio')
  if (audioMsgs.length && !audioLogged) {
    audioLogged = true
    const d = audioMsgs[0].data ?? {}
    const buf = d.audio
    let peak = 0
    let len = 0
    let chans = 0
    if (typeof AudioBuffer !== 'undefined' && buf instanceof AudioBuffer) {
      chans = buf.numberOfChannels
      len = buf.length
      for (let c = 0; c < chans; c++) {
        const ch = buf.getChannelData(c)
        for (let i = 0; i < ch.length; i++) peak = Math.max(peak, Math.abs(ch[i]))
      }
    }
    await window.gpuSynth.log(
      `audio sr=${buf?.sampleRate} ch=${chans} len=${len} peak=${peak.toFixed(3)} enc=${d.audioEncoding}`
    )
  }
  return Promise.all(
    audioMsgs.map(async (m) => ({
      audio: await toBase64(m.data.audio),
      words: m.data.words,
      wtimes: m.data.wtimes,
      wdurations: m.data.wdurations
    }))
  )
}

async function main() {
  setStatus(`连接 ${streams} 路 HeadTTS（WebGPU）…`)
  const clients = []
  for (let i = 0; i < streams; i++) {
    const client = createClient()
    await client.connect()
    client.setup({ voice, language: 'en-us', speed: 1, audioEncoding: 'wav' })
    clients.push(client)
  }
  await window.gpuSynth.log(`${clients.length} 路就绪`)

  let total = 0
  let batchNo = 0
  let lastT = performance.now()
  const errors = []

  const worker = async (client, streamId) => {
    // 上一批的写盘 promise：合成下一批时它还在跑，避免 GPU 等 ffmpeg
    let inflight = Promise.resolve()
    for (;;) {
      if (errors.length) return
      const { batchId, jobs, remaining } = await window.gpuSynth.next(batchSize)
      if (!jobs.length) {
        await inflight
        return
      }
      const t0 = performance.now()
      const messages = await client.synthesize({ input: buildInput(jobs) })
      const tSynth = performance.now() - t0
      const ttsError = messages.find((m) => m.type === 'error')
      if (ttsError) throw new Error(`TTS 错误：${JSON.stringify(ttsError.data)}`)
      const segments = await audioSegments(messages)
      if (!segments.length) throw new Error('没有音频返回')

      await inflight
      const tCommit0 = performance.now()
      inflight = window.gpuSynth
        .commit(batchId, segments)
        .then(() => {
          if (batchNo < 6) {
            void window.gpuSynth.log(
              `stream${streamId} batch#${batchNo} synth=${Math.round(tSynth)}ms commit=${Math.round(performance.now() - tCommit0)}ms`
            )
          }
        })
        .catch((error) => {
          void window.gpuSynth.log(`commit 失败：${error?.message ?? error}`)
        })

      batchNo += 1
      total += jobs.length
      const now = performance.now()
      if (total % 160 < jobs.length) {
        lastT = now
        void window.gpuSynth.log(`渲染层：${total} 词，剩余 ${remaining}`)
      }
      setStatus(`已送 ${total} 词，剩余 ${remaining}`)
    }
  }

  try {
    await Promise.all(clients.map((client, i) => worker(client, i)))
  } catch (error) {
    errors.push(error)
    throw error
  }
  const result = await window.gpuSynth.finish()
  setStatus(`完成：成功 ${result.wrote}，失败 ${result.failed}`)
}

main().catch((error) => {
  const text = error?.stack || String(error)
  setStatus(`出错：${text}`)
  void window.gpuSynth.log(`fatal: ${text}`)
  void window.gpuSynth.finish()
})
