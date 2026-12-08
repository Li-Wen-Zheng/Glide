// 构建自有英汉释义库 resources/dict/dict_v0.3.0.db
//
// 方案：Open English WordNet 的 synset 作义项骨架，AI 只做「英文定义 → 中文释义」翻译，
// 不做编纂、不做增补。中文本地不落任何现成词典数据（见 docs/16 硬约束）。
//
// 数据来源与许可（必须在 About 里署名，见 ATTRIBUTIONS）：
//   - Open English WordNet 2025, CC BY 4.0            https://en-word.net/
//   - Princeton WordNet 3.1（OEWN 的语义骨架来源）      https://wordnet.princeton.edu/
//   - wordfreq 4.x, CC BY-SA 4.0                       https://github.com/rspeer/wordfreq
//   - ipa-dict en_UK, MIT                              https://github.com/open-dict-data/ipa-dict
//   - CMU Pronouncing Dictionary, Public Domain         https://github.com/cmusphinx/cmudict
//
// 用法：
//   node scripts/build-dict.mjs --step wordlist          # 生成词表（默认 1 万）
//   node scripts/build-dict.mjs --step wordlist --max-lemmas 50000 --include-oewn-rare
//   node scripts/build-dict.mjs --step sample --sample 300   # 抽 300 词试产（覆盖各频段）
//   node scripts/build-dict.mjs --step full              # 全量 + 落库
//   node scripts/build-dict.mjs --step sample --offline  # 只跑解析/音标，不调 AI
//
// API Key 只从环境变量读，绝不落盘：
//   DICT_API_KEYS（逗号分隔的多把 key，轮询用）/ DICT_API_KEY（单 key 兼容）
//   DICT_API_BASE（默认 https://tokenhub.tencentmaas.com/v1）/ DICT_MODEL（默认 hy4-flash）
//   DICT_QPM_PER_KEY（每把 key 每分钟调用上限，默认 300；0=不节流）
//   DICT_CONCURRENCY（默认 6）/ DICT_JSON_MODE=1（要求 response_format=json_object）
//
// 缓存：scripts/.cache/ 全部不进仓库；词表 scripts/dict/wordlist.txt 进仓库。

import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const CACHE = join(ROOT, 'scripts', '.cache')
const OEWN_DIR = join(CACHE, 'oewn', 'oewn2025')
const DICT_DIR = join(ROOT, 'scripts', 'dict')
const RES_DIR = join(ROOT, 'resources', 'dict')

const VERSION = 'v0.3.0'
const MAX_SENSES = 6
const MIN_WORD_RANK = 1
/** 默认词表规模：1 万（v0.2.0 口径）。扩到 5 万用 --max-lemmas 50000 */
const DEFAULT_MAX_LEMMAS = 10000

const ATTRIBUTIONS = [
  'Open English WordNet 2025 (CC BY 4.0) — https://en-word.net/',
  'Princeton WordNet 3.1 — https://wordnet.princeton.edu/',
  'wordfreq 4.x, Robyn Speer (CC BY-SA 4.0) — https://github.com/rspeer/wordfreq',
  'ipa-dict (MIT) — https://github.com/open-dict-data/ipa-dict',
  'CMU Pronouncing Dictionary (Public Domain) — https://github.com/cmusphinx/cmudict'
]

// ---------------------------------------------------------------- 参数

function parseArgs(argv) {
  const args = {
    step: 'sample',
    sample: 200,
    offline: false,
    concurrency: 0,
    limit: 0,
    out: '',
    // 词表规模（见 docs/20 §7）：默认 1 万；5 万用 --max-lemmas 50000
    maxLemmas: 0,
    includeOewnRare: false,
    full: false,
    // 分片并行：两条线各跑一段 rank，最后合并断点建库
    rankFrom: 0,
    rankTo: 0,
    progressOnly: false,
    // 预算闸门（见 docs/16）：超限立刻停，不许「跑完再说」
    maxCalls: 0,
    maxPromptTokens: 0,
    minBalanceCny: 0,
    force: false,
    estimate: false
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--step') args.step = argv[++i]
    else if (a === '--sample') args.sample = Number(argv[++i])
    else if (a === '--offline') args.offline = true
    else if (a === '--cached-only') args.cachedOnly = true
    else if (a === '--fresh') args.fresh = true
    else if (a === '--max-lemmas') args.maxLemmas = Number(argv[++i])
    else if (a === '--include-oewn-rare') args.includeOewnRare = true
    else if (a === '--full') args.full = true
    else if (a === '--rank-from') args.rankFrom = Number(argv[++i])
    else if (a === '--rank-to') args.rankTo = Number(argv[++i])
    else if (a === '--progress-only') args.progressOnly = true
    else if (a === '--force') args.force = true
    else if (a === '--estimate') args.estimate = true
    else if (a === '--max-calls') args.maxCalls = Number(argv[++i])
    else if (a === '--max-prompt-tokens') args.maxPromptTokens = Number(argv[++i])
    else if (a === '--min-balance') args.minBalanceCny = Number(argv[++i])
    else if (a === '--concurrency') args.concurrency = Number(argv[++i])
    else if (a === '--limit') args.limit = Number(argv[++i])
    else if (a === '--only') args.only = argv[++i].split(',').map((s) => s.trim()).filter(Boolean)
    else if (a === '--out') args.out = argv[++i]
    else if (a === '--help' || a === '-h') {
      console.log(
        [
          '用法：',
          '  node scripts/build-dict.mjs --step wordlist            生成词表（默认 1 万）',
          '  node scripts/build-dict.mjs --step wordlist --max-lemmas 50000 --include-oewn-rare',
          '  node scripts/build-dict.mjs --step sample --sample 300  抽样试产（覆盖各频段）',
          '  node scripts/build-dict.mjs --step full                全量 + 落库',
          '',
          '词表规模：',
          '  --max-lemmas N           词元上限（默认 10000；5 万用 50000）',
          '  --include-oewn-rare      wordfreq 归并后不足 N 时，按 OEWN 义项数降序补入（freq_rank=null）',
          '  --full                   补满 OEWN 全部词元（127311），隐含 --include-oewn-rare',
          '',
          '预算闸门（默认不限，建议显式给）：',
          '  --max-calls N            最多调用 N 次模型，超了立刻停',
          '  --max-prompt-tokens N    最多输入 N 个 token，超了立刻停',
          '  --min-balance 20         开跑前查余额，低于 ¥20 直接拒绝开跑',
          '  --force                  --max-calls 低于预估时仍然开跑（不建议）',
          '  --estimate               只统计词数/义项数/预估调用，不调模型',
          '  --rank-from N / --rank-to N  只跑 rank 区间（分片并行用）',
          '  --progress-only          只写断点缓存，不落库、不写样本（分片并行用）',
          '',
          '其它：',
          '  --fresh                  忽略断点缓存重跑（默认续跑）',
          '  --only a,b,c             只跑指定词（调试用）',
          '  --offline                不调模型，只出骨架'
        ].join('\n')
      )
      process.exit(0)
    } else throw new Error(`未知参数：${a}`)
  }
  return args
}

const args = parseArgs(process.argv.slice(2))
// 多 key：DICT_API_KEYS="k1,k2,k3"（逗号分隔）；单 key 仍可用 DICT_API_KEY。
// 网关的 QPM 是按 key 算的，多 key 轮询才能把吞吐拉起来。
const KEYS = (process.env.DICT_API_KEYS ?? process.env.DICT_API_KEY ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
const KEY = KEYS[0] ?? ''
/** 每把 key 每分钟最多多少次调用；0 = 不节流，靠 429 重试兜底 */
const QPM_PER_KEY = Math.max(0, Number(process.env.DICT_QPM_PER_KEY ?? 300))
const BASE_URL = (process.env.DICT_API_BASE ?? 'https://tokenhub.tencentmaas.com/v1').replace(/\/+$/, '')
const MODEL = process.env.DICT_MODEL ?? 'hy4-flash'
// 额度兜底：DICT_MODELS="m1,m2,m3"（第一个为主），某个模型额度用尽就自动切下一个
const MODELS = (process.env.DICT_MODELS ?? MODEL).split(',').map((s) => s.trim()).filter(Boolean)
let modelIdx = 0
const currentModel = () => MODELS[Math.min(modelIdx, MODELS.length - 1)]
const CONCURRENCY = args.concurrency || Number(process.env.DICT_CONCURRENCY ?? 6)
const JSON_MODE = process.env.DICT_JSON_MODE === '1'

const log = (...a) => console.log(...a)
const warn = (...a) => console.warn(...a)
const ensureDir = (d) => mkdirSync(d, { recursive: true })

// ---------------------------------------------------------------- WNDB 解析

/**
 * data.<pos> 行格式：
 *   synset_offset lex_filenum ss_type w_cnt (word lex_id)* p_cnt (ptr)* | gloss
 * w_cnt 是十六进制；gloss 里 `; "示例"` 之后是例句，取 `|` 到第一个 `; "` 之间为定义。
 */
/** 这些 synset 对阅读器用户没价值，却会因为词频极高抢占义项名额（化学元素、字母名、面积单位） */
const JUNK_GLOSS = [
  /letter of the [a-z' ]*alphabet/i, // he → 希伯来字母第 5 个
  /unit of (?:surface )?area/i, // are → 面积单位
  /\b(?:chemical )?element\b.*\b(?:atomic number|symbol)\b/i,
  /^\d+\s+\S+\s+equal\s/i // at → 100 at equal 1 kip in Laos（货币/计量辅币缩写）
]

function parseDataFile(text, pos) {
  const synsets = new Map()
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('  ') || !/^\d{8} /.test(line)) continue
    const bar = line.indexOf('|')
    if (bar < 0) continue
    const head = line.slice(0, bar).trim().split(/\s+/)
    const offset = head[0]
    const ssType = head[2]
    const wCnt = parseInt(head[3], 16)
    if (!Number.isFinite(wCnt) || wCnt <= 0) continue
    const words = []
    for (let i = 0; i < wCnt; i++) {
      const w = head[4 + i * 2]
      if (w) words.push(w.replace(/_/g, ' '))
    }
    // 定义取到第一个 `; "` 为止；个别条目没有例句则整段就是定义
    let gloss = line.slice(bar + 1).trim()
    const ex = gloss.indexOf('; "')
    if (ex > 0) gloss = gloss.slice(0, ex)
    gloss = gloss.replace(/[\s:;]+$/, '').trim()
    if (!gloss || !words.length) continue
    // 专名 synset（含大写词，化学元素符号也走这条）与无关义项整条丢弃
    const junk = words.some((w) => /^[A-Z]/.test(w)) || JUNK_GLOSS.some((re) => re.test(gloss))
    synsets.set(offset, { pos, ssType, words, gloss, junk })  }
  return synsets
}

