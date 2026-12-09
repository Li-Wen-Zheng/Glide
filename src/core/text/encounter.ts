/**
 * 「再遇见」正文匹配纯逻辑（单词 + 多词词组共用）。
 *
 * 主进程（SQLite 活卡筛选）与渲染层（书页 Range 定位与画线）共用同一套分词与归一规则，
 * 避免两边对弯撇号、多空格、缩写点、跨行空白的口径漂移导致「命中了却画不出来」或「误加成」。
 *
 * 保持平台无关：不依赖 DOM、Electron 或 Node 内置模块。
 */

export const MIN_ENCOUNTER_ENTRY_LENGTH = 2
export const MAX_ENCOUNTER_SINGLE_WORD_LENGTH = 32
/** 允许匹配的最大词条长度（与 IPC sanitize / 词组长度口径对齐） */
export const MAX_ENCOUNTER_ENTRY_LENGTH = 120

/**
 * 词元正则：拉丁字母/数字/常见重音拉丁字母，允许词内单个撇号（含弯撇号）或连字符。
 * 连续连字符（如 `--`）与破折号（`—`）不会把两个词粘在一起。
 */
const ENCOUNTER_TOKEN_RE =
  /[A-Za-z0-9\u00C0-\u024F]+(?:['\u2018\u2019\u02BC\u2010\u2011-][A-Za-z0-9\u00C0-\u024F]+)*/g

/** 单独成词的候选必须至少包含一个拉丁字母，跳过纯数字（如页码 / 747 / 37） */
const HAS_LATIN_LETTER = /[A-Za-z\u00C0-\u024F]/

export interface EncounterToken {
  /** 归一化后的小写词形（弯撇号/连字符已统一为 ASCII） */
  norm: string
  /** 在当前块文本里的起止偏移（UTF-16 索引） */
  start: number
  end: number
}

export interface EncounterPhrasePattern {
  /** 原始词条小写形式（用于主进程精确回查 cards.lemma 与渲染层查词） */
  lemma: string
  /** 归一后的词条文本 */
  norm: string
  /** 各词元的归一形式（长度 >= 2） */
  tokens: string[]
  /** 相邻词元之间归一后的分隔串（长度 = tokens.length - 1，普通词组全为 ' '） */
  gaps: string[]
}

export interface EncounterMatcher {
  /** 单词词条：key = 归一词形，value = 原始词条（小写） */
  words: Map<string, string>
  /** 多词词组索引：key = 首词元归一形式，按词数降序排列 */
  phrasesByFirst: Map<string, EncounterPhrasePattern[]>
  hasPhrases: boolean
  size: number
}

export interface EncounterBlockSpan {
  /** 命中的词条（小写原文） */
  lemma: string
  /** 归一后的词条 */
  norm: string
  /** 词元数：1 为单词，>= 2 为多词词组 */
  wordCount: number
  /** 在当前块文本中的起止字符偏移 */
  start: number
  end: number
}

export interface InflectionCandidate {
  lemma: string
  kind: 'irregular' | 'verb' | 'noun'
}

/** 常见不规则屈折变形表（涵盖自带独立词条导致词形表未收录的高频过去式/分词/复数） */
const IRREGULAR_INFLECTIONS: Readonly<Record<string, string>> = {
  ate: 'eat',
  awoken: 'awake',
  became: 'become',
  been: 'be',
  began: 'begin',
  begun: 'begin',
  being: 'be',
  bent: 'bend',
  bitten: 'bite',
  bled: 'bleed',
  blew: 'blow',
  blown: 'blow',
  born: 'bear',
  bought: 'buy',
  bound: 'bind',
  bred: 'breed',
  broke: 'break',
  broken: 'break',
  brought: 'bring',
  built: 'build',
  burnt: 'burn',
  came: 'come',
  caught: 'catch',
  children: 'child',
  chose: 'choose',
  chosen: 'choose',
  clung: 'cling',
  dealt: 'deal',
  done: 'do',
  drank: 'drink',
  drawn: 'draw',
  dreamt: 'dream',
  drew: 'draw',
  driven: 'drive',
  drove: 'drive',
  drunk: 'drink',
  dug: 'dig',
  eaten: 'eat',
  fallen: 'fall',
  fed: 'feed',
  feet: 'foot',
  fell: 'fall',
  felt: 'feel',
  fled: 'flee',
  flew: 'fly',
  flown: 'fly',
  flung: 'fling',
  forgot: 'forget',
  forgotten: 'forget',
  forgave: 'forgive',
  forgiven: 'forgive',
  fought: 'fight',
  found: 'find',
  froze: 'freeze',
  frozen: 'freeze',
  gave: 'give',
  geese: 'goose',
  given: 'give',
  gone: 'go',
  gotten: 'get',
  grew: 'grow',
  grown: 'grow',
  halves: 'half',
  heard: 'hear',
  held: 'hold',
  hid: 'hide',
  hidden: 'hide',
  hung: 'hang',
  kept: 'keep',
  knew: 'know',
  knives: 'knife',
  known: 'know',
  laid: 'lay',
  learnt: 'learn',
  leaves: 'leaf',
  led: 'lead',
  left: 'leave',
  lent: 'lend',
  lit: 'light',
  lives: 'life',
  loaves: 'loaf',
  lost: 'lose',
  made: 'make',
  meant: 'mean',
  men: 'man',
  met: 'meet',
  mice: 'mouse',
  paid: 'pay',
  ran: 'run',
  rang: 'ring',
  ridden: 'ride',
  risen: 'rise',
  rode: 'ride',
  rose: 'rise',
  rung: 'ring',
  said: 'say',
  sang: 'sing',
  sank: 'sink',
  sat: 'sit',
  saw: 'see',
  seen: 'see',
  sent: 'send',
  shaken: 'shake',
  shelves: 'shelf',
  shook: 'shake',
  shot: 'shoot',
  shown: 'show',
  shrunk: 'shrink',
  slept: 'sleep',
  sold: 'sell',
  sought: 'seek',
  sped: 'speed',
  spent: 'spend',
  spoke: 'speak',
  spoken: 'speak',
  spun: 'spin',
  stole: 'steal',
  stolen: 'steal',
  stood: 'stand',
  struck: 'strike',
  stuck: 'stick',
  stung: 'sting',
  sung: 'sing',
  sunk: 'sink',
  swam: 'swim',
  swept: 'sweep',
  swollen: 'swell',
  swore: 'swear',
  sworn: 'swear',
  swum: 'swim',
  swung: 'swing',
  taken: 'take',
  taught: 'teach',
  teeth: 'tooth',
  thieves: 'thief',
  thought: 'think',
  threw: 'throw',
  thrown: 'throw',
  told: 'tell',
  took: 'take',
  tore: 'tear',
  torn: 'tear',
  understood: 'understand',
  went: 'go',
  wept: 'weep',
  wives: 'wife',
  woke: 'wake',
  woken: 'wake',
  wolves: 'wolf',
  women: 'woman',
  won: 'win',
  wore: 'wear',
  worn: 'wear',
  written: 'write',
  wrote: 'write',
  wrung: 'wring'
}

/** 单音节闭音节 CVC 词干（hop / star / car 等），加 -ed/-ing 时会双写辅音；单写形式应归到 -e 词干（hope / stare / care） */
const SHORT_CVC_STEM = /^[bcdfghjklmnpqrstvwxyz]+[aeiou][bdgklmnprt]$/

const SINGLE_INFLECT_WORD_RE = /^[a-z]{2,32}(?:'s)?$/

/**
 * 为单个英文词生成纯屈折原形候选（单复数、所有格、过去式/分词、进行时、不规则屈折），
 * 不做宽泛派生拆解（不拆 -ly / -ness / 前缀等），保证再遇见下划线克制准确。
 */
export function inflectionLemmaCandidates(raw: string): InflectionCandidate[] {
  const word = normalizeEncounterWord(raw)
  if (!SINGLE_INFLECT_WORD_RE.test(word)) return []

  const out: InflectionCandidate[] = []
  const seen = new Set<string>()
  const push = (lemma: string, kind: InflectionCandidate['kind']): void => {
    if (!lemma || lemma === word || lemma.length < 2 || seen.has(lemma)) return
    seen.add(lemma)
    out.push({ lemma, kind })
  }

  if (word.endsWith("'s")) {
    const base = word.slice(0, -2)
    if (base.length >= 2) push(base, 'noun')
    return out
  }

  const irregular = IRREGULAR_INFLECTIONS[word]
  if (irregular) push(irregular, 'irregular')

  // 双写辅音还原（stopped → stop、running → run、strapped → strap）
  const dbl = word.match(/^(.*?)([bdgklmnprt])\2(ed|ing)$/)
  if (dbl && dbl[1].length + 1 >= 3) {
    push(dbl[1] + dbl[2], 'verb')
  }

  if (word.endsWith('ied') && word.length > 4) {
    push(word.slice(0, -3) + 'y', 'verb')
  }
  if (word.endsWith('ies') && word.length > 4) {
    push(word.slice(0, -3) + 'y', 'noun')
  }
  if (word.endsWith('ves') && word.length > 4) {
    push(word.slice(0, -3) + 'f', 'noun')
    push(word.slice(0, -3) + 'fe', 'noun')
  }
  if (word.endsWith('cked') && word.length > 5) {
    push(word.slice(0, -3), 'verb')
  }
  if (word.endsWith('cking') && word.length > 6) {
    push(word.slice(0, -4), 'verb')
  }
  if (word.endsWith('ying') && word.length >= 5) {
    push(word.slice(0, -4) + 'ie', 'verb')
  }
  if (word.endsWith('ed') && word.length >= 4) {
    const stem = word.slice(0, -2)
    if (SHORT_CVC_STEM.test(stem)) {
      push(`${stem}e`, 'verb')
    } else {
      if (stem.length >= 3) push(stem, 'verb')
      if (stem.length >= 2) push(`${stem}e`, 'verb')
    }
  }
  if (word.endsWith('ing') && word.length >= 5) {
    const stem = word.slice(0, -3)
    if (SHORT_CVC_STEM.test(stem)) {
      push(`${stem}e`, 'verb')
    } else {
      if (stem.length >= 3) push(stem, 'verb')
      if (stem.length >= 2) push(`${stem}e`, 'verb')
    }
  }
  if (word.endsWith('es') && word.length >= 4) {
    const stem = word.slice(0, -2)
    if (/(?:s|x|z|ch|sh|o)$/.test(stem)) {
      push(stem, 'noun')
      push(word.slice(0, -1), 'noun')
    } else {
      push(word.slice(0, -1), 'noun')
      if (stem.length >= 3) push(stem, 'noun')
    }
  }
  if (
    word.endsWith('s') &&
    !word.endsWith('ss') &&
    !word.endsWith('us') &&
    !word.endsWith('is') &&
    word.length >= 4
  ) {
    push(word.slice(0, -1), 'noun')
  }

  return out
}

/**
 * 词形 / 词条归一：
 * - 弯撇号（’/‘/ʼ）统一为 ASCII `'`，特殊连字符（‐/‑）统一为 `-`；
 * - 连续空白（含换行、不间断空格）压成单个空格；
 * - 转小写并去掉首尾多余撇号与连字符。
 *
 * 抽词、匹配与点击判定共用同一套归一，确保 `Reader’s` ↔ `reader's`、`Cloud  Cover` ↔ `cloud cover` 一致。
 */
export function normalizeEncounterWord(raw: string): string {
  return (raw ?? '')
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .replace(/[\u2010\u2011]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/^['-]+/, '')
    .replace(/['-]+$/, '')
}

function normalizeGap(raw: string): string {
  return raw
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .replace(/[\u2010\u2011]/g, '-')
    .replace(/\s+/g, ' ')
}

/** 切出一段块内文本的所有词元及其精确起止偏移 */
export function tokenizeEncounterBlock(text: string): EncounterToken[] {
  if (!text) return []
  const tokens: EncounterToken[] = []
  ENCOUNTER_TOKEN_RE.lastIndex = 0
  for (let match = ENCOUNTER_TOKEN_RE.exec(text); match; match = ENCOUNTER_TOKEN_RE.exec(text)) {
    const norm = normalizeEncounterWord(match[0])
    if (!norm) continue
    tokens.push({
      norm,
      start: match.index,
      end: match.index + match[0].length
    })
  }
  return tokens
}

/**
 * 从一段文本里抽出去重后的单词候选（给主进程做 `c.lemma IN (...)` 索引查询）。
 * 只收含拉丁字母且长度在 2..32 的词；纯数字与单字母词不作为独立单词候选，
 * 但单字母词（如 `a` in `a lot of`）与数字（如 `22` in `catch 22`）仍可参与多词词组匹配。
 */
export function extractEncounterWordsFromText(text: string, maxWords: number): string[] {
  if (!text || maxWords <= 0) return []
  const out = new Set<string>()
  for (const token of tokenizeEncounterBlock(text)) {
    const word = token.norm
    if (word.length < MIN_ENCOUNTER_ENTRY_LENGTH || word.length > MAX_ENCOUNTER_SINGLE_WORD_LENGTH) {
      continue
    }
    if (!HAS_LATIN_LETTER.test(word)) continue
    out.add(word)
    if (out.size >= maxWords) break
  }
  return [...out]
}

/** 解析一条多词词组；非多词（词元数 < 2）或超长返回 null */
export function parseEncounterPhrase(rawLemma: string): EncounterPhrasePattern | null {
  const trimmed = (rawLemma ?? '').trim().toLowerCase()
  if (!trimmed || trimmed.length > MAX_ENCOUNTER_ENTRY_LENGTH) return null
  const tokens = tokenizeEncounterBlock(trimmed)
  if (tokens.length < 2) return null
  const norm = normalizeEncounterWord(trimmed)
  if (norm.length < MIN_ENCOUNTER_ENTRY_LENGTH) return null
  const gaps: string[] = []
  for (let i = 0; i < tokens.length - 1; i += 1) {
    gaps.push(normalizeGap(trimmed.slice(tokens[i].end, tokens[i + 1].start)))
  }
  return {
    lemma: trimmed,
    norm,
    tokens: tokens.map((token) => token.norm),
    gaps
  }
}

/** 把一组在学词条（含单词与多词词组）编译为按首词分桶的匹配器 */
export function createEncounterMatcher(lemmas: Iterable<string>): EncounterMatcher {
  const words = new Map<string, string>()
  const phrasesByFirst = new Map<string, EncounterPhrasePattern[]>()
  const seenPhrases = new Set<string>()
  let count = 0

  for (const raw of lemmas) {
    const trimmed = String(raw ?? '').trim().toLowerCase()
    if (!trimmed || trimmed.length > MAX_ENCOUNTER_ENTRY_LENGTH) continue
    const phrase = parseEncounterPhrase(trimmed)
    if (phrase) {
      if (seenPhrases.has(phrase.lemma)) continue
      seenPhrases.add(phrase.lemma)
      const first = phrase.tokens[0]
      let bucket = phrasesByFirst.get(first)
      if (!bucket) {
        bucket = []
        phrasesByFirst.set(first, bucket)
      }
      bucket.push(phrase)
      count += 1
      continue
    }
    const norm = normalizeEncounterWord(trimmed)
    if (norm.length < MIN_ENCOUNTER_ENTRY_LENGTH || norm.length > MAX_ENCOUNTER_SINGLE_WORD_LENGTH) {
      continue
    }
    if (!words.has(norm)) {
      words.set(norm, trimmed)
      count += 1
    }
  }

  for (const bucket of phrasesByFirst.values()) {
    bucket.sort((a, b) => b.tokens.length - a.tokens.length || b.norm.length - a.norm.length)
  }

  return {
    words,
    phrasesByFirst,
    hasPhrases: phrasesByFirst.size > 0,
    size: count
  }
}

function matchesPhraseAt(
  blockText: string,
  tokens: readonly EncounterToken[],
  index: number,
  pattern: EncounterPhrasePattern
): boolean {
  const len = pattern.tokens.length
  if (index + len > tokens.length) return false
  for (let k = 1; k < len; k += 1) {
    if (tokens[index + k].norm !== pattern.tokens[k]) return false
    const gap = normalizeGap(blockText.slice(tokens[index + k - 1].end, tokens[index + k].start))
    if (gap !== pattern.gaps[k - 1]) return false
  }
  return true
}

/**
 * 在按换行分块的页面文本中找出命中的多词词组（返回原始 DB lemma 去重列表）。
 *
 * 不同块（段落 / 标题 / 列表项）之间以换行隔开，绝不跨段拼词组；
 * 同块内相邻词之间必须匹配预期分隔符（普通词组只允许纯空白），不会把 `cloud, cover` 误判为 `cloud cover`。
 */
export function matchEncounterPhrasesInText(
  pageText: string,
  matcher: EncounterMatcher,
  maxHits = 200
): string[] {
  if (!pageText || !matcher.hasPhrases || maxHits <= 0) return []
  const hits = new Set<string>()
  const blocks = pageText.split(/\r?\n/)
  for (const block of blocks) {
    if (!block) continue
    const tokens = tokenizeEncounterBlock(block)
    if (tokens.length < 2) continue
    for (let i = 0; i < tokens.length - 1; i += 1) {
      const candidates = matcher.phrasesByFirst.get(tokens[i].norm)
      if (!candidates) continue
      for (const pattern of candidates) {
        if (hits.has(pattern.lemma)) continue
        if (!matchesPhraseAt(block, tokens, i, pattern)) continue
        hits.add(pattern.lemma)
        if (hits.size >= maxHits) return [...hits]
      }
    }
  }
  return [...hits]
}

/**
 * 在单个块文本中找出全部命中的单词与多词词组位置（保留各自起止偏移与词元数）。
 * 同一起止区间只保留第一条（防止弯/直撇号两条 DB 变体在同一处重复输出）。
 */
export function findEncounterSpansInBlock(
  blockText: string,
  matcher: EncounterMatcher,
  maxSpans = Number.POSITIVE_INFINITY
): EncounterBlockSpan[] {
  if (!blockText || matcher.size === 0 || maxSpans <= 0) return []
  const tokens = tokenizeEncounterBlock(blockText)
  if (!tokens.length) return []

  const spans: EncounterBlockSpan[] = []
  const seenBounds = new Set<string>()

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]

    if (matcher.hasPhrases && i < tokens.length - 1) {
      const candidates = matcher.phrasesByFirst.get(token.norm)
      if (candidates) {
        for (const pattern of candidates) {
          if (!matchesPhraseAt(blockText, tokens, i, pattern)) continue
          const start = token.start
          const end = tokens[i + pattern.tokens.length - 1].end
          const key = `${start}:${end}`
          if (seenBounds.has(key)) continue
          seenBounds.add(key)
          spans.push({
            lemma: pattern.lemma,
            norm: pattern.norm,
            wordCount: pattern.tokens.length,
            start,
            end
          })
          if (spans.length >= maxSpans) return spans
        }
      }
    }

    const wordLemma = matcher.words.get(token.norm)
    if (wordLemma !== undefined) {
      const key = `${token.start}:${token.end}`
      if (!seenBounds.has(key)) {
        seenBounds.add(key)
        spans.push({
          lemma: wordLemma,
          norm: token.norm,
          wordCount: 1,
          start: token.start,
          end: token.end
        })
        if (spans.length >= maxSpans) return spans
      }
    }
  }

  return spans
}

/**
 * 合并同一块内重叠或嵌套的区间（供 CSS Custom Highlight 画线用）。
 * 只合并 `next.start <= cur.end` 的重叠区间，不会跨越空格把两个相邻单词粘成一条线。
 */
export function mergeEncounterIntervals(
  spans: ReadonlyArray<{ start: number; end: number }>
): Array<{ start: number; end: number }> {
  if (spans.length <= 1) {
    return spans.map((s) => ({ start: s.start, end: s.end }))
  }
  const sorted = spans
    .map((s) => ({ start: s.start, end: s.end }))
    .sort((a, b) => a.start - b.start || b.end - a.end)
  const merged: Array<{ start: number; end: number }> = [sorted[0]]
  for (let i = 1; i < sorted.length; i += 1) {
    const next = sorted[i]
    const last = merged[merged.length - 1]
    if (next.start <= last.end) {
      if (next.end > last.end) last.end = next.end
    } else {
      merged.push(next)
    }
  }
  return merged
}
