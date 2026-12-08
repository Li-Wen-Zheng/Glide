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

export interface ResolvedTermSentence {
  /** 匹配到的文章原句（找不到时回退到查询原文首句/整句） */
  sentence: string
  /** 词条在 sentence 中的起始下标（未命中为 0） */
  hitStart: number
  /** 词条在 sentence 中的结束下标（未命中为 0） */
  hitEnd: number
  /** 是否在文章原文/前后句中真正匹配到了该词条 */
  matched: boolean
}

const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/
const HAS_LATIN_RE = /[A-Za-z]/
const OUTER_QUOTES_RE = /^[\s"'`“”‘’「」『』《》（()）[\]【】]+|[\s"'`“”‘’「」『』《》（()）[\]【】]+$/g

/** 固定搭配写法里常见的占位词（如 take ... for granted / turn sb down / make up one's mind） */
const PLACEHOLDER_TOKENS = new Set([
  'sb',
  'sth',
  'somebody',
  'something',
  'someone',
  'oneself',
  "one's",
  'one’s',
  'a',
  'an',
  'etc'
])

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
  ['person', 'people']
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
  text = text.replace(OUTER_QUOTES_RE, '')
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

/** 拆出词条里真正用来在原句里定位的英文锚点词（跳过 `...` / `sb` / `sth` / `one's` 等占位符） */
function extractAnchorTokens(term: string): { anchors: string[]; hasWildcard: boolean } {
  const cleaned = cleanAiTerm(term)
  const hasEllipsis = /(?:\.{2,}|…|~|\/)/.test(cleaned)
  const rawParts = cleaned.match(/[A-Za-z]+(?:['’][A-Za-z]+)?(?:-[A-Za-z]+)*/g) ?? []
  const anchors: string[] = []
  let skippedPlaceholder = false
  for (const part of rawParts) {
    const lower = part.toLowerCase().replace(/’/g, "'")
    if (PLACEHOLDER_TOKENS.has(lower)) {
      // 如果整个词条就只有这一两个词（例如单独查 "one's" 或 "someone"），先别跳过
      if (rawParts.length > 1) {
        skippedPlaceholder = true
        continue
      }
    }
    anchors.push(lower)
  }
  // 兜底：如果全被过滤了，退回原始词元
  if (anchors.length === 0) {
    for (const part of rawParts) anchors.push(part.toLowerCase().replace(/’/g, "'"))
  }
  return { anchors, hasWildcard: hasEllipsis || skippedPlaceholder }
}

/** 收集一个英文单词可能对应的词根集合（含不规则表与规则屈折还原） */
function wordFormsSet(word: string): Set<string> {
  const lower = word.toLowerCase().replace(/’/g, "'")
  const forms = new Set<string>([lower])
  // 去掉缩写所有格或否定尾部，如 `don't` / `king's`
  const bare = lower.replace(/'(?:s|d|ll|re|ve|m|t)$/i, '')
  if (bare && bare !== lower) forms.add(bare)

  const irr = IRREGULAR_LEMMA.get(bare)
  if (irr) forms.add(irr)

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
      if (/([bcdfghjklmnpqrstvwxyz])\1$/.test(stem)) forms.add(stem.slice(0, -1))
    }
    if (bare.endsWith('ing') && bare.length > 4) {
      const stem = bare.slice(0, -3)
      forms.add(stem)
      forms.add(`${stem}e`)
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
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 在单个句子中尝试定位 term，返回匹配得分与高亮区间 */
function matchTermInSentence(term: string, sentence: string): SentenceMatchCandidate | null {
  const cleaned = cleanAiTerm(term)
  if (!cleaned || !sentence) return null

  // 1) 字面完整边界命中（最高分）
  if (!/(?:\.{2,}|…|~)/.test(cleaned)) {
    const pattern = new RegExp(`(?<![A-Za-z])${escapeRegex(cleaned)}(?![A-Za-z])`, 'i')
    const direct = pattern.exec(sentence)
    if (direct) {
      return {
        score: 1000 + cleaned.length,
        hitStart: direct.index,
        hitEnd: direct.index + direct[0].length
      }
    }
  }

  // 2) 分词序列匹配（支持动词时态/复数变形，以及 `take ... for granted` 这种间隔搭配）
  const { anchors, hasWildcard } = extractAnchorTokens(cleaned)
  if (anchors.length === 0) return null

  const sentTokens = tokenizeSentence(sentence)
  if (sentTokens.length === 0) return null

  // 2a) 单个词：找第一个词形匹配
  if (anchors.length === 1) {
    const anchor = anchors[0]
    for (const tok of sentTokens) {
      const m = tokensMatch(anchor, tok.lower)
      if (m.matched) {
        return {
          score: m.exact ? 950 : 800,
          hitStart: tok.start,
          hitEnd: tok.end
        }
      }
    }
    return null
  }

  // 2b) 多词词组/固定搭配：顺序匹配所有锚点词，允许词间少量插入（间隔搭配放宽到 8 词，常规短语最多 4 词）
  const maxGap = hasWildcard ? 8 : 4
  let best: SentenceMatchCandidate | null = null

  for (let startIdx = 0; startIdx < sentTokens.length; startIdx += 1) {
    const firstMatch = tokensMatch(anchors[0], sentTokens[startIdx].lower)
    if (!firstMatch.matched) continue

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
    }

    if (!ok) continue

    // 连续无间隔 > 小间隔 > 大间隔；字面一致 > 词形还原一致
    const score =
      (totalGap === 0 ? 900 : 720 - totalGap * 20) +
      exactCount * 25 +
      anchors.length * 10
    if (!best || score > best.score) {
      best = {
        score,
        hitStart: sentTokens[startIdx].start,
        hitEnd: sentTokens[prevIdx].end
      }
    }
  }

  return best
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
      matched: true
    }
  }

  // 都未命中（例如 AI 补充的扩展同义表达）：仍然锚定到查询原文（单句取整句，长段取首句）
  const fallbackSentence = primarySentences[0]?.text || normalizedSource
  return {
    sentence: fallbackSentence,
    hitStart: 0,
    hitEnd: 0,
    matched: false
  }
}