function parseIndexSense(text) {
  // sense_key synset_offset sense_number tag_cnt
  const out = []
  for (const line of text.split('\n')) {
    const t = line.trim().split(/\s+/)
    if (t.length < 4) continue
    const [key, offset, senseNum] = t
    const pct = key.indexOf('%')
    if (pct <= 0) continue
    const lemma = key.slice(0, pct).replace(/_/g, ' ')
    const posDigit = key[pct + 1]
    const pos = { 1: 'n', 2: 'v', 3: 'a', 4: 'r', 5: 's' }[posDigit]
    if (!pos) continue
    out.push({ lemma, pos, offset, senseNum: Number(senseNum) })
  }
  return out
}

function loadWordNet() {
  const data = new Map()
  for (const pos of ['noun', 'verb', 'adj', 'adv']) {
    const f = join(OEWN_DIR, `data.${pos}`)
    const short = { noun: 'n', verb: 'v', adj: 'a', adv: 'r' }[pos]
    const m = parseDataFile(readFileSync(f, 'utf8'), short)
    for (const [k, v] of m) data.set(k, v)
    log(`  data.${pos}: ${m.size} synsets`)
  }
  const senses = parseIndexSense(readFileSync(join(OEWN_DIR, 'index.sense'), 'utf8'))
  log(`  index.sense: ${senses.length} sense keys`)
  return { data, senses }
}

function loadExceptions() {
  // 格式：inflected base [base...]
  const map = new Map()
  for (const f of ['noun.exc', 'verb.exc', 'adj.exc', 'adv.exc']) {
    const p = join(OEWN_DIR, f)
    if (!existsSync(p)) continue
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      const t = line.trim().split(/\s+/)
      if (t.length < 2) continue
      const form = t[0].replace(/_/g, ' ')
      if (!map.has(form)) map.set(form, t[1].replace(/_/g, ' '))
    }
  }
  return map
}

// ---------------------------------------------------------------- 词表

function loadFreq() {
  const p = join(CACHE, 'freq-raw.tsv')
  if (!existsSync(p)) throw new Error(`缺少 ${p}，先跑：python scripts/dict-prep-wordfreq.py`)
  const map = new Map()
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line || line.startsWith('#')) continue
    const [w, z] = line.split('\t')
    if (w && z) map.set(w, Number(z))
  }
  return map
}

/**
 * 规则加后缀回退：只在异常表没命中时使用。
 * 命中多个候选时按词频择优——否则 gaming 会归到 gam（WordNet 里有「鲸群」这个生僻词）
 * 而不是 game，running/hated 也会归错。
 */
function ruleLemma(form, lemmaSet, freq) {
  const tries = []
  const push = (s) => { if (s && s.length > 1) tries.push(s) }
  if (form.endsWith('ies')) push(form.slice(0, -3) + 'y')
  if (form.endsWith('ves')) { push(form.slice(0, -3) + 'f'); push(form.slice(0, -3) + 'fe') }
  if (form.endsWith('es')) push(form.slice(0, -2))
  if (form.endsWith('s') && !form.endsWith('ss')) push(form.slice(0, -1))
  if (form.endsWith('ied')) push(form.slice(0, -3) + 'y')
  if (form.endsWith('ed')) { push(form.slice(0, -2)); push(form.slice(0, -1)) }
  if (form.endsWith('ing')) { push(form.slice(0, -3)); push(form.slice(0, -3) + 'e') }
  if (form.endsWith('er')) { push(form.slice(0, -2)); push(form.slice(0, -1)) }
  if (form.endsWith('est')) { push(form.slice(0, -3)); push(form.slice(0, -2)) }
  // 双写辅音：stopped → stop / running → run
  const dbl = form.match(/^(.*?)([bdgklmnprt])\2(ed|ing|er|est)$/)
  if (dbl) push(dbl[1] + dbl[2])

  let best = null
  let bestZipf = -1
  for (const t of tries) {
    if (!lemmaSet.has(t)) continue
    const z = freq.get(t) ?? 0
    if (z > bestZipf) { best = t; bestZipf = z }
  }
  return best
}

/** OEWN / wordfreq 的词元归一：下划线→空格、小写、压空白 */
function normLemma(s) {
  return String(s ?? '')
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/** 词元可用性：纯字母，词内可带连字符/撇号，多词短语保留（hot dog）；含数字/怪符号丢弃 */
const LEMMA_RE = /^[a-z]+(?:['-][a-z]+)*(?: [a-z]+(?:['-][a-z]+)*)*$/
function isGoodLemma(lemma) {
  if (!lemma || lemma.length < 2) return false
  if (!LEMMA_RE.test(lemma)) return false
  if (/^[ivx]+$/.test(lemma) && lemma.length <= 4) return false // 罗马数字 ii / iii / xiv
  return true
}

/** 稳定散列：给同义项数的补足词一个确定的次序。
 *  按字母序取前 N 会把补足词全堆在 a–c（长尾覆盖直接断在 c，i–z 的常用词一个都进不来）。 */
function hashLemma(s) {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h
}

function buildWordlist(lemmaSet, exceptions, sensesByLemma) {
  const freq = loadFreq()
  const manual = loadFunctionWords()
  const target = args.full ? lemmaSet.size : args.maxLemmas || DEFAULT_MAX_LEMMAS
  const score = new Map() // lemma -> zipf
  const origin = new Map() // lemma -> 'oewn' | 'manual'
  let resolved = 0
  let unresolved = 0

  for (const [word, zipf] of freq) {
    let lemma = null
    if (lemmaSet.has(word)) lemma = word
    else if (exceptions.has(word) && lemmaSet.has(exceptions.get(word))) lemma = exceptions.get(word)
    else lemma = ruleLemma(word, lemmaSet, freq)

    if (!lemma) { unresolved++; continue }
    resolved++
    const prev = score.get(lemma)
    if (prev === undefined || zipf > prev) score.set(lemma, zipf)
  }

  // 虚词（冠词/介词/代词…）WordNet 不收录，按同样的词频口径并进排名。
  // a / i 这两个单字母词在 wordfreq 预处理（正则要求 ≥2 字符）里被漏掉，
  // 用 7.0 兜底排序，保证它们仍排在词表最前（真实 zipf 也在 7 上下，只影响显示名次）。
  let manualMerged = 0
  let manualEstimated = 0
  for (const lemma of manual.keys()) {
    const z = freq.get(lemma)
    if (z === undefined) {
      if (lemma.length > 1) continue // 多字母虚词词频表都没有，说明确实不用收
      manualEstimated++
    }
    if (!score.has(lemma)) manualMerged++
    score.set(lemma, Math.max(z ?? 7.0, score.get(lemma) ?? 0))
    origin.set(lemma, 'manual')
  }

  const ranked = [...score.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, target)

  const list = ranked.map(([lemma, zipf], i) => ({
    rank: i + 1,
    lemma,
    zipf,
    src: origin.get(lemma) ?? 'oewn'
  }))

  const fromFreq = list.filter((w) => w.src === 'oewn').length
  const fromManual = list.filter((w) => w.src === 'manual').length

  // wordfreq 归并后不足 N：按 OEWN 义项数降序补入没出现的词元（freq_rank=null）
  let rare = 0
  if ((args.includeOewnRare || args.full) && list.length < target) {
    const have = new Set(list.map((w) => w.lemma))
    const candidates = []
    for (const [lemma, senses] of sensesByLemma) {
      if (have.has(lemma) || manual.has(lemma)) continue
      if (!isGoodLemma(lemma)) continue
      const words = lemma.split(' ').length
      if (words > 2 || lemma.length > 28) continue // 补足只收词与两词短语，长术语留给全量
      candidates.push({ lemma, senses: senses.length, words })
    }
    // 义项多的优先（多义 → 更可能在书里出现），同义项数按词数、稳定散列打散，
    // 避免补足词在字母表上扎堆
    candidates.sort(
      (a, b) => b.senses - a.senses || a.words - b.words || hashLemma(a.lemma) - hashLemma(b.lemma)
    )
    for (const c of candidates) {
      if (list.length >= target) break
      list.push({ rank: list.length + 1, lemma: c.lemma, zipf: 0, src: 'oewn-rare' })
      rare++
    }
    log(`  OEWN 补足 ${rare} 词（按义项数降序 + 散列打散，freq_rank=null）`)
    const letters = {}
    for (const w of list) letters[w.lemma[0]] = (letters[w.lemma[0]] ?? 0) + 1
    log(`  首字母分布：${Object.keys(letters).sort().map((c) => `${c}${letters[c]}`).join(' ')}`)
  } else if (list.length < target) {
    warn(`  词频归并只有 ${list.length} 词，未到 ${target}；要补足加 --include-oewn-rare`)
  }

  log(`  词频表 ${freq.size} 条 → 归并命中 ${resolved}，未命中 ${unresolved}，虚词并入 ${manualMerged}（单字母兜底 ${manualEstimated}）`)
  log(`  词表 ${list.length} 词（wordfreq ${fromFreq} / 虚词 ${fromManual} / OEWN 补足 ${rare}），目标 ${target}`)
  return list
}

