import type { CardKind, SelectionUnit } from '../types'

/**
 * 卡片类型判定（word / phrase / sentence）。
 *
 * 规则：
 * - 主队列词卡（非句子卡）按词数区分：1 个词 → `word`，2 个及以上词 → `phrase`；
 * - 阅读器拖选 / 整段（`selection` / `paragraph`）时综合词数、标点与句法特征：
 *   - 单个英文词 → `word`；
 *   - 2–6 个英文词且无句末/句内分句标点、无明显完整主谓/疑问句结构 → `phrase`；
 *   - 其余（长片段、含句末/从句标点、完整子句、中文长句等）→ `sentence`。
 */

const OUTER_WRAPPERS_START = /^[\s"'\u2018\u2019\u201c\u201d\u00ab\u2039(\[{\u300c\u300e\u300a]+/
const OUTER_WRAPPERS_END = /[\s"'\u2018\u2019\u201c\u201d\u00ab\u00bb\u2039\u203a)\]}\u300d\u300f\u300b]+$/
const TOKEN_EDGE_PUNCT = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu
const HAS_LETTER_OR_DIGIT = /[\p{L}\p{N}]/u
const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/
const EN_WORD_TOKEN_RE = /^[A-Za-z][A-Za-z'\u2019.-]*$/
const INTERNAL_CLAUSE_PUNCT_RE = /[,;:?!\u2014\u2013\u3002\uff0c\uff01\uff1f\uff1b\uff1a]/
const TERMINAL_SENTENCE_PUNCT_RE = /[.!?\u3002\uff01\uff1f\u2026]+$/

/** 常见词典/学术缩写结尾：以句点收尾，但不代表整句结束（如 `depend on sb.`、`et al.`） */
const ABBREVIATION_END_RE =
  /(?:^|\s)(?:sb|sth|etc|e\.g|i\.e|a\.m|p\.m|u\.s|u\.k|mr|mrs|ms|dr|prof|vs|fig|vol|no|et al)\.+$/i

/**
 * 明显的完整子句开头（用户拖选了没有句末标点的整句片段）：
 *   - 主格人称代词 + 常见系动词/助动词/缩略形式，或句首大写人称代词 + 实义动词
 *   - 疑问词 + 系动词/助动词
 */
const PRONOUN_AUX_RE =
  /^(?:I|you|he|she|it|we|they)(?:['\u2019](?:m|re|ve|ll|d)| (?:am|is|are|was|were|be|have|has|had|do|does|did|don't|doesn't|didn't|can|can't|cannot|could|couldn't|will|won't|would|wouldn't|shall|should|shouldn't|may|might|must|seem|seems|seemed|felt|feel|feels|look|looks|looked|went|came|said|says|say|got|get|gets|made|make|makes|took|take|takes|knew|know|knows|think|thinks|thought|want|wants|wanted|need|needs|needed))\b/i

const CAPITAL_PRONOUN_CLAUSE_RE = /^(?:He|She|It|We|They|You)\s+[a-z][a-z'\u2019-]{1,}\b/

const WH_AUX_RE =
  /^(?:what|who|whom|whose|where|when|why|how|which)\s+(?:am|is|are|was|were|do|does|did|have|has|had|can|could|will|would|shall|should|may|might|must)\b/i

/** 剥除首尾空白与成对引号/括号，保留句末标点与内部符号 */
function stripOuterWrappers(raw: string): string {
  return (raw ?? '')
    .replace(/\s+/g, ' ')
    .replace(OUTER_WRAPPERS_START, '')
    .replace(OUTER_WRAPPERS_END, '')
    .trim()
}

/** 拆出词条中的有效词元（按空白分词，过滤纯标点符号如 `/`、`—`） */
export function extractWordTokens(raw: string): string[] {
  const cleaned = stripOuterWrappers(raw)
  if (!cleaned) return []
  const tokens: string[] = []
  for (const part of cleaned.split(/\s+/)) {
    const token = part.replace(TOKEN_EDGE_PUNCT, '')
    if (token && HAS_LETTER_OR_DIGIT.test(token)) {
      tokens.push(token)
    }
  }
  return tokens
}

/** 统计文本里有多少个独立词（2 个及以上视为词组） */
export function countEntryWords(raw: string): number {
  return extractWordTokens(raw).length
}

/**
 * 仅在「单词 vs 词组」之间判定（用于主队列建卡兜底、编辑词条、历史数据修正）。
 * 只要包含 2 个及以上的有效词元即判定为 `phrase`，否则为 `word`。
 */
export function classifyMainCardKind(surface: string): 'word' | 'phrase' {
  return countEntryWords(surface) >= 2 ? 'phrase' : 'word'
}

/**
 * 阅读器划词 / 拖选 / 整段加入复习时的类型判定：
 *   - unit = 'word' → 主队列（若含 ≥2 词则归为 phrase，否则 word）
 *   - unit = 'sentence' → sentence
 *   - unit = 'selection' | 'paragraph' → 综合词数、标点与子句特征区分 word / phrase / sentence
 */
export function classifySelectionKind(text: string, unit: SelectionUnit): CardKind {
  if (unit === 'sentence') return 'sentence'
  if (unit === 'word') return classifyMainCardKind(text)

  const wrapped = stripOuterWrappers(text)
  if (!wrapped || CJK_RE.test(wrapped)) return 'sentence'

  const tokens = extractWordTokens(wrapped)
  if (tokens.length === 0) return 'sentence'

  if (tokens.length === 1) {
    const token = tokens[0]
    const trimmedEdge = wrapped.replace(/[.,!?;:\u2014\u2013\u2026\u3002\uff0c\uff01\uff1f\uff1b\uff1a]+$/g, '')
    if (
      token.length <= 40 &&
      EN_WORD_TOKEN_RE.test(token) &&
      !INTERNAL_CLAUSE_PUNCT_RE.test(trimmedEdge)
    ) {
      return 'word'
    }
    return 'sentence'
  }

  // 2 个及以上词元：排除长片段、标点句和完整子句后，归为词组
  if (tokens.length > 6 || wrapped.length > 60) return 'sentence'
  if (!tokens.every((token) => EN_WORD_TOKEN_RE.test(token))) return 'sentence'
  if (INTERNAL_CLAUSE_PUNCT_RE.test(wrapped)) return 'sentence'

  if (TERMINAL_SENTENCE_PUNCT_RE.test(wrapped) && !ABBREVIATION_END_RE.test(wrapped)) {
    return 'sentence'
  }

  const body = wrapped.replace(TERMINAL_SENTENCE_PUNCT_RE, '').trim()
  if (
    PRONOUN_AUX_RE.test(body) ||
    CAPITAL_PRONOUN_CLAUSE_RE.test(body) ||
    WH_AUX_RE.test(body)
  ) {
    return 'sentence'
  }

  return 'phrase'
}
