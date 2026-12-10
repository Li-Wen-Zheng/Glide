/**
 * AI 解释文本里的词/词组识别与原句联动匹配（纯函数，无 DOM / Node 依赖）。
 *
 * 解决两个实际问题：
 * 1. 从 AI 解释列表项（如 `- **take ... for granted**："认为……理所当然"，用法…`
 *    或 `- ephemeral：形容词，"短暂的"`）里提取可加入复习的英文词条与简明中文释义；
 * 2. 当用户在 AI 解释中把某个词/词组加入复习时，自动从本次查询的原文（单句或多句段落）
 *    中判定这个词/词组实际出自文章里的哪一句，并算出高亮区间 [hitStart, hitEnd]。
 */
import { normalizeWhitespace, splitSentences } from '../text/sentence.ts'
import { morphCandidates } from '../text/morphology.ts'

export interface ParsedAiTerm {
  /** 清洗后的英文单词或词组（用于词条） */
  term: string
  /** 从该条解释里提取出的简明中文释义（提取不到为空串） */
  gloss: string
}

export interface TextSpan {
  start: number
  end: number
}

export interface ContextSegment {
  text: string
  hit: boolean
}

export interface SplitContextInput {
  context: string
  surface: string
  hitStart: number
  hitEnd: number
  kind?: 'word' | 'phrase' | 'sentence'
}

export interface SplitContextResult {
  segments: ContextSegment[]
  hasHit: boolean
}

export interface ResolvedTermSentence {
  /** 匹配到的文章原句（找不到时回退到查询原文首句/整句） */
  sentence: string
  /** 词条在 sentence 中的起始下标（未命中为 0；多段固定搭配为首个锚点起点） */
  hitStart: number
  /** 词条在 sentence 中的结束下标（未命中为 0；多段固定搭配为末尾锚点终点） */
  hitEnd: number
  /** 词条在 sentence 中实际命中的高亮片段列表（连续短语为 1 段，间隔搭配为多段） */
  spans: TextSpan[]
  /** 是否在文章原文/前后句中真正匹配到了该词条 */
  matched: boolean
}