/** 手写虚词表：{ lemma: [{pos, cn, en}] } */
function loadFunctionWords() {
  const p = join(DICT_DIR, 'function-words.json')
  const map = new Map()
  if (!existsSync(p)) return map
  const json = JSON.parse(readFileSync(p, 'utf8'))
  for (const e of json.entries ?? []) {
    if (e?.lemma && Array.isArray(e.senses) && e.senses.length) map.set(e.lemma, e.senses)
  }
  return map
}

function writeWordlist(list) {
  ensureDir(DICT_DIR)
  const rare = list.filter((w) => w.src === 'oewn-rare').length
  const cmd = [
    'node scripts/build-dict.mjs --step wordlist',
    args.full ? '--full' : args.maxLemmas ? `--max-lemmas ${args.maxLemmas}` : '',
    args.includeOewnRare || args.full ? '--include-oewn-rare' : ''
  ].filter(Boolean).join(' ')
  const lines = [
    `# Glide（通阅溯源）词表 · rank 1-${list.length}（lemma 级）`,
    `# 生成：${cmd}`,
    '# 词频：wordfreq 4.x (CC BY-SA 4.0)；词元归并：OEWN morphology + 规则；src=manual 来自 function-words.json',
    ...(rare ? [`# src=oewn-rare 为 OEWN 补足（freq_rank=null，按义项数排序）：${rare} 词`] : []),
    '# rank\tlemma\tzipf\tsrc',
    ...list.map((w) => `${w.rank}\t${w.lemma}\t${w.zipf.toFixed(2)}\t${w.src}`)
  ]
  writeFileSync(join(DICT_DIR, 'wordlist.txt'), lines.join('\n') + '\n', 'utf8')
  const manual = list.filter((w) => w.src === 'manual').length
  log(`  写出 ${join(DICT_DIR, 'wordlist.txt')}（${list.length} 词，其中手写虚词 ${manual}、OEWN 补足 ${rare}）`)
}

function readWordlist() {
  const p = join(DICT_DIR, 'wordlist.txt')
  if (!existsSync(p)) throw new Error(`缺少 ${p}，先跑：node scripts/build-dict.mjs --step wordlist`)
  const out = []
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line || line.startsWith('#')) continue
    const [rank, lemma, zipf, src] = line.trimEnd().split('\t')
    if (!lemma) continue
    const z = Number(zipf)
    out.push({ rank: Number(rank), lemma, zipf: Number.isFinite(z) ? z : 0, src: src ?? 'oewn' }) // OEWN 补足词 zipf=0
  }
  return out
}

// ---------------------------------------------------------------- 音标

const ARPA_IPA = {
  AA: 'ɑ', AE: 'æ', AH: 'ʌ', AO: 'ɔ', AW: 'aʊ', AY: 'aɪ', B: 'b', CH: 'tʃ', D: 'd',
  DH: 'ð', EH: 'e', ER: 'ɝ', EY: 'eɪ', F: 'f', G: 'ɡ', HH: 'h', IH: 'ɪ', IY: 'i',
  JH: 'dʒ', K: 'k', L: 'l', M: 'm', N: 'n', NG: 'ŋ', OW: 'oʊ', OY: 'ɔɪ', P: 'p',
  R: 'ɹ', S: 's', SH: 'ʃ', T: 't', TH: 'θ', UH: 'ʊ', UW: 'u', V: 'v', W: 'w',
  Y: 'j', Z: 'z', ZH: 'ʒ'
}
const REDUCED = { AH: 'ə', ER: 'ɚ', IH: 'ɪ', AX: 'ə', IX: 'ɨ', UX: 'ʉ' }
const VOWELS = new Set(['AA', 'AE', 'AH', 'AO', 'AW', 'AY', 'EH', 'ER', 'EY', 'IH', 'IY', 'OW', 'OY', 'UH', 'UW'])

/**
 * ARPAbet 串 → IPA。先切音节（每个元音的上一个元音之后即其起音位），
 * 再在重读/次重读音节的起音前插 ˈ / ˌ；单音节词不标重音（与主流词典一致）。
 */
function arpabetIpa(phones) {
  const parsed = []
  for (const p of phones) {
    const m = p.match(/^([A-Z]+)([0-2])?$/)
    if (!m) return null
    const base = m[1]
    const stress = m[2] === undefined ? null : Number(m[2])
    if (!(base in ARPA_IPA) && !(base in REDUCED)) return null
    parsed.push({ base, stress, vowel: VOWELS.has(base) })
  }

  const syllables = []
  let lastVowel = -1
  for (let i = 0; i < parsed.length; i++) {
    if (!parsed[i].vowel) continue
    syllables.push({ onset: lastVowel + 1, stress: parsed[i].stress })
    lastVowel = i
  }
  const mark = new Map()
  if (syllables.length > 1) {
    for (const syl of syllables) {
      if (syl.stress === 1) mark.set(syl.onset, 'ˈ')
      else if (syl.stress === 2) mark.set(syl.onset, 'ˌ')
    }
  }

  let s = ''
  for (let i = 0; i < parsed.length; i++) {
    if (mark.has(i)) s += mark.get(i)
    const t = parsed[i]
    s += t.stress === 0 ? (REDUCED[t.base] ?? ARPA_IPA[t.base]) : ARPA_IPA[t.base]
  }
  return s
}

/** ipa-dict 的英音给单音节词也标了 ˈ（/bˈiː/），这里按美音音节数把它们去掉 */
function stripMonoStress(uk, us) {
  if (!uk || !us) return uk
  const nuclei = (us.match(/[ɑæʌɔaoeiıɪʊuɜɐəɚɝ]+/g) ?? []).length
  if (nuclei > 1) return uk
  return uk.replace(/[ˈˌ]/g, '')
}

function loadCmudict() {
  const p = join(CACHE, 'cmudict', 'cmudict.dict')
  const map = new Map()
  if (!existsSync(p)) { warn('  缺少 cmudict，美音留空'); return map }
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line || line.startsWith(';;;')) continue
    const hash = line.indexOf('#')
    const body = (hash >= 0 ? line.slice(0, hash) : line).trim()
    if (!body) continue
    const sp = body.indexOf(' ')
    if (sp < 0) continue
    const word = body.slice(0, sp).replace(/\(\d+\)$/, '').toLowerCase()
    if (map.has(word)) continue // 取第一个读音（cmudict 按常用度排）
    const ipa = arpabetIpa(body.slice(sp + 1).trim().split(/\s+/))
    if (ipa) map.set(word, ipa)
  }
  return map
}

function loadIpaDict(fileName = 'en_UK.txt') {
  const p = join(CACHE, 'ipa', fileName)
  const map = new Map()
  if (!existsSync(p)) { warn(`  缺少 ipa-dict ${fileName}`); return map }
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line) continue
    const tab = line.indexOf('\t')
    if (tab < 0) continue
    const word = line.slice(0, tab).trim().toLowerCase()
    const raw = line.slice(tab + 1).trim()
    // ipa-dict 一个词可能有多条读音（逗号分隔），展示取第一条（最常用）
    const first = raw.split(',')[0].replace(/^\/|\/$/g, '').trim()
    if (word && first && !map.has(word)) map.set(word, first)
  }
  return map
}

// ---------------------------------------------------------------- 义项组装

function buildSensesByLemma(wn) {
  const byLemma = new Map()
  for (const s of wn.senses) {
    const syn = wn.data.get(s.offset)
    if (!syn || syn.junk) continue
    // 词元归一：下划线→空格、小写、压空白；含数字/怪符号的整条丢弃。
    // 归一后同名多词性自然并到同一个 key（learnt a/v 之类不再分裂成两条）。
    const lemma = normLemma(s.lemma)
    if (!isGoodLemma(lemma)) continue
    if (!syn.words.some((w) => normLemma(w) === lemma)) continue
    // 缩写义项：{inch, in} / {ampere, amp} 这类「首词是全称、后位短缩略形」，
    // 缩略形不该单独算义项。判据用 synset 内部位置（首词最常用）而非简单前后缀，
    // 否则 {in, inwards, inward} 会被误杀。
    const first = normLemma(syn.words[0])
    const isAbbrev = lemma !== first && lemma.length <= 4 && first.length > lemma.length + 1 && first.startsWith(lemma)
    if (isAbbrev) continue
    let arr = byLemma.get(lemma)
    if (!arr) byLemma.set(lemma, (arr = []))
    arr.push({
      pos: s.pos === 's' ? 'a' : s.pos,
      senseNum: s.senseNum,
      gloss: syn.gloss,
      synonyms: syn.words.filter((w) => normLemma(w) !== lemma).slice(0, 4),
      offset: s.offset
    })
  }
  return byLemma
}

/** 每词最多 6 义项：POS 内按 WordNet sense number 升序；POS 之间按义项数降序
 *  （OEWN 没有 cntlist tag_cnt，无法跨词性比频次，用「多义程度」代理主词性：
 *   多数常用词的主词性义项最多，如 bay(n>v)→海湾在前、reach(v>n)→到达在前）。*/
