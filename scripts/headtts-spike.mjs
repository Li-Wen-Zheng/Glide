// M0 试听 Spike：用 HeadTTS Node 服务生成 20 词 + 3 句本地 WAV，写 report.md，停下来给用户听
//
// 目的（docs/20 §6.3）：先确认 Kokoro 音色 / dtype / 载句裁词是否可用，**不跑全量词库**。
// 词用「The word is: <phonetic> . 」载句，再用 words/wtimes/wdurations 把目标词裁出来（前后 40ms 边距）；
// 音标走词库（美式优先、英式次之），缺音标 / 多词短语回退文本 carrier，并在报告里标明。
//
// 用法：
//   node scripts/headtts-spike.mjs                          # 默认 af_heart + q8，20 词 + 3 句
//   node scripts/headtts-spike.mjs --voice af_bella --dtype fp16
//   node scripts/headtts-spike.mjs --words mitigate,ferry --no-sentences
//   node scripts/headtts-spike.mjs --server http://127.0.0.1:8882   # 复用已起的服务
//
// 前置：node scripts/fetch-kokoro.mjs（资源齐了才跑得起来；缺什么会直接告诉你命令）
// 产物：.tmp/kokoro-samples/<voice>-<dtype>/ 下 WAV + report.md + report.json + index.html

import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, statSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { normalizeIpa, isUsableIpa } from './lib/kokoro-ipa.mjs'
import { decodeWav, encodeWav, cropSamples, peakDbfs, rmsDbfs, silenceEdges, findWordSpan } from './lib/wav.mjs'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const CACHE = join(ROOT, 'scripts', '.cache', 'kokoro')
const DICT_DB = join(ROOT, 'resources', 'dict', 'dict_v0.2.0.db')
const DEFAULT_OUT = join(ROOT, '.tmp', 'kokoro-samples')

const log = (...a) => console.log(...a)
const warn = (...a) => console.warn(...a)
const fmt = (n, d = 0) => (Number.isFinite(n) ? n.toFixed(d) : '—')
const slug = (s) => s.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase()
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

// ---------------------------------------------------------------- 参数

function parseArgs(argv) {
  const args = {
    voice: 'af_heart',
    dtype: 'q8',
    out: DEFAULT_OUT,
    port: 8882,
    margin: 40,
    carrier: 'A',
    words: '',
    sentences: true,
    warmup: true,
    server: '',
    keepServer: false
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--voice') args.voice = argv[++i]
    else if (a === '--dtype') args.dtype = argv[++i]
    else if (a === '--out') args.out = argv[++i]
    else if (a === '--port') args.port = Number(argv[++i])
    else if (a === '--margin') args.margin = Number(argv[++i])
    else if (a === '--carrier') args.carrier = argv[++i].toUpperCase()
    else if (a === '--words') {
      // 允许 `--words "hot dog,ice cream"`，也容忍 PowerShell 把空格拆成多个参数
      let v = argv[++i]
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) v += ' ' + argv[++i]
      args.words = v
    }
    else if (a === '--no-sentences') args.sentences = false
    else if (a === '--no-warmup') args.warmup = false
    else if (a === '--server') args.server = argv[++i]
    else if (a === '--keep-server') args.keepServer = true
    else if (a === '--help' || a === '-h') {
      log(
        [
          '用法：node scripts/headtts-spike.mjs [选项]',
          '  --voice af_heart|af_bella|am_fenrir|bf_emma   默认 af_heart',
          '  --dtype q8|fp16|fp32                          默认 q8',
          '  --words a,b,c                                 只跑指定词（默认 20 词内置表）',
          '  --margin 40                                   裁词前后边距 ms（默认 40）',
          '  --carrier A|B                                 A = "The word is: X."，B = "Say X now."',
          '  --no-sentences / --no-warmup',
          '  --server http://127.0.0.1:8882                复用已起的 HeadTTS 服务',
          '  --keep-server                                 跑完不杀本地服务（调试用）'
        ].join('\n')
      )
      process.exit(0)
    } else throw new Error(`未知参数：${a}`)
  }
  return args
}

const args = parseArgs(process.argv.slice(2))

// ---------------------------------------------------------------- 素材

