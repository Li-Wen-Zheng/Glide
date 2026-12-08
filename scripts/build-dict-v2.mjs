// Glide 词库扩容 v0.4.0 · v2（翻译记忆 + 唯一 gloss 批处理）
//
// 与 v1 的区别：
//   1. 先建「英文定义 → 中文」翻译记忆（来自旧库 8.4 万义项 + 新断点）
//   2. 新义项能命中记忆的直接复用，不调 API
//   3. 剩下的按「唯一英文定义」去重后批量翻译，翻一次给所有同定义的词用
//   4. 只对新翻译回译；复用的旧译文信任原回译结果
//
// 只读：scripts/dict/wordlist.txt、scripts/.cache/dict.json、旧 progress、OEWN。
// 新写：scripts/.cache/dict-v2/progress-v2.jsonl、sample-v2.md、resources/dict/dict_v0.4.0.db（新文件）。
//
// 用法：
//   node scripts/build-dict-v2.mjs --step estimate
//   node scripts/build-dict-v2.mjs --step sample --sample 200
//   node scripts/build-dict-v2.mjs --step full
//   node scripts/build-dict-v2.mjs --step build
//
// Key 只从环境变量读：OPENAI_API_KEY / MKK_API_KEY、OPENAI_BASE_URL / MKK_API_BASE、MKK_MODEL

import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const CACHE = join(ROOT, 'scripts', '.cache')
const OEWN_DIR = join(CACHE, 'oewn', 'oewn2025')
const DICT_DIR = join(ROOT, 'scripts', 'dict')
const OUT_DIR = join(ROOT, 'scripts', '.cache', 'dict-v2')
const RES_DIR = join(ROOT, 'resources', 'dict')

let VERSION = 'v0.4.0'
const MAX_SENSES = 6
// ipa-dict 的 en_UK 缺 the（en_US 有 /ˈðə/），旧库 v0.3.0 人工补过；重建时保持不回退
const PHONETIC_UK_OVERRIDE = new Map([['the', 'ðə']])
const POS_CN = { n: '名词', v: '动词', a: '形容词', r: '副词' }
const BACK_RANK = { faithful: 0, manual: 0, partial: 1, unknown: 2, wrong: 3 }

const ATTRIBUTIONS = [
  'Open English WordNet 2025 (CC BY 4.0) — https://en-word.net/',
  'Princeton WordNet 3.1 — https://wordnet.princeton.edu/',
  'wordfreq 4.x, Robyn Speer (CC BY-SA 4.0) — https://github.com/rspeer/wordfreq',
  'ipa-dict (MIT) — https://github.com/open-dict-data/ipa-dict',
  'CMU Pronouncing Dictionary (BSD-2-Clause) — https://github.com/cmusphinx/cmudict'
]

// ---------------------------------------------------------------- 参数

function parseArgs(argv) {
  const args = {
    step: 'estimate',
    sample: 200,
    batch: 40,
    backBatch: 40,
    maxCalls: 0,
    limit: 0,
    rankFrom: 0,
    rankTo: 0,
    only: [],
    noBackcheck: false,
    noBuild: false,
    out: '',
    progress: '',
    fresh: false,
    force: false,
    sampleOut: '',
    verbose: false,
    version: '',
    noUk: false
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--step') args.step = argv[++i]
    else if (a === '--sample') args.sample = Number(argv[++i])
    else if (a === '--batch') args.batch = Math.max(1, Number(argv[++i]))
    else if (a === '--back-batch') args.backBatch = Math.max(1, Number(argv[++i]))
    else if (a === '--max-calls') args.maxCalls = Number(argv[++i])
    else if (a === '--limit') args.limit = Number(argv[++i])
    else if (a === '--rank-from') args.rankFrom = Number(argv[++i])
    else if (a === '--rank-to') args.rankTo = Number(argv[++i])
    else if (a === '--only') args.only = argv[++i].split(',').map((s) => s.trim()).filter(Boolean)
    else if (a === '--no-backcheck') args.noBackcheck = true
    else if (a === '--no-build') args.noBuild = true
    else if (a === '--out') args.out = argv[++i]
    else if (a === '--progress') args.progress = argv[++i]
    else if (a === '--fresh') args.fresh = true
    else if (a === '--force') args.force = true
    else if (a === '--sample-out') args.sampleOut = argv[++i]
    else if (a === '--version') args.version = argv[++i]
    else if (a === '--no-uk') args.noUk = true
    else if (a === '--verbose') args.verbose = true
    else if (a === '--help' || a === '-h') {
      console.log(`用法：
  node scripts/build-dict-v2.mjs --step estimate
  node scripts/build-dict-v2.mjs --step sample --sample 200
  node scripts/build-dict-v2.mjs --step full
  node scripts/build-dict-v2.mjs --step build

参数：
  --step estimate|sample|full|build
  --sample N               sample 步抽取的词数（默认 200）
  --batch N                每批翻译的唯一 gloss 数（默认 24）
  --back-batch N           每批回译的条数（默认 40）
  --max-calls N            预算闸门
  --limit N                本次最多处理 N 个词
  --rank-from / --rank-to  只处理指定 rank 区间
  --only a,b,c             只处理指定词
  --no-backcheck           跳过回译
  --out PATH               新 db 路径（默认 resources/dict/dict_v0.4.0.db）
  --version vX.Y.Z         写入 dict_version 并影响默认输出文件名（默认 v0.4.0）
  --no-uk                  不写入英式音标（en_UK 源为 GPL-3.0，商用分发前用）
  --progress PATH          新断点（默认 scripts/.cache/dict-v2/progress-v2.jsonl）
  --fresh                  忽略 v2 断点
  --force                  允许覆盖输出 db`)
      process.exit(0)
    } else throw new Error(`未知参数：${a}`)
  }
  return args
}

const args = parseArgs(process.argv.slice(2))
if (args.version) VERSION = args.version
const KEY = process.env.OPENAI_API_KEY ?? process.env.MKK_API_KEY ?? ''
const BASE_URL = (process.env.OPENAI_BASE_URL ?? process.env.MKK_API_BASE ?? 'https://api.openai.com/v1').replace(/\/+$/, '')
const MODEL = process.env.OPENAI_MODEL ?? process.env.MKK_MODEL ?? 'gpt-4o-mini'
const PROGRESS = args.progress ? resolve(ROOT, args.progress) : join(OUT_DIR, 'progress-v2.jsonl')
const DB_OUT = args.out ? resolve(ROOT, args.out) : join(RES_DIR, `dict_${VERSION}.db`)

const ensureDir = (d) => mkdirSync(d, { recursive: true })
const log = (...a) => console.log(...a)
const warn = (...a) => console.warn(...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const fmt = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n))

// ---------------------------------------------------------------- WNDB 解析