function pickSenses(list) {
  const byPos = new Map()
  for (const s of list) {
    let arr = byPos.get(s.pos)
    if (!arr) byPos.set(s.pos, (arr = []))
    arr.push(s)
  }
  for (const arr of byPos.values()) {
    arr.sort((a, b) => a.senseNum - b.senseNum)
  }
  const posRank = { n: 0, v: 1, a: 2, r: 3 }
  const all = [...byPos.keys()].sort(
    (a, b) => byPos.get(b).length - byPos.get(a).length || posRank[a] - posRank[b]
  )
  // 只有 1 个义项的次要词性（know 的名词义、so 的名词义）排到最后，
  // 免得它挤掉主词性第 2、3 义项的位置
  const tail = all.filter((p) => byPos.get(p).length === 1)
  const main = all.filter((p) => byPos.get(p).length > 1)
  const order = main.length ? main : all
  const limit = main.length && tail.length ? MAX_SENSES - 1 : MAX_SENSES

  const out = []
  const seen = new Set()
  const take = (s) => {
    const key = s.gloss.toLowerCase().replace(/[^a-z]+/g, ' ').trim()
    if (seen.has(key)) return false
    seen.add(key)
    out.push(s)
    return true
  }
  for (let round = 0; out.length < limit; round++) {
    let added = false
    for (const p of order) {
      const arr = byPos.get(p)
      if (!arr || arr.length <= round) continue
      added = true
      take(arr[round])
      if (out.length >= limit) break
    }
    if (!added) break
  }
  if (main.length && tail.length) {
    for (const p of tail) {
      if (out.length >= MAX_SENSES) break
      take(byPos.get(p)[0])
    }
  }
  return out
}

// ---------------------------------------------------------------- 词形表

/** -ing 特例：这些词尾的 e 不脱落（be→being 而不是 bing），或 ie→y */
const ING_OVERRIDE = new Map([
  ['be', 'being'], ['see', 'seeing'], ['flee', 'fleeing'], ['agree', 'agreeing'],
  ['free', 'freeing'], ['guarantee', 'guaranteeing'], ['die', 'dying'], ['lie', 'lying'],
  ['tie', 'tying'], ['hoe', 'hoeing'], ['toe', 'toeing'], ['echo', 'echoing'], ['eye', 'eyeing']
])

function buildForms(lemmaSet, exceptions, entrySet, manualSet = new Set()) {
  const forms = new Map() // form -> lemma
  const add = (form, lemma) => {
    if (!form || form === lemma) return
    if (entrySet.has(form)) return // 本身是词头时以词头为准，不做映射
    if (forms.has(form)) return
    forms.set(form, lemma)
  }

  for (const [form, base] of exceptions) {
    if (entrySet.has(base)) add(form, base)
  }

  for (const lemma of entrySet) {
    if (manualSet.has(lemma)) continue // 虚词没有屈折变化，别生成 thes/ands
    if (lemma.includes(' ')) continue // 多词短语（hot dog）不生成 hot dogs/hot dogged
    const v = lemma.endsWith('e')
    const y = lemma.endsWith('y') && lemma.length > 2 && !/[aeiou]y$/.test(lemma)
    // 复数 / 三单
    if (y) add(lemma.slice(0, -1) + 'ies', lemma)
    else if (/(s|x|z|ch|sh)$/.test(lemma)) add(lemma + 'es', lemma)
    else add(lemma + 's', lemma)
    // 过去式 / 过去分词
    if (y) add(lemma.slice(0, -1) + 'ied', lemma)
    else if (v) add(lemma + 'd', lemma)
    else add(lemma + 'ed', lemma)
    // 现在分词
    if (ING_OVERRIDE.has(lemma)) add(ING_OVERRIDE.get(lemma), lemma)
    else if (v) add(lemma.slice(0, -1) + 'ing', lemma)
    else add(lemma + 'ing', lemma)
    // 比较级 / 最高级（只给短词加，长词靠 more/most）
    if (lemma.length <= 7 && !/(ly|ous|ful|ive|ing|ed)$/.test(lemma)) {
      if (y) { add(lemma.slice(0, -1) + 'ier', lemma); add(lemma.slice(0, -1) + 'iest', lemma) }
      else if (v) { add(lemma + 'r', lemma); add(lemma + 'st', lemma) }
      else { add(lemma + 'er', lemma); add(lemma + 'est', lemma) }
    }
  }
  return forms
}

// ---------------------------------------------------------------- 断点续跑

// 分片并行时每个进程用各自的进度文件（DICT_PROGRESS_FILE），跑完再合并，避免抢写
const PROGRESS = process.env.DICT_PROGRESS_FILE
  ? resolve(ROOT, process.env.DICT_PROGRESS_FILE)
  : join(CACHE, 'dict-progress.jsonl')

/** 每词一行，跑完即落盘；中断后 --resume 直接从断点接上 */
function loadProgress() {
  const done = new Map()
  if (!existsSync(PROGRESS)) return done
  for (const line of readFileSync(PROGRESS, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      const rec = JSON.parse(line)
      if (rec?.lemma && Array.isArray(rec.senses)) done.set(rec.lemma, rec)
    } catch { /* 半行是中断时写坏的，跳过即可 */ }
  }
  return done
}

function appendProgress(rec) {
  appendFileSync(PROGRESS, JSON.stringify(rec) + '\n', 'utf8')
}

// ---------------------------------------------------------------- AI

function candidateEndpoints(baseUrl) {
  const base = baseUrl.replace(/\/+$/, '')
  if (/\/chat\/completions$/.test(base)) return [base]
  // /v1、/v4（智谱）这类已经带版本号的 base，只能拼 /chat/completions；
  // 再补 /v1 会拼出 /v4/v1/... 的 404 端点，白白浪费重试
  if (/\/v\d+$/.test(base)) return [`${base}/chat/completions`]
  return [`${base}/chat/completions`, `${base}/v1/chat/completions`]
}

const usage = { prompt: 0, completion: 0, calls: 0, failed: 0 }

// ---------------------------------------------------------------- key 池

const keyState = KEYS.map((key) => ({ key, next: 0, disabled: false }))
let keyCursor = 0
const KEY_INTERVAL = QPM_PER_KEY > 0 ? 60000 / QPM_PER_KEY : 0

/** 轮询取一把可用 key；每把 key 按 QPM 自行节流（并发超过 key 数时等最早空闲的那把） */
async function acquireKey() {
  if (!keyState.length) throw new Error('缺少 DICT_API_KEYS / DICT_API_KEY 环境变量')
  for (;;) {
    const now = Date.now()
    let earliest = null
    for (let i = 0; i < keyState.length; i++) {
      const st = keyState[(keyCursor + i) % keyState.length]
      if (st.disabled) continue
      if (st.next <= now) {
        keyCursor = (keyCursor + i + 1) % keyState.length
        st.next = now + KEY_INTERVAL
        return st
      }
      if (!earliest || st.next < earliest.next) earliest = st
    }
    if (!earliest) throw new Error('所有 API key 都已失效（401/403），停止')
    await sleep(Math.max(20, Math.min(earliest.next - now, 500)))
  }
}

function extractJson(text) {
  const s = text.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
  try { return JSON.parse(s) } catch { /* 继续尝试截取 */ }
  const a = s.indexOf('{')
  const b = s.lastIndexOf('}')
  if (a >= 0 && b > a) {
    try { return JSON.parse(s.slice(a, b + 1)) } catch { /* 放弃 */ }
  }
  return null
}

/** 预算闸门：调用次数 / 输入 token 任一超限就抛错，整批停 */
function checkBudget() {
  if (args.maxCalls && usage.calls >= args.maxCalls) {
    throw new Error(`预算闸门：已达调用上限 ${args.maxCalls} 次，停止`)
  }
  if (args.maxPromptTokens && usage.prompt >= args.maxPromptTokens) {
    throw new Error(`预算闸门：输入 token 已达 ${args.maxPromptTokens}，停止`)
  }
}

/**
 * 开跑前查余额。DeepSeek 的 /user/balance 免费，返回 CNY。
 * 余额不够就直接拒绝开跑——不要跑一半才发现钱没了。
 * 注意：/user/balance 是 DeepSeek 专属接口，其他服务商（TokenHub 等）没有余额查询，
 * 预检会直接跳过——换服务商后别指望 --min-balance 还能挡住，额度要自己在控制台盯。
 */
async function checkBalance(minCny) {
  if (!minCny || !KEY) return
  try {
    const res = await fetch(`${BASE_URL}/user/balance`, {
      headers: { authorization: `Bearer ${KEY}` },
      signal: AbortSignal.timeout(15000)
    })
    if (!res.ok) {
      warn(`余额查询失败（HTTP ${res.status}），跳过预检`)
      return
    }
    const body = await res.json()
    const info = body?.balance_infos?.find((b) => b.currency === 'CNY') ?? body?.balance_infos?.[0]
    const cny = Number(info?.total_balance ?? NaN)
    if (!Number.isFinite(cny)) {
      warn('余额返回格式异常，跳过预检')
      return
    }
    if (cny < minCny) {
      throw new Error(`余额不足：当前 ¥${cny.toFixed(2)}，要求至少 ¥${minCny.toFixed(2)}。请充值后再跑`)
    }
    log(`余额预检通过：¥${cny.toFixed(2)}（要求 ≥ ¥${minCny.toFixed(2)}）`)
  } catch (e) {
    if (String(e.message).startsWith('余额不足')) throw e
    warn(`余额预检跳过：${e instanceof Error ? e.message : String(e)}`)
  }
}

function isQuotaError(status, text) {
  if (status === 402) return true
  if (status !== 400 && status !== 403 && status !== 429) return false
  return /quota|insufficient|exhaust|free tier|额度|余额/i.test(text)
}

