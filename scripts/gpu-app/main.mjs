// GPU 词包合成器 · Electron 主进程
//
// 隐藏窗口加载 HeadTTS（WebGPU/fp16），批量把词合成成 WAV 交给这里；
// 主进程负责裁词、削静音、响度、Opus 与断点，产物格式与 CPU 脚本完全一致，
// 因此两边可以同时跑不同 --shard，最后用 build-dict-audio.mjs --assemble-only 统一建库。
//
// 用法（由 run-gpu-synth.mjs 拼命令，也可直接）：
//   electron.exe scripts/gpu-app --shard 2/2 --voice af_heart --dtype fp16 --batch 8
//
// 关键点：
//   - 模型请求走 huggingface.co，这里用 webRequest 重定向到本地静态服务（M0 验证过）；
//   - 一句载句 = "The word is:" + 300ms break + 词 + "."，批内靠 break 空 token 分段；
//   - 进度写 progress-gpu.jsonl，与 CPU 的分片文件同目录、同字段。

import { app, BrowserWindow, ipcMain, session } from 'electron'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { join, extname, resolve, sep, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import {
  decodeWav,
  encodeWav,
  cropWordWindow,
  normalizeGain,
  encodeOpus,
  planFor,
  progressPaths,
  loadProgress,
  appendProgress,
  sha1
} from '../lib/dict-audio-core.mjs'

const require = createRequire(import.meta.url)
const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..', '..')
const KOKORO = join(ROOT, 'scripts', '.cache', 'kokoro')
const AUDIO_CACHE = join(ROOT, 'scripts', '.cache', 'dict-audio')
const DICT_DIR = join(ROOT, 'resources', 'dict')
const ENCODE_TMP = join(ROOT, '.tmp', 'gpu-encode')

const log = (...a) => console.log('[gpu]', ...a)
const warn = (...a) => console.warn('[gpu]', ...a)

/** 一批词一次 ffmpeg：16 个进程启动开销比 16 次编码还贵，合并成一条命令 */
function encodeOpusBatch(wavBuffers, tempDir) {
  return new Promise((resolve, reject) => {
    const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const inputs = wavBuffers.map((buf, i) => {
      const file = join(tempDir, `${stamp}-${i}.wav`)
      writeFileSync(file, buf)
      return file
    })
    const outputs = inputs.map((_, i) => join(tempDir, `${stamp}-${i}.opus`))
    const args = ['-hide_banner', '-loglevel', 'error', '-y']
    for (const file of inputs) args.push('-i', file)
    for (let i = 0; i < outputs.length; i++) {
      args.push(
        '-map', `${i}:a`,
        '-ac', '1', '-ar', '24000',
        '-c:a', 'libopus', '-b:a', '24k', '-application', 'audio', '-frame_duration', '20',
        '-map_metadata', '-1', '-fflags', '+bitexact',
        '-f', 'ogg', outputs[i]
      )
    }
    const child = spawn(ffmpeg, args)
    const errs = []
    child.stderr.on('data', (c) => errs.push(c))
    child.on('error', (e) => reject(new Error(`ffmpeg 启动失败：${e.message}`)))
    child.on('close', (code) => {
      for (const f of inputs) rmSync(f, { force: true })
      if (code !== 0) {
        for (const f of outputs) rmSync(f, { force: true })
        return reject(new Error(`ffmpeg 批量退出 ${code}：${Buffer.concat(errs).toString().slice(0, 300)}`))
      }
      try {
        const out = outputs.map((f) => {
          const buf = readFileSync(f)
          rmSync(f, { force: true })
          return buf
        })
        resolve(out)
      } catch (error) {
        reject(error)
      }
    })
  })
}

// ---------------------------------------------------------------- 参数

function parseArgs(argv) {
  const args = {
    voice: 'af_heart',
    dtype: 'fp32',
    batch: 8,
    streams: 2,
    margin: 150,
    port: 8910,
    limit: 0,
    minRank: 0,
    maxRank: 0,
    shardIndex: 0,
    shardCount: 1,
    shardIndexes: null,
    dict: ''
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--voice') args.voice = argv[++i]
    else if (a === '--dtype') args.dtype = argv[++i]
    else if (a === '--batch') args.batch = Math.max(1, Number(argv[++i]))
    else if (a === '--streams') args.streams = Math.max(1, Math.min(4, Number(argv[++i])))
    else if (a === '--margin') args.margin = Number(argv[++i])
    else if (a === '--port') args.port = Number(argv[++i])
    else if (a === '--limit') args.limit = Number(argv[++i])
    else if (a === '--min-rank') args.minRank = Number(argv[++i])
    else if (a === '--max-rank') args.maxRank = Number(argv[++i])
    else if (a === '--dict') args.dict = argv[++i]
    else if (a === '--shard') {
      const [spec, sn] = String(argv[++i] ?? '').split('/').map((v) => v.trim())
      const count = Number(sn)
      const idxs = String(spec ?? '')
        .split(',')
        .map((v) => Number(v.trim()))
        .filter((v) => Number.isInteger(v) && v >= 1 && v <= count)
      if (!count || !idxs.length) throw new Error('--shard 用 1/2 或 1,2,3/5 写法')
      args.shardCount = count
      args.shardIndex = idxs[0] - 1
      args.shardIndexes = new Set(idxs.map((v) => v - 1))
    }
  }
  return args
}

const args = parseArgs(process.argv.slice(1))

// ---------------------------------------------------------------- 词库 / 进度

function pickDictFile() {
  if (args.dict) return args.dict
  const files = existsSync(DICT_DIR)
    ? readdirSync(DICT_DIR).filter((f) => /^dict_v\d+\.\d+\.\d+\.db$/.test(f))
    : []
  files.sort((a, b) => {
    const na = a.match(/\d+\.\d+\.\d+/)[0].split('.').map(Number)
    const nb = b.match(/\d+\.\d+\.\d+/)[0].split('.').map(Number)
    return nb[0] - na[0] || nb[1] - na[1] || nb[2] - na[2]
  })
  if (!files.length) throw new Error('resources/dict 下没有 dict_v*.db')
  return join(DICT_DIR, files[0])
}

function readEntries(file) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return db
      .prepare('SELECT lemma, phonetic_us, phonetic_uk, freq_rank FROM dict_entry ORDER BY freq_rank IS NULL, freq_rank, lemma')
      .all()
      .map((r) => ({ lemma: r.lemma, us: r.phonetic_us, uk: r.phonetic_uk, rank: r.freq_rank }))
  } finally {
    db.close()
  }
}

