/**
 * 朗读（TTS）逐词高亮：把服务端词边界对齐回书页 Range，用 CSS Custom Highlight 画色。
 *
 * 为什么不直接用 `vendor/foliate-js/tts.js`：
 * 那套做法是先把整段文字切词、给每个词插 SSML `<mark>`，再等引擎回传 mark 事件来
 * 点亮对应的 `foliate-mark` 节点。Edge 档走的是「大声朗读」的 WebSocket 协议，只回
 * `WordBoundary`（词 + ticks 偏移），不认 SSML mark，mark 事件拿不到；而且为了插 mark
 * 还得以克隆片段/改写 DOM 的方式做，会打乱 foliate 的 CFI 定位与分页。所以这里换一条
 * 路：主进程把 WordBoundary 换算成毫秒时间轴，渲染层把时间轴按文本顺序对齐回书页
 * Range，再用 CSS Custom Highlight 画——全程不改书页 DOM。
 *
 * 坐标约定：
 * - `TtsWord.offsetMs` / `durationMs` 来自服务端 WordBoundary（原单位 100ns ticks），
 *   主进程已换算成毫秒，相对**音频开头**；播放时 `audio.currentTime * 1000` 可直接与
 *   它比较（见 `indexAtTime`）。
 * - 本模块里的 Range / TreeWalker / Segmenter 全部属于书页 iframe 自己的 document
 *   （跨 realm），不要用主窗口的构造器去造。
 *
 * 降级语义（调用方据此决定整段高亮）：
 * - 没有 CSS Custom Highlight（或 iframe 文档已销毁）→ 静默什么都不画，不抛错；
 * - 词边界缺失 / 对不上（`alignTtsWords` 返回 null）→ 调用方退化为整段高亮；
 * - 内核没有 `Intl.Segmenter` / 语言标签非法 → `collectTtsTokens` 返回 []，同样退化。
 */

import type { TtsWord } from '@core/types'

/** Custom Highlight 的名字：一个文档只保留一条，换词时整条替换 */
export const TTS_HIGHLIGHT = 'ayreader-tts'

export interface TtsToken {
  /** 分词器切出来的词（只保留 isWordLike 的片段） */
  text: string
  /** 这个词在书页文档里的 Range；被行内元素拆开时一个 Range 可跨多个 Text 节点 */
  range: Range
}

export interface TtsWordSpan {
  /** 服务端的一条词边界 */
  word: TtsWord
  /**
   * 对齐到的书页 Range。
   * 一条边界可能覆盖多个词（例如服务端把 "to St. Louis"、"Nov. 3rd" 合成一条），
   * 这时 ranges 会有多段；只保留对上的项，没对上的边界不会出现在结果里。
   */
  ranges: Range[]
}

/**
 * 跨 realm 的窗口能力。
 *
 * 书页 iframe 里 `CSS.highlights` / `Highlight` 是较新的 API，不同内核/类型定义版本
 * 不一定都声明了；用这个交叉类型收窄，避免 `any`，也不会在缺 API 的运行时炸掉。
 */
type HighlightCapableWindow = Window & {
  CSS?: { highlights?: Map<string, unknown> }
  Highlight?: new (...ranges: Range[]) => { add(range: Range): void; priority?: number }
}

// ---------------------------------------------------------------- 文本切词

/** 这些元素里的文本不算正文：脚本、样式、模板、noscript 降级内容 */
const SKIP_TEXT_TAGS = new Set(['script', 'style', 'noscript', 'template'])

/** Node.nodeType 的常量，避免跨 realm 时用不了 Node.TEXT_NODE */
const TEXT_NODE = 3
const ELEMENT_NODE = 1

/** 词边界“对不上”时，最多允许跳过几个 token（引擎可能漏词） */
const MAX_SKIP_TOKENS = 2
/** 前缀容错允许的最大长度差（800 字截断把词尾切掉 / 引擎归一化相差一两个字母） */
const MAX_PREFIX_DIFF = 2
/** 连续几条边界对不上就认为整体对不上，返回 null 让调用方整段高亮 */
const MAX_CONSECUTIVE_FAILS = 2
/** 命中边界占「有字母数字的边界」的比例下限 */
const MIN_HIT_RATE = 0.85
/** 对齐到的 token 占全部 token 的比例下限（防止整段被跳着对完） */
const MIN_MATCHED_TOKEN_RATE = 0.7
/** 容错占比上限：容错太多说明不是真对齐，而是在硬凑 */
const MAX_MISS_RATE = 0.2
/** 容错次数至少允许这么多，免得短句里一两次正常容错就被判死 */
const MIN_MISS_ALLOWANCE = 2

