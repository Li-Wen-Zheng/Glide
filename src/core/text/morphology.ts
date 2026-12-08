/**
 * 词形拆解：把一个可能加了前后缀的英文词拆回「词库里可能存在的词根」候选。
 *
 * 纯函数，不查词库、不碰数据库：这里只按词形规则产出候选，由 `services/dict.ts`
 * 逐个到本地词库里核对——**命中词条的候选才算同源词**。规则与数据访问分开，
 * 渲染层/主进程都能直接引用这份规则做单测。
 *
 * 四条硬规则（对应「同源词提示」的产品口径：漏报比误报好）：
 *   1. 只拆单个英文词：小写、纯字母、2–40 字符；中文 / 空格 / 连字符 / 撇号一律不拆；
 *   2. 词根默认至少 4 个字母（再短的「词根」几乎都是撞词）；只有 -ed / -ing / -er 这类
 *      常见词尾允许 3 字母词根（hoped→hope、running→run、runner→run），否则这些真词根永远拆不出；
 *   3. 还原规则跟词形表一致：双写辅音（running→run）、补回 e（writing→write、hoped→hope）、
 *      i→y（happiness→happy、studied→study），并保留「这条候选是怎么还原来的」；
 *   4. 前缀候选单独不足以说明派生关系（delight→light、deliver→liver 全是拼写巧合，见 dict.ts
 *      的第二道证据闸门）；本文件只负责把「是不是派生后缀 / 是不是两层拆解」标出来。
 *
 * 另外给派生后缀带上词性要求（`pos`）：-ness 要形容词、-ment 要动词，挡住 mother→moth、
 * witness→wit 这类只是拼写巧合的同形词；-er 与 -est 允许 3 字母词根，但 -er 属碰撞高发词尾，
 * 标 `weak` 由调用方要求词根已知。
 */

export type MorphKind = 'prefix' | 'suffix' | 'inflection'

export type MorphPos = 'n' | 'v' | 'a'

export interface MorphCandidate {
  /** 拆出来的候选词根（小写） */
  root: string
  /** 与查询词的关系：前缀派生 / 后缀派生 / 只是屈折变化 */
  kind: MorphKind
  /** 词缀本身可能是普通词开头时置 true：必须在复习库里认得词根才敢用 */
  ambiguous?: boolean
  /** 词根必须带这些词性之一（见 DictSense.pos）才算成立 */
  pos?: MorphPos[]
  /** 拆了几层：1 = 只拆一个词缀；2 = 两层（前缀+后缀 / 双后缀 / 后缀+前缀） */
  steps: number
  /**
   * 这一步拆的是「明确的派生后缀」（-ness / -able / -ity / -ment …，不含 -er / -est / -ly）。
   * dict.ts 的前缀第二道证据只看这个：un + able → predict 这种两层派生才算数，
   * deliver → de + liver → live（-er）不能算。
   */
  evidence?: boolean
  /** 还原方式：补 e / i→y / 去双写辅音；原样候选没有这个字段 */
  restored?: 'e' | 'y' | 'double'
  /** 同一词干还原前的原样词干：dict.ts 用它实现「stem+e 词条存在时丢掉原样词干」（united→unite 而不是 unit） */
  stem?: string
  /** 碰撞高发词尾（-er / -or）：只有词根已在复习库里才返回（runner→run 需要认识 run 才有意义） */
  weak?: boolean
  /**
   * 前缀候选的中间串：单层前缀 = 去掉前缀后的剩余部分（delightful → 'lightful'）；
   * 两层 = 前缀去掉后剩下的那个中间词（unpredictability → 'predictability'）。
   * dict.ts 用 `findByLemma(via)` 校验它是不是真实词头——delightful 的 lightful
   * 不是词，不能凭「两层」就认成派生；unpredictability 的 predictability 是词，才保留。
   */
  via?: string
}

/** 词根最短长度：4 是「pre + dict」「un + do」这类撞词的分水岭 */
const MIN_ROOT_LENGTH = 4

/** 只拆单个英文词；2–40 字符（与建卡的单词判定同一口径） */
const WORD_RE = /^[a-z]{2,40}$/