/** 20 词：多音节、s/f 开头、同形异音、静音字母、无音标/多词短语都覆盖到 */
const DEFAULT_WORDS = [
  'mitigate',
  'ferry',
  'read',
  'live',
  'lead',
  'the',
  'study',
  'psalm',
  'niche',
  'squirrel',
  'twelfth',
  'knight',
  'thorough',
  'clothes',
  'wanted',
  'comfortable',
  'schedule',
  'tomato',
  'hot dog',
  'watched'
]

/** 用文本 carrier 再 A/B 一遍的词（s/f 开头、单音节、容易裁掉首辅音） */
const CARRIER_B_WORDS = ['ferry', 'squirrel', 'twelfth', 'psalm', 'clothes']

const SENTENCES = [
  { id: 'short', text: 'The ferry leaves at noon.' },
  {
    id: 'long',
    text: 'When the storm finally passed, the crew discovered that the ferry had drifted almost a mile off course, and the captain had to radio for help before the fog lifted.'
  },
  {
    id: 'names',
    text: 'On March 3, 2026, Dr. Amelia Hart met Professor Nguyen at 42 Baker Street to discuss the 1,250-page report.'
  }
]

const CARRIERS = {
  A: { prefix: 'The word is: ', suffix: '.' },
  B: { prefix: 'Say ', suffix: ' now.' },
  // C：在词前插 300ms 显式静音，裁切边距才是真静音，不会被前一个词的尾音污染
  C: { prefix: 'The word is:', breakMs: 300, suffix: '.' }
}

/** 音标：美式优先 → 英式 → 无（走文本） */
function lookupIpa(word) {
  if (!existsSync(DICT_DB)) return null
  let db
  try {
    db = new DatabaseSync(DICT_DB, { readOnly: true })
    const row = db.prepare('SELECT lemma, phonetic_us, phonetic_uk FROM dict_entry WHERE lemma = ?').get(word)
    if (!row) return null
    if (isUsableIpa(row.phonetic_us)) return row.phonetic_us
    if (isUsableIpa(row.phonetic_uk)) return row.phonetic_uk
    return null
  } catch {
    return null
  } finally {
    try {
      db?.close()
    } catch {
      /* ignore */
    }
  }
}

/** 一个词怎么念：有音标走 phonetic，否则整个词交给文本 G2P */
function buildItem(word) {
  const ipa = lookupIpa(word)
  if (!ipa) return { kind: 'text', ipa: '', phonemes: '', dropped: [] }
  const { phonemes, dropped } = normalizeIpa(ipa)
  return { kind: 'phonetic', ipa, phonemes, dropped }
}

/** HeadTTS input：文本回退时整句给，音标时前缀 + phonetic 项 + 后缀 */
function buildInput(word, item, carrier) {
  const c = CARRIERS[carrier]
  const body = item.kind === 'phonetic' ? { type: 'phonetic', value: item.phonemes + ' ', subtitles: `${word} ` } : word
  return [c.prefix, ...(c.breakMs ? [{ type: 'break', value: c.breakMs }] : []), body, c.suffix]
}

// ---------------------------------------------------------------- 服务

function ensureAssets() {
  const missing = []
  const modelDir = join(CACHE, 'models', args.dtype)
  if (!existsSync(join(modelDir, 'onnx'))) missing.push(`模型 ${args.dtype}`)
  if (!existsSync(join(CACHE, 'voices', `${args.voice}.bin`))) missing.push(`音色 ${args.voice}`)
  if (!existsSync(join(CACHE, 'headtts', 'modules', 'headtts-node.mjs'))) missing.push('HeadTTS 包')
  if (!existsSync(join(CACHE, 'headtts', 'node_modules', 'onnxruntime-node'))) missing.push('HeadTTS 依赖')
  if (missing.length) throw new Error(`资源缺失：${missing.join('、')}\n先跑：node scripts/fetch-kokoro.mjs`)
  return modelDir
}

async function postSynthesize(baseUrl, body, timeoutMs = 300000) {
  const started = performance.now()
  const res = await fetch(`${baseUrl}/v1/synthesize`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  })
  const elapsed = performance.now() - started
  const text = await res.text()
  if (!res.ok) throw new Error(`HTTP ${res.status}：${text.slice(0, 300)}`)
  let json
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error(`返回不是 JSON：${text.slice(0, 200)}`)
  }
  if (json.error) throw new Error(json.error)
  return { json, elapsed }
}

