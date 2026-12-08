// M3 · Kokoro 词包构建：词库 → HeadTTS 载句裁词 → 削静音/响度 → Opus → SQLite 词包
//
// 方案见 docs/20 §9。要点：
//   - 音标优先（美式 → 英式），IPA 先归一到 Misaki 音素再喂 HeadTTS；多词短语/无音标走文本 carrier；
//   - 载句 A：`The word is: <phonetic>.`，用返回的 words/wtimes/wdurations 定位目标词并裁切；
//   - 裁完在 JS 里削静音、按响度加增益；ffmpeg 只负责 Opus 编码（构建机用，不进安装包）；
//   - 断点：每词一个 Opus 文件（scripts/.cache/dict-audio/<voice>-<dtype>/opus）＋ 分片 jsonl；
//   - --jobs N 起 N 个 HeadTTS 服务（各自 threads=1）并行，按 freq_rank 轮转分片。
//
// 用法：
//   node scripts/build-dict-audio.mjs --limit 20                 # 先听 20 词
//   node scripts/build-dict-audio.mjs --limit 200 --jobs 4       # 质量抽检
//   node scripts/build-dict-audio.mjs --jobs 6                   # 全量（可反复中断续跑）
//   node scripts/build-dict-audio.mjs --assemble-only            # 只重建 db/manifest/report
//
// 前置：node scripts/fetch-kokoro.mjs；ffmpeg（默认用 ffmpeg-static，或设 FFMPEG_PATH）