/** 候选上限：两层拆解最多也就十来个真候选，封顶防止病态输入放大查询量 */
const MAX_CANDIDATES = 24

interface PrefixRule {
  prefix: string
  /** 前缀与普通词的开头重合（re-view、pre-dict、de-light）：词根不认识时不提示 */
  ambiguous?: boolean
}

/**
 * 常用前缀。长的写在前面没有意义（这里会遍历所有命中项），
 * 但列成一张表方便以后增删。
 */
const PREFIXES: readonly PrefixRule[] = [
  { prefix: 'under', ambiguous: true },
  { prefix: 'inter' },
  { prefix: 'super' },
  { prefix: 'anti' },
  { prefix: 'semi' },
  { prefix: 'post' },
  { prefix: 'over' },
  { prefix: 'non' },
  { prefix: 'dis' },
  { prefix: 'mis', ambiguous: true },
  { prefix: 'pre', ambiguous: true },
  { prefix: 'sub', ambiguous: true },
  { prefix: 'co', ambiguous: true },
  { prefix: 'de', ambiguous: true },
  { prefix: 'en', ambiguous: true },
  { prefix: 'un' },
  { prefix: 'in' },
  { prefix: 'im' },
  { prefix: 'il' },
  { prefix: 'ir' },
  { prefix: 're', ambiguous: true }
]

interface SuffixRule {
  suffix: string
  kind: MorphKind
  /** 词根需要的词性（派生后缀才有；屈折变化不限） */
  pos?: MorphPos[]
  /** 允许的最短词根（默认 4；-ed / -ing / -er 用 3 才能回到 hope / run） */
  minRoot?: number
  /** 是不是「明确的派生后缀」：见 MorphCandidate.evidence（-er / -or / -ly / 屈折都不算） */
  evidence?: boolean
  /** 碰撞高发词尾：调用方要求词根已知（见 MorphCandidate.weak） */
  weak?: boolean
}

/**
 * 常用后缀。长的排在前面：`-ability` 要先于 `-ity` 试，
 * 否则 unpredictability 只会拆出 unpredictabil（查不到）。
 *
 * `-er` 统一按派生后缀标（施事后缀 runner→run / teacher→teach）；比较级 -er（bigger→big）
 * 严格说是屈折，但它与施事后缀同形、kind 也不在界面展示，按契约注释「inflection = -ed / -ing /
 * 复数」把 -er 一律算派生更自洽；要区分得靠词根词性，留给以后再加规则。
 */
const SUFFIXES: readonly SuffixRule[] = [
  { suffix: 'ability', kind: 'suffix', evidence: true },
  { suffix: 'ibility', kind: 'suffix', evidence: true },
  { suffix: 'ation', kind: 'suffix', pos: ['v'], evidence: true },
  { suffix: 'ition', kind: 'suffix', pos: ['v'], evidence: true },
  { suffix: 'sion', kind: 'suffix', pos: ['v'], evidence: true },
  { suffix: 'tion', kind: 'suffix', pos: ['v'], evidence: true },
  { suffix: 'ment', kind: 'suffix', pos: ['v'], evidence: true },
  { suffix: 'ness', kind: 'suffix', pos: ['a'], evidence: true },
  { suffix: 'able', kind: 'suffix', pos: ['v'], evidence: true },
  { suffix: 'ible', kind: 'suffix', pos: ['v'], evidence: true },
  { suffix: 'ise', kind: 'suffix', pos: ['a', 'n'], evidence: true },
  { suffix: 'ize', kind: 'suffix', pos: ['a', 'n'], evidence: true },
  { suffix: 'ity', kind: 'suffix', pos: ['a'], evidence: true },
  { suffix: 'ive', kind: 'suffix', pos: ['v', 'n'], evidence: true },
  { suffix: 'ous', kind: 'suffix', pos: ['n'], evidence: true },
  { suffix: 'ful', kind: 'suffix', pos: ['n', 'v'], evidence: true },
  { suffix: 'less', kind: 'suffix', pos: ['n', 'v'], evidence: true },
  { suffix: 'al', kind: 'suffix', pos: ['n', 'v'], evidence: true },
  { suffix: 'ion', kind: 'suffix', pos: ['v'], evidence: true },
  // -ly 派生关系明确，但前缀 + -ly 撞词多（really → re + ally），不当前缀证据
  { suffix: 'ly', kind: 'suffix', pos: ['a', 'n'] },
  { suffix: 'or', kind: 'suffix', pos: ['v'], weak: true },
  { suffix: 'er', kind: 'suffix', pos: ['a', 'v'], minRoot: 3, weak: true },
  { suffix: 'est', kind: 'inflection', pos: ['a'], minRoot: 3 },
  { suffix: 'ed', kind: 'inflection', minRoot: 3 },
  { suffix: 'ing', kind: 'inflection', minRoot: 3 },
  { suffix: 'es', kind: 'inflection' },
  { suffix: 's', kind: 'inflection' }
]

