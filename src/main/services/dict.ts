import { DatabaseSync } from 'node:sqlite'
import { inflectionLemmaCandidates, normalizeEncounterWord } from '@core/text/encounter'
import { morphCandidates, type MorphCandidate, type MorphPos } from '@core/text/morphology'
import type {
  DictCognate,
  DictEntry,
  DictLookupResult,
  DictSense,
  DictStats,
  PersonalGloss
} from '@core/types'
import { findPersonalGloss, findWordKnowledge, type WordKnowledge } from '../db/repositories/wordKnowledge'
import log from '../logger'
import { errorMessage } from '../utils/errors'
import { pickLatestVersionedDb, resolveResourceDir } from './packDir'

/**
 * 本地英汉词库（resources/dict/dict_v*.db，默认取最新版本，构建脚本见 scripts/build-dict-v2.mjs）。
 *
 * 只读、懒加载、进程内单例：
 *   - 词库是随包分发的静态文件，永不写入，所以 open 用 readonly；
 *   - 6MB 的库打开约 1ms，但仍然懒加载——不查词就不占句柄；
 *   - 查词在主进程做，渲染层拿不到 SQL，也不该拿到。
 *
 * 查不到词是常态（1 万词覆盖不了专名与派生词），所以 lookup 永远返回结果对象，
 * 由界面决定怎么提示，不用异常表达「没收录」。
 *
 * 查词结果除了词条，还会顺手补两块**个人数据**（都不新增表、不写库）：
 *   - personalGloss / bestGloss：这个词此前沉淀过的句中释义（db/repositories/wordKnowledge）；
 *   - cognate：加了前后缀的派生词能否挂到认识的词根下（core/text/morphology）。
 * 两块都是可选字段，且任何一步失败都只丢该字段——个人数据出问题不能让查词失败。
 */

type PreparedStatement = ReturnType<DatabaseSync['prepare']>

interface DictHandle {
  db: DatabaseSync
  version: string
  file: string
  stmtByLemma: PreparedStatement
  stmtByForm: PreparedStatement
  cachedStats: DictStats | null
}

let handle: DictHandle | null = null
let failed: string | null = null
const INFLECTION_CACHE_LIMIT = 8192
const inflectionBaseCache = new Map<string, string | null>()

function open(): DictHandle | null {
  if (handle) return handle
  if (failed) return null
  const dir = resolveResourceDir('dict')
  const file = pickLatestVersionedDb(dir, /^dict_v\d+\.\d+\.\d+\.db$/)
  if (!file) {
    failed = '词库文件不存在（resources/dict/dict_v*.db）'
    log.warn('[dict]', failed, 'dir=', dir)
    return null
  }
  try {
    const db = new DatabaseSync(file, { readOnly: true })
    // 版本号取自表里（任务书规定的表结构里没有 meta 表，不加）
    const version =
      (db.prepare('SELECT dict_version AS v FROM dict_entry LIMIT 1').get() as { v: string } | undefined)
        ?.v ?? file.match(/dict_(v[\d.]+)\.db/)?.[1] ?? 'unknown'
    handle = {
      db,
      version,
      file,
      stmtByLemma: db.prepare(SELECT_ENTRY),
      stmtByForm: db.prepare('SELECT lemma FROM dict_form WHERE form = ?'),
      cachedStats: null
    }
    log.info('[dict] 已加载', file, version)
    return handle
  } catch (error) {
    failed = errorMessage(error)
    log.warn('[dict] 打开失败', failed)
    return null
  }
}