/** 读元素上的语言标签：HTML 的 lang 与 XHTML 的 xml:lang 都认 */
function readLangAttr(element: Element | null): string {
  if (!element) return ''
  const lang = element.getAttribute('lang') ?? element.getAttribute('xml:lang')
  return lang ? lang.trim() : ''
}

/**
 * 推断切词用的语言。
 *
 * 依次取：`doc.documentElement.lang`、`range.commonAncestorContainer` 及其祖先的
 * lang / xml:lang，都没有就用 'en'（和产品默认语言一致）。
 */
function resolveLang(doc: Document, range: Range): string {
  const documentLang = doc.documentElement?.lang?.trim()
  if (documentLang) return documentLang

  const root = range.commonAncestorContainer
  let element: Element | null =
    root.nodeType === ELEMENT_NODE ? (root as Element) : root.parentElement
  while (element) {
    const lang = readLangAttr(element)
    if (lang) return lang
    element = element.parentElement
  }
  return 'en'
}

/** 文本节点是不是在 script/style/... 里（Range 理论上不会跨进去，做兜底） */
function inSkippedElement(node: Node): boolean {
  let element = node.parentElement
  while (element) {
    if (SKIP_TEXT_TAGS.has(element.localName?.toLowerCase() ?? '')) return true
    element = element.parentElement
  }
  return false
}

/**
 * 建词粒度分词器。
 * 用书页 iframe 自己的 `Intl`（跨 realm），拿不到或语言标签非法时返回 null。
 */
function createSegmenter(win: Window & typeof globalThis, lang: string): Intl.Segmenter | null {
  try {
    const ctor = win.Intl?.Segmenter
    if (typeof ctor !== 'function') return null
    return new ctor(lang, { granularity: 'word' })
  } catch {
    return null
  }
}

/**
 * 收集 Range 覆盖到的「词」及其 Range。
 *
 * 步骤：
 * 1. 用书页自己的 TreeWalker 走所有 Text 节点，`range.intersectsNode` 过滤；
 * 2. 起止节点按 Range 偏移裁剪（元素当容器时按 0 / 全文），拼成一段字符串，
 *    同时记下每个片段在拼接串里的起点；
 * 3. 用 `Intl.Segmenter` 按 word 粒度切词，只留 isWordLike，二分映射回
 *    `(Text, 节点内偏移)` 后造 Range。
 *
 * 不 trim、不归一化空白：拼接串与 Range.toString() 同构，映射才准。
 */
export function collectTtsTokens(doc: Document, range: Range, lang?: string): TtsToken[] {
  if (!range || range.collapsed) return []
  const win = doc.defaultView
  if (!win) return []

  /** 拼接串里每个片段的信息：节点、裁剪起点、在拼接串里的起点 */
  const parts: Array<{ node: Text; clipStart: number; textStart: number }> = []
  let fullText = ''

  const takeNode = (node: Node): void => {
    if (node.nodeType !== TEXT_NODE) return
    if (inSkippedElement(node)) return
    const text = node as Text
    const total = text.data.length
    if (!total) return
    let intersects = false
    try {
      intersects = range.intersectsNode(text)
    } catch {
      // 失效节点（文档正在销毁）当没覆盖
      intersects = false
    }
    if (!intersects) return

    // 起/止节点按 Range 偏移裁剪；startContainer/endContainer 是元素时保持 0 / 全文
    let clipStart = 0
    let clipEnd = total
    if (range.startContainer === text) clipStart = range.startOffset
    if (range.endContainer === text) clipEnd = range.endOffset
    clipStart = Math.min(Math.max(clipStart, 0), total)
    clipEnd = Math.min(Math.max(clipEnd, 0), total)
    if (clipEnd <= clipStart) return

    const piece = text.data.slice(clipStart, clipEnd)
    if (!piece) return
    parts.push({ node: text, clipStart, textStart: fullText.length })
    fullText += piece
  }

  const root = range.commonAncestorContainer
  if (root.nodeType === TEXT_NODE) {
    // 起止在同一 Text 节点时 commonAncestorContainer 就是它；TreeWalker 不会返回根节点，
    // 直接检查这一颗。
    takeNode(root)
  } else {
    const walker = doc.createTreeWalker(root, win.NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) takeNode(node)
  }

  if (!parts.length || !fullText) return []

  /** 拼接串偏移 → (Text, 节点内偏移)；越界时吸附到片段头/尾 */
  const locate = (offset: number): { node: Text; offset: number } | null => {
    let low = 0
    let high = parts.length - 1
    let found = -1
    while (low <= high) {
      const mid = (low + high) >> 1
      if (parts[mid].textStart <= offset) {
        found = mid
        low = mid + 1
      } else {
        high = mid - 1
      }
    }
    if (found < 0) return null
    const part = parts[found]
    const length = part.node.data.length
    const local = offset - part.textStart
    if (local <= 0) return { node: part.node, offset: part.clipStart }
    if (part.clipStart + local > length) return { node: part.node, offset: length }
    return { node: part.node, offset: part.clipStart + local }
  }

  const segmenter = createSegmenter(win, lang?.trim() || resolveLang(doc, range))
  if (!segmenter) return []

  const tokens: TtsToken[] = []
  for (const part of segmenter.segment(fullText)) {
    if (!part.isWordLike) continue
    const length = part.segment.length
    if (!length) continue
    const start = locate(part.index)
    const last = locate(part.index + length - 1)
    if (!start || !last) continue
    // 结束位置 = 最后一个字符之后；跨节点时一个 Range 照样能表示
    const endOffset = Math.min(last.offset + 1, last.node.data.length)
    if (endOffset <= last.offset) continue
    const tokenRange = doc.createRange()
    try {
      tokenRange.setStart(start.node, start.offset)
      tokenRange.setEnd(last.node, endOffset)
    } catch {
      continue
    }
    tokens.push({ text: part.segment, range: tokenRange })
  }
  return tokens
}