/** 统一小写 + 校验；不是「单个英文词」时返回 null（中文、空格、数字、超长都不拆） */
export function normalizeMorphWord(raw: string): string | null {
  const word = (raw ?? '').trim().toLowerCase()
  return WORD_RE.test(word) ? word : null
}

/**
 * 去掉后缀后的还原候选。顺序即优先：原样 → i→y → 去双写辅音 → 补 e；
 * 每条都带上「还原方式」，供 dict.ts 排序与「stem+e 存在时丢掉原样词干」使用。
 *
 * 只做词形层面的还原，不判断对错——`dict` 服务拿每个候选去词库核对，
 * 查不到的自然被丢掉。例：
 *   happiness → happi / happy
 *   studied   → studi / study
 *   running   → runn / run
 *   hoped     → hop / hope（hope 存在时 hop 会被丢掉）
 *   creation  → creat / create
 */
interface RootVariant {
  root: string
  restored?: 'e' | 'y' | 'double'
}

function rootVariants(stem: string, minRoot: number = MIN_ROOT_LENGTH): RootVariant[] {
  const out: RootVariant[] = []
  const push = (root: string, restored?: RootVariant['restored']): void => {
    if (root.length < minRoot || out.some((item) => item.root === root)) return
    out.push(restored ? { root, restored } : { root })
  }
  push(stem)
  if (stem.endsWith('i')) push(`${stem.slice(0, -1)}y`, 'y')
  if (/([bcdfghjklmnpqrstvwxyz])\1$/.test(stem)) push(stem.slice(0, -1), 'double')
  push(`${stem}e`, 'e')
  return out
}

/** 去掉一个前缀后剩下的部分（长度不够的候选直接丢掉；via 记录这个剩余串供 dict 校验） */
function prefixCandidates(word: string): MorphCandidate[] {
  const out: MorphCandidate[] = []
  for (const rule of PREFIXES) {
    if (!word.startsWith(rule.prefix)) continue
    const rest = word.slice(rule.prefix.length)
    if (rest.length < MIN_ROOT_LENGTH) continue
    out.push({ root: rest, kind: 'prefix', ambiguous: rule.ambiguous, steps: 1, via: rest })
  }
  return out
}

/** 去掉一个后缀后的全部还原候选；词性/最短词根/证据标记跟着规则走 */
function suffixCandidates(word: string): MorphCandidate[] {
  const out: MorphCandidate[] = []
  for (const rule of SUFFIXES) {
    const minRoot = rule.minRoot ?? MIN_ROOT_LENGTH
    // 词干至少要达到该后缀的最短词根：更短的词干只能靠补 e/双写还原，容易造出
    // poss → pose 这种真词（possible 不可能是 pose 的派生）；-ed/-ing/-er 显式把
    // minRoot 降到 3，才允许 hoped→hope（stem hop）、runner→run（stem runn）这类还原。
    if (!word.endsWith(rule.suffix) || word.length - rule.suffix.length < minRoot) continue
    const stem = word.slice(0, -rule.suffix.length)
    for (const variant of rootVariants(stem, minRoot)) {
      out.push({
        root: variant.root,
        kind: rule.kind,
        pos: rule.pos,
        steps: 1,
        evidence: rule.evidence,
        restored: variant.restored,
        stem,
        weak: rule.weak
      })
    }
  }
  // 不规则的复数词尾（wives → wife、wolves → wolf）走词形表更稳，这里只兜最常用的 -ves
  if (word.endsWith('ves') && word.length > 4) {
    const stem = word.slice(0, -3)
    for (const root of [`${stem}fe`, `${stem}f`]) {
      if (root.length >= MIN_ROOT_LENGTH) out.push({ root, kind: 'inflection', steps: 1, stem })
    }
  }
  return out
}