// ---------------------------------------------------------------- 静态服务

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.bin': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
  '.css': 'text/css; charset=utf-8'
}

function safeJoin(root, rel) {
  const p = resolve(root, '.' + sep + decodeURIComponent(rel))
  return p.startsWith(resolve(root) + sep) ? p : null
}

async function serveFile(res, file) {
  try {
    const buf = await readFile(file)
    res.writeHead(200, {
      'content-type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'access-control-allow-origin': '*',
      'cache-control': 'no-store'
    })
    res.end(buf)
  } catch {
    res.writeHead(404, { 'access-control-allow-origin': '*' })
    res.end('not found')
  }
}

function startStatic(port) {
  const server = createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET,POST,OPTIONS'
      })
      res.end()
      return
    }
    const path = decodeURIComponent(url.pathname)
    if (path.startsWith('/model/')) {
      const p = safeJoin(join(KOKORO, 'models', args.dtype), path.slice('/model/'.length))
      return void (p ? serveFile(res, p) : notFound(res))
    }
    if (path.startsWith('/voices/')) {
      const p = safeJoin(join(KOKORO, 'voices'), path.slice('/voices/'.length))
      return void (p ? serveFile(res, p) : notFound(res))
    }
    if (path.startsWith('/dict/')) {
      const p = safeJoin(join(KOKORO, 'headtts', 'dictionaries'), path.slice('/dict/'.length))
      return void (p ? serveFile(res, p) : notFound(res))
    }
    if (path.startsWith('/repo/')) {
      const p = safeJoin(ROOT, path.slice('/repo/'.length))
      return void (p ? serveFile(res, p) : notFound(res))
    }
    notFound(res)
  })
  return new Promise((resolvePort, reject) => {
    const tryPort = (p, left) => {
      server.once('error', (err) => {
        if (err.code === 'EADDRINUSE' && left > 0) tryPort(p + 1, left - 1)
        else reject(err)
      })
      server.listen(p, '127.0.0.1', () => resolvePort({ server, port: p }))
    }
    tryPort(port, 20)
  })
}

function notFound(res) {
  res.writeHead(404, { 'access-control-allow-origin': '*' })
  res.end('not found')
}

// ---------------------------------------------------------------- 任务与提交

let todo = []
let cursor = 0
let batchSeq = 0
const batches = new Map()
const paths = progressPaths(AUDIO_CACHE, args.voice, args.dtype)
const ffmpeg = (() => {
  try {
    const p = require('ffmpeg-static')
    return typeof p === 'string' ? p : p?.default
  } catch {
    return process.env.FFMPEG_PATH || 'ffmpeg'
  }
})()