const JUNK_GLOSS = [
  /letter of the [a-z' ]*alphabet/i,
  /unit of (?:surface )?area/i,
  /\b(?:chemical )?element\b.*\b(?:atomic number|symbol)\b/i,
  /^\d+\s+\S+\s+equal\s/i
]

function parseDataFile(text, pos) {
  const synsets = new Map()
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('  ') || !/^\d{8} /.test(line)) continue
    const bar = line.indexOf('|')
    if (bar < 0) continue
    const head = line.slice(0, bar).trim().split(/\s+/)
    const offset = head[0]
    const wCnt = parseInt(head[3], 16)
    if (!Number.isFinite(wCnt) || wCnt <= 0) continue
    const words = []
    for (let i = 0; i < wCnt; i++) {
      const w = head[4 + i * 2]
      if (w) words.push(w.replace(/_/g, ' '))
    }
    let gloss = line.slice(bar + 1).trim()
    const ex = gloss.indexOf('; "')
    if (ex > 0) gloss = gloss.slice(0, ex)
    gloss = gloss.replace(/[\s:;]+$/, '').trim()
    if (!gloss || !words.length) continue
    const junk = words.some((w) => /^[A-Z]/.test(w)) || JUNK_GLOSS.some((re) => re.test(gloss))
    synsets.set(offset, { pos, words, gloss, junk })
  }
  return synsets
}

function parseIndexSense(text) {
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

const normLemma = (s) =>
  String(s ?? '').replace(/_/g, ' ').toLowerCase().replace(/\s+/g, ' ').trim()
const LEMMA_RE = /^[a-z]+(?:['-][a-z]+)*(?: [a-z]+(?:['-][a-z]+)*)*$/
const isGoodLemma = (l) => !!l && l.length >= 2 && LEMMA_RE.test(l) && !(/^[ivx]+$/.test(l) && l.length <= 4)

/** gloss 归一：小写、去所有非字母数字、压空白。只用于「同一定义」的精确复用。 */
const normGloss = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim()

function loadWordNet() {
  const data = new Map()
  for (const pos of ['noun', 'verb', 'adj', 'adv']) {
    const short = { noun: 'n', verb: 'v', adj: 'a', adv: 'r' }[pos]
    const m = parseDataFile(readFileSync(join(OEWN_DIR, `data.${pos}`), 'utf8'), short)
    for (const [k, v] of m) data.set(k, v)
    log(`  data.${pos}: ${m.size} synsets`)
  }
  const senses = parseIndexSense(readFileSync(join(OEWN_DIR, 'index.sense'), 'utf8'))
  log(`  index.sense: ${senses.length} sense keys`)
  return { data, senses }
}

function loadExceptions() {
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

function buildSensesByLemma(wn) {
  const byLemma = new Map()
  for (const s of wn.senses) {
    const syn = wn.data.get(s.offset)
    if (!syn || syn.junk) continue
    const lemma = normLemma(s.lemma)
    if (!isGoodLemma(lemma)) continue
    if (!syn.words.some((w) => normLemma(w) === lemma)) continue
    const first = normLemma(syn.words[0])
    const isAbbrev = lemma !== first && lemma.length <= 4 && first.length > lemma.length + 1 && first.startsWith(lemma)
    if (isAbbrev) continue
    let arr = byLemma.get(lemma)
    if (!arr) byLemma.set(lemma, (arr = []))
    arr.push({
      pos: s.pos === 's' ? 'a' : s.pos,
      senseNum: s.senseNum,
      gloss: syn.gloss,
      synonyms: syn.words.filter((w) => normLemma(w) !== lemma).slice(0, 4)
    })
  }
  return byLemma
}

function pickSenses(list) {
  const byPos = new Map()
  for (const s of list) {
    let arr = byPos.get(s.pos)
    if (!arr) byPos.set(s.pos, (arr = []))
    arr.push(s)
  }
  for (const arr of byPos.values()) arr.sort((a, b) => a.senseNum - b.senseNum)
  const posRank = { n: 0, v: 1, a: 2, r: 3 }
  const all = [...byPos.keys()].sort((a, b) => byPos.get(b).length - byPos.get(a).length || posRank[a] - posRank[b])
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

// ---------------------------------------------------------------- 词表 / 音标 / 词形

function readWordlist() {
  const p = join(DICT_DIR, 'wordlist.txt')
  if (!existsSync(p)) throw new Error(`缺少词表 ${p}`)
  const out = []
  for (let line of readFileSync(p, 'utf8').split('\n')) {
    line = line.replace(/^\uFEFF/, '')
    if (!line || line.startsWith('#')) continue
    const [rank, lemma, zipf, src] = line.trimEnd().split('\t')
    if (!lemma) continue
    out.push({ rank: Number(rank), lemma, zipf: Number(zipf) || 0, src: src ?? 'oewn' })
  }
  return out
}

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

const ARPA_IPA = {
  AA: 'ɑ', AE: 'æ', AH: 'ʌ', AO: 'ɔ', AW: 'aʊ', AY: 'aɪ', B: 'b', CH: 'tʃ', D: 'd',
  DH: 'ð', EH: 'e', ER: 'ɝ', EY: 'eɪ', F: 'f', G: 'ɡ', HH: 'h', IH: 'ɪ', IY: 'i',
  JH: 'dʒ', K: 'k', L: 'l', M: 'm', N: 'n', NG: 'ŋ', OW: 'oʊ', OY: 'ɔɪ', P: 'p',
  R: 'ɹ', S: 's', SH: 'ʃ', T: 't', TH: 'θ', UH: 'ʊ', UW: 'u', V: 'v', W: 'w',
  Y: 'j', Z: 'z', ZH: 'ʒ'
}
const REDUCED = { AH: 'ə', ER: 'ɚ', IH: 'ɪ', AX: 'ə', IX: 'ɨ', UX: 'ʉ' }
const VOWELS = new Set(['AA', 'AE', 'AH', 'AO', 'AW', 'AY', 'EH', 'ER', 'EY', 'IH', 'IY', 'OW', 'OY', 'UH', 'UW'])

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
    if (map.has(word)) continue
    const ipa = arpabetIpa(body.slice(sp + 1).trim().split(/\s+/))
    if (ipa) map.set(word, ipa)
  }
  return map
}

function loadIpaDict(fileName) {
  const p = join(CACHE, 'ipa', fileName)
  const map = new Map()
  if (!existsSync(p)) { warn(`  缺少 ipa-dict ${fileName}`); return map }
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line) continue
    const tab = line.indexOf('\t')
    if (tab < 0) continue
    const word = line.slice(0, tab).trim().toLowerCase()
    const raw = line.slice(tab + 1).trim()
    const first = raw.split(',')[0].replace(/^\/|\/$/g, '').trim()
    if (word && first && !map.has(word)) map.set(word, first)
  }
  return map
}

const ING_OVERRIDE = new Map([
  ['be', 'being'], ['see', 'seeing'], ['flee', 'fleeing'], ['agree', 'agreeing'],
  ['free', 'freeing'], ['guarantee', 'guaranteeing'], ['die', 'dying'], ['lie', 'lying'],
  ['tie', 'tying'], ['hoe', 'hoeing'], ['toe', 'toeing'], ['echo', 'echoing'], ['eye', 'eyeing']
])