/**
 * 产出查询词的词根候选（可能为空数组）。
 *
 * 最多拆两层，且两层必须是「嵌套在查询词上的词缀」：
 *   - 前缀 + 后缀：unpredictability → un + predictability → protect 里的 -ability（un + ability → predict）；
 *   - 双后缀：nationality → national → nation；
 *   - 双前缀：极少，保留。
 * **没有「后缀 + 前缀」路径**（R1-r4）：那会把前缀从后缀词根上再剥一次
 * （definition 的 -ition 词根 define → de+fine、removal → remove → re+move），
 * 而这条路径的前缀并不是查询词的前缀；旧实现还把 via 写成最终词根导致 `findByLemma(via)`
 * 自证。删除后定义→define 只会作为后缀候选出现、不会被再拆成 fine。
 *
 * 第二层候选带 `steps: 2`、内层后缀的 `evidence` 与中间串 `via`：dict.ts 的前缀闸门靠它们
 * 判断「这个词真的有两层派生」，而不是「de + liver」这种一层巧合。
 */
export function morphCandidates(raw: string): MorphCandidate[] {
  const word = normalizeMorphWord(raw)
  if (!word) return []

  const out: MorphCandidate[] = []
  const index = new Map<string, number>()
  const add = (candidate: MorphCandidate): void => {
    if (candidate.root === word || candidate.root.length < 3) return
    const at = index.get(candidate.root)
    if (at === undefined) {
      if (out.length >= MAX_CANDIDATES) return
      index.set(candidate.root, out.length)
      out.push(candidate)
      return
    }
    // 同一个词根有多条路径时，保留证据更强的：非歧义 > 层数多 > 带派生后缀证据 > 带还原
    const existing = out[at]
    const better =
      (Number(existing.ambiguous === true) - Number(candidate.ambiguous === true)) * 8 +
      (existing.steps - candidate.steps) * 4 +
      Number(existing.evidence !== true) - Number(candidate.evidence !== true) +
      Number(existing.restored === undefined) - Number(candidate.restored === undefined)
    if (better > 0) {
      out[at] = { ...candidate, pos: candidate.pos ?? existing.pos }
    }
  }

  const singlePrefixes = prefixCandidates(word)
  const singleSuffixes = suffixCandidates(word)
  for (const candidate of singlePrefixes) add(candidate)
  for (const candidate of singleSuffixes) add(candidate)

  // 第二层：前缀 + 派生后缀（unpredictability → un + predictability 的第二段）
  for (const prefix of singlePrefixes) {
    for (const suffix of suffixCandidates(prefix.root)) {
      add({
        root: suffix.root,
        kind: 'prefix',
        ambiguous: prefix.ambiguous,
        pos: suffix.pos,
        steps: 2,
        evidence: suffix.evidence,
        restored: suffix.restored,
        stem: suffix.stem,
        // 两层前缀证据的中间串：前缀去掉后的那个词（predictability / predictable）
        via: prefix.root
      })
    }
    for (const inner of prefixCandidates(prefix.root)) {
      add({
        root: inner.root,
        kind: 'prefix',
        ambiguous: prefix.ambiguous || inner.ambiguous,
        steps: 2,
        via: inner.root
      })
    }
  }
  // 第二层：两个后缀（nationality → national → nation）
  for (const suffix of singleSuffixes) {
    for (const inner of suffixCandidates(suffix.root)) {
      add({
        root: inner.root,
        kind: suffix.kind,
        pos: inner.pos,
        steps: 2,
        evidence: inner.evidence,
        restored: inner.restored ?? suffix.restored,
        stem: inner.stem ?? suffix.stem,
        weak: suffix.weak,
        via: suffix.root
      })
    }
  }

  return out
}