let done = new Map()
let wrote = 0
let failedCount = 0
let lastLogWrote = 0
let segmentsDebugged = false
const startedAt = Date.now()

function nextBatch(n) {
  const jobs = []
  while (cursor < todo.length && jobs.length < n) {
    const entry = todo[cursor++]
    const plan = planFor(entry.lemma, entry.us, entry.uk)
    jobs.push({ lemma: entry.lemma, rank: entry.rank ?? null, kind: plan.kind, ipa: plan.ipa, phonemes: plan.phonemes })
  }
  if (!jobs.length) return { batchId: 0, jobs, remaining: 0 }
  const batchId = ++batchSeq
  batches.set(batchId, jobs)
  return { batchId, jobs, remaining: todo.length - cursor }
}

/** 从整批 words 里按 break 空 token 切出每个词的时间区间 */
function parseSpans(words) {
  const spans = []
  for (let i = 0; i < words.length; i++) {
    const t = String(words[i] ?? '').trim()
    if (t !== '') continue
    // break 后面一直到下一个 "." 就是目标词
    let end = i + 1
    while (end < words.length && String(words[end] ?? '').trim() !== '.') end++
    if (end > i + 1 && end < words.length) spans.push({ start: i + 1, end: end - 1 })
    i = end
  }
  return spans
}

async function commitBatch(batchId, segments) {
  const jobs = batches.get(batchId)
  if (!jobs) return { processed: 0, failed: 0 }
  batches.delete(batchId)
  let jobIndex = 0
  const rows = []
  const pending = []
  const batchStarted = performance.now()
  for (const seg of segments) {
    if (jobIndex >= jobs.length) break
    let wav
    try {
      wav = decodeWav(Buffer.from(seg.audio, 'base64'))
    } catch (error) {
      warn('解码 WAV 失败', error.message)
      continue
    }
    const spans = parseSpans(seg.words ?? [])
    if (!segmentsDebugged) {
      segmentsDebugged = true
      log(`首段 sr=${wav.sampleRate} dur=${(wav.samples.length / wav.sampleRate).toFixed(2)}s words=${(seg.words ?? []).length}`)
    }
    if (!spans.length) {
      warn('本段没有 break 分段，words=', JSON.stringify((seg.words ?? []).map((w) => String(w).trim())))
    }
    for (const span of spans) {
      if (jobIndex >= jobs.length) break
      const job = jobs[jobIndex++]
      try {
        // 时间戳偏晚 60–100ms，窗口放宽到 ±margin（默认 150ms），窗口内用能量边界收紧
        const startMs = seg.wtimes[span.start] - args.margin
        const endMs = seg.wtimes[span.end] + seg.wdurations[span.end] + args.margin
        const cropped = cropWordWindow(wav, startMs, endMs)
        if (cropped.samples.length < wav.sampleRate * 0.06) throw new Error('裁切后不足 60ms')
        const normalized = normalizeGain(cropped.samples)
        pending.push({ job, crop: cropped, trimmed: cropped, normalized, rate: wav.sampleRate })
      } catch (error) {
        warn(`✗ ${job.lemma}：${error.message}`)
        rows.push({ word: job.lemma, ok: false, error: error.message, kind: 'error', voice: args.voice, dtype: args.dtype })
      }
    }
  }
  // 没轮到区间的（段数不足）按失败记，后续可重跑
  while (jobIndex < jobs.length) {
    const job = jobs[jobIndex++]
    rows.push({ word: job.lemma, ok: false, error: '批内未定位到词', kind: 'error', voice: args.voice, dtype: args.dtype })
  }

  // Opus 编码：整批一次 ffmpeg（把 16 次进程启动压成 1 次），失败再逐词回退
  if (pending.length) {
    let opusBuffers = []
    try {
      opusBuffers = await encodeOpusBatch(
        pending.map((item) => encodeWav(item.normalized.samples, item.rate, 1)),
        ENCODE_TMP
      )
    } catch (error) {
      warn(`批量编码失败，逐词回退：${error.message}`)
      for (const item of pending) {
        try {
          opusBuffers.push(await encodeOpus(ffmpeg, encodeWav(item.normalized.samples, item.rate, 1)))
        } catch (err) {
          warn(`✗ ${item.job.lemma}：${err.message}`)
          opusBuffers.push(null)
        }
      }
    }
    for (let i = 0; i < pending.length; i++) {
      const item = pending[i]
      const { job } = item
      const opus = opusBuffers[i]
      if (!opus) {
        rows.push({ word: job.lemma, ok: false, error: 'Opus 编码失败', kind: 'error', voice: args.voice, dtype: args.dtype })
        continue
      }
      const key = sha1([job.lemma, job.phonemes, args.voice, args.dtype].join('\u0000'))
      await writeFile(join(paths.opusDir, `${key}.opus`), opus)
      rows.push({
        word: job.lemma,
        key,
        rank: job.rank,
    kind: job.kind,
    carrier: 'B',
    cropV: 2,
        ipa: job.ipa,
        phonemes: job.phonemes,
        dropped: [],
        synthMs: 0,
        durationMs: Math.round((item.normalized.samples.length / item.rate) * 1000),
        bytes: opus.length,
        cropMs: Math.round(item.crop.durationMs),
        trimmedLeadingMs: item.trimmed.trimmedLeadingMs,
        trimmedTrailingMs: item.trimmed.trimmedTrailingMs,
        gainDb: Number(item.normalized.gainDb.toFixed(1)),
        peakDb: Number(item.normalized.peakDb.toFixed(1)),
        rmsDb: Number(item.normalized.rmsDb.toFixed(1)),
        voice: args.voice,
        dtype: args.dtype,
        ok: true
      })
    }
  }

  const elapsed = performance.now() - batchStarted
  for (const row of rows) {
    row.at = new Date().toISOString()
    appendProgress(`${paths.progressPrefix}-gpu.jsonl`, row)
    done.set(row.word, row)
    if (row.ok) wrote++
    else failedCount++
  }
  if (wrote - lastLogWrote >= 100) {
    lastLogWrote = wrote
    const rate = wrote / ((Date.now() - startedAt) / 1000)
    log(`已写 ${wrote} 词 · ${rate.toFixed(2)} 词/秒 · 本批 ${(elapsed / 1000).toFixed(1)}s · 剩余 ${todo.length - cursor}`)
  }
  return { processed: rows.length, failed: failedCount }
}