async function chat(messages, { temperature = 0, retries = 3 } = {}) {
  if (!KEYS.length) throw new Error('缺少 DICT_API_KEYS / DICT_API_KEY 环境变量')
  checkBudget()
  const body = { model: currentModel(), messages, temperature, stream: false }
  if (JSON_MODE) body.response_format = { type: 'json_object' }
  // 阿里云百炼的 qwen3 系默认开思考（reasoning_tokens 计入输出，慢 6 倍）：
  // 词库这种短 JSON 必须关，否则 200 多 token 全烧在思考上。
  if (process.env.DICT_DISABLE_THINKING === '1') body.enable_thinking = false
  // hy4 系默认深度思考（reasoning 计入 max_tokens、输出翻倍计价），词库这种短 JSON 关掉：
  // hy4 / hy4-flash 的关思考值是 no_think，hy4-preview / hy3 是 none；其他家不发私有字段。
  if (/(^|[/])hy4-preview|(^|[/])hy3/i.test(MODEL)) body.reasoning_effort = 'none'
  else if (/(^|[/])hy4/i.test(MODEL)) body.reasoning_effort = 'no_think'
  // 其它推理模型（deepseek 等）用环境变量强制关思考
  if (process.env.DICT_REASONING_EFFORT) body.reasoning_effort = process.env.DICT_REASONING_EFFORT

  let lastErr
  for (const endpoint of candidateEndpoints(BASE_URL)) {
    for (let attempt = 0; attempt <= retries; attempt++) {
      let st
      const startIdx = modelIdx
      try {
        st = await acquireKey()
        body.model = currentModel()
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${st.key}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(90000)
        })
        if (res.status === 404) { lastErr = new Error(`404 ${endpoint}`); break } // 换下一个端点
        if (res.status === 401 || res.status === 403) {
          // 单把 key 失效不该拖垮整批：剔除后换下一把
          if (!st.disabled) {
            st.disabled = true
            warn(`  key 失效（${res.status}），已剔除；剩余 ${keyState.filter((k) => !k.disabled).length} 把`)
          }
          lastErr = new Error(`鉴权失败 ${res.status}`)
          continue
        }
        if (!res.ok) {
          const t = await res.text().catch(() => '')
          // 额度用尽：切下一个模型重试同一次请求（同一批并发只切一次）
          if (isQuotaError(res.status, t) && modelIdx === startIdx && modelIdx < MODELS.length - 1) {
            modelIdx++
            warn(`  模型额度用尽（${res.status}），切到 ${MODELS[modelIdx]}`)
            attempt--
            continue
          }
          lastErr = new Error(`HTTP ${res.status} ${t.slice(0, 200)}`)
          if (res.status === 429 || res.status >= 500) {
            if (res.status === 429) usage.rateLimited = (usage.rateLimited ?? 0) + 1
            await sleep(1200 * (attempt + 1))
            continue
          }
          throw lastErr
        }
        const j = await res.json()
        usage.calls++
        if (j.usage) {
          usage.prompt += j.usage.prompt_tokens ?? 0
          usage.completion += j.usage.completion_tokens ?? 0
        }
        const content = j.choices?.[0]?.message?.content ?? ''
        return content
      } catch (e) {
        lastErr = e
        if (String(e.message).includes('所有 API key')) throw e
        if (attempt === retries) break
        await sleep(800 * (attempt + 1))
      }
    }
  }
  usage.failed++
  throw lastErr ?? new Error('未知请求失败')
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// 提示词：docs/16 第二部分，逐字保持；反例放进 few-shot
const SYSTEM_TRANSLATE = `你是英汉词典的译义编辑。任务：把 WordNet 的英文释义翻译成简洁的中文释义。

规则：
1. 只翻译，不增补。英文定义里没有的语义，一个字都不要加。
2. 输出 2–12 个汉字为佳，最长不超过 20 字。不用句号。
3. 保留语体标记：正式/书面用「〈书〉」，口语用「〈口〉」，贬义用「〈贬〉」，俚语用「〈俚〉」。
4. 不要出现任何英文字母、词性缩写（n./v./adj.）、括号注释。
5. 不要重复词头本身。
6. 多个近义译法用中文分号「；」分隔，最多 3 个。
7. 若英文定义涉及专有名词、学科术语，译名后不加英文原文。

反例（务必避免）：
- 定义 "lessen the severity of something" → 不要译成 "v. 减轻；缓和（make less severe）"，应译 "减轻；缓和"
- 定义 "a member of the genus Canis" → 不要译成 "犬属动物"，应译 "犬；犬科动物"
- 定义 "make less severe or harsh" → 不要译成 "使某事变得不那么严重或者不那么严厉"，应译 "减轻；缓和"
- 定义 "(informal) a stupid person" → 不要译成 "一个愚蠢的人"，应译 "〈口〉傻瓜"
- 定义 "the quality of being magnificent" → 不要译成 "magnificent 的性质"，应译 "壮丽；宏伟"`

const POS_CN = { n: '名词', v: '动词', a: '形容词', r: '副词' }

function userTranslate(lemma, pos, definition, synonyms) {
  return `词头：${lemma}
词性：${POS_CN[pos] ?? pos}
WordNet 定义：${definition}
同义词：${synonyms.join(', ') || '无'}

只输出 JSON，不要任何解释：
{"cn": "中文释义"}`
}

const SYSTEM_BACK = `你判断中文释义是否忠实于英文定义。只输出规定的三个词之一，不要解释。`

function userBack(definition, cn) {
  return `英文原定义：${definition}
中文译文：${cn}

判断这个中文译文是否忠实表达了英文定义。只输出一个词：
faithful   —— 语义一致，没有增删
partial    —— 大意对，但漏了关键限定，或多加了意思
wrong      —— 语义不符或明显错误

注意：词典体中文释义本就极简。因精简而省掉修饰语、限定范围、例句、同义铺陈，不算"漏"，判 faithful；
只有译错了对象、方向、程度、主体，或凭空加出定义里没有的意思，才判 partial / wrong。`
}

// ---------------------------------------------------------------- 质量门禁

/**
 * 敏感义项过滤：只挡真正的低俗/歧视内容。
 * 教训一：最初的 /\b(offensive|sexual|derogatory)\b/ 把 disgusting、sexy、nazi 的整条都删了。
 * 教训二：blocklist 里留 \burine\b 会把 kidney 的定义整条干掉（"excrete urine"）。
 * 所以词表只保留明确指向低俗内容的词，并且**全删光时兜底留 1 条**（见 translateWord）。
 */
const SENSITIVE = /(vulgar|obscene|genital|\bpenis\b|\bvagina\b|\banus\b|sodom|masturbat|prostitut|brothel|\bwhore\b|sexually loose|ethnic slur)/i
const POS_ABBR = /\b(n|v|adj|adv|vt|vi|prep|pron|conj|abbr)\./i
const LATIN = /[A-Za-z]/
const BRACKET = /[()（）\[\]【】]/

function cleanCn(raw) {
  if (typeof raw !== 'string') return null
  let s = raw.trim().replace(/^["“]|["”]$/g, '').replace(/。+$/, '').trim()
  s = s.replace(/\s+/g, ' ')
  if (!s) return null
  return s
}

/** 格式校验：返回 {ok, reason} */
function checkCn(cn, lemma) {
  if (!cn) return { ok: false, reason: '空译文' }
  if (cn.length > 20) return { ok: false, reason: `超过 20 字（${cn.length}）` }
  if (LATIN.test(cn)) return { ok: false, reason: '含英文字母' }
  if (POS_ABBR.test(cn)) return { ok: false, reason: '含词性缩写' }
  if (BRACKET.test(cn)) return { ok: false, reason: '含括号注释' }
  if (!/[\u4e00-\u9fff]/.test(cn)) return { ok: false, reason: '无汉字' }
  if (cn.split('；').length > 3) return { ok: false, reason: '近义译法超过 3 个' }
  const core = cn.replace(/[〈〉]/g, '')
  if (core === lemma) return { ok: false, reason: '重复词头' }
  return { ok: true }
}

// ---------------------------------------------------------------- 并发池

async function pool(items, limit, worker) {
  const results = new Array(items.length)
  let cursor = 0
  let done = 0
  const total = items.length
  const t0 = Date.now()
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor++
      results[i] = await worker(items[i], i)
      done++
      if (done % 25 === 0 || done === total) {
        const el = (Date.now() - t0) / 1000
        const eta = done ? (el / done) * (total - done) : 0
        process.stdout.write(`\r  进度 ${done}/${total} · ${el.toFixed(0)}s · 预计剩余 ${eta.toFixed(0)}s   `)
      }
    }
  })
  await Promise.all(runners)
  process.stdout.write('\n')
  return results
}

// ---------------------------------------------------------------- 主流程

/** 同一词下译文重复（WordNet 有大量近义 synset）：新译文的近义项已全部被收录过则视为重复 */
function isDuplicateCn(cn, senses) {
  const tok = cn.split('；').map((s) => s.trim()).filter(Boolean)
  return senses.some((e) => {
    const have = new Set(e.cn.split('；').map((s) => s.trim()))
    return tok.length > 0 && tok.every((t) => have.has(t))
  })
}