function buildForms(lemmaSet, exceptions, entrySet, manualSet = new Set()) {
  const forms = new Map()
  const add = (form, lemma) => {
    if (!form || form === lemma) return
    if (entrySet.has(form)) return
    if (forms.has(form)) return
    forms.set(form, lemma)
  }
  for (const [form, base] of exceptions) {
    if (entrySet.has(base)) add(form, base)
  }
  for (const lemma of entrySet) {
    if (manualSet.has(lemma)) continue
    if (lemma.includes(' ')) continue
    const v = lemma.endsWith('e')
    const y = lemma.endsWith('y') && lemma.length > 2 && !/[aeiou]y$/.test(lemma)
    if (y) add(lemma.slice(0, -1) + 'ies', lemma)
    else if (/(s|x|z|ch|sh)$/.test(lemma)) add(lemma + 'es', lemma)
    else add(lemma + 's', lemma)
    if (y) add(lemma.slice(0, -1) + 'ied', lemma)
    else if (v) add(lemma + 'd', lemma)
    else add(lemma + 'ed', lemma)
    if (ING_OVERRIDE.has(lemma)) add(ING_OVERRIDE.get(lemma), lemma)
    else if (v) add(lemma.slice(0, -1) + 'ing', lemma)
    else add(lemma + 'ing', lemma)
    if (lemma.length <= 7 && !/(ly|ous|ful|ive|ing|ed)$/.test(lemma)) {
      if (y) { add(lemma.slice(0, -1) + 'ier', lemma); add(lemma.slice(0, -1) + 'iest', lemma) }
      else if (v) { add(lemma + 'r', lemma); add(lemma + 'st', lemma) }
      else { add(lemma + 'er', lemma); add(lemma + 'est', lemma) }
    }
  }
  return forms
}

// ---------------------------------------------------------------- 断点 / 翻译记忆

function readJsonl(path) {
  const out = []
  if (!existsSync(path)) return out
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      const rec = JSON.parse(line)
      if (rec && typeof rec.lemma === 'string' && Array.isArray(rec.senses)) out.push(rec)
    } catch { /* 半行跳过 */ }
  }
  return out
}

function mergeProgress(target, records) {
  for (const rec of records) {
    const prev = target.get(rec.lemma)
    if (!prev) { target.set(rec.lemma, rec); continue }
    const prevOk = Array.isArray(prev.senses) && prev.senses.length > 0
    const nextOk = Array.isArray(rec.senses) && rec.senses.length > 0
    if (nextOk || !prevOk) target.set(rec.lemma, rec)
  }
}

/** 旧断点 + 旧 dict.json 的成品 + v2 自己的断点。dict.json 里有 senses 的优先于 0 义项记录。 */
function loadBase() {
  const map = new Map()
  for (const f of ['dict-progress.all.jsonl', 'dict-progress.tencent.jsonl', 'dict-progress.zhipu.jsonl', 'dict-progress.ali.jsonl', 'dict-progress.jsonl']) {
    const p = join(CACHE, f)
    if (!existsSync(p)) continue
    const recs = readJsonl(p)
    mergeProgress(map, recs)
    log(`  旧断点 ${f}: ${recs.length} 条`)
  }

  const dictJsonPath = join(CACHE, 'dict.json')
  if (existsSync(dictJsonPath)) {
    const dict = JSON.parse(readFileSync(dictJsonPath, 'utf8'))
    let kept = 0
    for (const e of dict.entries ?? []) {
      if (!e?.lemma || !Array.isArray(e.senses) || !e.senses.length) continue
      const rec = map.get(e.lemma)
      if (!rec || !rec.senses?.length) {
        map.set(e.lemma, {
          lemma: e.lemma,
          rank: e.freq_rank ?? 0,
          senses: e.senses.map((s, i) => ({ ...s, order: s.order ?? i + 1, back: s.back ?? 'unknown' })),
          dropped: [],
          pendingReview: [],
          ok: true,
          ts: 0,
          fromDictJson: true
        })
        kept++
      }
    }
    log(`  旧 dict.json：补入 ${kept} 词（有义项 ${dict.entries?.filter((e) => e.senses?.length).length ?? 0}）`)
  }

  // v1 的 200 词样本断点（29 条）也复用，别浪费
  const v1Progress = join(OUT_DIR, 'progress.jsonl')
  if (existsSync(v1Progress)) {
    const recs = readJsonl(v1Progress)
    mergeProgress(map, recs)
    log(`  v1 样本断点 progress.jsonl: ${recs.length} 条`)
  }

  if (!args.fresh && existsSync(PROGRESS)) {
    const recs = readJsonl(PROGRESS)
    mergeProgress(map, recs)
    log(`  v2 断点 ${PROGRESS.replace(ROOT + '\\', '')}: ${recs.length} 条`)
  }
  return map
}

function appendProgress(rec) {
  appendFileSync(PROGRESS, JSON.stringify(rec) + '\n', 'utf8')
}

// ---------------------------------------------------------------- 质量门禁

const SENSITIVE = /(vulgar|obscene|genital|\bpenis\b|\bvagina\b|\banus\b|sodom|masturbat|prostitut|brothel|\bwhore\b|sexually loose|ethnic slur)/i
const POS_ABBR = /\b(n|v|adj|adv|vt|vi|prep|pron|conj|abbr)\./i
const LATIN = /[A-Za-z]/
const BRACKET = /[()（）\[\]【】]/

function cleanCn(raw) {
  if (typeof raw !== 'string') return null
  let s = raw.trim().replace(/^["“]|["”]$/g, '').replace(/。+$/, '').trim()
  s = s.replace(/\s+/g, ' ')
  return s || null
}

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

function isDuplicateCn(cn, senses) {
  const tok = cn.split('；').map((s) => s.trim()).filter(Boolean)
  return senses.some((e) => {
    const have = new Set(e.cn.split('；').map((s) => s.trim()))
    return tok.length > 0 && tok.every((t) => have.has(t))
  })
}

/** 从旧库义项建 gloss → candidates，按回译质量排序 */
function buildTm(base) {
  const tm = new Map()
  let total = 0
  for (const rec of base.values()) {
    for (const s of rec.senses ?? []) {
      if (!s.en || !s.cn) continue
      const key = normGloss(s.en)
      if (!key) continue
      total++
      if (!tm.has(key)) tm.set(key, [])
      tm.get(key).push({
        cn: s.cn,
        back: s.back ?? 'unknown',
        lemma: rec.lemma,
        pos: s.pos,
        en: s.en
      })
    }
  }
  for (const arr of tm.values()) {
    arr.sort((a, b) => (BACK_RANK[a.back] ?? 9) - (BACK_RANK[b.back] ?? 9) || a.cn.length - b.cn.length)
  }
  log(`  翻译记忆：${tm.size} 条唯一英文定义（来自 ${total} 条旧义项）`)
  return tm
}

