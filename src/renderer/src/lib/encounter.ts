import type { ReaderStyle } from '@core/types'

/**
 * 「再遇见加成」的取词入口（docs/15 §8.4）。
 *
 * 翻页时把当前页可见文本里的小写词形抽出来，交给主进程 `review:encounter`。
 * 这里**不判断**这个词是不是待复习的——词卡在 SQLite 里，渲染层本来就看不到；
 * 主进程会用 `cards_srs` 筛一遍：只有「未毕业 + 今天还没动过」的卡才会被加成。
 *
 * 上限 240 个词形：整页长文若原样塞进 SQL 的 IN 列表（每词一个占位符），
 * 一页能到上千个，得不偿失；一页 240 个词已经覆盖正常排版的整屏正文。
 */
const MAX_LEMMAS = 240

/**
 * 从一页的 Range 里取出去重后的小写词形。
 * - 只收拉丁词：词库是英文的，中文段落里挑不出东西，直接返回空数组；
 * - 去掉首尾的撇号/连字符（`'well'` → `well`），词中间的照留（`reader's` 仍是 `reader's`）；
 * - Range 在换章后可能随旧文档一起失效，`toString()` 会抛，这时当这一页没有词。
 */
export function lemmasFromRange(range: Range | null | undefined): string[] {
  if (!range) return []
  let text: string
  try {
    text = range.toString()
  } catch {
    return []
  }
  if (!text) return []

  const out = new Set<string>()
  for (const part of text.split(/[^A-Za-z'’-]+/)) {
    const word = normalizeEncounterWord(part)
    if (word.length < 2 || word.length > 32) continue
    out.add(word)
    if (out.size >= MAX_LEMMAS) break
  }
  return [...out]
}

/**
 * 词形归一：小写 + 去掉首尾的撇号/连字符。
 *
 * 抽词（lemmasFromRange）和「点词查词」的命中判定必须用同一套归一，
 * 否则正文里写 `Reader’s`、卡片里存 `reader's` 时，线画得出来却点不开。
 */
export function normalizeEncounterWord(raw: string): string {
  return raw.toLowerCase().replace(/^['’-]+/, '').replace(/['’-]+$/, '')
}

// ---------------------------------------------------------------- 正文可视化提示（可优化项 3）

/**
 * 「再遇见」正文提示：给当前页命中在学词形的 Range 画极浅虚线下划线。
 *
 * 为什么用 CSS Custom Highlight 而不是包 DOM：
 * 不改书页结构、不参与分页、不影响 CFI；和存储高亮 / 悬停 / 朗读共用同一套机制。
 * 高亮名单独一个（`glide-encounter`），priority 压在存储高亮（2 起）和 TTS（10）下面：
 * 用户自己画的高亮、笔记、朗读词始终盖在提示之上，这层只是"纸面底纹"。
 */
export const ENCOUNTER_HIGHLIGHT = 'glide-encounter'
const ENCOUNTER_STYLE_ID = 'glide-encounter-style'
/** 自己插的那份样式表的标记属性（XML 文档里按属性找比按 id 找稳） */
const ENCOUNTER_STYLE_FLAG = 'data-glide-encounter'
/** 一页（滚动模式可能整章）最多画多少条：防止极端长页把 Custom Highlight 撑爆 */
const MAX_ENCOUNTER_RANGES = 1200
/** 正文里英文词的切分口径要和 lemmasFromRange 的 split 对齐 */
const WORD_PATTERN = /[A-Za-z][A-Za-z'’-]*/g

interface EncounterHighlightEntry {
  priority: number
  add?: (range: Range) => void
}

interface EncounterCapableWindow extends Window {
  CSS?: { highlights?: Map<string, EncounterHighlightEntry> }
  Highlight?: new (...ranges: Range[]) => EncounterHighlightEntry
}

/** 极浅虚线的墨色：亮纸压暗、夜间提亮；透明度刻意低于存储高亮的下划线 */
const ENCOUNTER_LINE_COLOR: Record<ReaderStyle['theme'], string> = {
  light: 'rgba(112, 98, 74, 0.42)',
  sepia: 'rgba(126, 94, 42, 0.46)',
  dark: 'rgba(226, 200, 146, 0.44)'
}

/**
 * 把 `::highlight(glide-encounter)` 的样式注入当前书页文档。
 *
 * 书页 iframe 每次加载/重排都会换一份文档，样式跟着文档走，所以绘制时按需补一份
 * （已经存在就只更新颜色）。样式写在 head 的独立 <style> 里，不碰 foliate 自己的样式表。
 */
function ensureEncounterStyle(doc: Document, theme: ReaderStyle['theme']): void {
  const head = doc.head ?? doc.documentElement
  if (!head) return
  // 书页可能是 XHTML（XML 文档）：XML 里 id 不一定是 ID 类型，getElementById 不可靠，
  // 用属性选择器找自己插的那一份，避免每次重画都追加一个 <style>。
  let style = head.querySelector(
    `style[${ENCOUNTER_STYLE_FLAG}]`
  ) as HTMLStyleElement | null
  if (!style) {
    // 用 XHTML 命名空间建 <style>，HTML / XHTML 两种文档都能识别
    style = doc.createElementNS('http://www.w3.org/1999/xhtml', 'style') as HTMLStyleElement
    style.setAttribute('id', ENCOUNTER_STYLE_ID)
    style.setAttribute(ENCOUNTER_STYLE_FLAG, '')
    head.appendChild(style)
  }
  const color = ENCOUNTER_LINE_COLOR[theme] ?? ENCOUNTER_LINE_COLOR.light
  style.textContent = `::highlight(${ENCOUNTER_HIGHLIGHT}) {
  color: inherit;
  text-decoration-line: underline;
  text-decoration-style: dotted;
  text-decoration-thickness: 1px;
  text-decoration-color: ${color};
  text-underline-offset: 2px;
}`
}

/**
 * 在一页的 Range 里找出命中 `lemmas` 的英文词 Range。
 *
 * 只扫与这一页相交的文本节点：翻页模式下整章文本都在文档里，不裁掉的话
 * 会把「下一页」的词也画上线。卡片 `lemma` 与正文词形都做同一个小写归一后比对；
 * 不做词形还原（`predicted` 不会自动连到 `predict`）——宁可少画，也不画错。
 */
export function encounterWordRanges(
  doc: Document,
  pageRange: Range,
  lemmas: Iterable<string>
): Range[] {
  const wanted = new Set<string>()
  for (const lemma of lemmas) {
    const word = normalizeEncounterWord(String(lemma))
    if (word.length < 2 || word.length > 32) continue
    wanted.add(word)
  }
  if (!wanted.size || !doc.body) return []

  const ranges: Range[] = []
  const filter = (doc.defaultView ?? window).NodeFilter
  const walker = doc.createTreeWalker(doc.body, filter.SHOW_TEXT)
  try {
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node as Text
      if (!text.data) continue
      const parent = text.parentElement
      if (!parent || parent.closest('script, style, noscript, template')) continue
      if (!pageRange.intersectsNode(text)) continue

      const from = text === pageRange.startContainer ? pageRange.startOffset : 0
      const to = text === pageRange.endContainer ? pageRange.endOffset : text.data.length
      if (to <= from) continue
      const slice = text.data.slice(from, to)

      WORD_PATTERN.lastIndex = 0
      for (let match = WORD_PATTERN.exec(slice); match; match = WORD_PATTERN.exec(slice)) {
        const word = normalizeEncounterWord(match[0])
        if (!wanted.has(word)) continue
        const start = from + match.index
        const end = start + match[0].length
        try {
          const range = doc.createRange()
          range.setStart(text, start)
          range.setEnd(text, end)
          ranges.push(range)
        } catch {
          // 文本节点在遍历途中被移除（换章/重排）：这一条跳过
        }
        if (ranges.length >= MAX_ENCOUNTER_RANGES) return ranges
      }
    }
  } catch {
    // Range 在换章后失效 / 文档正在销毁：当这一页没有命中
    return []
  }
  return ranges
}

/**
 * 把当前页命中的在学词画上极浅虚线下划线，返回画上去的条数。
 *
 * 不支持 Custom Highlight 的内核（老内核 / 测试环境）静默返回 0，不影响阅读。
 */
export function paintEncounterHint(
  doc: Document,
  pageRange: Range,
  lemmas: Iterable<string>,
  theme: ReaderStyle['theme']
): number {
  const capable = doc.defaultView as EncounterCapableWindow | null
  const registry = capable?.CSS?.highlights
  const HighlightCtor = capable?.Highlight
  if (!registry || typeof HighlightCtor !== 'function') return 0

  const ranges = encounterWordRanges(doc, pageRange, lemmas)
  if (!ranges.length) {
    registry.delete(ENCOUNTER_HIGHLIGHT)
    return 0
  }
  ensureEncounterStyle(doc, theme)
  const entry = new HighlightCtor()
  entry.priority = 1
  for (const range of ranges) entry.add?.(range)
  registry.set(ENCOUNTER_HIGHLIGHT, entry)
  return ranges.length
}

/** 清掉一页文档上的「再遇见」提示（换页 / 关闭开关 / 离开本书） */
export function clearEncounterHint(doc: Document | null | undefined): void {
  if (!doc) return
  const capable = doc.defaultView as EncounterCapableWindow | null
  try {
    capable?.CSS?.highlights?.delete(ENCOUNTER_HIGHLIGHT)
  } catch {
    // 文档已经销毁：没有东西可清
  }
}