import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, rmSync, appendFileSync } from 'node:fs'
import { dirname, join, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import {
  decodeWav,
  encodeWav,
  cropWordWindow,
  findWordSpan,
  planFor,
  buildInput,
  normalizeGain,
  encodeOpus,
  progressPaths,
  loadProgress,
  sha1
} from './lib/dict-audio-core.mjs'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const KOKORO = join(ROOT, 'scripts', '.cache', 'kokoro')
const AUDIO_CACHE = join(ROOT, 'scripts', '.cache', 'dict-audio')
const DICT_DIR = join(ROOT, 'resources', 'dict')

const log = (...a) => console.log(...a)
const warn = (...a) => console.warn(...a)
const fmt = (n, d = 0) => (Number.isFinite(n) ? n.toFixed(d) : '—')
const require = createRequire(import.meta.url)

// ---------------------------------------------------------------- 参数

function parseArgs(argv) {
  const args = {
    dict: '',
    out: join(ROOT, 'resources', 'dict-audio'),
    voice: 'af_heart',
    dtype: 'fp32',
    jobs: 1,
    port: 8890,
    margin: 150,
    limit: 0,
    minRank: 0,
    maxRank: 0,
    ffmpeg: '',
    packVersion: '',
    assembleOnly: false,
    synthOnly: false,
    retryFailed: true,
    shardIndex: 0,
    shardCount: 1,
    shardIndexes: null
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const num = (v) => Number(v)
    if (a === '--dict') args.dict = argv[++i]
    else if (a === '--out') args.out = argv[++i]
    else if (a === '--voice') args.voice = argv[++i]
    else if (a === '--dtype') args.dtype = argv[++i]
    else if (a === '--jobs') args.jobs = Math.max(1, num(argv[++i]))
    else if (a === '--port') args.port = num(argv[++i])
    else if (a === '--margin') args.margin = num(argv[++i])
    else if (a === '--limit') args.limit = Math.max(0, num(argv[++i]))
    else if (a === '--min-rank') args.minRank = Math.max(0, num(argv[++i]))
    else if (a === '--max-rank') args.maxRank = Math.max(0, num(argv[++i]))
    else if (a === '--ffmpeg') args.ffmpeg = argv[++i]
    else if (a === '--pack-version') args.packVersion = argv[++i]
    else if (a === '--assemble-only') args.assembleOnly = true
    else if (a === '--synth-only') args.synthOnly = true
    else if (a === '--no-retry') args.retryFailed = false
    else if (a === '--shard') {
      // --shard 1/2 或 --shard 1,2,3/5：把待合成词按序号取模分片，GPU 与 CPU 并行时互不重复
      const [spec, sn] = String(argv[++i] ?? '').split('/').map((v) => v.trim())
      const count = Number(sn)
      const idxs = String(spec ?? '')
        .split(',')
        .map((v) => Number(v.trim()))
        .filter((v) => Number.isInteger(v) && v >= 1 && v <= count)
      if (!count || count < 1 || !idxs.length) throw new Error('--shard 用 1/2 或 1,2,3/5 这种写法')
      args.shardCount = count
      args.shardIndex = idxs[0] - 1
      args.shardIndexes = new Set(idxs.map((v) => v - 1))
    }
    else if (a === '--help' || a === '-h') {
      log(
        [
          '用法：node scripts/build-dict-audio.mjs [选项]',
          '  --voice af_heart|af_bella|am_fenrir|bf_emma   默认 af_heart',
          '  --dtype fp32|fp16|q8                          默认 fp32（CPU 上 q8 慢 3×）',
          '  --jobs N                                      并行 HeadTTS 服务数（默认 1）',
          '  --limit N                                     只做前 N 词（按 freq_rank）',
          '  --min-rank / --max-rank                       限定 freq_rank 段',
          '  --dict <path>                                 指定词库（默认取版本号最大）',
          '  --margin 150                                  裁词窗口前后放宽 ms（窗口内再按能量收紧）',
          '  --assemble-only                               只重建 db/manifest/report',
          '  --synth-only                                  只合成，不建库',
          '  --shard 1/2                                   只做第 1 片/共 2 片（与 GPU 并行用）',
          '  --ffmpeg <path>                               指定 ffmpeg（默认 ffmpeg-static）'
        ].join('\n')
      )
      process.exit(0)
    } else throw new Error(`未知参数：${a}`)
  }
  return args
}

const args = parseArgs(process.argv.slice(2))

// ---------------------------------------------------------------- 词库

function pickDictFile() {
  if (args.dict) return args.dict
  if (!existsSync(DICT_DIR)) throw new Error(`词库目录不存在：${DICT_DIR}`)
  const files = readdirSync(DICT_DIR)
    .filter((f) => /^dict_v\d+\.\d+\.\d+\.db$/.test(f))
    .sort((a, b) => {
      const na = a.match(/\d+\.\d+\.\d+/)?.[0].split('.').map(Number) ?? [0, 0, 0]
      const nb = b.match(/\d+\.\d+\.\d+/)?.[0].split('.').map(Number) ?? [0, 0, 0]
      return nb[0] - na[0] || nb[1] - na[1] || nb[2] - na[2]
    })
  if (!files.length) throw new Error('resources/dict 下没有 dict_v*.db')
  return join(DICT_DIR, files[0])
}

const dictFile = pickDictFile()

function readEntries() {
  const db = new DatabaseSync(dictFile, { readOnly: true })
  try {
    const rows = db
      .prepare('SELECT lemma, phonetic_us, phonetic_uk, freq_rank FROM dict_entry ORDER BY freq_rank IS NULL, freq_rank, lemma')
      .all()
    return rows.map((r) => ({ lemma: r.lemma, us: r.phonetic_us, uk: r.phonetic_uk, rank: r.freq_rank }))
  } finally {
    db.close()
  }
}

/** 一个词怎么念：有音标走 phonetic，否则文本 G2P */
// ---------------------------------------------------------------- HeadTTS 服务

function modelDir() {
  return join(KOKORO, 'models', args.dtype)
}

function ensureAssets() {
  const missing = []
  if (!existsSync(join(modelDir(), 'onnx'))) missing.push(`模型 ${args.dtype}（scripts/.cache/kokoro/models/${args.dtype}/onnx）`)
  if (!existsSync(join(KOKORO, 'voices', `${args.voice}.bin`))) missing.push(`音色 ${args.voice}`)
  if (!existsSync(join(KOKORO, 'headtts', 'modules', 'headtts-node.mjs'))) missing.push('HeadTTS 包')
  if (!existsSync(join(KOKORO, 'headtts', 'node_modules', 'onnxruntime-node'))) missing.push('HeadTTS 依赖')
  if (missing.length) throw new Error(`资源缺失：${missing.join('、')}\n先跑：node scripts/fetch-kokoro.mjs`)
}

function startServer(shard, port, dir) {
  const configPath = join(dir, `headtts-node-${shard}.json`)
  const logPath = join(dir, `headtts-node-${shard}.log`)
  rmSync(logPath, { force: true })
  writeFileSync(
    configPath,
    JSON.stringify(
      {
        server: { port, websocket: false, rest: true, connectionTimeout: 300000, corsOrigin: '*' },
        tts: {
          threads: 1,
          transformersModule: '@huggingface/transformers',
          model: modelDir(),
          dtype: args.dtype,
          device: 'cpu',
          styleDim: 256,
          frameRate: 40,
          audioSampleRate: 24000,
          languages: ['en-us'],
          dictionaryPath: join(KOKORO, 'headtts', 'dictionaries'),
          voicePath: join(KOKORO, 'voices'),
          voices: [args.voice],
          deltaStart: -10,
          deltaEnd: 10,
          defaults: { voice: args.voice, language: 'en-us', speed: 1, audioEncoding: 'wav' }
        },
        trace: 0
      },
      null,
      2
    ) + '\n'
  )
  const child = spawn(process.execPath, ['modules/headtts-node.mjs', '--config', configPath], {
    cwd: join(KOKORO, 'headtts'),
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const sink = (chunk) => appendFileSync(logPath, chunk.toString())
  child.stdout.on('data', sink)
  child.stderr.on('data', sink)
  return { child, logPath }
}

async function waitForServer(baseUrl, child, timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (child.exitCode !== null) throw new Error(`HeadTTS 服务退出（exit ${child.exitCode}）`)
    try {
      const res = await fetch(`${baseUrl}/v1/hello`, { method: 'POST', signal: AbortSignal.timeout(2000) })
      if (res.ok) return Date.now() - started
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error(`HeadTTS 服务 ${timeoutMs}ms 内没起来`)
}

async function postSynthesize(baseUrl, body, timeoutMs = 300000) {
  const started = performance.now()
  const res = await fetch(`${baseUrl}/v1/synthesize`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`HTTP ${res.status}：${text.slice(0, 300)}`)
  const json = JSON.parse(text)
  if (json.error) throw new Error(json.error)
  return { json, elapsed: performance.now() - started }
}

// ---------------------------------------------------------------- 音频处理

function resolveFfmpeg() {
  if (args.ffmpeg) return args.ffmpeg
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH
  try {
    // ffmpeg-static 是 devDependency，只在构建机用；打包产物不携带
    const mod = require('ffmpeg-static')
    const p = typeof mod === 'string' ? mod : mod?.default
    if (p && existsSync(p)) return p
  } catch {
    /* 没装就往下走 */
  }
  return 'ffmpeg'
}

function cachePaths() {
  return progressPaths(AUDIO_CACHE, args.voice, args.dtype)
}

// ---------------------------------------------------------------- 合成

async function synthWord(ffmpeg, baseUrl, entry, margin) {
  const plan = planFor(entry.lemma, entry.us, entry.uk)
  let row = await synthOnce(ffmpeg, baseUrl, entry, plan, margin)
  // 个别短词（实测「i」）用 phonetic 输入时时间戳只有 ~70ms 且是静音，
  // 走文本 G2P 反而完整；裁切后不足 100ms 就再试一次文本载句，取长的那个。
  if (row.durationMs < 100 && plan.kind === 'phonetic') {
    const textPlan = { kind: 'text', ipa: plan.ipa, phonemes: '', dropped: [] }
    const fallback = await synthOnce(ffmpeg, baseUrl, entry, textPlan, margin)
    fallback.fallbackFromMs = row.durationMs
    if (fallback.durationMs > row.durationMs) row = fallback
  }
  if (row.durationMs < 60) {
    row.ok = false
    row.error = `裁切后仅 ${row.durationMs}ms`
  }
  return row
}

async function synthOnce(ffmpeg, baseUrl, entry, plan, margin) {
  const { json, elapsed } = await postSynthesize(baseUrl, {
    input: buildInput(entry.lemma, plan),
    voice: args.voice,
    language: 'en-us',
    speed: 1,
    audioEncoding: 'wav'
  })
  const wav = decodeWav(Buffer.from(json.audio, 'base64'))
  const span = findWordSpan(json.words ?? [], entry.lemma)
  if (!span) throw new Error(`未在 words 定位到目标词（${JSON.stringify(json.words ?? []).slice(0, 200)}）`)

  // 时间戳偏晚 60–100ms，窗口放宽到 ±margin（默认 150ms），窗口内用能量边界收紧
  const startMs = json.wtimes[span.start] - margin
  const endMs = json.wtimes[span.end] + json.wdurations[span.end] + margin
  const cropped = cropWordWindow(wav, startMs, endMs)
  const normalized = normalizeGain(cropped.samples)
  const opus = await encodeOpus(ffmpeg, encodeWav(normalized.samples, wav.sampleRate, 1))

  const durationMs = cropped.durationMs
  if (durationMs < 60) {
    warn(
      `[audio] ${entry.lemma} 裁切异常 ${durationMs}ms words=${JSON.stringify(json.words)} ` +
        `wtimes=${JSON.stringify(json.wtimes)} wdurations=${JSON.stringify(json.wdurations)} span=${JSON.stringify(span)}`
    )
  }
  const key = sha1([entry.lemma, plan.phonemes, args.voice, args.dtype].join('\u0000'))
  const { opusDir } = cachePaths()
  writeFileSync(join(opusDir, `${key}.opus`), opus)
  return {
    word: entry.lemma,
    key,
    rank: entry.rank ?? null,
    kind: plan.kind,
    carrier: 'B',
    cropV: 2,
    ipa: plan.ipa,
    phonemes: plan.phonemes,
    dropped: plan.dropped,
    synthMs: Math.round(elapsed),
    durationMs,
    bytes: opus.length,
    cropMs: cropped.cropMs,
    trimmedLeadingMs: cropped.trimmedLeadingMs,
    trimmedTrailingMs: cropped.trimmedTrailingMs,
    gainDb: Number(fmt(normalized.gainDb, 1)),
    peakDb: Number(fmt(normalized.peakDb, 1)),
    rmsDb: Number(fmt(normalized.rmsDb, 1)),
    voice: args.voice,
    dtype: args.dtype
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function runWorker(shard, jobs, list, done, ffmpeg, paths) {
  const port = args.port + shard
  const baseUrl = `http://127.0.0.1:${port}`
  const progressFile = `${paths.progressPrefix}-${shard}.jsonl`
  log(`[worker ${shard}] 分到 ${list.length} 词，端口 ${port}`)
  const server = startServer(shard, port, paths.dir)
  let stopping = false
  const stop = () => {
    if (stopping) return
    stopping = true
    try {
      server.child.kill()
    } catch {
      /* ignore */
    }
  }
  const onSignal = () => {
    stop()
    process.exit(130)
  }
  process.once('SIGINT', onSignal)

  try {
    await waitForServer(baseUrl, server.child)
    // 预热：首个请求含模型加载，别算进统计
    const warm = await postSynthesize(baseUrl, { input: 'Warm up.', voice: args.voice, language: 'en-us', speed: 1, audioEncoding: 'wav' })
    log(`[worker ${shard}] 就绪（预热 ${Math.round(warm.elapsed)}ms）`)

    let ok = 0
    let fail = 0
    for (const entry of list) {
      if (done.has(entry.lemma)) {
        const prev = done.get(entry.lemma)
        if (prev.ok || !args.retryFailed) continue
      }
      let row = null
      for (let attempt = 0; attempt < 2 && !row; attempt++) {
        try {
          row = await synthWord(ffmpeg, baseUrl, entry, args.margin)
        } catch (error) {
          if (attempt === 1) {
            row = {
              word: entry.lemma,
              ok: false,
              error: error.message,
              kind: 'error',
              voice: args.voice,
              dtype: args.dtype,
              rank: entry.rank ?? null
            }
          } else {
            await sleep(400)
          }
        }
      }
      if (row) {
        row.ok = row.ok !== false
        row.at = new Date().toISOString()
        appendFileSync(progressFile, JSON.stringify(row) + '\n')
        done.set(row.word, row)
        if (row.ok) {
          ok++
          if (ok % 200 === 0) log(`[worker ${shard}] ${ok} 词完成（${row.word} ${row.durationMs}ms）`)
        } else {
          fail++
          warn(`[worker ${shard}] ✗ ${entry.lemma}：${row.error}`)
        }
      }
    }
    log(`[worker ${shard}] 结束：成功 ${ok}，失败 ${fail}`)
  } finally {
    process.removeListener('SIGINT', onSignal)
    stop()
  }
}

// ---------------------------------------------------------------- 建库

const VERSION_RE = /v\d+\.\d+\.\d+/

function dictVersionOf(file) {
  return basename(file).match(VERSION_RE)?.[0] ?? 'v0.3.0'
}

function writePack(done) {
  const dictVersion = dictVersionOf(dictFile)
  const packVersion = args.packVersion || dictVersion
  const entries = readEntries()
  const selected = entries.filter((e) => {
    if (args.minRank && (e.rank == null || e.rank < args.minRank)) return false
    if (args.maxRank && (e.rank == null || e.rank > args.maxRank)) return false
    return true
  })

  const rows = []
  const missing = []
  const failed = []
  for (const e of selected) {
    const p = done.get(e.lemma)
    if (!p) {
      missing.push(e.lemma)
      continue
    }
    if (!p.ok) {
      failed.push({ word: e.lemma, error: p.error ?? '' })
      continue
    }
    const file = join(cachePaths().opusDir, `${p.key}.opus`)
    if (!existsSync(file)) {
      missing.push(e.lemma)
      continue
    }
    rows.push({ ...p, opus: readFileSync(file) })
  }

  mkdirSync(args.out, { recursive: true })
  const dbFile = join(args.out, `dict_audio_${packVersion}.db`)
  rmSync(dbFile, { force: true })
  const db = new DatabaseSync(dbFile)
  try {
    db.exec('PRAGMA journal_mode = OFF')
    db.exec('PRAGMA synchronous = OFF')
    db.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE audio (
        word        TEXT PRIMARY KEY,
        opus        BLOB NOT NULL,
        mime        TEXT NOT NULL,
        duration_ms INTEGER NOT NULL,
        phonetic    TEXT,
        voice       TEXT NOT NULL,
        engine      TEXT NOT NULL,
        license     TEXT NOT NULL
      );
    `)
    const insA = db.prepare('INSERT OR REPLACE INTO audio (word, opus, mime, duration_ms, phonetic, voice, engine, license) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    db.exec('BEGIN')
    for (const r of rows) {
      insA.run(r.word, r.opus, 'audio/ogg', r.durationMs, r.phonemes || r.ipa || null, args.voice, 'kokoro-82m', 'Apache-2.0')
    }
    const bytes = db.prepare('SELECT coalesce(sum(length(opus)), 0) AS b FROM audio').get().b
    const meta = {
      format: 'glide-dict-audio',
      pack_version: packVersion,
      dict_version: dictVersion,
      engine: 'kokoro-82m-onnx',
      engine_package: 'headtts@1.4.0',
      voice: args.voice,
      dtype: args.dtype,
      sample_rate: '24000',
      codec: 'opus',
      bitrate: '24k',
      license: 'Apache-2.0',
      words: String(rows.length),
      audio_bytes: String(bytes),
      created_at: new Date().toISOString()
    }
    const insM = db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
    for (const [k, v] of Object.entries(meta)) insM.run(k, v)
    db.exec('COMMIT')
  } finally {
    db.close()
  }

  const bytes = statSync(dbFile).size
  const sha256 = createHash('sha256').update(readFileSync(dbFile)).digest('hex')
  const durations = rows.map((r) => r.durationMs).sort((a, b) => a - b)
  const q = (p) => (durations.length ? durations[Math.min(durations.length - 1, Math.floor(durations.length * p))] : 0)
  const avgDuration = durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : 0

  const manifest = {
    format: 'glide-dict-audio',
    packVersion,
    dictVersion,
    dictFile: basename(dictFile),
    words: rows.length,
    bytes,
    sha256,
    engine: 'kokoro-82m-onnx',
    enginePackage: 'headtts@1.4.0',
    voice: args.voice,
    dtype: args.dtype,
    codec: 'opus',
    sampleRate: 24000,
    bitrate: '24k',
    license: 'Apache-2.0',
    durationMs: { p50: q(0.5), p90: q(0.9), p99: q(0.99), avg: Math.round(avgDuration), max: durations[durations.length - 1] ?? 0 },
    generatedAt: new Date().toISOString()
  }
  writeFileSync(join(args.out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')

  writeFileSync(
    join(args.out, 'LICENSE'),
    `本词包（dict_audio_${packVersion}.db）是 Glide 的离线发音资源，由 Kokoro-82M 合成。

- 合成模型：Kokoro-82M（Apache-2.0）https://huggingface.co/hexgrad/Kokoro-82M
- 合成管线：HeadTTS（MIT）https://github.com/met4citizen/HeadTTS
- 发音词典：CMUdict 派生的 IPA 字典（随 HeadTTS 分发）
- 词表与音标：Open English WordNet 2025（CC BY 4.0）、ipa-dict（MIT）

合成音频为上述模型的输出，随本项目按 Apache-2.0 分发；不再单独授予其它权利。
`
  )

  writeFileSync(
    join(args.out, 'ATTRIBUTIONS.md'),
    `# 词包来源与许可

| 数据/模型 | 用途 | 许可 | 出处 |
|---|---|---|---|
| Kokoro-82M（ONNX timestamped, ${args.dtype}） | 语音合成 | Apache-2.0 | https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX-timestamped |
| HeadTTS 1.4.0 | 合成服务、时间戳裁词 | MIT | https://github.com/met4citizen/HeadTTS |
| CMUdict 派生 IPA 字典 | 文本回退 G2P | BSD 风格 | http://www.speech.cs.cmu.edu/cgi-bin/cmudict |
| Open English WordNet 2025 | 词表、英文定义 | CC BY 4.0 | https://en-word.net |
| ipa-dict | 英美音标 | MIT | https://github.com/open-dict-data/ipa-dict |
| wordfreq | 词频排序 | CC BY-SA 4.0 | https://github.com/rspeer/wordfreq |

本目录的 \`dict_audio_${packVersion}.db\` 由 \`scripts/build-dict-audio.mjs\` 生成，未使用任何商业词典音频。
`
  )

  // 报告
  const textPath = rows.filter((r) => r.kind === 'text')
  const dropped = rows.filter((r) => (r.dropped ?? []).length)
  const slow = [...rows].sort((a, b) => b.synthMs - a.synthMs).slice(0, 10)
  const silenceOutliers = rows.filter((r) => r.trimmedLeadingMs > 120 || r.trimmedTrailingMs > 200)
  const md = [
    `# 词包构建报告 · ${packVersion}`,
    '',
    `> 生成时间 ${new Date().toLocaleString('zh-CN', { hour12: false })} · ${args.voice} / ${args.dtype} · jobs=${args.jobs}`,
    `> 命令 \`node scripts/build-dict-audio.mjs --jobs ${args.jobs}\``,
    '',
    '## 产物',
    '',
    `| 项 | 值 |`,
    `|---|---|`,
    `| 词包 | \`resources/dict-audio/dict_audio_${packVersion}.db\` |`,
    `| 词数 | **${rows.length}** |`,
    `| 音频体积 | **${(bytes / 1024 / 1024).toFixed(1)} MB**（Opus 24kbps mono 24kHz） |`,
    `| 单词语音 p50 / p90 / p99 | ${q(0.5)} / ${q(0.9)} / ${q(0.99)} ms |`,
    `| 平均时长 | ${Math.round(avgDuration)} ms |`,
    `| sha256 | \`${sha256}\` |`,
    '',
    '## 覆盖',
    '',
    `| 项 | 值 |`,
    `|---|---|`,
    `| 词库词条 | ${selected.length} |`,
    `| 已生成 | ${rows.length} |`,
    `| 未跑（无进度） | ${missing.length} |`,
    `| 合成失败 | ${failed.length} |`,
    `| 音标路径 / 文本回退 | ${rows.length - textPath.length} / ${textPath.length} |`,
    `| 音标归一化丢字 | ${dropped.length} |`,
    '',
    '## 裁切与响度',
    '',
    `| 项 | 值 |`,
    `|---|---|`,
    `| 削静音 >120ms（首）或 >200ms（尾） | ${silenceOutliers.length} |`,
    `| RMS 目标 | -20 dBFS（峰值限 -1） |`,
    `| 增益范围 | ${fmt(Math.min(...rows.map((r) => r.gainDb)))} … ${fmt(Math.max(...rows.map((r) => r.gainDb)))} dB |`,
    '',
    '## 最慢合成',
    '',
    '| 词 | 合成ms | 音频ms | 路径 |',
    '|---|---|---|---|'
  ]
  for (const r of slow) md.push(`| ${r.word} | ${r.synthMs} | ${r.durationMs} | ${r.kind} |`)
  md.push('')
  if (failed.length) {
    md.push('## 失败', '')
    for (const f of failed.slice(0, 100)) md.push(`- ${f.word}：${f.error}`)
    if (failed.length > 100) md.push(`- …共 ${failed.length} 条`)
    md.push('')
  }
  if (dropped.length) {
    md.push('## 音标归一化丢字（已回退文本）', '')
    for (const r of dropped.slice(0, 50)) md.push(`- ${r.word}：/${r.ipa}/ 丢 ${r.dropped.join('')}`)
    md.push('')
  }
  md.push('## 备注', '')
  md.push('- 响度用「RMS -20dBFS + 峰值 -1dBFS」而不是 ffmpeg 单遍 `loudnorm`：单词片段普遍 <1s，单遍 loudnorm 的积分窗不足，增益会抖。')
  md.push('- 多词短语（`hot dog`）与无音标词走文本 carrier，Kokoro 用字典 + 规则 G2P。')
  writeFileSync(join(ROOT, 'scripts', 'dict-audio-report.md'), md.join('\n') + '\n')

  log(`\n词包：${dbFile}`)
  log(`词数 ${rows.length}，体积 ${(bytes / 1024 / 1024).toFixed(1)}MB，缺失 ${missing.length}，失败 ${failed.length}`)
  log(`报告：scripts/dict-audio-report.md`)
}

// ---------------------------------------------------------------- 主流程

async function main() {
  const entries = readEntries()
  log(`词库 ${basename(dictFile)}：${entries.length} 词`)

  const paths = cachePaths()
  mkdirSync(paths.opusDir, { recursive: true })
  const done = loadProgress(paths.progressPrefix)
  log(`已有进度：${done.size} 词（成功 ${[...done.values()].filter((r) => r.ok).length}）`)

  let todo = entries.filter((e, idx) => {
    if (args.shardCount > 1) {
      const allowed = args.shardIndexes ?? new Set([args.shardIndex])
      if (!allowed.has(idx % args.shardCount)) return false
    }
    if (args.minRank && (e.rank == null || e.rank < args.minRank)) return false
    if (args.maxRank && (e.rank == null || e.rank > args.maxRank)) return false
    const prev = done.get(e.lemma)
    // 只有「载句 B + 文本 G2P + 能量边界裁切（cropV=2）」的行才算完成
    if (prev?.ok && prev.kind === 'text' && prev.carrier === 'B' && prev.cropV === 2) return false
    if (prev && !prev.ok && !args.retryFailed) return false
    return true
  })
  if (args.limit) todo = todo.slice(0, args.limit)
  log(`本次待合成：${todo.length} 词（jobs=${args.jobs}）`)

  if (!args.assembleOnly && todo.length) {
    ensureAssets()
    const ffmpeg = resolveFfmpeg()
    try {
      await new Promise((resolve, reject) => {
        const p = spawn(ffmpeg, ['-version'])
        p.on('error', reject)
        p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`退出 ${code}`))))
      })
    } catch (error) {
      throw new Error(`ffmpeg 不可用（${ffmpeg}）：${error.message}\n装 devDependency：npm i -D ffmpeg-static，或设 FFMPEG_PATH`)
    }
    log(`ffmpeg：${ffmpeg}`)

    const lists = Array.from({ length: args.jobs }, () => [])
    todo.forEach((e, i) => lists[i % args.jobs].push(e))
    await Promise.all(lists.map((list, i) => runWorker(i, args.jobs, list, done, ffmpeg, paths)))
  } else if (!args.assembleOnly) {
    log('没有待合成的词（全部命中进度）')
  }

  if (args.synthOnly) {
    log('--synth-only：跳过建库')
    return
  }
  // 重新读一遍所有分片，确保并行 worker 的写入都收齐
  const merged = loadProgress(paths.progressPrefix)
  writePack(merged)
}

main().catch((error) => {
  console.error(`\n✗ ${error.message}`)
  process.exitCode = 1
})