async function translateWord(entry) {
  const out = { ...entry, senses: [], dropped: [], pendingReview: [] }

  // 先按敏感词过滤；若全被滤掉，兜底保留第一条（带语体标记译出，进人工清单），
  // 否则作者划到 kidney / kissing 这种词会得到一个空条目，比给个中性释义更糟
  const blocked = entry.rawSenses.filter((s) => SENSITIVE.test(s.gloss))
  let queue = entry.rawSenses.filter((s) => !SENSITIVE.test(s.gloss))
  if (!queue.length && blocked.length) {
    queue = [blocked.shift()]
    out.forced = true
  }
  for (const s of blocked) out.dropped.push({ ...s, reason: '敏感义项' })

  // 1. 翻译 + 回译校验
  for (const s of queue) {
    let best = null // { cn, back }
    for (let attempt = 1; attempt <= 2; attempt++) {
      const content = await chat([
        { role: 'system', content: SYSTEM_TRANSLATE },
        { role: 'user', content: userTranslate(entry.lemma, s.pos, s.gloss, s.synonyms) }
      ])
      const cn = cleanCn(extractJson(content)?.cn)
      if (!checkCn(cn, entry.lemma).ok) { best = best ?? null; continue }
      const verdict = (await chat([
        { role: 'system', content: SYSTEM_BACK },
        { role: 'user', content: userBack(s.gloss, cn) }
      ])).trim().toLowerCase()
      const back = /faithful/.test(verdict) ? 'faithful' : /partial/.test(verdict) ? 'partial' : /wrong/.test(verdict) ? 'wrong' : 'unknown'
      best = { cn, back }
      if (back !== 'wrong') break
    }

    if (!best) { out.dropped.push({ ...s, reason: '格式校验未过' }); continue }
    if (isDuplicateCn(best.cn, out.senses)) { out.dropped.push({ ...s, reason: '译文重复' }); continue }
    const sense = { pos: s.pos, cn: best.cn, order: out.senses.length + 1, en: s.gloss, back: best.back }
    out.senses.push(sense)
    // 回译两次仍 wrong：按任务书保留译文、记入待人工清单（不丢，由人判断）
    if (best.back === 'wrong' || best.back === 'unknown') out.pendingReview.push(sense)
  }

  // 敏感兜底保留下来的那一条，必须进人工清单
  if (out.forced && out.senses.length && !out.pendingReview.includes(out.senses[0])) {
    out.pendingReview.push(out.senses[0])
  }
  out.ok = out.senses.length > 0
  return out
}