function tmLookup(tm, key, lemma) {
  const arr = tm.get(key)
  if (!arr) return null
  for (const c of arr) {
    if (c.back === 'wrong' || c.back === 'unknown') continue
    if (!checkCn(c.cn, lemma).ok) continue
    return c
  }
  return null
}

// ---------------------------------------------------------------- API

const usage = { calls: 0, prompt: 0, completion: 0, reasoning: 0, failed: 0, rateLimited: 0 }

function checkBudget() {
  if (args.maxCalls && usage.calls >= args.maxCalls) {
    throw new Error(`预算闸门：已达调用上限 ${args.maxCalls} 次，停止`)
  }
}

function extractJson(text) {
  if (typeof text !== 'string') return null
  const s = text.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
  try { return JSON.parse(s) } catch { /* 继续截取 */ }
  const a = s.indexOf('{')
  const b = s.lastIndexOf('}')
  if (a >= 0 && b > a) {
    try { return JSON.parse(s.slice(a, b + 1)) } catch { /* 放弃 */ }
  }
  return null
}

async function chatJson(messages, { maxTokens = 5000, retries = 4 } = {}) {
  if (!KEY) throw new Error('缺少 MKK_API_KEY 环境变量')
  checkBudget()
  const body = {
    model: MODEL,
    messages,
    temperature: 0,
    stream: false,
    response_format: { type: 'json_object' },
    max_tokens: maxTokens,
    // 这个模型默认会“思考”，批量词典释义必须关掉：40 条时 completion 从 1,693 降到 558
    thinking: { type: 'disabled' }
  }
  let lastErr
  for (let attempt = 0; attempt <= retries; attempt++) {
    checkBudget()
    let res
    try {
      res = await fetch(`${BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${KEY}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(180000)
      })
    } catch (e) {
      lastErr = e
      if (attempt === retries) break
      await sleep(1500 * (attempt + 1))
      continue
    }
    if (res.status === 429) {
      usage.rateLimited++
      const t = await res.text().catch(() => '')
      lastErr = new Error(`HTTP 429 ${t.slice(0, 160)}`)
      if (attempt === retries) break
      await sleep(Math.min(30000, 3000 * (attempt + 1)))
      continue
    }
    if (res.status === 401 || res.status === 403) {
      const t = await res.text().catch(() => '')
      throw new Error(`鉴权失败 ${res.status}：${t.slice(0, 200)}`)
    }
    if (!res.ok) {
      const t = await res.text().catch(() => '')
      lastErr = new Error(`HTTP ${res.status} ${t.slice(0, 200)}`)
      if (res.status >= 500 && attempt < retries) { await sleep(1500 * (attempt + 1)); continue }
      break
    }
    const j = await res.json().catch(() => null)
    if (!j) {
      lastErr = new Error('响应不是 JSON')
      if (attempt < retries) { await sleep(1000 * (attempt + 1)); continue }
      break
    }
    usage.calls++
    if (j.usage) {
      usage.prompt += j.usage.prompt_tokens ?? 0
      usage.completion += j.usage.completion_tokens ?? 0
      usage.reasoning += j.usage.completion_tokens_details?.reasoning_tokens ?? 0
    }
    const content = j.choices?.[0]?.message?.content
    if (typeof content !== 'string' || !content.trim()) {
      lastErr = new Error('模型返回空 content')
      if (attempt < retries) { await sleep(1000 * (attempt + 1)); continue }
      break
    }
    return content
  }
  usage.failed++
  throw lastErr ?? new Error('未知请求失败')
}

// ---------------------------------------------------------------- 提示词

const SYSTEM_TRANSLATE = `你是英汉词典的译义编辑。输入是 WordNet 的一个英文释义（一个义项），以及它对应的英文词头/同义词。任务：把英文释义翻译成简洁的中文释义。

规则：
1. 只翻译，不增补。英文定义里没有的语义，一个字都不要加。
2. 每个义项输出 2–12 个汉字为佳，最长不超过 20 字。不用句号。
3. 保留语体标记：正式/书面用「〈书〉」，口语用「〈口〉」，贬义用「〈贬〉」，俚语用「〈俚〉」。
4. 不要出现任何英文字母、词性缩写（n./v./adj.）、括号注释。
5. 不要重复词头本身。
6. 多个近义译法用中文分号「；」分隔，最多 3 个。
7. 若英文定义涉及专有名词、学科术语，译名后不加英文原文。

只输出 JSON，格式：{"items":[{"id":1,"cn":"中文释义"}]}，不要任何解释。`

const SYSTEM_BACK = `你判断中文释义是否忠实于英文定义。只输出 JSON，不要解释。`

function userTranslate(items) {
  return `共有 ${items.length} 个义项，请逐条翻译：
${items.map((it) => `${it.id}. 词头：${it.lemma}${it.synonyms?.length ? `｜同义词：${it.synonyms.join(', ')}` : ''}｜词性：${POS_CN[it.pos] ?? it.pos}｜定义：${it.gloss}`).join('\n')}

只输出 JSON：{"items":[{"id":1,"cn":"..."},...]}`
}

function userBack(items) {
  return `共有 ${items.length} 条，请逐条判断：
${items.map((it) => `${it.id}. 英文原定义：${it.gloss}\n   中文译文：${it.cn}`).join('\n')}

判断每个中文译文是否忠实表达英文定义。只输出 JSON：
{"items":[{"id":1,"v":"faithful"},...]}
v 只能是：
faithful   —— 语义一致，没有增删
partial    —— 大意对，但漏了关键限定，或多加了意思
wrong      —— 语义不符或明显错误

注意：词典体中文释义本就极简。因精简而省掉修饰语、限定范围、例句、同义铺陈，不算"漏"，判 faithful；
只有译错了对象、方向、程度、主体，或凭空加出定义里没有的意思，才判 partial / wrong。`
}

// ---------------------------------------------------------------- 批量 gloss 翻译

function makeGlossBatches(items) {
  const out = []
  for (let i = 0; i < items.length; i += args.batch) out.push(items.slice(i, i + args.batch))
  return out
}

function parseTranslate(content, items) {
  const json = extractJson(content)
  const list = Array.isArray(json) ? json : json?.items
  const byId = new Map()
  if (Array.isArray(list)) {
    for (const it of list) {
      const id = Number(it?.id)
      if (Number.isFinite(id)) byId.set(id, it)
    }
  }
  const ok = []
  const bad = []
  for (const it of items) {
    const cn = cleanCn(byId.get(it.id)?.cn)
    const check = checkCn(cn, it.lemma)
    if (check.ok) ok.push({ it, cn })
    else bad.push({ it, reason: check.reason })
  }
  return { ok, bad }
}

function isContentFiltered(err) {
  return /content_filtered|content moderation|content filter|content policy/i.test(String(err?.message ?? err))
}

/** 翻译一批；碰到内容审核/整批返回 0 条时二分拆批，只丢真正违规的单条。 */
async function translateBatchSafe(items) {
  if (!items.length) return { ok: [], bad: [] }
  const withIds = items.map((it, i) => ({ ...it, id: i + 1 }))
  try {
    const content = await chatJson([
      { role: 'system', content: SYSTEM_TRANSLATE },
      { role: 'user', content: userTranslate(withIds) }
    ], { maxTokens: Math.min(9000, 500 + withIds.length * 260) })
    const { ok, bad } = parseTranslate(content, withIds)
    if (ok.length > 0 || withIds.length === 1) return { ok, bad }
    // 整批 0 条：可能有一两个坏条目，二分重试
    const mid = Math.ceil(withIds.length / 2)
    const a = await translateBatchSafe(items.slice(0, mid))
    const b = await translateBatchSafe(items.slice(mid))
    return { ok: [...a.ok, ...b.ok], bad: [...a.bad, ...b.bad] }
  } catch (e) {
    if (String(e.message).startsWith('预算闸门')) throw e
    const canSplit = items.length > 1 && (isContentFiltered(e) || /HTTP 400|JSON|empty/i.test(String(e.message)))
    if (canSplit) {
      const mid = Math.ceil(items.length / 2)
      const a = await translateBatchSafe(items.slice(0, mid))
      const b = await translateBatchSafe(items.slice(mid))
      return { ok: [...a.ok, ...b.ok], bad: [...a.bad, ...b.bad] }
    }
    return { ok: [], bad: items.map((it) => ({ it, reason: String(e.message).slice(0, 160) })) }
  }
}

/**
 * 逐批翻译 + 回译 + 立即写断点。
 * 每批 40 条：翻译 → 回译 → wrong 重译 → 该批涉及且已全部解决的词立刻 appendProgress。
 * 中断最多丢一批，不会像旧版那样全丢。
 */
async function runTranslations(selected, needMap) {
  const selectedNeed = new Map()
  for (const t of selected) {
    for (const n of t.need) if (!selectedNeed.has(n.key)) selectedNeed.set(n.key, needMap.get(n.key))
  }
  const keys = [...selectedNeed.keys()]
  const newCn = new Map()
  const verdicts = new Map()
  const failed = new Map()
  const pending = new Map()
  for (const t of selected) {
    pending.set(t.word.lemma, {
      word: t.word,
      resolved: [...t.resolved],
      needKeys: new Set(t.need.map((n) => n.key)),
      needList: t.need
    })
  }

  let appended = 0
  let skipped = 0
  let blocked = 0
  const t0 = Date.now()
  let batchNo = 0
  const totalBatches = Math.ceil(keys.length / args.batch)
  log(`开始翻译 ${keys.length} 条唯一 gloss（${selected.length} 词），${totalBatches} 批`)

  const finalize = (p) => {
    if (!pending.has(p.word.lemma)) return
    const resolved = [...p.resolved]
    const dropped = []
    const pendingReview = []
    let filteredCount = 0
    for (const n of p.needList) {
      const cn = newCn.get(n.key)
      if (!cn) {
        const reason = failed.get(n.key) ?? '未完成（下次重试）'
        if (String(reason).includes('content')) filteredCount++
        dropped.push({ ...n.sense, reason: String(reason).includes('content') ? '内容审核' : `翻译失败：${String(reason).slice(0, 80)}` })
        continue
      }
      const v = args.noBackcheck ? 'not-checked' : (verdicts.get(n.key) ?? 'unknown')
      if (!checkCn(cn, p.word.lemma).ok) { dropped.push({ ...n.sense, cn, reason: checkCn(cn, p.word.lemma).reason }); continue }
      resolved.push({ pos: n.sense.pos, gloss: n.sense.gloss, cn, back: v, via: 'api' })
      if (v === 'wrong' || v === 'unknown') pendingReview.push({ pos: n.sense.pos, cn, en: n.sense.gloss })
    }
    const rec = makeRecord(p.word, resolved, {
      via: p.resolved.length && p.needList.length ? 'mixed' : 'api',
      dropped,
      pendingReview
    })
    if (rec.senses.length) {
      appendProgress(rec)
      appended++
    } else if (filteredCount && filteredCount === p.needList.length) {
      appendProgress({ ...rec, noSense: true, blocked: 'content-filtered', via: 'filtered' })
      blocked++
    } else {
      skipped++
    }
    pending.delete(p.word.lemma)
  }

  for (let i = 0; i < keys.length; i += args.batch) {
    batchNo++
    const batchKeys = keys.slice(i, i + args.batch)
    const items = batchKeys.map((k) => selectedNeed.get(k)).filter(Boolean)
    let res
    try {
      res = await translateBatchSafe(items)
    } catch (e) {
      if (String(e.message).startsWith('预算闸门')) throw e
      warn(`\n翻译批 ${batchNo} 失败：${e.message}`)
      res = { ok: [], bad: items.map((it) => ({ it, reason: e.message })) }
    }

    for (const x of res.ok) newCn.set(x.it.key, x.cn)
    // 非审核类失败（格式/漏条）单独重试一次；审核类不重试
    for (const b of res.bad) {
      if (isContentFiltered(b.reason)) { failed.set(b.it.key, b.reason); continue }
      try {
        const c = await chatJson([
          { role: 'system', content: SYSTEM_TRANSLATE },
          { role: 'user', content: userTranslate([{ ...b.it, id: 1 }]) }
        ], { maxTokens: 1800 })
        const r = parseTranslate(c, [{ ...b.it, id: 1 }])
        if (r.ok[0]) { newCn.set(b.it.key, r.ok[0].cn); continue }
      } catch (e) {
        if (String(e.message).startsWith('预算闸门')) throw e
      }
      failed.set(b.it.key, b.reason)
    }

    // 只回译本批新译出的
    if (!args.noBackcheck) {
      const checks = res.ok.filter((x) => newCn.has(x.it.key)).map((x) => ({ key: x.it.key, cn: x.cn, gloss: x.it.gloss, lemma: x.it.lemma }))
      if (checks.length) {
        const vmap = await backcheck(checks)
        for (const [k, v] of vmap) verdicts.set(k, v)
        const wrong = [...vmap.entries()].filter(([, v]) => v === 'wrong').map(([k]) => k)
        for (const key of wrong) {
          const item = selectedNeed.get(key)
          try {
            const c = await chatJson([
              { role: 'system', content: SYSTEM_TRANSLATE },
              { role: 'user', content: `${userTranslate([{ ...item, id: 1 }])}\n\n上一次译文「${newCn.get(key)}」被判定为 wrong，请重新翻译。` }
            ], { maxTokens: 1800 })
            const r = parseTranslate(c, [{ ...item, id: 1 }])
            if (r.ok[0]) {
              newCn.set(key, r.ok[0].cn)
              const v2 = await backcheck([{ key, cn: r.ok[0].cn, gloss: item.gloss, lemma: item.lemma }])
              verdicts.set(key, v2.get(key) ?? 'unknown')
            }
          } catch (e) {
            if (String(e.message).startsWith('预算闸门')) throw e
          }
        }
      }
    }

    // 该批涉及的词：所有 need 都已有结论（译出或失败）→ 立刻成稿落盘
    for (const key of batchKeys) {
      const item = selectedNeed.get(key)
      if (!item) continue
      for (const target of item.targets) {
        const p = pending.get(target.word.lemma)
        if (!p) continue
        if (!newCn.has(key) && !failed.has(key)) continue
        p.needKeys.delete(key)
        if (p.needKeys.size === 0) finalize(p)
      }
    }

    if (batchNo % 5 === 0 || batchNo === totalBatches) {
      const processed = newCn.size + failed.size
      const elapsed = (Date.now() - t0) / 1000
      const rate = processed / Math.max(1, elapsed)
      const eta = (keys.length - processed) / Math.max(0.001, rate)
      log(`\r  gloss ${processed}/${keys.length} · 批 ${batchNo}/${totalBatches} · 入库 ${appended} 词 · 调用 ${usage.calls} · ${elapsed.toFixed(0)}s · 剩余约 ${(eta / 60).toFixed(0)}min   `)
    }
  }

  for (const p of [...pending.values()]) finalize(p)
  return { newCn, verdicts, failed, appended, skipped, blocked, elapsed: Date.now() - t0, totalKeys: keys.length }
}

async function backcheck(items) {
  // items: [{key, lemma, gloss, cn}]
  const out = new Map()
  let batchNo = 0
  const totalBatches = Math.ceil(items.length / args.backBatch)
  for (let i = 0; i < items.length; i += args.backBatch) {
    const batch = items.slice(i, i + args.backBatch)
    batchNo++
    const withIds = batch.map((it, j) => ({ ...it, id: j + 1 }))
    try {
      const content = await chatJson([
        { role: 'system', content: SYSTEM_BACK },
        { role: 'user', content: userBack(withIds) }
      ], { maxTokens: Math.min(5000, 200 + batch.length * 60) })
      const json = extractJson(content)
      const list = Array.isArray(json) ? json : json?.items
      const byId = new Map()
      if (Array.isArray(list)) {
        for (const it of list) {
          const id = Number(it?.id)
          const v = String(it?.v ?? '').toLowerCase()
          if (Number.isFinite(id)) byId.set(id, /faithful/.test(v) ? 'faithful' : /partial/.test(v) ? 'partial' : /wrong/.test(v) ? 'wrong' : 'unknown')
        }
      }
      for (let j = 0; j < withIds.length; j++) out.set(withIds[j].key, byId.get(j + 1) ?? 'unknown')
    } catch (e) {
      if (String(e.message).startsWith('预算闸门')) throw e
      warn(`\n回译失败（${batch.length} 条）：${e.message}`)
      for (const it of withIds) out.set(it.key, 'unknown')
    }
    if (batchNo % 10 === 0 || batchNo === totalBatches) {
      log(`\r  回译 ${out.size}/${items.length} · 批 ${batchNo}/${totalBatches} · 调用 ${usage.calls}   `)
    }
  }
  return out
}

// ---------------------------------------------------------------- 组装

function makeRecord(word, senses, { via, dropped = [], pendingReview = [] } = {}) {
  const final = []
  for (const s of senses) {
    if (!s.cn) continue
    if (isDuplicateCn(s.cn, final)) continue
    final.push({ pos: s.pos, cn: s.cn, order: final.length + 1, en: s.gloss, back: s.back ?? 'unknown' })
  }
  if (dropped.length) {
    for (const d of dropped) if (!final.length) { /* keep none */ }
  }
  return {
    lemma: word.lemma,
    rank: word.rank,
    senses: final,
    dropped,
    pendingReview,
    ok: final.length > 0,
    noSense: final.length === 0,
    via,
    ts: Date.now()
  }
}

// ---------------------------------------------------------------- 样本选择

function pickSample(words, n) {
  const byBand = new Map()
  for (const w of words) {
    const b = Math.floor((w.rank - 1) / 10000)
    if (!byBand.has(b)) byBand.set(b, [])
    byBand.get(b).push(w)
  }
  const bands = [...byBand.keys()].sort((a, b) => a - b)
  const picked = new Map()
  const perBand = Math.max(1, Math.floor(n / Math.max(1, bands.length)))
  for (const b of bands) {
    const arr = byBand.get(b)
    const take = Math.min(arr.length, perBand)
    const step = arr.length / take
    for (let i = 0; i < take; i++) {
      const w = arr[Math.floor(i * step)]
      if (w) picked.set(w.lemma, w)
    }
  }
  for (const w of words) {
    if (picked.size >= n) break
    picked.set(w.lemma, w)
  }
  return [...picked.values()].sort((a, b) => a.rank - b.rank).slice(0, n)
}

// ---------------------------------------------------------------- 主流程

async function main() {
  ensureDir(OUT_DIR)
  log(`Glide 词库扩容 v2 · step=${args.step} · model=${MODEL}`)
  if (!existsSync(OEWN_DIR)) throw new Error(`缺少 OEWN 数据：${OEWN_DIR}`)

  log('解析 OEWN …')
  const wn = loadWordNet()
  const exceptions = loadExceptions()
  const sensesByLemma = buildSensesByLemma(wn)
  const lemmaSet = new Set(sensesByLemma.keys())
  log(`  词元 ${lemmaSet.size}，异常变形 ${exceptions.size}`)

  const wordlist = readWordlist()
  const manual = loadFunctionWords()
  const base = loadBase()
  const tm = buildTm(base)
  const cmu = loadCmudict()
  const ipaUk = loadIpaDict('en_UK.txt')
  const ipaUs = loadIpaDict('en_US.txt')

  const scoped = wordlist.filter(
    (w) => (!args.rankFrom || w.rank >= args.rankFrom) && (!args.rankTo || w.rank <= args.rankTo)
  )
  const onlySet = args.only.length ? new Set(args.only) : null
  const targets = (onlySet ? scoped.filter((w) => onlySet.has(w.lemma)) : scoped).slice(0, args.limit || undefined)
  log(`词表 ${wordlist.length} 词，本次范围 ${targets.length} 词`)

  // 逐词分类：done / noSense / manual / todo
  const entries = []
  const todo = []
  const complete = []
  let doneCount = 0
  let noSenseCount = 0
  let manualCount = 0
  let tmOnlyCount = 0

  for (const w of targets) {
    const raw = sensesByLemma.get(w.lemma)
    const picked = raw ? pickSenses(raw) : []
    const usable = picked.filter((s) => !SENSITIVE.test(s.gloss))
    const us = ipaUs.get(w.lemma) ?? cmu.get(w.lemma) ?? null
    const uk = ipaUk.get(w.lemma) ?? null
    const entry = {
      rank: w.rank,
      freqRank: w.src === 'oewn-rare' ? null : w.rank,
      lemma: w.lemma,
      surface: w.lemma,
      src: w.src ?? 'oewn',
      source: w.src === 'manual' ? 'manual' : 'oewn',
      phonetic_uk: args.noUk ? null : (PHONETIC_UK_OVERRIDE.get(w.lemma) ?? stripMonoStress(uk, us)),
      phonetic_us: us,
      rawSenses: usable,
      pickedSenses: picked
    }
    entries.push(entry)

    if (w.src === 'manual' && manual.has(w.lemma)) { manualCount++; continue }
    const rec = base.get(w.lemma)
    if (rec && rec.senses?.length) { doneCount++; continue }
    if (rec && rec.noSense) { noSenseCount++; continue }
    if (!usable.length && !picked.length) {
      noSenseCount++
      appendProgress({ lemma: w.lemma, rank: w.rank, senses: [], dropped: [], pendingReview: [], ok: false, noSense: true, via: 'no-sense', ts: Date.now() })
      continue
    }
    if (!usable.length && picked.length) {
      entry.rawSenses = [picked[0]]
      entry.forced = true
    }

    // 逐义项查翻译记忆
    const resolved = []
    const need = []
    for (const s of entry.rawSenses) {
      const key = normGloss(s.gloss)
      const hit = tmLookup(tm, key, w.lemma)
      if (hit) {
        resolved.push({ pos: s.pos, gloss: s.gloss, cn: hit.cn, back: hit.back, via: 'tm' })
      } else {
        need.push({ key, sense: s })
      }
    }
    if (!need.length) {
      // 全部命中记忆：直接成稿，不调 API
      const rec2 = makeRecord(w, resolved, { via: 'tm' })
      appendProgress(rec2)
      tmOnlyCount++
      continue
    }
    todo.push({ word: entry, resolved, need })
  }

  log(`已有 ${doneCount} 词 · 无义项 ${noSenseCount} 词 · 手写虚词 ${manualCount} 词 · 纯记忆命中 ${tmOnlyCount} 词 · 待处理 ${todo.length} 词`)

  // 汇总唯一 gloss
  const needMap = new Map()
  for (const t of todo) {
    for (const n of t.need) {
      if (!needMap.has(n.key)) {
        needMap.set(n.key, {
          key: n.key,
          gloss: n.sense.gloss,
          lemma: t.word.lemma,
          pos: n.sense.pos,
          synonyms: n.sense.synonyms ?? [],
          targets: []
        })
      }
      const item = needMap.get(n.key)
      item.targets.push({ word: t.word, sense: n.sense })
      // 选 rank 最小的词作代表，提示词更稳
      if (t.word.rank < (item.repRank ?? Number.MAX_SAFE_INTEGER)) {
        item.repRank = t.word.rank
        item.lemma = t.word.lemma
        item.pos = n.sense.pos
        item.synonyms = n.sense.synonyms ?? []
      }
    }
  }
  const needItems = [...needMap.values()]
  log(`待处理唯一 gloss ${needItems.length} 条（来自 ${todo.length} 词 / ${todo.reduce((n, t) => n + t.need.length, 0)} 义项）`)

  if (args.step === 'estimate') {
    const tb = Math.ceil(needItems.length / args.batch)
    const bb = args.noBackcheck ? 0 : Math.ceil(needItems.length / args.backBatch)
    log(`预估：${tb} 个翻译批 + ${bb} 个回译批 ≈ ${tb + bb} 次调用（batch=${args.batch} / back=${args.backBatch}）`)
    return
  }

  let selected = todo
  if (args.step === 'sample') {
    // 抽样：从 todo 里按 rank 段均匀取；纯记忆命中的词不占样本名额
    const picked = pickSample(todo.map((t) => t.word), Math.min(args.sample, todo.length))
    const set = new Set(picked.map((w) => w.lemma))
    selected = todo.filter((t) => set.has(t.word.lemma))
    log(`抽样 ${selected.length} 词`)
  }

  if (args.step === 'full' || args.step === 'sample') {
    if (!KEY) throw new Error('缺少 MKK_API_KEY 环境变量')
    const stats = await runTranslations(selected, needMap)
    const elapsed = stats.elapsed
    log(`\n调用 ${usage.calls} 次 · prompt ${fmt(usage.prompt)} / completion ${fmt(usage.completion)}（reasoning ${fmt(usage.reasoning)}） · 入库 ${stats.appended} 词 · 跳过 ${stats.skipped} · 审核屏蔽 ${stats.blocked} · 失败 ${usage.failed} · 限流 ${usage.rateLimited} · 耗时 ${(elapsed / 60000).toFixed(1)}min`)

    if (args.step === 'sample') {
      const selectedSet = new Set(selected.map((t) => t.word.lemma))
      const fresh = loadBase()
      const sample2 = entries.filter((e) => selectedSet.has(e.lemma)).map((e) => {
        const rec = fresh.get(e.lemma)
        return { ...e, senses: rec?.senses ?? [], dropped: rec?.dropped ?? [], pendingReview: rec?.pendingReview ?? [] }
      })
      const md = renderSampleMd(sample2, '词库 v0.4.0 试产样本（v2）')
      const out = args.sampleOut ? resolve(ROOT, args.sampleOut) : join(OUT_DIR, 'sample-v2.md')
      ensureDir(dirname(out))
      writeFileSync(out, md, 'utf8')
      writeFileSync(join(OUT_DIR, 'sample-v2.json'), JSON.stringify({ generatedAt: new Date().toISOString(), model: MODEL, entries: sample2 }, null, 2), 'utf8')
      log(`写出 ${out}`)
      log(`样本 ${sample2.length} 词 / ${sample2.reduce((n, e) => n + e.senses.length, 0)} 义项`)
      return
    }

    if (args.noBuild) {
      log('\n--no-build：只翻译、不建库（把建库留给合并断点后的 --step build）')
      return
    }

    // full：建库
    const fresh = loadBase()
    await buildAndReport(fresh, { entries, manual, sensesByLemma, lemmaSet, exceptions, cmu, ipaUk, ipaUs, wordlist, targets, elapsed })
    return
  }

  if (args.step === 'build') {
    const fresh = loadBase()
    await buildAndReport(fresh, { entries, manual, sensesByLemma, lemmaSet, exceptions, cmu, ipaUk, ipaUs, wordlist, targets, elapsed: 0 })
    return
  }

  throw new Error(`未知 step：${args.step}`)
}

// ---------------------------------------------------------------- 样本渲染 / 建库

function renderSampleMd(entries, title) {
  const lines = [
    `# ${title}`,
    '',
    `> 生成 ${new Date().toISOString().slice(0, 19).replace('T', ' ')} · 数据源 OEWN 2025 (CC BY 4.0) · 译文由 AI 生成`,
    '',
    `共 ${entries.length} 词，${entries.reduce((n, e) => n + e.senses.length, 0)} 义项。`,
    ''
  ]
  for (const e of entries) {
    lines.push(`## ${e.rank}. ${e.lemma}  ${e.phonetic_uk ? `UK /${e.phonetic_uk}/` : ''} ${e.phonetic_us ? `US /${e.phonetic_us}/` : ''}`.trimEnd())
    if (!e.senses.length) { lines.push('', '_无可用义项_', ''); continue }
    lines.push('')
    for (const s of e.senses) {
      const flag = s.back === 'wrong' || s.back === 'unknown' ? '  ⚠待人工' : ''
      lines.push(`${s.order}. **${s.pos}** ${s.cn}${flag}`)
      lines.push(`   - en: ${s.en}`)
      lines.push(`   - 回译：${s.back}`)
    }
    if (e.dropped?.length) lines.push('', `_丢弃 ${e.dropped.length} 条：${e.dropped.map((d) => `${d.reason}｜${(d.gloss ?? '').slice(0, 40)}`).join('；')}_`)
    lines.push('')
  }
  return lines.join('\n')
}

function writeDb(entries, forms, outPath) {
  ensureDir(dirname(outPath))
  if (existsSync(outPath) && !args.force) throw new Error(`输出已存在：${outPath}（用 --force 才覆盖）`)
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
    insE.run(
      e.lemma, e.surface, e.phonetic_uk ?? null, e.phonetic_us ?? null,
      JSON.stringify(e.senses.map((s) => ({ pos: s.pos, cn: s.cn, order: s.order, en: s.en }))),
      e.freqRank ?? null, e.source, VERSION
    )
  }
  for (const [form, lemma] of forms) insF.run(form, lemma)
  db.exec('COMMIT')
  const n = db.prepare('SELECT count(*) AS c FROM dict_entry').get().c
  const f = db.prepare('SELECT count(*) AS c FROM dict_form').get().c
  db.close()
  return { entries: n, forms: f }
}

async function buildAndReport(progress, ctx) {
  const { entries, manual, lemmaSet, exceptions, cmu, ipaUk, ipaUs, wordlist, targets, elapsed } = ctx
  const result = []
  for (const e of entries) {
    if (e.source === 'manual' && manual.has(e.lemma)) {
      const senses = manual.get(e.lemma).map((s, i) => ({ pos: s.pos, cn: s.cn, order: i + 1, en: s.en ?? '', back: 'manual' }))
      result.push({ ...e, senses })
      continue
    }
    const rec = progress.get(e.lemma)
    if (!rec || !rec.senses?.length) continue
    const senses = rec.senses.map((s, i) => ({ pos: s.pos, cn: s.cn, order: i + 1, en: s.en ?? '', back: s.back ?? 'unknown' }))
    result.push({ ...e, senses })
  }
  for (const e of result) {
    if (e.phonetic_us == null) e.phonetic_us = ipaUs.get(e.lemma) ?? cmu.get(e.lemma) ?? null
    if (!args.noUk && e.phonetic_uk == null) e.phonetic_uk = ipaUk.get(e.lemma) ?? null
  }
  const entrySet = new Set(result.map((e) => e.lemma))
  const manualSet = new Set(result.filter((e) => e.source === 'manual').map((e) => e.lemma))
  const forms = buildForms(lemmaSet, exceptions, entrySet, manualSet)
  const dbStat = writeDb(result, forms, DB_OUT)

  const senseCount = result.reduce((n, e) => n + e.senses.length, 0)
  const backStats = {}
  const dropStats = {}
  for (const e of result) {
    for (const s of e.senses) backStats[s.back ?? 'unknown'] = (backStats[s.back ?? 'unknown'] ?? 0) + 1
    for (const d of e.dropped ?? []) dropStats[d.reason] = (dropStats[d.reason] ?? 0) + 1
  }
  const byBand = {}
  for (const e of result) {
    const b = Math.floor((e.rank - 1) / 10000) * 10000
    byBand[b] ??= { entries: 0, senses: 0 }
    byBand[b].entries++
    byBand[b].senses += e.senses.length
  }
  const report = `# 词库构建报告 · ${VERSION}（v2 · 翻译记忆）

> 生成 ${new Date().toISOString().slice(0, 19).replace('T', ' ')} · 模型 \`${MODEL}\`
> 脚本 \`scripts/build-dict-v2.mjs\`（只读词表/断点/旧库）
> 命令 \`node scripts/build-dict-v2.mjs --step ${args.step}\`

## 一、产物

| 项 | 值 |
|---|---|
| 数据库 | \`${DB_OUT.replace(ROOT + '\\', '')}\` |
| 词条数 | **${dbStat.entries}** |
| 义项数 | **${senseCount}** |
| 词形数 | **${dbStat.forms}** |
| 词表 | \`scripts/dict/wordlist.txt\`（${wordlist.length} 词） |
| 本次范围 | ${targets.length} 词 |

## 二、覆盖

| rank 段 | 词条 | 义项 |
|---|---|---|
${Object.keys(byBand).sort((a, b) => a - b).map((b) => `| ${b}–${Number(b) + 9999} | ${byBand[b].entries} | ${byBand[b].senses} |`).join('\n')}

## 三、质量

| 项 | 值 |
|---|---|
| 回译 faithful | ${args.step === 'build' ? '—' : (backStats.faithful ?? 0)} |
| 回译 partial | ${args.step === 'build' ? '—' : (backStats.partial ?? 0)} |
| 回译 wrong/unknown | ${args.step === 'build' ? '—' : (backStats.wrong ?? 0) + (backStats.unknown ?? 0)} |
| 人工复核队列 | ${result.reduce((n, e) => n + (e.pendingReview?.length ?? 0), 0)} 条 |
| 丢弃原因 | ${Object.entries(dropStats).map(([k, v]) => `${k} ${v}`).join(' · ') || '无'} |

> build 步不重算回译（不调 API）；旧库经 rebuild-cache-from-db.mjs 回填时 back 统一记为 faithful，
> 因此这里不给出质量结论，回译分布见各分片运行日志。

## 四、成本

| 项 | 值 |
|---|---|
| 调用次数 | ${usage.calls}（失败 ${usage.failed}，限流 ${usage.rateLimited}） |
| prompt token | ${usage.prompt} |
| completion token | ${usage.completion} |
| 其中 reasoning token | ${usage.reasoning} |
| 耗时 | ${elapsed ? (elapsed / 60000).toFixed(1) + ' 分钟' : '（build 步，无 API）'} |

## 五、数据来源

${ATTRIBUTIONS.map((a) => `- ${a}`).join('\n')}

中文释义由 AI 依据上述英文定义翻译生成，未使用任何商业词典内容。
`
  writeFileSync(join(OUT_DIR, 'report-v2.md'), report, 'utf8')
  const db = new DatabaseSync(DB_OUT, { readOnly: true })
  const sample = db.prepare('SELECT lemma, senses FROM dict_entry WHERE lemma IN (?,?,?,?)').all('abandon', 'run', 'the', 'serendipity')
  db.close()
  log(`入库 ${DB_OUT}：${dbStat.entries} 词条 / ${senseCount} 义项 / ${dbStat.forms} 词形`)
  log(`抽查：${JSON.stringify(sample.map((r) => ({ lemma: r.lemma, senses: JSON.parse(r.senses).slice(0, 2) })))}`)
  log(`写出 ${join(OUT_DIR, 'report-v2.md')}`)
}

main().catch((e) => {
  console.error('\n构建失败：', e.message)
  process.exit(1)
})