async function waitForServer(baseUrl, child, timeoutMs = 120000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (child && child.exitCode !== null) throw new Error(`HeadTTS 服务退出（exit ${child.exitCode}）`)
    try {
      const res = await fetch(`${baseUrl}/v1/hello`, { method: 'POST', signal: AbortSignal.timeout(2000) })
      if (res.ok) return Date.now() - started
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 400))
  }
  throw new Error(`HeadTTS 服务 ${timeoutMs}ms 内没起来`)
}

function startServer(outDir) {
  const modelDir = ensureAssets()
  const configPath = join(outDir, 'headtts-node.json')
  const logPath = join(outDir, 'headtts-node.log')
  rmSync(logPath, { force: true })
  writeFileSync(
    configPath,
    JSON.stringify(
      {
        server: { port: args.port, websocket: true, rest: true, connectionTimeout: 120000, corsOrigin: '*' },
        tts: {
          threads: 1,
          transformersModule: '@huggingface/transformers',
          model: modelDir,
          dtype: args.dtype,
          device: 'cpu',
          styleDim: 256,
          frameRate: 40,
          audioSampleRate: 24000,
          languages: ['en-us'],
          dictionaryPath: join(CACHE, 'headtts', 'dictionaries'),
          voicePath: join(CACHE, 'voices'),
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
    cwd: join(CACHE, 'headtts'),
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const sink = (chunk) => writeFileSync(logPath, chunk.toString(), { flag: 'a' })
  child.stdout.on('data', sink)
  child.stderr.on('data', sink)
  child.on('exit', (code) => {
    if (code !== 0 && code !== null) warn(`HeadTTS 服务退出（exit ${code}），日志：${logPath}`)
  })
  return { child, configPath, logPath }
}

// ---------------------------------------------------------------- 主流程

const outDir = join(args.out, `${args.voice}-${args.dtype}`)
mkdirSync(outDir, { recursive: true })
const words = (args.words ? args.words.split(',').map((s) => s.trim()).filter(Boolean) : DEFAULT_WORDS).slice(0, 200)

let server = null
let baseUrl = args.server

function stopServer() {
  if (server && !args.keepServer) {
    try {
      server.child.kill()
    } catch {
      /* ignore */
    }
  }
}
process.on('SIGINT', () => {
  stopServer()
  process.exit(130)
})

/** 合成一个词、裁出来、落盘、返回一行报告数据 */
async function synthWord(word, carrier, tag) {
  const item = buildItem(word)
  const started = performance.now()
  const { json, elapsed } = await postSynthesize(baseUrl, {
    input: buildInput(word, item, carrier),
    voice: args.voice,
    language: 'en-us',
    speed: 1,
    audioEncoding: 'wav'
  })
  const wav = decodeWav(Buffer.from(json.audio, 'base64'))
  const audioMs = (wav.samples.length / wav.channels / wav.sampleRate) * 1000
  const idx = findWordSpan(json.words ?? [], word)
  const base = {
    word,
    carrier,
    path: item.kind,
    ipa: item.ipa,
    phonemes: item.phonemes,
    dropped: item.dropped,
    synthMs: Math.round(elapsed),
    audioMs: Math.round(audioMs),
    margin: args.margin
  }
  if (!idx) {
    return { ...base, file: '', cropMs: null, ok: false, error: `未在 words 里定位到目标词（words=${JSON.stringify(json.words)}）` }
  }
  const startMs = json.wtimes[idx.start] - args.margin
  const endMs = json.wtimes[idx.end] + json.wdurations[idx.end] + args.margin
  const crop = cropSamples(wav, startMs, endMs)
  const edges = silenceEdges(crop.samples, wav.sampleRate)
  const file = `${tag}-${slug(word)}-${args.voice}-${args.dtype}.wav`
  writeFileSync(join(outDir, file), encodeWav(crop.samples, wav.sampleRate, wav.channels))
  return {
    ...base,
    file,
    cropMs: Math.round(crop.durationMs),
    wordStartMs: json.wtimes[idx.start],
    peakDb: Number(fmt(peakDbfs(crop.samples), 1)),
    rmsDb: Number(fmt(rmsDbfs(crop.samples), 1)),
    leadingSilenceMs: edges.leadingMs,
    trailingSilenceMs: edges.trailingMs,
    ok: true,
    error: ''
  }
}

async function synthSentence(s) {
  const started = performance.now()
  const { json, elapsed } = await postSynthesize(baseUrl, {
    input: s.text,
    voice: args.voice,
    language: 'en-us',
    speed: 1,
    audioEncoding: 'wav'
  })
  const wav = decodeWav(Buffer.from(json.audio, 'base64'))
  const audioMs = (wav.samples.length / wav.channels / wav.sampleRate) * 1000
  const file = `sentence-${s.id}-${args.voice}-${args.dtype}.wav`
  writeFileSync(join(outDir, file), encodeWav(wav.samples, wav.sampleRate, wav.channels))
  return {
    id: s.id,
    text: s.text,
    words: s.text.split(/\s+/).length,
    file,
    synthMs: Math.round(elapsed),
    audioMs: Math.round(audioMs),
    rtf: Number(fmt(elapsed / audioMs, 2)),
    peakDb: Number(fmt(peakDbfs(wav.samples), 1)),
    ok: true
  }
}

function writeReport({ wordRows, sentenceRows, warmup, serverReadyMs, loadSeconds, modelBytes }) {
  const okWords = wordRows.filter((r) => r.ok)
  const totalSynth = wordRows.reduce((n, r) => n + r.synthMs, 0)
  const avgWordMs = okWords.length ? totalSynth / okWords.length : 0
  const sentenceRtf = sentenceRows.length ? sentenceRows.reduce((n, r) => n + (r.rtf || 0), 0) / sentenceRows.length : 0

  const md = []
  md.push(`# M0 试听报告 · ${args.voice} / ${args.dtype}`)
  md.push('')
  md.push(`生成时间：${new Date().toLocaleString('zh-CN', { hour12: false })}  `)
  md.push(`服务：HeadTTS v1.4.0（Node CPU，threads=1）· 模型 Kokoro-82M timestamped ${args.dtype}（${(modelBytes / 1024 / 1024).toFixed(0)}MB）  `)
  md.push(`输出：\`.tmp/kokoro-samples/${args.voice}-${args.dtype}/\`（WAV 24kHz mono 16-bit）  `)
  md.push(`载句 A：\`The word is: X.\` · 载句 B：\`Say X now.\` · 裁词边距 ${args.margin}ms  `)
  md.push('')
  md.push('## 摘要')
  md.push('')
  md.push(`- 服务启动：${serverReadyMs}ms；模型加载 + 首次合成：${loadSeconds ? loadSeconds.toFixed(1) + 's' : '—'}${warmup ? `；热请求 ${warmup.warmMs}ms` : ''}`)
  md.push(`- 词：${okWords.length}/${wordRows.length} 成功；平均 ${fmt(avgWordMs)}ms/词（不含首次加载）`)
  md.push(`- 句：${sentenceRows.filter((s) => s.ok).length}/${sentenceRows.length} 成功，平均 RTF ${fmt(sentenceRtf, 2)}（<1 即快于实时）`)
  md.push(`- 音标路径：phonetic ${wordRows.filter((r) => r.path === 'phonetic').length}，文本回退 ${wordRows.filter((r) => r.path === 'text').length}`)
  md.push('')
  md.push('## 词')
  md.push('')
  md.push('| 词 | 载句 | 路径 | IPA → 音素 | 合成ms | 音频ms | 裁切ms | 峰值dBFS | RMS | 前静音ms | 尾静音ms | 文件 |')
  md.push('|---|---|---|---|---|---|---|---|---|---|---|---|')
  for (const r of wordRows) {
    md.push(
      `| ${r.word} | ${r.carrier} | ${r.path} | ${r.ipa ? `${r.ipa} → ${r.phonemes}` : '—'}${r.dropped.length ? ` ⚠丢 ${r.dropped.join('')}` : ''} | ${r.synthMs} | ${r.audioMs} | ${r.cropMs ?? '—'} | ${r.peakDb ?? '—'} | ${r.rmsDb ?? '—'} | ${r.leadingSilenceMs ?? '—'} | ${r.trailingSilenceMs ?? '—'} | ${r.file || '—'} |`
    )
  }
  md.push('')
  if (sentenceRows.length) {
    md.push('## 句')
    md.push('')
    md.push('| id | 词数 | 合成ms | 音频ms | RTF | 峰值dBFS | 文件 |')
    md.push('|---|---|---|---|---|---|---|')
    for (const s of sentenceRows) {
      md.push(`| ${s.id} | ${s.words ?? '—'} | ${s.synthMs} | ${s.audioMs ?? '—'} | ${s.rtf || '—'} | ${s.peakDb ?? '—'} | ${s.file || '—'} |`)
    }
    md.push('')
  }
  const failures = wordRows.filter((r) => !r.ok)
  if (failures.length) {
    md.push('## 失败')
    md.push('')
    for (const f of failures) md.push(`- ${f.word}（${f.carrier}）：${f.error}`)
    md.push('')
  }
  md.push('## 怎么听')
  md.push('')
  md.push('- 直接开 `index.html`（按分组列了全部 WAV，点播放）。')
  md.push('- 重点听：词首/词尾有没有多余音（ferry / squirrel / twelfth / psalm / clothes 各有两个载句版本），多音节重音（comfortable / tomato / schedule）。')
  md.push('- `前静音ms` 是裁切后开头的静音（阈值 -45dBFS）；理想 ≈ 边距 40ms，明显更大说明载句停顿被裁进来，明显更小说明首辅音被切。')
  md.push('- `path=text` 表示该词无音标/多词短语，走文本 G2P（CMUdict + 规则），音质结论要单独看。')
  md.push('- 本轮只验证音色/dtype/裁词；句子首块延迟在 Electron WebGPU 实测里给。')

  writeFileSync(join(outDir, 'report.md'), md.join('\n') + '\n')
  writeFileSync(
    join(outDir, 'report.json'),
    JSON.stringify({ voice: args.voice, dtype: args.dtype, generatedAt: new Date().toISOString(), node: process.version, margin: args.margin, warmup, serverReadyMs, modelBytes, words: wordRows, sentences: sentenceRows }, null, 2) + '\n'
  )

  const audioTag = (file, label) =>
    `<figure><figcaption>${escapeHtml(label)}</figcaption><audio controls preload="none" src="${encodeURIComponent(file)}"></audio></figure>`
  const html = `<!doctype html><meta charset="utf-8"><title>M0 试听 · ${escapeHtml(args.voice)}/${escapeHtml(args.dtype)}</title>
<style>
  body{font:14px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;max-width:980px;margin:32px auto;padding:0 20px;color:#1f2328;background:#fbfbfa}
  h1{font-size:20px;margin:0 0 4px} h2{font-size:16px;margin:28px 0 10px;border-bottom:1px solid #e4e4e0;padding-bottom:6px}
  .meta{color:#6a6a66;font-size:13px;margin-bottom:8px}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px}
  figure{margin:0;padding:10px 12px;border:1px solid #e4e4e0;border-radius:8px;background:#fff}
  figcaption{font-size:13px;margin-bottom:6px;word-break:break-word}
  audio{width:100%;height:32px}
  code{background:#f0f0ec;padding:1px 4px;border-radius:3px}
</style>
<h1>M0 试听 · ${escapeHtml(args.voice)} / ${escapeHtml(args.dtype)}</h1>
<div class="meta">载句 <code>The word is: X.</code> / <code>Say X now.</code> · 裁词边距 ${args.margin}ms · 平均词合成 ${fmt(avgWordMs)}ms · 句 RTF ${fmt(sentenceRtf, 2)}</div>
<h2>词（${okWords.length}/${wordRows.length}）</h2>
<div class="grid">${wordRows
    .filter((r) => r.ok)
    .map((r) => audioTag(r.file, `${r.word}${r.carrier === 'B' ? '（B 载句）' : ''} · ${r.path}${r.ipa ? ' · ' + r.ipa : ''}`))
    .join('')}</div>
${sentenceRows.length ? `<h2>句</h2><div class="grid">${sentenceRows.filter((s) => s.ok).map((s) => audioTag(s.file, `${s.id} · ${s.words} 词 · RTF ${s.rtf}`)).join('')}</div>` : ''}
`
  writeFileSync(join(outDir, 'index.html'), html)
  log(`\n报告：${join(outDir, 'report.md')}`)
  log(`试听：${join(outDir, 'index.html')}`)
}

async function main() {
  let serverReadyMs = 0
  if (!baseUrl) {
    log(`启动 HeadTTS 服务（${args.voice} / ${args.dtype} / CPU）…`)
    server = startServer(outDir)
    baseUrl = `http://127.0.0.1:${args.port}`
    serverReadyMs = await waitForServer(baseUrl, server.child)
    log(`服务就绪 ${serverReadyMs}ms（模型加载在首个请求里完成）`)
  }

  let warmup = null
  let loadSeconds = 0
  if (args.warmup) {
    const t0 = performance.now()
    await postSynthesize(baseUrl, { input: 'Warm up.', voice: args.voice, language: 'en-us', speed: 1, audioEncoding: 'wav' })
    loadSeconds = (performance.now() - t0) / 1000
    const t1 = performance.now()
    await postSynthesize(baseUrl, { input: 'Warm up again.', voice: args.voice, language: 'en-us', speed: 1, audioEncoding: 'wav' })
    warmup = { loadSeconds: Math.round(loadSeconds * 10) / 10, warmMs: Math.round(performance.now() - t1) }
    log(`首次合成（含模型加载）${loadSeconds.toFixed(1)}s，热请求 ${warmup.warmMs}ms`)
  }

  const wordRows = []
  for (const word of words) {
    try {
      const row = await synthWord(word, args.carrier, 'word')
      wordRows.push(row)
      log(`  ${row.ok ? '✓' : '✗'} ${word} ${row.path} ${row.synthMs}ms${row.cropMs ? ` → ${row.cropMs}ms` : ''}${row.ipa ? ` [${row.phonemes}]` : ''}`)
    } catch (error) {
      wordRows.push({ word, carrier: args.carrier, path: 'error', ipa: '', phonemes: '', dropped: [], synthMs: 0, audioMs: 0, cropMs: null, ok: false, error: error.message })
      warn(`  ✗ ${word}：${error.message}`)
    }
  }

  // A/B 载句：同一批难裁的词再跑一遍 B
  for (const word of CARRIER_B_WORDS.filter((w) => words.includes(w))) {
    try {
      const row = await synthWord(word, 'B', 'wordB')
      wordRows.push(row)
      log(`  ${row.ok ? '✓' : '✗'} ${word}（B 载句）${row.synthMs}ms${row.cropMs ? ` → ${row.cropMs}ms` : ''}`)
    } catch (error) {
      wordRows.push({ word, carrier: 'B', path: 'error', ipa: '', phonemes: '', dropped: [], synthMs: 0, audioMs: 0, cropMs: null, ok: false, error: error.message })
      warn(`  ✗ ${word}（B 载句）：${error.message}`)
    }
  }

  const sentenceRows = []
  if (args.sentences) {
    for (const s of SENTENCES) {
      try {
        const row = await synthSentence(s)
        sentenceRows.push(row)
        log(`  ✓ 句 ${s.id} ${row.words} 词 ${row.synthMs}ms RTF ${row.rtf}`)
      } catch (error) {
        sentenceRows.push({ id: s.id, text: s.text, ok: false, error: error.message, rtf: 0, synthMs: 0 })
        warn(`  ✗ 句 ${s.id}：${error.message}`)
      }
    }
  }

  let modelBytes = 0
  try {
    const onnxDir = join(CACHE, 'models', args.dtype, 'onnx')
    for (const f of readdirSafe(onnxDir)) modelBytes += statSync(join(onnxDir, f)).size
  } catch {
    /* ignore */
  }

  writeReport({ wordRows, sentenceRows, warmup, serverReadyMs, loadSeconds, modelBytes })
}

function readdirSafe(dir) {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

main()
  .catch((error) => {
    console.error(`\n✗ ${error.message}`)
    process.exitCode = 1
  })
  .finally(stopServer)