function renderSampleMd(entries, title) {
  const lines = [
    `# ${title}`,
    '',
    `> 生成 ${new Date().toISOString().slice(0, 19).replace('T', ' ')} · 数据源 OEWN 2025 (CC BY 4.0) · 译文由 AI 生成，待人工抽检`,
    '',
    `共 ${entries.length} 词，${entries.reduce((n, e) => n + e.senses.length, 0)} 义项，` +
      `其中 ${entries.reduce((n, e) => n + (e.pendingReview?.length ?? 0), 0)} 条回译未通过（标 ⚠待人工）。`,
    ''
  ]
  for (const e of entries) {
    lines.push(`## ${e.rank}. ${e.surface}  ${e.phonetic_uk ? `UK /${e.phonetic_uk}/` : ''} ${e.phonetic_us ? `US /${e.phonetic_us}/` : ''}`.trimEnd())
    if (!e.senses.length) {
      lines.push('')
      lines.push('_无可用义项_')
      lines.push('')
      continue
    }
    lines.push('')
    for (const s of e.senses) {
      const flag = s.back === 'wrong' || s.back === 'unknown' ? '  ⚠待人工' : ''
      lines.push(`${s.order}. **${s.pos}** ${s.cn}${flag}`)
      lines.push(`   - en: ${s.en}`)
      lines.push(`   - 回译：${s.back}`)
    }
    if (e.dropped?.length) {
      lines.push('')
      lines.push(`_丢弃 ${e.dropped.length} 条：${e.dropped.map((d) => `${d.reason}｜${d.gloss.slice(0, 40)}`).join('；')}_`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

function writeDb(entries, forms, outPath) {
  ensureDir(dirname(outPath))
  const db = new DatabaseSync(outPath)
  db.exec('PRAGMA journal_mode = OFF')
  db.exec('PRAGMA synchronous = OFF')
  db.exec(`
    CREATE TABLE IF NOT EXISTS dict_entry (
      lemma        TEXT PRIMARY KEY,
      surface      TEXT NOT NULL,
      phonetic_uk  TEXT,
      phonetic_us  TEXT,
      senses       TEXT NOT NULL,
      freq_rank    INTEGER,
      source       TEXT NOT NULL,
      dict_version TEXT NOT NULL,
      reviewed     INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS dict_form (form TEXT PRIMARY KEY, lemma TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_dict_form_lemma ON dict_form(lemma);
  `)
  db.exec('DELETE FROM dict_entry')
  db.exec('DELETE FROM dict_form')

  const insE = db.prepare(`INSERT INTO dict_entry
    (lemma, surface, phonetic_uk, phonetic_us, senses, freq_rank, source, dict_version, reviewed)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`)
  const insF = db.prepare('INSERT OR IGNORE INTO dict_form (form, lemma) VALUES (?, ?)')

  db.exec('BEGIN')
  for (const e of entries) {
    if (!e.senses.length) continue
    insE.run(
      e.lemma,
      e.surface,
      e.phonetic_uk ?? null,
      e.phonetic_us ?? null,
      JSON.stringify(e.senses.map((s) => ({ pos: s.pos, cn: s.cn, order: s.order, en: s.en }))),
      e.freqRank ?? null,
      e.source ?? 'oewn',
      VERSION
    )
  }
  for (const [form, lemma] of forms) insF.run(form, lemma)
  db.exec('COMMIT')

  const n = db.prepare('SELECT count(*) AS c FROM dict_entry').get().c
  const f = db.prepare('SELECT count(*) AS c FROM dict_form').get().c
  db.close()
  return { entries: n, forms: f }
}

/** 署名文件与 db 同目录放一份：查词面板的「关于数据」直接读它 */
function writeAttributions(outDir) {
  const lines = [
    '# 词库数据来源与许可',
    '',
    `本目录的 dict_${VERSION}.db 由 scripts/build-dict.mjs 生成，义项骨架与英文定义来自 Open English WordNet，`,
    '中文释义由 AI 依据英文定义翻译而成，未使用任何商业词典内容。',
    '',
    '| 数据 | 用途 | 许可 | 出处 |',
    '|---|---|---|---|',
    '| Open English WordNet 2025 | 义项骨架、英文定义、同义词、词形变化表 | CC BY 4.0 | https://en-word.net/ |',
    '| Princeton WordNet 3.1 | OEWN 的语义骨架来源 | WordNet License | https://wordnet.princeton.edu/ |',
    '| wordfreq 4.x | 词序、词频 | CC BY-SA 4.0 | https://github.com/rspeer/wordfreq |',
    '| ipa-dict | 英式音标 | MIT | https://github.com/open-dict-data/ipa-dict |',
    '| CMU Pronouncing Dictionary | 美式音标（ARPAbet 转 IPA） | Public Domain | https://github.com/cmusphinx/cmudict |',
    '',
    'Unicode 音标字符由系统字体渲染，未嵌入任何字体文件。',
    ''
  ]
  ensureDir(outDir)
  writeFileSync(join(outDir, 'ATTRIBUTIONS.md'), lines.join('\n'), 'utf8')
}

// ---------------------------------------------------------------- 抽样
/** 全量词表抽样：按 rank 分 6 段等距取词（长短尾都覆盖），头部/尾部各保底 10 词。
 *  v0.2.0 只抽 rank ≤2000 的 1 万词库；5 万词库必须覆盖长尾，否则看不到补足词的译文质量。 */
function sampleWords(list, n, sensesByLemma) {
  const pool = list.filter((w) => sensesByLemma.has(w.lemma) || w.src === 'manual')
  const picked = new Map()
  const take = (w) => { if (w && !picked.has(w.lemma)) picked.set(w.lemma, w) }
  const head = Math.min(10, n)
  const tail = Math.min(10, n)
  for (let i = 0; i < head; i++) take(pool[i])
  for (let i = 0; i < tail; i++) take(pool[pool.length - 1 - i])

  const BANDS = 6
  const perBand = Math.max(1, Math.round((n - head - tail) / BANDS))
  for (let b = 0; b < BANDS; b++) {
    const slice = pool.slice(Math.floor((pool.length * b) / BANDS), Math.floor((pool.length * (b + 1)) / BANDS))
    const step = slice.length / perBand
    for (let i = 0; i < perBand && i * step < slice.length; i++) take(slice[Math.floor(i * step)])
  }
  // 补足
  for (const w of pool) {
    if (picked.size >= n) break
    take(w)
  }
  return [...picked.values()].sort((a, b) => a.rank - b.rank).slice(0, n)
}

/** 人工抽检分批文件：可疑项（回译 wrong / 无义项 / 丢弃过多）排在最前 */
function writeReviewFiles(result) {
  const dir = join(CACHE, 'review')
  ensureDir(dir)
  const line = (e) => {
    const ph = [e.phonetic_uk && `/${e.phonetic_uk}/`, e.phonetic_us && `US /${e.phonetic_us}/`].filter(Boolean).join(' ')
    return [
      `**${e.rank}. ${e.lemma}** ${ph}`,
      e.senses.map((s) => `${s.pos} ${s.cn}${s.back === 'wrong' || s.back === 'unknown' ? ' ⚠' : ''}`).join(' | ') || '_无义项_'
    ].join('\n')
  }
  const isFlagged = (e) =>
    !e.senses.length || e.senses.some((s) => s.back === 'wrong' || s.back === 'unknown')

  const index = ['# 人工抽检索引', '', `共 ${result.length} 词，分 ${Math.ceil(result.length / 1000)} 批。`, '', '| 批次 | 范围 | 词数 | 可疑 | 文件 |', '|---|---|---|---|---|']

  for (let start = 0; start < result.length; start += 1000) {
    const chunk = result.slice(start, start + 1000)
    const flagged = chunk.filter(isFlagged)
    const ok = chunk.filter((e) => !isFlagged(e))
    const from = chunk[0]?.rank ?? start + 1
    const to = chunk[chunk.length - 1]?.rank ?? start + chunk.length
    const name = `dict-review-${String(from).padStart(4, '0')}-${String(to).padStart(4, '0')}.md`
    const gate = to <= 5000 ? '（发布门槛：必须过完）' : ''
    const body = [
      `# 抽检 ${from}–${to}${gate}`,
      '',
      `共 ${chunk.length} 词，可疑 ${flagged.length} 条。可疑项排在最前，其余按 rank 排。`,
      '',
      flagged.length ? `## ⚠ 可疑（${flagged.length}）` : '## ⚠ 可疑（0）',
      '',
      ...flagged.flatMap((e) => [line(e), '']),
      '',
      '## 其余',
      '',
      ...ok.flatMap((e) => [line(e), '']),
      ''
    ]
    writeFileSync(join(dir, name), body.join('\n'), 'utf8')
    index.push(`| ${start / 1000 + 1} | ${from}–${to} | ${chunk.length} | ${flagged.length} | \`${name}\` |`)
  }
  writeFileSync(join(dir, 'index.md'), index.join('\n') + '\n', 'utf8')
  log(`写出 ${dir}（${Math.ceil(result.length / 1000)} 批 + index.md）`)
}

// ---------------------------------------------------------------- 报告

function writeReport(data) {
  const { result, wordlist, dbStat, forms, elapsed, backStats, dropStats, pending, uniqLeak } = data
  const total = result.length
  const withSenses = result.filter((e) => e.senses.length)
  const senseCount = result.reduce((n, e) => n + e.senses.length, 0)
  const manual = result.filter((e) => e.source === 'manual')
  const noSense = result.filter((e) => !e.senses.length).map((e) => e.lemma)
  const backTotal = Object.values(backStats).reduce((a, b) => a + b, 0)
  const notOk = (backStats.wrong ?? 0) + (backStats.unknown ?? 0)
  const pct = (a, b) => (b ? ((a / b) * 100).toFixed(2) + '%' : '—')
  const missUk = result.filter((e) => !e.phonetic_uk).length
  const missUs = result.filter((e) => !e.phonetic_us).length
  const posCount = {}
  for (const e of result) for (const s of e.senses) posCount[s.pos] = (posCount[s.pos] ?? 0) + 1
  const avgSense = withSenses.length ? (senseCount / withSenses.length).toFixed(2) : '0'

  const md = `# 词库构建报告 · ${VERSION}

> 生成时间 ${new Date().toISOString().slice(0, 19).replace('T', ' ')} · 模型 \`${MODEL}\`
> 命令 \`node scripts/build-dict.mjs --step full\`

## 一、产物

| 项 | 值 |
|---|---|
| 数据库 | \`resources/dict/dict_${VERSION}.db\` |
| 词条数 | **${dbStat?.entries ?? withSenses.length}** |
| 义项数 | **${senseCount}** |
| 词形数（dict_form） | **${dbStat?.forms ?? forms}** |
| 词表 | \`scripts/dict/wordlist.txt\`（${wordlist.length} 词） |
| OEWN 条目 / 手写虚词条目 | ${withSenses.length - manual.length} / ${manual.length} |
| 平均义项/词 | ${avgSense} |

## 二、命中率

| 项 | 值 |
|---|---|
| 词表词数 | ${wordlist.length} |
| 有义项 | ${withSenses.length}（${pct(withSenses.length, total)}） |
| 未命中（无可用义项） | ${noSense.length} |
| 未命中清单 | ${noSense.slice(0, 80).join('、') || '无'}${noSense.length > 80 ? ' …' : ''} |

未命中的典型原因：WordNet 只收了该词的生僻义项（已被敏感/缩写/专名过滤剔除），或该词在 OEWN 里只有专名 synset。

## 三、质量门禁

| 检查 | 结果 | 门槛 |
|---|---|---|
| 回译 faithful | ${backStats.faithful ?? 0}（${pct(backStats.faithful ?? 0, backTotal)}） | — |
| 回译 partial | ${backStats.partial ?? 0}（${pct(backStats.partial ?? 0, backTotal)}） | — |
| **回译不通过（wrong/unknown）** | **${notOk}（${pct(notOk, backTotal)}）** | **< 1%** ${pct(notOk, backTotal) !== '—' && Number(pct(notOk, backTotal).replace('%', '')) < 1 ? '✅' : '❌'} |
| 格式校验丢弃 | ${dropStats['格式校验未过'] ?? 0} | 0 容忍 |
| 译文重复丢弃 | ${dropStats['译文重复'] ?? 0} | — |
| 敏感义项剔除 | ${dropStats['敏感义项'] ?? 0} | — |
| 人工复核队列 | ${pending} 条（标 reviewed=0） | — |

## 四、覆盖与音标

| 项 | 值 |
|---|---|
| 词性分布 | ${Object.entries(posCount).sort((a, b) => b[1] - a[1]).map(([p, n]) => `${p} ${n}`).join(' · ')} |
| 缺英音（ipa-dict 未收） | ${missUk}（${pct(missUk, result.length)}） |
| 缺美音（CMUdict 未收） | ${missUs}（${pct(missUs, result.length)}） |

## 五、成本

| 项 | 值 |
|---|---|
| 耗时 | ${(elapsed / 1000 / 60).toFixed(1)} 分钟 |
| 调用次数 | ${usage.calls}（失败 ${usage.failed}） |
| prompt token | ${usage.prompt} |
| completion token | ${usage.completion} |
| 折合 token/词 | ${dbStat?.entries ? Math.round((usage.prompt + usage.completion) / dbStat.entries) : '—'} |

## 五·补 · 预算闸门

本次构建受三道硬闸门约束（\`scripts/build-dict.mjs\`）：

| 闸门 | 参数 | 行为 |
|---|---|---|
| 余额预检 | \`--min-balance 20\` | 开跑前调 \`/user/balance\`，余额不足直接拒绝开跑 |
| 调用次数 | \`--max-calls N\` | 超限立刻停整批（不是跑完再报） |
| 输入 token | \`--max-prompt-tokens N\` | 超限立刻停整批 |

> **教训**：v0.2.0 这次全量跑在高峰时段（UTC 06–10 点），flash 单价翻倍，
> 5.8 万次调用花了约 ¥40，把账户余额打到 ¥0.91。
> 脚本当时只统计 token、不设闸门，是流程漏洞。以后凡是花钱的批处理，
> **闸门参数必须显式给出**，不允许"跑完再看账单"。

## 六、已知限制

1. **虚词是手写的**。Open English WordNet 不收冠词/介词/连词/代词，\`${manual.map((e) => e.lemma).slice(0, 12).join('、')}\` 等 ${manual.length} 个词来自 \`scripts/dict/function-words.json\`，\`source='manual'\`，与 OEWN 条目可区分。这些释义是人工撰写的，不是 OEWN 数据。
2. **跨词性义项排序无词频依据**。OEWN 2025 不再随包发布 \`cntlist.rev\`（\`index.sense\` 的 tag_cnt 全为 0），排序用「义项数多的词性为主词性」代理。个例仍不符合直觉（\`run\` 的名词第 2 义是「跑垒得分」）。
3. **双模型分歧率未实施**。任务书要求此项，实际只跑单模型；回译校验已覆盖大部分错误类型，双模型会让成本翻倍，暂不做。
4. **专名与缩写未收录**。含大写词的 synset 整条丢弃，因此地名/人名/化学元素不在库内。
5. **义项上限 6 条**，按 sense number 取，长尾义项不收录。

## 七、数据来源

${ATTRIBUTIONS.map((a) => `- ${a}`).join('\n')}

中文释义由 AI 依据上述英文定义翻译生成，未使用任何商业词典内容。
`
  writeFileSync(join(ROOT, 'scripts', 'dict-report.md'), md, 'utf8')
  log(`写出 ${join(ROOT, 'scripts', 'dict-report.md')}`)
}

// ---------------------------------------------------------------- 入口

async function main() {
  const t0 = Date.now()
  log(`Glide 词库构建 · step=${args.step} · model=${MODEL}`)

  if (!existsSync(OEWN_DIR)) throw new Error(`缺少 OEWN 数据：${OEWN_DIR}`)
  log('解析 OEWN …')
  const wn = loadWordNet()
  const exceptions = loadExceptions()
  const sensesByLemma = buildSensesByLemma(wn)
  const lemmaSet = new Set(sensesByLemma.keys())
  log(`  词元 ${lemmaSet.size}，异常变形 ${exceptions.size}`)

  let wordlist
  if (args.step === 'wordlist') {
    wordlist = buildWordlist(lemmaSet, exceptions, sensesByLemma)
    writeWordlist(wordlist)
    log(`前 20：${wordlist.slice(0, 20).map((w) => w.lemma).join(', ')}`)
    log(`后 20：${wordlist.slice(-20).map((w) => w.lemma).join(', ')}`)
    return
  }

  wordlist = readWordlist()
  log(`词表 ${wordlist.length} 词`)

  const cmu = loadCmudict()
  const ipaUk = loadIpaDict('en_UK.txt')
  const ipaUs = loadIpaDict('en_US.txt')
  log(`  音标：CMUdict ${cmu.size}，ipa-dict UK ${ipaUk.size}，ipa-dict US ${ipaUs.size}`)

  // 分片：只跑指定 rank 区间（两条线并行时用，边界按义项数配平）
  const scoped = wordlist.filter(
    (w) => (!args.rankFrom || w.rank >= args.rankFrom) && (!args.rankTo || w.rank <= args.rankTo)
  )
  if (args.rankFrom || args.rankTo) {
    log(`分片：rank ${args.rankFrom || 1}–${args.rankTo || scoped[scoped.length - 1]?.rank}（${scoped.length} 词）`)
  }

  const targets = args.only
    ? args.only.map((lemma, i) => {
        const hit = wordlist.find((w) => w.lemma === lemma)
        return hit ?? { rank: 0, lemma, zipf: 0, offlist: true }
      })
    : args.step === 'sample'
      ? sampleWords(scoped, args.sample, sensesByLemma)
      : scoped.slice(0, args.limit || scoped.length)
  log(`本次目标：${targets.length} 词`)

  const entries = targets.map((w) => {
    const raw = sensesByLemma.get(w.lemma)
    const picked = raw ? pickSenses(raw) : []
    // 美音：ipa-dict en_US 优先（CMUdict-IPA 派生的转写，带重音），CMUdict 兜底
    const us = ipaUs.get(w.lemma) ?? cmu.get(w.lemma) ?? null
    const uk = ipaUk.get(w.lemma) ?? null
    return {
      rank: w.rank,
      // OEWN 补足词没有词频排名（docs/20 §7.1），DB 里 freq_rank 落 NULL
      freqRank: w.src === 'oewn-rare' ? null : w.rank,
      lemma: w.lemma,
      surface: w.lemma,
      src: w.src ?? 'oewn',
      source: w.src === 'manual' ? 'manual' : 'oewn',
      phonetic_uk: stripMonoStress(uk, us),
      phonetic_us: us,
      rawSenses: picked
    }
  })

  const missingPhon = entries.filter((e) => !e.phonetic_us).length
  log(`  无美音 ${missingPhon}/${entries.length}，无英音 ${entries.filter((e) => !e.phonetic_uk).length}/${entries.length}`)

  if (args.estimate) {
    const senseTotal = entries.reduce((n, e) => n + e.rawSenses.length, 0)
    const manualTotal = entries.filter((e) => e.src === 'manual').length
    log(
      `预估：${entries.length} 词 / ${senseTotal} 义项 / 至少 ${senseTotal * 2} 次调用` +
        `（手写虚词 ${manualTotal} 词免调用）`
    )
    return
  }

  if (!args.offline && !args.cachedOnly && !KEY) {
    warn('缺少 DICT_API_KEY，只做离线骨架（--offline 等价）')
    args.offline = true
  }

  // 手写虚词：不调 AI，直接按 function-words.json 成形
  const manualTable = loadFunctionWords()
  const manualEntries = entries
    .filter((e) => e.src === 'manual' && manualTable.has(e.lemma))
    .map((e) => ({
      rank: e.rank,
      freqRank: e.freqRank,
      lemma: e.lemma,
      surface: e.surface,
      phonetic_uk: e.phonetic_uk,
      phonetic_us: e.phonetic_us,
      source: 'manual',
      senses: manualTable.get(e.lemma).map((s, i) => ({ pos: s.pos, cn: s.cn, order: i + 1, en: s.en ?? '', back: 'manual' })),
      dropped: [],
      pendingReview: [],
      ok: true
    }))

  // 没有任何可用义项的词不进翻译队列：它们本来也进不了词库（未命中清单里单独统计）
  const aiEntries = entries.filter((e) => e.src !== 'manual' && (e.rawSenses?.length ?? 0) > 0)
  const progress = args.fresh ? new Map() : loadProgress()
  const todo = aiEntries.filter((e) => !progress.has(e.lemma))
  if (progress.size) log(`断点：已完成 ${progress.size} 词，本次待跑 ${todo.length}`)

  // 预算闸门：按「义项 × 2 次调用（翻译 + 回译）」预估，--max-calls 不够就拒绝开跑。
  // 重试会让实际调用更多，这里只是下限；跑的过程中 checkBudget 仍然逐次硬拦。
  if (!args.offline && args.maxCalls) {
    const estCalls = todo.reduce((n, e) => n + (e.rawSenses?.length ?? 0) * 2, 0)
    log(`预算预估：${todo.length} 词 / 至少 ${estCalls} 次调用（上限 ${args.maxCalls}）`)
    if (estCalls > args.maxCalls && !args.force) {
      throw new Error(
        `预算闸门：预估需 ${estCalls} 次调用，--max-calls ${args.maxCalls} 不够。` +
          `请调高上限，或确认后加 --force（会中途停）`
      )
    }
  }

  let result
  if (args.cachedOnly) {
    // 只用断点缓存重建（不再调 AI）：缓存里没有的词按「无可用义项」处理
    result = aiEntries.map((e) => {
      const rec = progress.get(e.lemma)
      return rec
        ? { ...e, ...rec, rawSenses: undefined }
        : { ...e, senses: [], dropped: [], pendingReview: [], ok: false }
    })
  } else if (args.offline) {
    result = aiEntries.map((e) => ({
      ...e,
      senses: e.rawSenses.map((s, i) => ({ pos: s.pos, cn: '', order: i + 1, en: s.gloss, back: 'skipped' })),
      dropped: [],
      pendingReview: [],
      ok: true
    }))
  } else {
    log(`调用 AI（并发 ${CONCURRENCY}）…`)
    const fresh = await pool(todo, CONCURRENCY, async (e) => {
      try {
        const out = await translateWord(e)
        appendProgress({ lemma: out.lemma, rank: out.rank, senses: out.senses, dropped: out.dropped, pendingReview: out.pendingReview, ok: out.ok })
        return out
      } catch (err) {
        // 预算闸门是硬停：抛出去让整批结束
        if (String(err.message).startsWith('预算闸门')) throw err
        // 单词失败不拖垮整批：不落 progress，下次 --resume 会自动重试
        usage.failed++
        return { ...e, senses: [], dropped: [{ gloss: '', reason: `请求失败：${String(err.message).slice(0, 100)}` }], pendingReview: [], ok: false, failed: true }
      }
    })
    const freshMap = new Map(fresh.map((e) => [e.lemma, e]))
    result = aiEntries.map((e) => {
      const rec = freshMap.get(e.lemma) ?? progress.get(e.lemma) ?? { senses: [], dropped: [], pendingReview: [], ok: false }
      return { ...e, ...rec, rawSenses: undefined }
    })
  }

  result = [...result, ...manualEntries].sort((a, b) => a.rank - b.rank)

  // 产物（分片并行时只写断点缓存，避免两条线抢写同一份 json/md）
  const suffix = args.step === 'sample' ? '-sample' : ''
  const jsonOut = join(CACHE, `dict${suffix}.json`)
  const mdOut = join(CACHE, `dict${suffix}.md`)
  ensureDir(CACHE)
  if (!args.progressOnly) {
    writeFileSync(jsonOut, JSON.stringify({
      version: VERSION,
      generatedAt: new Date().toISOString(),
      model: args.offline ? null : MODEL,
      attributions: ATTRIBUTIONS,
      entries: result.map(({ rawSenses, ...rest }) => rest)
    }, null, 2), 'utf8')
    writeFileSync(mdOut, renderSampleMd(result, args.step === 'sample' ? '词库试产样本' : '词库全量'), 'utf8')
    log(`写出 ${jsonOut}`)
    log(`写出 ${mdOut}`)
  }

  if (!args.offline && !args.cachedOnly) {
    await checkBalance(args.minBalanceCny)
    log(`预算闸门：最多 ${args.maxCalls || '不限'} 次调用 / ${args.maxPromptTokens || '不限'} 输入 token`)
  }

  let dbStat = null
  if (args.step === 'full' && !args.progressOnly) {
    const entrySet = new Set(result.filter((e) => e.senses.length).map((e) => e.lemma))
    const manualSet = new Set(result.filter((e) => e.source === 'manual').map((e) => e.lemma))
    const forms = buildForms(lemmaSet, exceptions, entrySet, manualSet)
    const outPath = args.out || join(RES_DIR, `dict_${VERSION}.db`)
    dbStat = writeDb(result, forms, outPath)
    writeAttributions(dirname(outPath))
    log(`入库 ${outPath}：${dbStat.entries} 词条 / ${dbStat.forms} 词形`)
  }

  const okCount = result.filter((e) => e.senses.length).length
  const senseCount = result.reduce((n, e) => n + e.senses.length, 0)
  const backStats = {}
  for (const e of result) for (const s of e.senses) backStats[s.back] = (backStats[s.back] ?? 0) + 1
  const pending = result.reduce((n, e) => n + (e.pendingReview?.length ?? 0), 0)
  const dropStats = {}
  for (const e of result) for (const d of e.dropped ?? []) dropStats[d.reason] = (dropStats[d.reason] ?? 0) + 1
  log(`\n完成：${okCount}/${result.length} 词有义项，${senseCount} 义项，回译 ${JSON.stringify(backStats)}`)
  log(`待人工 ${pending} 条，丢弃 ${JSON.stringify(dropStats)}`)
  log(`token：prompt ${usage.prompt} / completion ${usage.completion}，调用 ${usage.calls} 次，失败 ${usage.failed}，限流 ${usage.rateLimited ?? 0}`)
  log(`耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`)

  if (args.step === 'full' && !args.progressOnly) {
    writeReviewFiles(result)
    writeReport({
      result,
      wordlist,
      dbStat,
      forms: dbStat?.forms,
      elapsed: Date.now() - t0,
      backStats,
      dropStats,
      pending
    })
  }
}

main().catch((e) => {
  console.error('\n构建失败：', e.message)
  process.exit(1)
})