// ---------------------------------------------------------------- 启动

const dictFile = pickDictFile()
const entries = readEntries(dictFile)
done = loadProgress(paths.progressPrefix)
todo = entries.filter((e, idx) => {
  if (args.shardCount > 1) {
    const allowed = args.shardIndexes ?? new Set([args.shardIndex])
    if (!allowed.has(idx % args.shardCount)) return false
  }
  if (args.minRank && (e.rank == null || e.rank < args.minRank)) return false
  if (args.maxRank && (e.rank == null || e.rank > args.maxRank)) return false
  // 只有「载句 B + 文本 G2P + 能量边界裁切（cropV=2）」的行才算完成
  const prev = done.get(e.lemma)
  return !(prev?.ok && prev.kind === 'text' && prev.carrier === 'B' && prev.cropV === 2)
})
if (args.limit) todo = todo.slice(0, args.limit)
log(`词库 ${dictFile} · 待合成 ${todo.length} 词 · 已完成 ${done.size}`)
if (!todo.length) {
  log('没有待合成的词')
  app.quit()
}

mkdirSync(paths.opusDir, { recursive: true })
mkdirSync(ENCODE_TMP, { recursive: true })

app.whenReady().then(async () => {
  const { server, port } = await startStatic(args.port)
  log(`静态服务 http://127.0.0.1:${port}`)

  // 模型：默认会去 huggingface.co 拉，本地重定向到 /model/*（M0 已验证的做法）
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['https://huggingface.co/*'] }, (details, cb) => {
    const m = details.url.match(/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[^/]+\/(.+)$/)
    cb(m ? { redirectURL: `http://127.0.0.1:${port}/model/${m[1]}` } : {})
  })

  ipcMain.handle('synth:next', (_e, n) => nextBatch(Math.max(1, Math.min(32, Number(n) || args.batch))))
  ipcMain.handle('synth:commit', (_e, batchId, segments) => commitBatch(batchId, segments))
  ipcMain.handle('synth:log', (_e, msg) => void log('renderer:', msg))
  ipcMain.handle('synth:finish', () => {
    log(`结束：成功 ${wrote}，失败 ${failedCount}`)
    server.close()
    setTimeout(() => app.quit(), 100)
    return { wrote, failed: failedCount }
  })

  const win = new BrowserWindow({
    show: false,
    width: 520,
    height: 360,
    webPreferences: {
      preload: join(HERE, 'preload.cjs'),
      contextIsolation: true,
      sandbox: false,
      backgroundThrottling: false
    }
  })
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) warn('renderer console:', message)
  })
  await win.loadURL(
    `http://127.0.0.1:${port}/repo/scripts/gpu-app/index.html?voice=${encodeURIComponent(args.voice)}&batch=${args.batch}&dtype=${encodeURIComponent(args.dtype)}&streams=${args.streams}`
  )
})