/** 查询前的清理：统一弯撇号/连字符、小写、去掉首尾标点与撇号、压空白 */
export function normalizeQuery(raw: string): string {
  return (raw ?? '')
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ')
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .replace(/[\u2010-\u2013]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')
}

/** 词形表未覆盖到的常见缩略词与个别不规则复数兜底 */
const IRREGULAR_FALLBACK: Record<string, string> = {
  women: 'woman',
  cannot: 'can',
  "won't": 'will',
  "shan't": 'shall',
  "can't": 'can',
  "don't": 'do',
  "doesn't": 'do',
  "didn't": 'do',
  "isn't": 'be',
  "aren't": 'be',
  "wasn't": 'be',
  "weren't": 'be',
  "haven't": 'have',
  "hasn't": 'have',
  "hadn't": 'have',
  "wouldn't": 'would',
  "couldn't": 'could',
  "shouldn't": 'should',
  "mustn't": 'must',
  "mightn't": 'might',
  "needn't": 'need',
  "let's": 'let'
}

/** 单音节闭音节 CVC 词根（如 star / plan / rob / can / cop），规则加 -ed/-ing 时必然双写尾辅音 */
const SHORT_CVC_STEM = /^[bcdfghjklmnpqrstvwxyz]+[aeiou][bdgklmnprt]$/

/** 规则变形回退：词形表没覆盖到的（生僻屈折、所有格、连字符、-ly 副词等）再试一轮 */
function ruleCandidates(word: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const push = (s: string): void => {
    if (s.length > 0 && s !== word && !seen.has(s)) {
      seen.add(s)
      out.push(s)
    }
  }

  if (IRREGULAR_FALLBACK[word]) push(IRREGULAR_FALLBACK[word])

  // 所有格 / 常见英文缩略后缀
  if (word.endsWith("'s")) push(word.slice(0, -2))
  const contraction = word.match(/^(.+)'(?:m|re|ve|ll|d)$/)
  if (contraction) push(contraction[1])

  // 连字符复合词（post-office → post office，ice-cream → icecream）
  if (word.includes('-')) {
    push(word.replace(/-/g, ' '))
    push(word.replace(/-/g, ''))
  }

  // 双写辅音还原（stopped → stop、running → run）优先于去尾缀，防止匹配到不存在或不相干的词根
  const dbl = word.match(/^(.*?)([bdgklmnprt])\2(ed|ing|er|est)$/)
  if (dbl && dbl[1].length + 1 > 1) push(dbl[1] + dbl[2])

  if (word.endsWith('ies') && word.length > 4) push(word.slice(0, -3) + 'y')
  if (word.endsWith('ves') && word.length > 4) {
    push(word.slice(0, -3) + 'f')
    push(word.slice(0, -3) + 'fe')
  }
  if (word.endsWith('es') && word.length > 3) {
    const stem = word.slice(0, -2)
    // 只有 s/x/z/ch/sh/o 结尾才加 -es；cares/hopes 实为 -e + -s，应先试 -s
    if (/(?:s|x|z|ch|sh|o)$/.test(stem)) {
      push(stem)
      push(word.slice(0, -1))
    } else {
      push(word.slice(0, -1))
      push(stem)
    }
  }
  if (word.endsWith('s') && !word.endsWith('ss') && word.length > 2) push(word.slice(0, -1))
  if (word.endsWith('ied') && word.length > 4) push(word.slice(0, -3) + 'y')
  if (word.endsWith('cked') && word.length > 5) push(word.slice(0, -3))
  if (word.endsWith('cking') && word.length > 6) push(word.slice(0, -4))
  if (word.endsWith('ed') && word.length > 3) {
    const stem = word.slice(0, -2)
    if (SHORT_CVC_STEM.test(stem)) {
      push(word.slice(0, -1))
      push(stem)
    } else {
      push(stem)
      push(word.slice(0, -1))
    }
  }
  if (word.endsWith('ing') && word.length > 4) {
    const stem = word.slice(0, -3)
    if (SHORT_CVC_STEM.test(stem)) {
      push(stem + 'e')
      push(stem)
    } else {
      push(stem)
      push(stem + 'e')
    }
  }
  if (word.endsWith('er') && word.length > 3) {
    const stem = word.slice(0, -2)
    if (SHORT_CVC_STEM.test(stem)) {
      push(word.slice(0, -1))
      push(stem)
    } else {
      push(stem)
      push(word.slice(0, -1))
    }
  }
  if (word.endsWith('est') && word.length > 4) {
    const stem = word.slice(0, -3)
    if (SHORT_CVC_STEM.test(stem)) {
      push(word.slice(0, -2))
      push(stem)
    } else {
      push(stem)
      push(word.slice(0, -2))
    }
  }

  // -ly 副词兜底（放在屈折变化之后，仅在前序未命中时尝试）
  if (word.endsWith('ily') && word.length > 4) push(word.slice(0, -3) + 'y')
  if (word.endsWith('bly') && word.length > 4) push(word.slice(0, -2) + 'e')
  if (word.endsWith('ly') && word.length > 4) {
    push(word.slice(0, -2))
    push(word.slice(0, -2) + 'e')
  }
  if (word.endsWith('ically') && word.length > 7) push(word.slice(0, -4))

  return out
}

interface EntryRow {
  lemma: string
  surface: string
  phonetic_uk: string | null
  phonetic_us: string | null
  senses: string
  freq_rank: number | null
  source: string
  dict_version: string
}

function rowToEntry(row: EntryRow): DictEntry {
  let senses: DictSense[] = []
  try {
    senses = JSON.parse(row.senses) as DictSense[]
  } catch {
    senses = []
  }
  return {
    lemma: row.lemma,
    surface: row.surface,
    phoneticUk: row.phonetic_uk,
    phoneticUs: row.phonetic_us,
    senses,
    freqRank: row.freq_rank,
    source: row.source,
    dictVersion: row.dict_version
  }
}

const SELECT_ENTRY = `SELECT lemma, surface, phonetic_uk, phonetic_us, senses, freq_rank, source, dict_version
  FROM dict_entry WHERE lemma = ?`

function findByLemma(h: DictHandle, lemma: string): EntryRow | undefined {
  return h.stmtByLemma.get(lemma) as EntryRow | undefined
}

function findLemmaByForm(h: DictHandle, form: string): string | undefined {
  const row = h.stmtByForm.get(form) as { lemma: string } | undefined
  return row?.lemma
}

function hasVerbSense(row: EntryRow): boolean {
  try {
    const senses = JSON.parse(row.senses) as Array<{ pos?: string }>
    return senses.some((s) => s.pos === 'v')
  } catch {
    return false
  }
}

/**
 * 修正词形表里的假碰撞（例如 stared → star、noting → not、breathed → breath）：
 * 当查询词以 -ed/-ing 结尾而 dict_form 命中的词条要么不是动词、要么是单音节 CVC 词根，
 * 且对应的 -e 词条存在（或带有动词义项）时，优先返回 -e 词条（stare / note / breathe）。
 */
function resolveFormRow(h: DictHandle, query: string, fromForm: string): EntryRow | undefined {
  const row = findByLemma(h, fromForm)
  if (!row) return undefined
  const eCandidate = query.endsWith('ed')
    ? query.slice(0, -1)
    : query.endsWith('ing')
      ? query.slice(0, -3) + 'e'
      : null
  if (eCandidate && eCandidate === `${fromForm}e`) {
    const eRow = findByLemma(h, eCandidate)
    if (eRow && (!hasVerbSense(row) || (SHORT_CVC_STEM.test(fromForm) && hasVerbSense(eRow)))) {
      return eRow
    }
  }
  return row
}

/**
 * 词库侧的三级查询：直接命中词头 → 词形表 → 规则回退。
 * 只查词库文件、不碰个人数据——查词与「词根本身是不是词库词条」的核对（findRootRow）
 * 都不重复开库，也不会因为查词根而递归触发一次完整的 lookup。
 */
function findEntryRow(h: DictHandle, query: string): EntryRow | null {
  // 1. 直接命中词头（优先，因为屈折形本身也可能有自己的词条，例如 running / worse）
  const direct = findByLemma(h, query)
  if (direct) return direct

  // 2. 词形表：mitigated → mitigate、is → be
  const fromForm = findLemmaByForm(h, query)
  if (fromForm) {
    const row = resolveFormRow(h, query, fromForm)
    if (row) return row
  }

  // 3. 规则回退：词形表未覆盖的变形、所有格、连字符词、-ly 副词等
  for (const candidate of ruleCandidates(query)) {
    const row = findByLemma(h, candidate)
    if (row) return row
    const lemma = findLemmaByForm(h, candidate)
    if (lemma) {
      const viaForm = resolveFormRow(h, candidate, lemma)
      if (viaForm) return viaForm
    }
  }
  return null
}

/**
 * 词根核对：只认「本身是词库词头」或词形表能精确指回来的词。
 *
 * **不能**走 findEntryRow 的规则回退：那会把拆出来的中间形态重新变形一次
 * （united 的前缀候选 ited → 规则回退 -ed → it，于是「united 与 it 同源」这种假提示）。
 * 同源词是提示不是取词，宁可漏报。
 */
function findRootRow(h: DictHandle, root: string): EntryRow | null {
  const direct = findByLemma(h, root)
  if (direct) return direct
  const lemma = findLemmaByForm(h, root)
  return lemma ? (findByLemma(h, lemma) ?? null) : null
}

/**
 * 前缀候选的第二道证据：前缀去掉后的剩余部分（via）自己是不是一个「明确派生词」。
 *
 * 只认单层的派生后缀（-ness / -able / -ity / -ment …），并且派生出来的词根要在词典里
 * 查得到——-er / -or / -ly 与屈折词尾一律不算证据（deliver → delive → dele 这类两层后缀
 * 会混进弱词尾，不能拿来证明前缀）。
 *
 *   unpredictable → via 'predictable' → -able → predict（词典命中）→ true
 *   delightful    → via 'lightful'（不是词）→ false（由调用方先校验 via 是词头）
 */
function hasDerivationalSuffixEvidence(h: DictHandle, word: string): boolean {
  for (const candidate of morphCandidates(word)) {
    if (candidate.kind !== 'suffix') continue
    if (candidate.evidence !== true || (candidate.steps ?? 1) !== 1 || candidate.weak === true) continue
    const row = findRootRow(h, candidate.root)
    if (!row) continue
    const entry = rowToEntry(row)
    if (!firstGloss(entry)) continue
    if (candidate.pos && !entry.senses.some((sense) => candidate.pos?.includes(sense.pos as MorphPos))) {
      continue
    }
    return true
  }
  return false
}

/** 词库首义项的中文释义；义项 cn 全空时返回空串（不编一个出来） */
function firstGloss(entry: DictEntry): string {
  for (const sense of entry.senses) {
    const cn = (sense.cn ?? '').trim()
    if (cn) return cn
  }
  return ''
}

/** 个人数据读取降级保护：遇异常时按冷却窗口限频记日志，不再永久熔断禁用 */
const PERSONAL_ERROR_COOLDOWN_MS = 30_000
let lastPersonalErrorAt = 0

function warnPersonalFailure(label: string, error: unknown): void {
  const now = Date.now()
  if (now - lastPersonalErrorAt < PERSONAL_ERROR_COOLDOWN_MS) return
  lastPersonalErrorAt = now
  log.warn(`[dict] ${label}`, errorMessage(error))
}

function readPersonalGloss(keys: string[]): PersonalGloss | null {
  try {
    return findPersonalGloss(keys)
  } catch (error) {
    warnPersonalFailure('个人释义读取失败（本条降级忽略）', error)
    return null
  }
}

function readWordKnowledge(keys: string[]): Map<string, WordKnowledge> {
  try {
    return findWordKnowledge(keys)
  } catch (error) {
    warnPersonalFailure('词根状态读取失败（本条降级跳过同源词）', error)
    return new Map()
  }
}

/** 同长度词根时的偏好：前缀派生 > 后缀派生 > 只是屈折（前缀最能说明「它其实是这个词」） */
const COGNATE_KIND_ORDER: Record<DictCognate['kind'], number> = {
  prefix: 0,
  suffix: 1,
  inflection: 2
}

/**
 * 同源词的「假朋友」停用表（第二道证据之外的硬保险）。
 *
 * 这些词都以常见前缀开头、拆出来的「词根」也是真词（de-light、re-main、de-sign），
 * 但它们的分词边界与语义都不是「前缀 + 词根」：词根已经在复习库里是最常见的触发条件，
 * 所以只靠 known 闸门挡不住。表里只放已经复现过的词及其派生形式（delightful）；
 * 词形规则或词库升级后要复核。查词时按 query 与解析后的 entryLemma 各查一次。
 */
const COGNATE_FALSE_FRIENDS = new Set([
  'delight',
  'delightful',
  'deliver',
  'detail',
  'device',
  'remain',
  'refuse',
  'report',
  'design',
  'devote'
])

interface CognateHit {
  candidate: MorphCandidate
  entry: DictEntry
  /** 词库首义项（过滤与返回共用一次，不在 findCognate 里重复算） */
  gloss: string
  known: boolean
  mastered: boolean
}

/**
 * 同源词提示（item 5）：把派生词拆成「认识的词根 + 词缀」。
 *
 * 判定顺序：
 *   1. `morphology.morphCandidates` 产出词形候选（纯函数，不查库）；
 *   2. 每个候选到本地词库核对：命中词条、有中文释义、词性符合后缀要求才算；
 *      词根本身就是当前词条 / 当前查询词时跳过（running → run 这种词形表已经解决，不必再提示）；
 *   3. 词根在个人复习库里的状态决定 known / mastered；
 *   4. **前缀候选的收敛口径**：
 *      - 中间串 `via` 必须是真实词头（delightful → lightful 不是词，两层证据不成立；
 *        unpredictability → predictability 是词，保留）；
 *      - **被词库覆盖的词**（词头 / dict_form / 规则回退任一解析出词条，即 decorate 传入的
 *        entryLemma 非空）只保留「查询词前缀 + 明确派生后缀」的两层证据（unpredictability →
 *        predict）；一层前缀一律不提示——delight / deliver / design 以及 delivers / refuses /
 *        reports / remained / delights / designs 这类屈折形正是误报源；
 *      - 词库未覆盖时也要求 `via` 自己是明确派生词（-ness / -able / -ity …，不含 -er / -or / -ly）；
 *      - 停用表**只作用于 prefix 候选**（按 query 与解析后的 entryLemma 各查一次）：
 *        delightful 的 de+lightful 被挡，但它的 -ful → delight 正确后缀关系保留。
 *   5. 歧义前缀（re/pre/co/de/en/mis/sub/under）、屈折变化与碰撞高发词尾（-er / -or）
 *      仍要求词根已在复习库里——不认识词根时提示没有意义；
 *      名词化派生（-tion / -ment …）的词根是动词时也要求已知词根：definition/define/fine
 *      这类同形最难区分，unknown 动词词根的提示既没用也容易误导。
 *
 * 返回 null 表示这个词没有可信的同源词；派生词即使 known=false 也可能返回（如
 * unpredictability、happiness），由界面决定不显示（契约里 known 就是这个用途）。
 */
function findCognate(h: DictHandle, query: string, entryLemma: string | null): DictCognate | null {
  const candidates = morphCandidates(query)
  if (!candidates.length) return null

  // 「词库已覆盖」只看 decorate 传进来的 entryLemma：词头 / dict_form / 规则回退任一解析出
  // 词条都算覆盖（delivers 经 dict_form 到 deliver 也算）。这里不再单独查词头——那样写出来的
  // 第二个谓词永远被第一个蕴含，只会误导维护者。
  const coveredByDictionary = Boolean(entryLemma)

  // 先做词库核对（不急着跳过「词根 == 当前词条」）：R2 的 +e 还原要靠这些命中的 stem
  // 决定丢掉哪个原样词干（hoped → hope 已由词形表解析到 hope，但 hop 也不能被当成词根）。
  const resolved: CognateHit[] = []
  const tried = new Set<string>()
  for (const candidate of candidates) {
    const root = candidate.root
    if (root === query || tried.has(root)) continue
    tried.add(root)
    const row = findRootRow(h, root)
    if (!row) continue
    const entry = rowToEntry(row)
    const gloss = firstGloss(entry)
    if (!gloss) continue
    if (candidate.pos && !entry.senses.some((sense) => candidate.pos?.includes(sense.pos as MorphPos))) {
      continue
    }
    resolved.push({ candidate, entry, gloss, known: false, mastered: false })
  }
  if (!resolved.length) return null

  // R2：`stem + e` 是真词根时丢掉原样词干（united → unite，而不是更短的 unit；
  // hoped → hope、saving → save 同理）。查词路径的 resolveFormRow 也是这个口径。
  const plusEStems = new Set(
    resolved.filter((hit) => hit.candidate.restored === 'e' && hit.candidate.stem).map((hit) => hit.candidate.stem)
  )

  const knowledge = readWordKnowledge(
    resolved.flatMap((hit) => [hit.candidate.root, hit.entry.lemma])
  )
  const scored: CognateHit[] = []
  for (const hit of resolved) {
    const candidate = hit.candidate
    // 词根就是当前词条 / 当前查询词：词形表已经解决了这层关系（running → run），不再重复提示。
    // 例外：查询词本身是还原出来的屈折形（hoped → hope、running → run），这时「同源」指的
    // 就是这次变形关系，R2 的断言也要求这条关系能被单独验证。
    const restoredInflection = candidate.kind === 'inflection' && candidate.restored !== undefined
    if (hit.entry.lemma === query) continue
    if (hit.entry.lemma === entryLemma && !restoredInflection) continue
    if (candidate.stem && candidate.restored !== 'e' && plusEStems.has(candidate.stem)) continue
    if (candidate.kind === 'prefix') {
      // 中间串必须是真实词头：delightful → de + lightful，lightful 不是词，两层证据不成立
      if (!candidate.via || !findByLemma(h, candidate.via)) continue
      // 停用表只作用于 prefix 候选：delightful 的 de+lightful 被挡，-ful → delight 的后缀关系保留。
      // 按 query 与解析后的 entryLemma 各查一次（delights → delight、delivers → deliver 也挡）。
      if (COGNATE_FALSE_FRIENDS.has(query) || (entryLemma && COGNATE_FALSE_FRIENDS.has(entryLemma))) {
        continue
      }
      const strong = (candidate.steps ?? 1) >= 2 && candidate.evidence === true
      // 词库覆盖的词：只保留「前缀 + 明确派生后缀」且中间串是真词的两层证据，
      // 一层前缀一律不提示（delight / deliver / design 与 delivers / refuses / reports…）
      if (coveredByDictionary && !strong) continue
      // 词库未覆盖：仍要求 via 自己是明确派生词（保留 t12 的第二道证据）
      if (!strong && !hasDerivationalSuffixEvidence(h, candidate.via)) continue
    }
    const status =
      knowledge.get(candidate.root) ??
      knowledge.get(hit.entry.lemma) ?? { known: false, mastered: false }
    const needsKnown =
      candidate.ambiguous === true || candidate.kind === 'inflection' || candidate.weak === true
    if (needsKnown && !status.known) continue
    // 名词化派生（-tion / -sion / -ment …）的词根是动词时，只有认识词根才提示：
    // definition → define（词干与 fine 同形）、prediction → predict 这类词形巧合最难区分，
    // unknown 动词词根的提示既没用也容易误导（R1-r4）。形容词/副词派生（-ness / -ly / -ful）
    // 仍允许 known=false 返回（t2 契约的 happiness / recently）。
    if (
      candidate.kind === 'suffix' &&
      !status.known &&
      hit.entry.senses.some((sense) => sense.pos === 'v')
    ) {
      continue
    }
    scored.push({ ...hit, known: status.known, mastered: status.mastered })
  }
  if (!scored.length) return null

  scored.sort(
    (a, b) =>
      Number(b.known) - Number(a.known) ||
      Number(b.mastered) - Number(a.mastered) ||
      // 还原得到的词根优先于原样词干（hoped → hope 排在 hop 之前）
      Number(a.candidate.restored === undefined) - Number(b.candidate.restored === undefined) ||
      a.entry.lemma.length - b.entry.lemma.length ||
      COGNATE_KIND_ORDER[a.candidate.kind] - COGNATE_KIND_ORDER[b.candidate.kind]
  )
  const best = scored[0]
  return {
    root: best.entry.lemma,
    kind: best.candidate.kind,
    known: best.known,
    rootGloss: best.gloss || null,
    mastered: best.mastered
  }
}

/**
 * 屈折词形归并到词库原形（供「再遇见」词形族匹配与查词关联生词本用）。
 *
 * 与 findEntryRow 不同：像 `drenched` / `studied` / `running` / `frozen` 这类分词形容词在词库里有独立词条，
 * findEntryRow 会直接返回它自己；这里显式先查 dict_form，再拿纯屈折候选回查 dict_entry
 * （动词后缀要求词根带动词义项，避免 thing→the、morning→morn 这类误归并）。
 */
export function resolveInflectionBase(raw: string): string | null {
  const word = normalizeEncounterWord(raw)
  if (!word || !/^[a-z]{2,32}(?:'s)?$/.test(word)) return null
  if (inflectionBaseCache.has(word)) return inflectionBaseCache.get(word) ?? null

  const h = open()
  if (!h) return null

  let resolved: string | null = null
  const fromForm = findLemmaByForm(h, word)
  if (fromForm) {
    const row = resolveFormRow(h, word, fromForm)
    if (row && row.lemma !== word) resolved = row.lemma
  }

  if (!resolved) {
    for (const cand of inflectionLemmaCandidates(word)) {
      const row = findByLemma(h, cand.lemma)
      if (!row || row.lemma === word) continue
      if (cand.kind === 'verb' && !hasVerbSense(row)) continue
      resolved = row.lemma
      break
    }
  }

  if (inflectionBaseCache.size >= INFLECTION_CACHE_LIMIT) {
    inflectionBaseCache.clear()
  }
  inflectionBaseCache.set(word, resolved)
  return resolved
}

/**
 * 给查词结果补上个人释义与同源词。
 *
 * bestGloss 是对外承诺的「卡片上直接显示的那一行」：个人释义优先，否则词库首义，
 * 两者都没有就是空串（界面按空串隐藏相关按钮，不自己再选一次）。
 */
function decorate(h: DictHandle, result: DictLookupResult): DictLookupResult {
  const entryLemma = result.entry?.lemma ?? null
  const inflectionBase = resolveInflectionBase(result.query)
  const personalGloss = readPersonalGloss([result.query, entryLemma ?? '', inflectionBase ?? ''])
  const bestGloss = personalGloss?.text ?? (result.entry ? firstGloss(result.entry) : '')
  let cognate: DictCognate | null = null
  try {
    cognate = findCognate(h, result.query, entryLemma)
  } catch (error) {
    log.warn('[dict] 同源词拆解失败', error instanceof Error ? error.message : String(error))
  }
  return { ...result, personalGloss, bestGloss, cognate }
}

export function lookup(raw: string): DictLookupResult {
  const query = normalizeQuery(raw)
  const h = open()
  if (!h) {
    return { available: false, found: false, query, message: failed ?? '词库不可用' }
  }
  if (!query) return { available: true, found: false, query, message: '没有要查的词' }

  const row = findEntryRow(h, query)
  if (row) return decorate(h, { available: true, found: true, query, entry: rowToEntry(row) })

  // 词库没收录也照样带个人释义：用户存过的释义正是这个词最有用的一条
  return decorate(h, {
    available: true,
    found: false,
    query,
    message: /[^a-z0-9'\- ]/.test(query) ? '只收英文词条' : '词库未收录'
  })
}

export function stats(): DictStats {
  const h = open()
  if (!h) return { available: false, version: null, entries: 0, forms: 0, error: failed ?? undefined }
  if (h.cachedStats) return h.cachedStats
  try {
    const entries = (h.db.prepare('SELECT count(*) AS c FROM dict_entry').get() as { c: number }).c
    const forms = (h.db.prepare('SELECT count(*) AS c FROM dict_form').get() as { c: number }).c
    h.cachedStats = { available: true, version: h.version, entries, forms }
    return h.cachedStats
  } catch (error) {
    return {
      available: false,
      version: h.version,
      entries: 0,
      forms: 0,
      error: errorMessage(error)
    }
  }
}

/** 退出 / 卸载模块时释放句柄（Windows 上文件被占用会影响升级） */
export function closeDict(): void {
  handle?.db.close()
  handle = null
  failed = null
  inflectionBaseCache.clear()
}