// ---------------------------------------------------------------- 词边界对齐

interface TokenMatch {
  /** 命中的第一个 token 下标（含） */
  start: number
  /** 命中的最后一个 token 之后的下标（不含） */
  end: number
  /** 为对上这词跳过了几个 token */
  skipped: number
  /** 是否用了前缀容错（长度差 ≤ MAX_PREFIX_DIFF） */
  fuzzy: boolean
}

/** 数字实体转字符；非法码点返回空串，不让整段对齐抛错 */
function safeCodePoint(value: number): string {
  return Number.isFinite(value) && value >= 0 && value <= 0x10ffff
    ? String.fromCodePoint(value)
    : ''
}

/**
 * 服务端回传的词文本是 XML 转义形态（`&amp;` 之类）。
 * 主进程已经解过一遍，这里再兜一次：缓存里旧版本 sidecar / 其他来源也能对齐。
 */
function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => safeCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, dec: string) => safeCodePoint(Number.parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/**
 * 词的比对 key：只保留字母/数字。
 *
 * 服务端词边界与书页分词结果在标点、空白、撇号上不可能完全一致：
 * "St."、"don’t"、"3 < 5"、"word—word" 都要能对上同一个词，所以先做
 * XML 还原、弯引号归一、小写、NFKD 去组合音标，再剔掉所有非 `\p{L}\p{N}`。
 * key 为空（`"&"`、`"—"`、纯标点边界）表示这条边界没有可比对的文字。
 */
function normalizeWordKey(text: string): string {
  return decodeEntities(text)
    .replace(/[\u2018\u2019]/g, "'")
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

/**
 * 从 cursor 开始给一条目标 key 找 token。
 *
 * 顺序：先试「不跳过」，再试跳过 1 / 2 个 token（引擎漏词），取第一个对上的起点。
 * 攒到长度 ≥ 目标长度后比较：完全相等算精确命中；一方是另一方前缀且长度差
 * ≤ MAX_PREFIX_DIFF 算容错命中（主要处理 800 字截断把词尾切掉）。
 */
function matchFrom(tokenKeys: string[], cursor: number, target: string): TokenMatch | null {
  for (let skipped = 0; skipped <= MAX_SKIP_TOKENS; skipped++) {
    const start = cursor + skipped
    if (start >= tokenKeys.length) break
    let accumulated = ''
    for (let index = start; index < tokenKeys.length; index++) {
      accumulated += tokenKeys[index]
      if (accumulated.length < target.length) continue
      if (accumulated === target) return { start, end: index + 1, skipped, fuzzy: false }
      const diff = accumulated.length - target.length
      if (diff > 0 && diff <= MAX_PREFIX_DIFF && accumulated.startsWith(target)) {
        return { start, end: index + 1, skipped, fuzzy: true }
      }
      // 这个起点攒出来的已经不可能对上，换下一个「跳过数」再试
      break
    }
  }
  return null
}

/**
 * 把服务端词边界对齐到书页 token。
 *
 * 返回 null = 对齐不可信，调用方应退化为整段高亮；返回数组 = 只含对上的项，
 * 已按 `offsetMs` 升序稳定排序（`indexAtTime` 依赖这个顺序）。
 *
 * 判定门槛：
 * - 连续 MAX_CONSECUTIVE_FAILS 条边界对不上 → null；
 * - 命中边界 / 有字母数字的边界 < MIN_HIT_RATE → null；
 * - 对上的 token 数 < 全部 token 数 × MIN_MATCHED_TOKEN_RATE → null；
 * - 容错（跳词或前缀）次数超过命中数的 MAX_MISS_RATE（至少允许 MIN_MISS_ALLOWANCE
 *   次）→ null，避免“硬凑”出来的假逐词。
 */
export function alignTtsWords(tokens: TtsToken[], words: TtsWord[]): TtsWordSpan[] | null {
  if (!tokens.length || !words.length) return null

  const tokenKeys = tokens.map((token) => normalizeWordKey(token.text))
  const spans: TtsWordSpan[] = []
  let cursor = 0
  /** 有字母数字的边界条数（纯标点边界不参与命中率） */
  let comparable = 0
  let hits = 0
  let misses = 0
  let matchedTokens = 0
  let failStreak = 0

  for (const word of words) {
    const target = normalizeWordKey(word.text)
    // 纯标点/符号边界没有可比对的字，直接跳过（也不计入失败）
    if (!target) continue
    comparable += 1

    const match = matchFrom(tokenKeys, cursor, target)
    if (!match) {
      failStreak += 1
      if (failStreak >= MAX_CONSECUTIVE_FAILS) return null
      continue
    }

    failStreak = 0
    hits += 1
    if (match.skipped > 0 || match.fuzzy) misses += 1
    const ranges: Range[] = []
    for (let index = match.start; index < match.end; index++) ranges.push(tokens[index].range)
    matchedTokens += match.end - match.start
    // cursor 只前进不回头 → 同一个 token 不会被两条边界重复占用
    cursor = match.end
    spans.push({ word, ranges })
  }

  if (!comparable || !spans.length) return null
  if (hits / comparable < MIN_HIT_RATE) return null
  if (matchedTokens < tokens.length * MIN_MATCHED_TOKEN_RATE) return null
  if (misses > Math.max(MIN_MISS_ALLOWANCE, Math.ceil(hits * MAX_MISS_RATE))) return null

  // 按 offsetMs 稳定排序：服务端一般已排好，这里防御乱序/相同 offset
  return spans
    .map((span, index) => ({ span, index }))
    .sort((a, b) => a.span.word.offsetMs - b.span.word.offsetMs || a.index - b.index)
    .map((entry) => entry.span)
}

// ---------------------------------------------------------------- 播放进度

/**
 * 当前播放时间对应的词下标：找最后一条 `offsetMs <= timeMs` 的边界。
 * 还没到第一个词返回 -1；空数组返回 -1。
 */
export function indexAtTime(spans: TtsWordSpan[], timeMs: number): number {
  if (!spans.length) return -1
  if (!(timeMs >= spans[0].word.offsetMs)) return -1

  let low = 0
  let high = spans.length - 1
  let found = -1
  while (low <= high) {
    const mid = (low + high) >> 1
    if (spans[mid].word.offsetMs <= timeMs) {
      found = mid
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return found
}

// ---------------------------------------------------------------- 画高亮

/**
 * 把这些 Range 画成一个名为 TTS_HIGHLIGHT 的 Custom Highlight。
 *
 * 用 CSS Custom Highlight（`::highlight(ayreader-tts)`）：不改书页 DOM，不会打乱
 * foliate 的 CFI 定位与分页。内核不支持时静默返回，调用方无需区分。
 */
export function setTtsHighlight(doc: Document, ranges: Range[]): void {
  const view = doc.defaultView as HighlightCapableWindow | null
  if (!view) return
  const highlights = view.CSS?.highlights
  if (!highlights) return
  const HighlightCtor = view.Highlight
  if (typeof HighlightCtor !== 'function') return

  const highlight = new HighlightCtor()
  for (const range of ranges) highlight.add(range)
  // D51 的存储高亮 priority = 2~6；朗读词必须盖在它们上面（临时状态优先可见）
  highlight.priority = 10
  highlights.set(TTS_HIGHLIGHT, highlight)
}

/** 清掉逐词高亮（停止朗读、换章、换页时调用） */
export function clearTtsHighlight(doc: Document): void {
  const view = doc.defaultView as HighlightCapableWindow | null
  view?.CSS?.highlights?.delete(TTS_HIGHLIGHT)
}