const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/
const HAS_LATIN_RE = /[A-Za-z]/
const OUTER_NON_BRACKET_QUOTES_RE = /^[\s"'`“”‘’「」『』《》]+|[\s"'`“”‘’「」『』《》]+$/g

const PAIRED_BRACKETS: ReadonlyArray<readonly [string, string]> = [
  ['(', ')'],
  ['（', '）'],
  ['[', ']'],
  ['【', '】']
]

/** 仅当整串被同一对首尾括号完整包裹时剥离外层括号（保留 `slip into (somewhere)` 这种内部括号） */
function stripBalancedOuterBrackets(input: string): string {
  let text = input
  let changed = true
  while (changed && text.length >= 2) {
    changed = false
    for (const [open, close] of PAIRED_BRACKETS) {
      if (text[0] !== open || text[text.length - 1] !== close) continue
      let depth = 0
      let wrapsAll = true
      for (let i = 0; i < text.length; i += 1) {
        if (text[i] === open) depth += 1
        else if (text[i] === close) depth -= 1
        if (depth === 0 && i < text.length - 1) {
          wrapsAll = false
          break
        }
      }
      if (wrapsAll && depth === 0) {
        text = text.slice(1, -1).trim()
        changed = true
        break
      }
    }
  }
  return text
}

/** 固定搭配写法里固定视作占位的词元（如 take ... for granted / turn sb down / make up one's mind / catch someone's eye） */
const ALWAYS_PLACEHOLDER_TOKENS = new Set([
  'sb',
  'sth',
  'swh',
  'somebody',
  'something',
  'someone',
  "someone's",
  'someone’s',
  "somebody's",
  'somebody’s',
  "something's",
  'something’s',
  "sb's",
  'sb’s',
  "sth's",
  'sth’s',
  'oneself',
  "one's",
  'one’s',
  'etc',
  'v-ing',
  'ving',
  'v-ed',
  'ved',
  'v-inf',
  'to-inf',
  'wh-clause',
  'that-clause',
  'adj',
  'adv',
  'vt',
  'vi',
  'np',
  'vp',
  'prep',
  'pron',
  'clause',
  'inf'
])

/** 既可能作搭配地点占位、也可能在实义短语（如 get somewhere）中实际出现的词：作非首词时按可选槽位处理 */
const OPTIONAL_PLACEHOLDER_TOKENS = new Set(['somewhere', 'someplace'])

/** 句尾单独出现 `do` 时可判为动词占位的前导词（如 fail to do / cannot help but do / rather than do） */
const DO_SLOT_PREDECESSORS = new Set(['to', 'but', 'than', 'rather'])

/** 搭配中可选冠词：原文出现则一并高亮，缺省或替换为 the/my 等时跳过 */
const OPTIONAL_ARTICLES = new Set(['a', 'an'])

/** 语法标签或无意义占位：不应被识别成待复习英文词条 */
const GRAMMAR_ABBR_ONLY = /^(?:n|v|vt|vi|adj|adv|prep|conj|pron|det|aux|art|num|int|s|o|c|svo|svc|svoo|svoc|vp|np|pp)\.?$/i

/** 常见英文不规则动词 / 不规则变化映射到统一词根组，帮助原型搭配命中原文变形 */
const IRREGULAR_GROUPS: readonly (readonly string[])[] = [
  ['be', 'am', 'is', 'are', 'was', 'were', 'been', 'being'],
  ['have', 'has', 'had', 'having'],
  ['do', 'does', 'did', 'done', 'doing'],
  ['go', 'goes', 'went', 'gone', 'going'],
  ['say', 'says', 'said', 'saying'],
  ['get', 'gets', 'got', 'gotten', 'getting'],
  ['make', 'makes', 'made', 'making'],
  ['know', 'knows', 'knew', 'known', 'knowing'],
  ['think', 'thinks', 'thought', 'thinking'],
  ['take', 'takes', 'took', 'taken', 'taking'],
  ['see', 'sees', 'saw', 'seen', 'seeing'],
  ['come', 'comes', 'came', 'coming'],
  ['give', 'gives', 'gave', 'given', 'giving'],
  ['find', 'finds', 'found', 'finding'],
  ['tell', 'tells', 'told', 'telling'],
  ['become', 'becomes', 'became', 'becoming'],
  ['show', 'shows', 'showed', 'shown', 'showing'],
  ['leave', 'leaves', 'left', 'leaving'],
  ['feel', 'feels', 'felt', 'feeling'],
  ['put', 'puts', 'putting'],
  ['bring', 'brings', 'brought', 'bringing'],
  ['begin', 'begins', 'began', 'begun', 'beginning'],
  ['keep', 'keeps', 'kept', 'keeping'],
  ['hold', 'holds', 'held', 'holding'],
  ['write', 'writes', 'wrote', 'written', 'writing'],
  ['stand', 'stands', 'stood', 'standing'],
  ['hear', 'hears', 'heard', 'hearing'],
  ['let', 'lets', 'letting'],
  ['mean', 'means', 'meant', 'meaning'],
  ['set', 'sets', 'setting'],
  ['meet', 'meets', 'met', 'meeting'],
  ['run', 'runs', 'ran', 'running'],
  ['pay', 'pays', 'paid', 'paying'],
  ['sit', 'sits', 'sat', 'sitting'],
  ['speak', 'speaks', 'spoke', 'spoken', 'speaking'],
  ['lie', 'lies', 'lay', 'lain', 'lying'],
  ['lay', 'lays', 'laid', 'laying'],
  ['lead', 'leads', 'led', 'leading'],
  ['read', 'reads', 'reading'],
  ['grow', 'grows', 'grew', 'grown', 'growing'],
  ['lose', 'loses', 'lost', 'losing'],
  ['fall', 'falls', 'fell', 'fallen', 'falling'],
  ['send', 'sends', 'sent', 'sending'],
  ['build', 'builds', 'built', 'building'],
  ['understand', 'understands', 'understood', 'understanding'],
  ['draw', 'draws', 'drew', 'drawn', 'drawing'],
  ['break', 'breaks', 'broke', 'broken', 'breaking'],
  ['spend', 'spends', 'spent', 'spending'],
  ['cut', 'cuts', 'cutting'],
  ['rise', 'rises', 'rose', 'risen', 'rising'],
  ['drive', 'drives', 'drove', 'driven', 'driving'],
  ['buy', 'buys', 'bought', 'buying'],
  ['wear', 'wears', 'wore', 'worn', 'wearing'],
  ['choose', 'chooses', 'chose', 'chosen', 'choosing'],
  ['throw', 'throws', 'threw', 'thrown', 'throwing'],
  ['catch', 'catches', 'caught', 'catching'],
  ['bear', 'bears', 'bore', 'borne', 'born', 'bearing'],
  ['strike', 'strikes', 'struck', 'stricken', 'striking'],
  ['hang', 'hangs', 'hung', 'hanged', 'hanging'],
  ['shake', 'shakes', 'shook', 'shaken', 'shaking'],
  ['sweep', 'sweeps', 'swept', 'sweeping'],
  ['tear', 'tears', 'tore', 'torn', 'tearing'],
  ['bind', 'binds', 'bound', 'binding'],
  ['cling', 'clings', 'clung', 'clinging'],
  ['fling', 'flings', 'flung', 'flinging'],
  ['seek', 'seeks', 'sought', 'seeking'],
  ['shine', 'shines', 'shone', 'shining'],
  ['sink', 'sinks', 'sank', 'sunk', 'sinking'],
  ['slide', 'slides', 'slid', 'sliding'],
  ['spring', 'springs', 'sprang', 'sprung', 'springing'],
  ['steal', 'steals', 'stole', 'stolen', 'stealing'],
  ['stick', 'sticks', 'stuck', 'sticking'],
  ['swear', 'swears', 'swore', 'sworn', 'swearing'],
  ['swing', 'swings', 'swung', 'swinging'],
  ['wake', 'wakes', 'woke', 'woken', 'waking'],
  ['wind', 'winds', 'wound', 'winding'],
  ['eat', 'eats', 'ate', 'eaten', 'eating'],
  ['drink', 'drinks', 'drank', 'drunk', 'drinking'],
  ['sing', 'sings', 'sang', 'sung', 'singing'],
  ['swim', 'swims', 'swam', 'swum', 'swimming'],
  ['fly', 'flies', 'flew', 'flown', 'flying'],
  ['blow', 'blows', 'blew', 'blown', 'blowing'],
  ['forget', 'forgets', 'forgot', 'forgotten', 'forgetting'],
  ['forgive', 'forgives', 'forgave', 'forgiven', 'forgiving'],
  ['freeze', 'freezes', 'froze', 'frozen', 'freezing'],
  ['hide', 'hides', 'hid', 'hidden', 'hiding'],
  ['bite', 'bites', 'bit', 'bitten', 'biting'],
  ['ride', 'rides', 'rode', 'ridden', 'riding'],
  ['ring', 'rings', 'rang', 'rung', 'ringing'],
  ['sell', 'sells', 'sold', 'selling'],
  ['sleep', 'sleeps', 'slept', 'sleeping'],
  ['teach', 'teaches', 'taught', 'teaching'],
  ['win', 'wins', 'won', 'winning'],
  ['fight', 'fights', 'fought', 'fighting'],
  ['shoot', 'shoots', 'shot', 'shooting'],
  ['shut', 'shuts', 'shutting'],
  ['split', 'splits', 'splitting'],
  ['spread', 'spreads', 'spreading'],
  ['lend', 'lends', 'lent', 'lending'],
  ['bend', 'bends', 'bent', 'bending'],
  ['deal', 'deals', 'dealt', 'dealing'],
  ['feed', 'feeds', 'fed', 'feeding'],
  ['flee', 'flees', 'fled', 'fleeing'],
  ['dig', 'digs', 'dug', 'digging'],
  ['burn', 'burns', 'burnt', 'burned', 'burning'],
  ['dream', 'dreams', 'dreamt', 'dreamed', 'dreaming'],
  ['learn', 'learns', 'learnt', 'learned', 'learning'],
  ['lean', 'leans', 'leant', 'leaned', 'leaning'],
  ['leap', 'leaps', 'leapt', 'leaped', 'leaping'],
  ['spill', 'spills', 'spilt', 'spilled', 'spilling'],
  ['spell', 'spells', 'spelt', 'spelled', 'spelling'],
  ['good', 'better', 'best'],
  ['bad', 'worse', 'worst'],
  ['far', 'farther', 'farthest', 'further', 'furthest'],
  ['little', 'less', 'least'],
  ['much', 'many', 'more', 'most'],
  ['child', 'children'],
  ['man', 'men'],
  ['woman', 'women'],
  ['foot', 'feet'],
  ['tooth', 'teeth'],
  ['mouse', 'mice'],
  ['person', 'people'],
  ["can't", 'cannot', "couldn't"],
  ["won't", "wouldn't"],
  ["don't", "doesn't", "didn't"]
]

const IRREGULAR_LEMMA = new Map<string, string>()
for (const group of IRREGULAR_GROUPS) {
  const lemma = group[0]
  for (const form of group) {
    if (!IRREGULAR_LEMMA.has(form)) IRREGULAR_LEMMA.set(form, lemma)
  }
}

/** 清洗 AI 输出或用户划选的英文词条：去掉外围引号、Markdown 标记、括号里的中文备注 */
export function cleanAiTerm(raw: string): string {
  let text = normalizeWhitespace(raw ?? '')
  if (!text) return ''
  // 去掉括号内的中文说明，如 `break out（原文：broke out）` 或 `take ... for granted (原文形式)`
  text = text.replace(/\s*[（(][^()（）]*[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff][^()（）]*[）)]/g, '')
  // 去掉 Markdown 粗体/行内代码/列表符号
  text = text.replace(/^[•·\-*]+\s*/, '').replace(/[`*_~]/g, '')
  text = stripBalancedOuterBrackets(text.replace(OUTER_NON_BRACKET_QUOTES_RE, '').trim())
  text = text.replace(OUTER_NON_BRACKET_QUOTES_RE, '')
  // 去掉末尾误带上的冒号/分号/逗号（保留 sb. / sth. 这种缩写点）
  text = text.replace(/[,;:：；，]+$/, '').trim()
  return normalizeWhitespace(text)
}

/** 判断一段文本是否适合作为可加入复习的英文单词或词组 */
export function isAddableEnglishTerm(raw: string): boolean {
  const cleaned = cleanAiTerm(raw)
  if (!cleaned || cleaned.length > 64) return false
  if (CJK_RE.test(cleaned)) return false
  if (!HAS_LATIN_RE.test(cleaned)) return false
  if (GRAMMAR_ABBR_ONLY.test(cleaned)) return false
  // 不把明显完整句（带句末标点且非 sb./sth.，或词数过多）当成单个词/词组
  if (/[!?]/.test(cleaned)) return false
  const words = cleaned.match(/[A-Za-z][A-Za-z'’.-]*/g) ?? []
  if (words.length === 0 || words.length > 8) return false
  // 单个字母如 "I"、"a" 或单独的 "S" / "V" 容易是语法骨架标记，允许常规词（>=2 字母）或多词词组
  if (words.length === 1 && words[0].replace(/[^A-Za-z]/g, '').length < 2) return false
  return true
}

/** 从 AI 解释的一行说明里提炼出简洁的句中中文释义 */
function extractConciseGloss(explanation: string): string {
  const body = normalizeWhitespace(explanation)
  if (!body) return ''

  // 1) 优先抓取双引号 / 弯引号 / 直角引号里的核心中文释义（与 prompt 模板 `"中文释义"` 对齐）
  const quoteMatch = body.match(/["“「『]([^"”」』]{1,42})["”」』]/)
  if (quoteMatch && CJK_RE.test(quoteMatch[1])) {
    return quoteMatch[1].trim()
  }

  // 2) 否则取第一个主释义分句，剥离前导词性标签（如 `动词短语，` / `形容词，`）
  let first = body.split(/[；;。\n]/)[0] ?? ''
  first = first.replace(/\s*[（(][^()（）]{0,40}[）)]/g, '').trim()
  first = first
    .replace(
      /^(?:(?:不及物|及物)?动词短语|名词短语|形容词短语|副词短语|介词短语|固定搭配|常用表达|习语|动词|名词|形容词|副词|介词|连词|代词|冠词|助动词|情态动词|数词|感叹词|限定词|短语)\s*[，,、：:]\s*/u,
      ''
    )
    .replace(/^(?:作[^，,。；;]{1,10})\s*[，,]\s*/u, '')
    .trim()

  // 如果剥完太长，按中文逗号再截前 1–2 个短语
  if (first.length > 36) {
    const parts = first.split(/[，,]/).map((s) => s.trim()).filter(Boolean)
    let acc = ''
    for (const part of parts) {
      const next = acc ? `${acc}，${part}` : part
      if (next.length > 36) break
      acc = next
    }
    if (acc) first = acc
  }

  first = first.replace(/^["“「『]+|["”」』]+$/g, '').trim()
  if (!first || !CJK_RE.test(first)) return ''
  return first.slice(0, 48)
}

/**
 * 解析 AI 解释列表项中的「词/词组 + 简明释义」。
 *
 * 典型输入（渲染后的 <li> 自身首段纯文本，不含子列表）：
 *   - `take ... for granted："认为……理所当然"，表示习惯于接受……`
 *   - `break out（原文：broke out）：突然爆发；常用于战争、风暴`
 *   - `ephemeral：形容词，作表语，"短暂的"`
 *   - `in terms of: 就……而言，在……方面`
 *
 * 排除：
 *   - 纯中文标题项（如 `第一层片段（按原文顺序）`、`主干：...`）
 *   - `本句无明显固定搭配。`
 */
export function parseAiListTerm(lineText: string): ParsedAiTerm | null {
  const raw = normalizeWhitespace(lineText)
  if (!raw || raw.length > 360) return null

  // 找到第一个中/英文冒号（排除括号内部的 `（原文：...）`）
  let colonIndex = -1
  let parenDepth = 0
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (ch === '(' || ch === '（') {
      parenDepth += 1
      continue
    }
    if (ch === ')' || ch === '）') {
      if (parenDepth > 0) parenDepth -= 1
      continue
    }
    if (parenDepth === 0 && (ch === '：' || ch === ':')) {
      colonIndex = i
      break
    }
  }

  if (colonIndex <= 0) return null

  const left = raw.slice(0, colonIndex).trim()
  const right = raw.slice(colonIndex + 1).trim()
  if (!left || !right) return null

  const term = cleanAiTerm(left)
  if (!isAddableEnglishTerm(term)) return null

  // 若右侧没有任何中文解释（例如纯 URL 或英文示例），不作为 AI 词条项
  if (!CJK_RE.test(right)) return null

  const gloss = extractConciseGloss(right)
  return { term, gloss }
}

// ---------------------------------------------------------------- 原句匹配

interface IndexedToken {
  raw: string
  lower: string
  start: number
  end: number
}

function tokenizeSentence(sentence: string): IndexedToken[] {
  const tokens: IndexedToken[] = []
  const re = /[A-Za-z]+(?:['’][A-Za-z]+)?(?:-[A-Za-z]+)*/g
  let match: RegExpExecArray | null
  while ((match = re.exec(sentence)) !== null) {
    tokens.push({
      raw: match[0],
      lower: match[0].toLowerCase().replace(/’/g, "'"),
      start: match.index,
      end: match.index + match[0].length
    })
  }
  return tokens
}

interface AnchorTokenPlan {
  anchors: string[]
  /** 每个必选锚点前/后紧邻的可选词（如 `give sb. a hand` 里紧挨 `hand` 的 `a`，或 `have difficulty (in) doing` 里的 `in`） */
  optionalBefore: Array<string | null>
  optionalAfter: Array<string | null>
  hasWildcard: boolean
  /** 是否包含显式省略号或占位符（含 `...` / `sb` / `sth` / `doing` 等） */
  hasExplicitPlaceholder: boolean
}

const WILDCARD_GAP_RE = /(?:\.{2,}|…|~|\/)/

/** 判断词条某个下标位置是否位于成对英文括号内（如 `(...)` / `[...]` / `<...>`） */
function isInsideDelimited(text: string, pos: number, open: string, close: string): boolean {
  let depth = 0
  for (let i = 0; i < pos; i += 1) {
    const ch = text[i]
    if (ch === open) depth += 1
    else if (ch === close && depth > 0) depth -= 1
  }
  return depth > 0
}

/** 拆出词条里真正用来在原句里定位的英文锚点词（跳过 `...` / `sb` / `sth` / `one's` / `doing` / `do` 等占位符） */
function extractAnchorTokens(term: string): AnchorTokenPlan {
  const cleaned = cleanAiTerm(term)
  const hasEllipsis = WILDCARD_GAP_RE.test(cleaned)
  const rawTokens = tokenizeSentence(cleaned)
  if (rawTokens.length === 0) {
    return {
      anchors: [],
      optionalBefore: [],
      optionalAfter: [],
      hasWildcard: hasEllipsis,
      hasExplicitPlaceholder: hasEllipsis
    }
  }

  // 单个词条（如单独查 "doing" / "someone" / "a"）不做占位词剔除
  if (rawTokens.length === 1) {
    return {
      anchors: [rawTokens[0].lower],
      optionalBefore: [null],
      optionalAfter: [null],
      hasWildcard: hasEllipsis,
      hasExplicitPlaceholder: hasEllipsis
    }
  }

  const meta = rawTokens.map((tok, i) => {
    const prevEnd = i === 0 ? 0 : rawTokens[i - 1].end
    const nextStart = i === rawTokens.length - 1 ? cleaned.length : rawTokens[i + 1].start
    const gapBefore = cleaned.slice(prevEnd, tok.start)
    const gapAfter = cleaned.slice(tok.end, nextStart)
    const hasDot = cleaned[tok.end] === '.' && cleaned[tok.end + 1] !== '.'
    const inParens =
      isInsideDelimited(cleaned, tok.start, '(', ')') ||
      isInsideDelimited(cleaned, tok.start, '[', ']')
    const inAngleBrackets = isInsideDelimited(cleaned, tok.start, '<', '>')
    return {
      raw: tok.raw,
      lower: tok.lower,
      gapBefore,
      hasDot,
      inParens,
      inAngleBrackets,
      ellipsisBefore: WILDCARD_GAP_RE.test(gapBefore),
      ellipsisAfter: WILDCARD_GAP_RE.test(gapAfter)
    }
  })

  // 成对大写变量占位（如 `tell A from B` / `compare A with B` / `turn X into Y`），避免误伤 `Plan B`
  const hasABPair = meta.some((t) => t.raw === 'A') && meta.some((t) => t.raw === 'B')
  const hasXYPair = meta.some((t) => t.raw === 'X') && meta.some((t) => t.raw === 'Y')

  const isAlwaysPlaceholder = (i: number): boolean => {
    const t = meta[i]
    if (ALWAYS_PLACEHOLDER_TOKENS.has(t.lower)) return true
    if (t.inAngleBrackets) return true
    if ((t.lower === 'n' || t.lower === 'v' || t.lower === 'sw' || t.lower === 'sp') && t.hasDot) {
      return true
    }
    if (hasABPair && (t.raw === 'A' || t.raw === 'B')) return true
    if (hasXYPair && (t.raw === 'X' || t.raw === 'Y')) return true
    // 兼容 `sb.'s` / `sth.'s`：分词时会拆成 `sb` + `.'` + `s`
    if (t.lower === 's' && i > 0 && /^[\s.]*['’]$/.test(t.gapBefore) && isAlwaysPlaceholder(i - 1)) {
      return true
    }
    return false
  }

  const isTrailingAlwaysPlaceholder = (fromIdx: number): boolean => {
    for (let k = fromIdx; k < meta.length; k += 1) {
      if (!isAlwaysPlaceholder(k)) return false
    }
    return true
  }

  const isPlaceholder = meta.map((t, i) => {
    if (isAlwaysPlaceholder(i)) return true
    if (i === 0) return false
    // `keep ... from doing ...` / `stop sb. from doing sth.` / `be worth doing`
    if (t.lower === 'doing') {
      return t.ellipsisAfter || isTrailingAlwaysPlaceholder(i + 1)
    }
    // `never fail to do sth.` / `would rather do ... than do ...` / `fail to do` / `make sb. do`
    // 同时保留 `have nothing to do with`、`make do`、`do one's best` 里的实义 `do`
    if (t.lower === 'do') {
      if (t.ellipsisAfter) return true
      if (i + 1 < meta.length && isAlwaysPlaceholder(i + 1)) return true
      if (i === meta.length - 1) {
        return (
          t.ellipsisBefore ||
          isAlwaysPlaceholder(i - 1) ||
          DO_SLOT_PREDECESSORS.has(meta[i - 1].lower)
        )
      }
      return false
    }
    // `have sth. done` / `get ... done`（保留 `well done` / `be done with`）
    if (t.lower === 'done') {
      return (
        (t.ellipsisBefore || isAlwaysPlaceholder(i - 1)) &&
        (t.ellipsisAfter || isTrailingAlwaysPlaceholder(i + 1))
      )
    }
    return false
  })

  const isOptional = meta.map((t, i) => {
    if (isPlaceholder[i]) return false
    if (t.inParens) return true
    // 搭配末尾/中间的地点占位词（如 `slip into somewhere`）：原句无 `somewhere` 时仍能命中 `slipped into`，原句有 `get somewhere` 时一并标亮
    if (i > 0 && OPTIONAL_PLACEHOLDER_TOKENS.has(t.lower)) return true
    // 首词 `a`（如 `a lot of` / `a bit of`）保留为必选；词组中间的 `a`/`an`（如 `make a difference` / `give sb. a hand`）设为可选
    if (i > 0 && OPTIONAL_ARTICLES.has(t.lower)) return true
    return false
  })

  const anchors: string[] = []
  const optionalBefore: Array<string | null> = []
  const optionalAfter: Array<string | null> = []
  let pendingOptional: string | null = null
  let skippedPlaceholder = false
  let skippedOptional = false

  for (let i = 0; i < meta.length; i += 1) {
    if (isPlaceholder[i]) {
      skippedPlaceholder = true
      pendingOptional = null
      continue
    }
    if (isOptional[i]) {
      skippedOptional = true
      // 若该可选词紧接在上一个必选锚点后，记到上一锚点的 optionalAfter；同时也记为下一锚点的 optionalBefore
      if (anchors.length > 0 && !isPlaceholder[i - 1] && !meta[i].ellipsisBefore) {
        optionalAfter[anchors.length - 1] = meta[i].lower
      }
      pendingOptional = !meta[i].ellipsisAfter ? meta[i].lower : null
      continue
    }
    anchors.push(meta[i].lower)
    optionalBefore.push(pendingOptional)
    optionalAfter.push(null)
    pendingOptional = null
  }

  // 兜底：如果全被过滤了，退回原始词元
  if (anchors.length === 0) {
    return {
      anchors: rawTokens.map((t) => t.lower),
      optionalBefore: rawTokens.map(() => null),
      optionalAfter: rawTokens.map(() => null),
      hasWildcard: hasEllipsis,
      hasExplicitPlaceholder: hasEllipsis
    }
  }

  return {
    anchors,
    optionalBefore,
    optionalAfter,
    hasWildcard: hasEllipsis || skippedPlaceholder || skippedOptional,
    hasExplicitPlaceholder: hasEllipsis || skippedPlaceholder
  }
}

/** 收集一个英文单词可能对应的词根集合（含不规则表与规则屈折还原） */
function wordFormsSet(word: string): Set<string> {
  const lower = word.toLowerCase().replace(/’/g, "'")
  const forms = new Set<string>([lower])
  const directIrr = IRREGULAR_LEMMA.get(lower)
  if (directIrr) forms.add(directIrr)

  // 去掉缩写所有格或否定尾部，如 `king's`（否定缩写已在 directIrr 处理，不把 `can't` 错还原成 `can`）
  if (!directIrr) {
    const bare = lower.replace(/'(?:s|d|ll|re|ve|m|t)$/i, '')
    if (bare && bare !== lower) forms.add(bare)
    const irr = IRREGULAR_LEMMA.get(bare)
    if (irr) forms.add(irr)
  }

  const bare = lower.replace(/'(?:s|d|ll|re|ve|m|t)$/i, '')

  // 常见规则屈折后缀还原（兼容 3 字母短词根如 run/sit/put/cut）
  if (/^[a-z]{3,}$/.test(bare)) {
    if (bare.endsWith('ies') && bare.length > 3) forms.add(`${bare.slice(0, -3)}y`)
    if (bare.endsWith('ied') && bare.length > 3) forms.add(`${bare.slice(0, -3)}y`)
    if (bare.endsWith('es') && bare.length > 3) {
      forms.add(bare.slice(0, -2))
      forms.add(bare.slice(0, -1))
    } else if (bare.endsWith('s') && bare.length > 3 && !bare.endsWith('ss')) {
      forms.add(bare.slice(0, -1))
    }
    if (bare.endsWith('ed') && bare.length > 3) {
      const stem = bare.slice(0, -2)
      forms.add(stem)
      forms.add(`${stem}e`)
      if (bare.endsWith('cked') && bare.length > 5) forms.add(bare.slice(0, -3))
      if (/([bcdfghjklmnpqrstvwxyz])\1$/.test(stem)) forms.add(stem.slice(0, -1))
    }
    if (bare.endsWith('ing') && bare.length > 4) {
      const stem = bare.slice(0, -3)
      forms.add(stem)
      forms.add(`${stem}e`)
      if (bare.endsWith('ying') && bare.length >= 5) forms.add(`${bare.slice(0, -4)}ie`)
      if (bare.endsWith('cking') && bare.length > 6) forms.add(bare.slice(0, -4))
      if (/([bcdfghjklmnpqrstvwxyz])\1$/.test(stem)) forms.add(stem.slice(0, -1))
    }
    if (bare.endsWith('er') && bare.length > 4) {
      const stem = bare.slice(0, -2)
      forms.add(stem)
      forms.add(`${stem}e`)
      if (/([bcdfghjklmnpqrstvwxyz])\1$/.test(stem)) forms.add(stem.slice(0, -1))
    }
    if (bare.endsWith('est') && bare.length > 4) {
      const stem = bare.slice(0, -3)
      forms.add(stem)
      forms.add(`${stem}e`)
      if (/([bcdfghjklmnpqrstvwxyz])\1$/.test(stem)) forms.add(stem.slice(0, -1))
    }
    for (const c of morphCandidates(bare)) {
      if (c.kind === 'inflection') forms.add(c.root)
    }
  }
  return forms
}

function tokensMatch(anchor: string, sentenceWord: string): { matched: boolean; exact: boolean } {
  if (anchor === sentenceWord) return { matched: true, exact: true }
  // 连字符词兼容，如 `well-known` vs `well`
  const aForms = wordFormsSet(anchor)
  const sForms = wordFormsSet(sentenceWord)
  for (const form of aForms) {
    if (sForms.has(form)) return { matched: true, exact: false }
  }
  return { matched: false, exact: false }
}

interface SentenceMatchCandidate {
  score: number
  hitStart: number
  hitEnd: number
  spans: TextSpan[]
  hasWildcard: boolean
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 把命中词元下标数组合并成高亮区间：紧邻且中间仅隔空白/连字符的词元合并为同一段，间隔搭配保留多段 */
function buildSpansFromTokenIndices(
  sentence: string,
  sentTokens: readonly IndexedToken[],
  indices: readonly number[]
): TextSpan[] {
  if (indices.length === 0) return []
  const sorted = [...new Set(indices)].sort((a, b) => a - b)
  const spans: TextSpan[] = []
  let runStart = sorted[0]
  let runEnd = sorted[0]
  for (let i = 1; i < sorted.length; i += 1) {
    const next = sorted[i]
    if (next === runEnd + 1) {
      const between = sentence.slice(sentTokens[runEnd].end, sentTokens[next].start)
      if (/^[\s'-]*$/.test(between)) {
        runEnd = next
        continue
      }
    }
    spans.push({ start: sentTokens[runStart].start, end: sentTokens[runEnd].end })
    runStart = next
    runEnd = next
  }
  spans.push({ start: sentTokens[runStart].start, end: sentTokens[runEnd].end })
  return spans
}

/** 用一组锚点在已分词句子中做顺序匹配，返回最优命中 */
function matchAnchorSequence(
  sentence: string,
  sentTokens: readonly IndexedToken[],
  anchors: readonly string[],
  optionalBefore: ReadonlyArray<string | null>,
  optionalAfter: ReadonlyArray<string | null>,
  hasWildcard: boolean
): SentenceMatchCandidate | null {
  if (anchors.length === 0 || sentTokens.length === 0) return null

  const attachOptionals = (matchedIndices: number[]): number[] => {
    const out = [...matchedIndices]
    for (let k = 0; k < matchedIndices.length; k += 1) {
      const idx = matchedIndices[k]
      const prevBound = k > 0 ? matchedIndices[k - 1] : -1
      const nextBound = k + 1 < matchedIndices.length ? matchedIndices[k + 1] : sentTokens.length
      const optBefore = optionalBefore[k]
      if (optBefore && idx - 1 > prevBound && sentTokens[idx - 1].lower === optBefore) {
        out.push(idx - 1)
      }
      const optAfter = optionalAfter[k]
      if (optAfter && idx + 1 < nextBound && sentTokens[idx + 1].lower === optAfter) {
        out.push(idx + 1)
      }
    }
    return out
  }

  // 单个锚点词：找第一个词形匹配
  if (anchors.length === 1) {
    const anchor = anchors[0]
    for (let i = 0; i < sentTokens.length; i += 1) {
      const m = tokensMatch(anchor, sentTokens[i].lower)
      if (m.matched) {
        const spans = buildSpansFromTokenIndices(sentence, sentTokens, attachOptionals([i]))
        return {
          score: m.exact ? 950 : 800,
          hitStart: spans[0].start,
          hitEnd: spans[spans.length - 1].end,
          spans,
          hasWildcard
        }
      }
    }
    return null
  }

  // 多词词组/固定搭配：顺序匹配所有锚点词，允许词间少量插入（间隔搭配放宽到 8 词，常规短语最多 4 词）
  const maxGap = hasWildcard ? 8 : 4
  let best: SentenceMatchCandidate | null = null

  for (let startIdx = 0; startIdx < sentTokens.length; startIdx += 1) {
    const firstMatch = tokensMatch(anchors[0], sentTokens[startIdx].lower)
    if (!firstMatch.matched) continue

    const matchedIndices = [startIdx]
    let prevIdx = startIdx
    let totalGap = 0
    let exactCount = firstMatch.exact ? 1 : 0
    let ok = true

    for (let a = 1; a < anchors.length; a += 1) {
      let foundIdx = -1
      let foundExact = false
      const limit = Math.min(sentTokens.length - 1, prevIdx + 1 + maxGap)
      for (let j = prevIdx + 1; j <= limit; j += 1) {
        const m = tokensMatch(anchors[a], sentTokens[j].lower)
        if (m.matched) {
          foundIdx = j
          foundExact = m.exact
          break
        }
      }
      if (foundIdx < 0) {
        ok = false
        break
      }
      totalGap += foundIdx - prevIdx - 1
      if (foundExact) exactCount += 1
      prevIdx = foundIdx
      matchedIndices.push(foundIdx)
    }

    if (!ok) continue

    const finalIndices = attachOptionals(matchedIndices)
    const spans = buildSpansFromTokenIndices(sentence, sentTokens, finalIndices)
    // 连续无间隔 > 小间隔 > 大间隔；字面一致 > 词形还原一致
    const score =
      (totalGap === 0 ? 900 : 720 - totalGap * 20) +
      exactCount * 25 +
      anchors.length * 10
    if (!best || score > best.score) {
      best = {
        score,
        hitStart: spans[0].start,
        hitEnd: spans[spans.length - 1].end,
        spans,
        hasWildcard
      }
    }
  }

  return best
}

/** 在单个句子中尝试定位 term，返回匹配得分与高亮区间列表 */
function matchTermInSentence(term: string, sentence: string): SentenceMatchCandidate | null {
  const cleaned = cleanAiTerm(term)
  if (!cleaned || !sentence) return null

  const plan = extractAnchorTokens(cleaned)

  // 1) 字面完整边界命中（最高分；含显式占位/省略号的固定搭配走锚点匹配，避免把 `doing` 等占位词标亮）
  if (!plan.hasExplicitPlaceholder) {
    const pattern = new RegExp(`(?<![A-Za-z])${escapeRegex(cleaned)}(?![A-Za-z])`, 'i')
    const direct = pattern.exec(sentence)
    if (direct) {
      const span = { start: direct.index, end: direct.index + direct[0].length }
      return {
        score: 1000 + cleaned.length,
        hitStart: span.start,
        hitEnd: span.end,
        spans: [span],
        hasWildcard: plan.hasWildcard
      }
    }
  }

  // 2) 分词序列匹配（支持动词时态/复数变形，以及 `keep ... from doing ...` / `take ... for granted` 等间隔搭配）
  if (plan.anchors.length === 0) return null

  const sentTokens = tokenizeSentence(sentence)
  if (sentTokens.length === 0) return null

  const primary = matchAnchorSequence(
    sentence,
    sentTokens,
    plan.anchors,
    plan.optionalBefore,
    plan.optionalAfter,
    plan.hasWildcard
  )
  if (primary) return primary

  // 3) 兜底：`be ...` 固定搭配在原文里缩写或作后置定语省略了 be（如 `It's worth reading` / `a book worth reading` 匹配 `be worth doing`）
  if (plan.anchors[0] === 'be' && plan.anchors.length >= 2) {
    const withoutBe = matchAnchorSequence(
      sentence,
      sentTokens,
      plan.anchors.slice(1),
      plan.optionalBefore.slice(1),
      plan.optionalAfter.slice(1),
      true
    )
    if (withoutBe) {
      return { ...withoutBe, score: withoutBe.score - 60 }
    }
  }

  return null
}

/** 在单个句子里定位词条/固定搭配的高亮区间列表（连续词组返回 1 段，间隔固定搭配返回多段） */
export function findTermSpansInSentence(
  term: string,
  sentence: string,
  hintRange?: TextSpan
): TextSpan[] {
  if (!term?.trim() || !sentence) return []
  if (
    hintRange &&
    Number.isInteger(hintRange.start) &&
    Number.isInteger(hintRange.end) &&
    hintRange.start >= 0 &&
    hintRange.end > hintRange.start &&
    hintRange.end <= sentence.length
  ) {
    const sub = matchTermInSentence(term, sentence.slice(hintRange.start, hintRange.end))
    if (sub && sub.spans.length > 0) {
      return sub.spans.map((s) => ({
        start: s.start + hintRange.start,
        end: s.end + hintRange.start
      }))
    }
  }
  const full = matchTermInSentence(term, sentence)
  return full ? full.spans : []
}

function segmentsFromSpans(context: string, spans: readonly TextSpan[]): SplitContextResult {
  if (!context) return { segments: [], hasHit: false }
  const valid = spans
    .filter((s) => Number.isInteger(s.start) && Number.isInteger(s.end) && s.start >= 0 && s.end > s.start && s.end <= context.length)
    .sort((a, b) => a.start - b.start)
  if (valid.length === 0) {
    return { segments: [{ text: context, hit: false }], hasHit: false }
  }
  const segments: ContextSegment[] = []
  let cursor = 0
  for (const span of valid) {
    if (span.start < cursor) continue
    if (span.start > cursor) {
      segments.push({ text: context.slice(cursor, span.start), hit: false })
    }
    segments.push({ text: context.slice(span.start, span.end), hit: true })
    cursor = span.end
  }
  if (cursor < context.length) {
    segments.push({ text: context.slice(cursor), hit: false })
  }
  return { segments, hasHit: true }
}

/**
 * 把原句切分为普通文本与高亮目标片段序列（支持单个词、连续短语，以及 `keep ... from doing ...` 这类间隔固定搭配多段标亮）。
 *
 * 复习卡、「全部卡片」总览、分组专练与「加入复习」预览弹窗共用这一套逻辑：
 *   - 句子卡保持原句字面定位；
 *   - 单词/词组卡有合法 hitStart/hitEnd 时：若词条为间隔固定搭配或含占位符，自动在范围内细分出真正属于搭配的固定词（如只标 `keep` 与 `from`，不标中间插入词和 `doing`），否则直接信任已存区间；
 *   - 旧卡或导入卡没有偏移（0/0）时：自动按词形还原与固定搭配规则在原句里定位，仍找不到时回退字面匹配；绝不因为定位失败少显示字。
 */
export function splitContextSegments(input: SplitContextInput): SplitContextResult {
  const context = input.context ?? ''
  if (!context) return { segments: [], hasHit: false }

  const start = input.hitStart
  const end = input.hitEnd
  const validRange =
    Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end > start && end <= context.length
  const surface = (input.surface ?? '').trim()

  if (input.kind === 'sentence') {
    if (validRange) return segmentsFromSpans(context, [{ start, end }])
    if (surface) {
      const idx = context.toLowerCase().indexOf(surface.toLowerCase())
      if (idx >= 0) {
        return segmentsFromSpans(context, [{ start: idx, end: idx + surface.length }])
      }
    }
    return { segments: [{ text: context, hit: false }], hasHit: false }
  }

  if (validRange) {
    if (surface) {
      const slice = context.slice(start, end)
      const sub = matchTermInSentence(surface, slice)
      if (sub && sub.spans.length > 0 && (sub.spans.length > 1 || sub.hasWildcard)) {
        return segmentsFromSpans(
          context,
          sub.spans.map((s) => ({ start: s.start + start, end: s.end + start }))
        )
      }
      if (!sub) {
        const plan = extractAnchorTokens(cleanAiTerm(surface))
        if (plan.hasWildcard) {
          const full = matchTermInSentence(surface, context)
          if (full && full.spans.length > 0 && full.hitStart <= end && full.hitEnd >= start) {
            return segmentsFromSpans(context, full.spans)
          }
        }
      }
    }
    return segmentsFromSpans(context, [{ start, end }])
  }

  if (surface) {
    const matched = matchTermInSentence(surface, context)
    if (matched && matched.spans.length > 0) {
      return segmentsFromSpans(context, matched.spans)
    }
    const index = context.toLowerCase().indexOf(surface.toLowerCase())
    if (index >= 0) {
      return segmentsFromSpans(context, [{ start: index, end: index + surface.length }])
    }
  }

  return { segments: [{ text: context, hit: false }], hasHit: false }
}

/**
 * 给定 AI 解释里的一个词或固定搭配，从本次查询的文章原文（及可选前后文）里
 * 自动找出它来自哪一句，并返回该句与词条在句中的高亮区间。
 */
export function resolveSourceSentenceForTerm(
  term: string,
  sourceText: string,
  extra?: { contextBefore?: string; contextAfter?: string }
): ResolvedTermSentence {
  const normalizedSource = normalizeWhitespace(sourceText ?? '')
  const primarySentences = splitSentences(normalizedSource)

  // 优先在用户当前查询的原文（单句或多句段落）里按句打分匹配
  let best: { sentence: string; candidate: SentenceMatchCandidate } | null = null
  for (const item of primarySentences) {
    const candidate = matchTermInSentence(term, item.text)
    if (candidate && (!best || candidate.score > best.candidate.score)) {
      best = { sentence: item.text, candidate }
    }
  }
  if (best) {
    return {
      sentence: best.sentence,
      hitStart: best.candidate.hitStart,
      hitEnd: best.candidate.hitEnd,
      spans: best.candidate.spans,
      matched: true
    }
  }

  // 原文未命中时（例如 AI 提到承前主语/前后句里的搭配），再查前后句上下文
  const neighborSources = [extra?.contextBefore ?? '', extra?.contextAfter ?? '']
  for (const neighbor of neighborSources) {
    for (const item of splitSentences(neighbor)) {
      const candidate = matchTermInSentence(term, item.text)
      if (candidate && (!best || candidate.score > best.candidate.score)) {
        best = { sentence: item.text, candidate }
      }
    }
  }
  if (best) {
    return {
      sentence: best.sentence,
      hitStart: best.candidate.hitStart,
      hitEnd: best.candidate.hitEnd,
      spans: best.candidate.spans,
      matched: true
    }
  }

  // 都未命中（例如 AI 补充的扩展同义表达）：仍然锚定到查询原文（单句取整句，长段取首句）
  const fallbackSentence = primarySentences[0]?.text || normalizedSource
  return {
    sentence: fallbackSentence,
    hitStart: 0,
    hitEnd: 0,
    spans: [],
    matched: false
  }
}
