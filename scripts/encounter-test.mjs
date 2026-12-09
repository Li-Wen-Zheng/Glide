#!/usr/bin/env node
/**
 * 「再遇见」单词与多词词组匹配、画线 Range 构建及点击命中测试。
 *
 * 运行：node --experimental-strip-types scripts/encounter-test.mjs
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  createEncounterMatcher,
  extractEncounterWordsFromText,
  findEncounterSpansInBlock,
  inflectionLemmaCandidates,
  matchEncounterPhrasesInText,
  mergeEncounterIntervals,
  normalizeEncounterWord,
  parseEncounterPhrase
} from '../src/core/text/encounter.ts'

// 让纯 Node 单测也能直接 import 使用 `@core/*` 别名与无扩展名相对路径的 TS 模块，
// 并把主进程数据库路径指向 `:memory:` 以直接回归真实 SQLite 仓库逻辑。
const CORE_DIR = resolve(import.meta.dirname, '..', 'src', 'core')
const MAIN_PATHS_FILE = resolve(import.meta.dirname, '..', 'src', 'main', 'paths.ts')
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@core/')) {
      const rel = specifier.slice('@core/'.length)
      const target = pathToFileURL(resolve(CORE_DIR, rel.endsWith('.ts') ? rel : `${rel}.ts`)).href
      return { url: target, shortCircuit: true }
    }
    if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
      const parentDir = dirname(fileURLToPath(context.parentURL))
      const absBase = resolve(parentDir, specifier)
      const resolvedTs = absBase.endsWith('.ts') ? absBase : `${absBase}.ts`
      if (resolvedTs === MAIN_PATHS_FILE) {
        return {
          url: 'data:text/javascript,export function dbFile(){return ":memory:"}',
          shortCircuit: true
        }
      }
      if (!absBase.endsWith('.ts') && !absBase.endsWith('.mjs') && !absBase.endsWith('.js')) {
        if (existsSync(resolvedTs)) {
          return { url: pathToFileURL(resolvedTs).href, shortCircuit: true }
        }
        const indexTs = resolve(absBase, 'index.ts')
        if (existsSync(indexTs)) {
          return { url: pathToFileURL(indexTs).href, shortCircuit: true }
        }
      }
    }
    return nextResolve(specifier, context)
  }
})

const {
  ENCOUNTER_HIGHLIGHT,
  encounterWordRanges,
  extractEncounterPage,
  findEncounterMatchAtPoint,
  paintEncounterMatches
} = await import('../src/renderer/src/lib/encounter.ts')
const { closeDb, getDb } = await import('../src/main/db/connection.ts')
const { createCard, editCard } = await import('../src/main/db/repositories/cards/crud.ts')
const { findEncounterByLemmas, writeSrs } = await import('../src/main/db/repositories/cards/srs.ts')

let passed = 0
const failures = []

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  PASS  ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`  FAIL  ${name}`)
    const detail = error instanceof Error ? error.message : String(error)
    console.log(`        ${detail.split('\n').join('\n        ')}`)
  }
}

// ---------------- 轻量 DOM 替身（只覆盖 encounter.ts 用到的接口） ----------------

const DOC_POS_PRECEDING = 2
const DOC_POS_FOLLOWING = 4

function createFakeDom(blocksSpec) {
  const styles = []
  const head = {
    querySelector(selector) {
      if (selector.includes('data-glide-encounter')) return styles[0] ?? null
      return null
    },
    appendChild(el) {
      styles.push(el)
    }
  }

  let docOrder = 0
  const allTextNodes = []
  const body = {
    tagName: 'BODY',
    nodeType: 1,
    parentElement: null,
    brs: [],
    closest() {
      return null
    },
    getElementsByTagName(tag) {
      return tag.toLowerCase() === 'br' ? this.brs : []
    },
    contains(node) {
      let cur = node
      while (cur) {
        if (cur === this) return true
        cur = cur.parentElement ?? null
      }
      return false
    }
  }

  const blockEls = []

  const makeElement = (tag, parent) => {
    const el = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      parentElement: parent,
      docOrder: ++docOrder,
      brs: [],
      closest(selector) {
        const wanted = new Set(selector.split(',').map((s) => s.trim().toLowerCase()))
        let cur = this
        while (cur) {
          if (wanted.has(cur.tagName.toLowerCase())) return cur
          cur = cur.parentElement
        }
        return null
      },
      getElementsByTagName(t) {
        return t.toLowerCase() === 'br' ? this.brs : []
      },
      contains(node) {
        let cur = node
        while (cur) {
          if (cur === this) return true
          cur = cur.parentElement ?? null
        }
        return false
      }
    }
    return el
  }

  for (const spec of blocksSpec) {
    const block = makeElement(spec.tag ?? 'p', body)
    blockEls.push(block)
    for (const part of spec.parts) {
      if (part.br) {
        const br = makeElement('br', block)
        block.brs.push(br)
        body.brs.push(br)
        continue
      }
      const parent = part.inline ? makeElement(part.inline, block) : block
      const textNode = {
        nodeType: 3,
        data: part.text,
        parentElement: parent,
        docOrder: ++docOrder,
        ownerDocument: null,
        compareDocumentPosition(other) {
          if (this.docOrder < other.docOrder) return DOC_POS_FOLLOWING
          if (this.docOrder > other.docOrder) return DOC_POS_PRECEDING
          return 0
        }
      }
      allTextNodes.push(textNode)
    }
  }

  const highlightsMap = new Map()
  class FakeHighlight {
    constructor() {
      this.priority = 0
      this.ranges = []
    }
    add(range) {
      this.ranges.push(range)
    }
  }

  const createRange = () => {
    const r = {
      startContainer: allTextNodes[0] ?? body,
      startOffset: 0,
      endContainer: allTextNodes[allTextNodes.length - 1] ?? body,
      endOffset: (allTextNodes[allTextNodes.length - 1]?.data.length) ?? 0,
      setStart(node, offset) {
        this.startContainer = node
        this.startOffset = offset
      },
      setEnd(node, offset) {
        this.endContainer = node
        this.endOffset = offset
      },
      intersectsNode(node) {
        const startIdx = allTextNodes.indexOf(this.startContainer)
        const endIdx = allTextNodes.indexOf(this.endContainer)
        const idx = allTextNodes.indexOf(node)
        if (idx < 0) return false
        if (startIdx >= 0 && idx < startIdx) return false
        if (endIdx >= 0 && idx > endIdx) return false
        return true
      },
      toString() {
        const sIdx = allTextNodes.indexOf(this.startContainer)
        const eIdx = allTextNodes.indexOf(this.endContainer)
        if (sIdx < 0 || eIdx < 0 || eIdx < sIdx) return ''
        if (sIdx === eIdx) return allTextNodes[sIdx].data.slice(this.startOffset, this.endOffset)
        const parts = [allTextNodes[sIdx].data.slice(this.startOffset)]
        for (let i = sIdx + 1; i < eIdx; i += 1) parts.push(allTextNodes[i].data)
        parts.push(allTextNodes[eIdx].data.slice(0, this.endOffset))
        return parts.join('')
      },
      getClientRects() {
        return r._rects ?? []
      }
    }
    return r
  }

  const doc = {
    head,
    body,
    documentElement: head,
    defaultView: {
      NodeFilter: { SHOW_TEXT: 4 },
      CSS: { highlights: highlightsMap },
      Highlight: FakeHighlight
    },
    createElementNS(_ns, tag) {
      const attrs = new Map()
      return {
        tagName: tag.toUpperCase(),
        textContent: '',
        setAttribute(k, v) {
          attrs.set(k, v)
        },
        getAttribute(k) {
          return attrs.get(k) ?? null
        }
      }
    },
    createTreeWalker() {
      let i = 0
      return {
        nextNode() {
          return i < allTextNodes.length ? allTextNodes[i++] : null
        }
      }
    },
    createRange
  }

  for (const t of allTextNodes) t.ownerDocument = doc
  const pageRange = createRange()
  return { doc, pageRange, highlightsMap, styles, blockEls, allTextNodes }
}

// ---------------- 测试用例 ----------------

console.log('encounter-test:')

check('Norwegian Wood 实景句：同时命中单词 strapped 与多词词组 cloud cover / on approach to', () => {
  const sentence =
    'I was 37 then, strapped in my seat as the huge 747 plunged through dense cloud cover on approach to Hamburg airport.'
  const matcher = createEncounterMatcher(['strapped', 'cloud cover', 'on approach to'])

  const hits = matchEncounterPhrasesInText(sentence, matcher)
  assert.deepEqual(hits.sort(), ['cloud cover', 'on approach to'])

  const spans = findEncounterSpansInBlock(sentence, matcher)
  assert.deepEqual(
    spans.map((s) => ({
      lemma: s.lemma,
      wordCount: s.wordCount,
      text: sentence.slice(s.start, s.end)
    })),
    [
      { lemma: 'strapped', wordCount: 1, text: 'strapped' },
      { lemma: 'cloud cover', wordCount: 2, text: 'cloud cover' },
      { lemma: 'on approach to', wordCount: 3, text: 'on approach to' }
    ]
  )
})

check('含单字母词的长词组（a lot of / give somebody the benefit of the doubt）可命中且不把单个 a 当独立候选', () => {
  const text = 'He had a lot of patience and decided to give somebody the benefit of the doubt today.'
  const singleWords = extractEncounterWordsFromText(text, 200)
  assert.ok(!singleWords.includes('a'), '单字母 a 不应进入独立单词候选')
  assert.ok(singleWords.includes('patience'))

  const matcher = createEncounterMatcher(['a lot of', 'give somebody the benefit of the doubt'])
  const hits = matchEncounterPhrasesInText(text, matcher)
  assert.deepEqual(hits.sort(), ['a lot of', 'give somebody the benefit of the doubt'])

  const spans = findEncounterSpansInBlock(text, matcher)
  assert.deepEqual(
    spans.map((s) => text.slice(s.start, s.end)),
    ['a lot of', 'give somebody the benefit of the doubt']
  )
})

check('跨标点与跨段不误判：cloud, cover / cloud. Cover / 跨段换行均不命中 cloud cover', () => {
  const matcher = createEncounterMatcher(['cloud cover'])
  assert.deepEqual(matchEncounterPhrasesInText('dense cloud, cover on approach', matcher), [])
  assert.deepEqual(matchEncounterPhrasesInText('dense cloud. Cover your eyes.', matcher), [])
  assert.deepEqual(matchEncounterPhrasesInText('dense cloud—cover on approach', matcher), [])
  assert.deepEqual(matchEncounterPhrasesInText('dense cloud--cover on approach', matcher), [])
  assert.deepEqual(matchEncounterPhrasesInText('dense cloud\ncover on approach', matcher), [])
})

check('大小写、弯直撇号、段内多空格/NBSP 与缩写句点均按一致口径匹配', () => {
  assert.equal(normalizeEncounterWord('Reader’s'), "reader's")
  assert.equal(normalizeEncounterWord('  Cloud\u00a0 Cover  '), 'cloud cover')

  const matcher = createEncounterMatcher(["bird's eye", 'mr. jones', 'non-stop flight', 'cloud cover'])
  const block = 'Mr. Jones took a Bird’s Eye look at the non-stop flight through Cloud\n  Cover.'
  const spans = findEncounterSpansInBlock(block, matcher)
  assert.deepEqual(
    spans.map((s) => ({ lemma: s.lemma, text: block.slice(s.start, s.end) })),
    [
      { lemma: 'mr. jones', text: 'Mr. Jones' },
      { lemma: "bird's eye", text: 'Bird’s Eye' },
      { lemma: 'non-stop flight', text: 'non-stop flight' },
      { lemma: 'cloud cover', text: 'Cloud\n  Cover' }
    ]
  )
  assert.deepEqual(matchEncounterPhrasesInText('Mr, Jones arrived', matcher), [])
})

check('区间合并：重叠的 cloud + cloud cover 合并为一条线，相邻的两个独立词 strapped + in 保持空格断开', () => {
  const text = 'strapped in dense cloud cover'
  const matcher = createEncounterMatcher(['strapped', 'in', 'cloud', 'cloud cover'])
  const spans = findEncounterSpansInBlock(text, matcher)
  const merged = mergeEncounterIntervals(spans)
  assert.deepEqual(
    merged.map((m) => text.slice(m.start, m.end)),
    ['strapped', 'in', 'cloud cover']
  )
})

check('parseEncounterPhrase 过滤单词与超长字符串，保留 2+ 词短语', () => {
  assert.equal(parseEncounterPhrase('strapped'), null)
  assert.equal(parseEncounterPhrase('well-known'), null)
  assert.equal(parseEncounterPhrase('a '.repeat(80)), null)
  const parsed = parseEncounterPhrase('Cloud  Cover')
  assert.ok(parsed)
  assert.deepEqual(parsed.tokens, ['cloud', 'cover'])
  assert.deepEqual(parsed.gaps, [' '])
})

check('DOM 画线：跨 <em> 行内标签的 cloud cover 可正确合并成一条 Range，跨 <p> / <br> 绝不误连', () => {
  const { doc, pageRange, highlightsMap, styles } = createFakeDom([
    {
      tag: 'p',
      parts: [
        { text: 'I was 37 then, strapped in my seat as 747 plunged through dense ' },
        { inline: 'em', text: 'cloud' },
        { text: ' cover on approach.' }
      ]
    },
    {
      tag: 'p',
      parts: [{ text: 'A lone cloud' }]
    },
    {
      tag: 'p',
      parts: [{ text: 'cover started the next paragraph.' }]
    },
    {
      tag: 'p',
      parts: [{ text: 'line break cloud' }, { br: true }, { text: 'cover here.' }]
    }
  ])

  const payload = extractEncounterPage(pageRange)
  assert.ok(payload.lemmas.includes('strapped'))
  assert.ok(payload.lemmas.includes('cloud'))
  assert.ok(payload.lemmas.includes('cover'))
  // 块与 <br> 必须被换行隔开
  const lines = payload.pageText.split('\n')
  assert.equal(lines.length, 5)
  assert.ok(lines[0].includes('dense cloud cover on approach.'))
  assert.equal(lines[1], 'A lone cloud')
  assert.equal(lines[2], 'cover started the next paragraph.')
  assert.equal(lines[3], 'line break cloud')
  assert.equal(lines[4], 'cover here.')

  const { count, matches } = paintEncounterMatches(
    doc,
    pageRange,
    ['strapped', 'cloud', 'cloud cover'],
    'sepia'
  )
  const entry = highlightsMap.get(ENCOUNTER_HIGHLIGHT)
  assert.ok(entry, '应当写入 glide-encounter 高亮')
  assert.equal(entry.priority, 1)
  assert.ok(styles[0]?.textContent.includes('dotted'))

  const paintedTexts = entry.ranges.map((r) => r.toString())
  assert.equal(count, paintedTexts.length)
  // 第 1 段：strapped + 合并后的 cloud cover；第 2 段：cloud；第 4 段：cloud（不与下一行 cover 连起来）
  assert.deepEqual(paintedTexts, ['strapped', 'cloud cover', 'cloud', 'cloud'])

  // matches 保留单词和词组两条明细，便于点击优先命中最长词组
  assert.ok(matches.some((m) => m.lemma === 'cloud cover' && m.wordCount === 2))
  assert.ok(matches.some((m) => m.lemma === 'cloud' && m.wordCount === 1))
  // encounterWordRanges 兼容入口返回同一组画线 Range
  assert.deepEqual(
    encounterWordRanges(doc, pageRange, ['strapped', 'cloud cover']).map((r) => r.toString()),
    ['strapped', 'cloud cover']
  )
})

check('点击命中测试：点词组任一词/词间空格/虚线均优先命中多词词组，点旁边未划线词不误触发', () => {
  const { doc, pageRange, blockEls } = createFakeDom([
    {
      tag: 'p',
      parts: [{ text: 'strapped dense cloud cover on' }]
    }
  ])
  const { matches } = paintEncounterMatches(
    doc,
    pageRange,
    ['strapped', 'cloud', 'cloud cover'],
    'light'
  )
  const strappedMatch = matches.find((m) => m.lemma === 'strapped')
  const cloudMatch = matches.find((m) => m.lemma === 'cloud')
  const phraseMatch = matches.find((m) => m.lemma === 'cloud cover')
  assert.ok(strappedMatch && cloudMatch && phraseMatch)

  strappedMatch.range._rects = [{ left: 10, top: 20, right: 70, bottom: 38, width: 60, height: 18 }]
  cloudMatch.range._rects = [{ left: 120, top: 20, right: 160, bottom: 38, width: 40, height: 18 }]
  phraseMatch.range._rects = [{ left: 120, top: 20, right: 210, bottom: 38, width: 90, height: 18 }]

  // 点在 cloud 上：同时覆盖 cloud（1 词）与 cloud cover（2 词），优先返回多词词组
  const onFirstWord = findEncounterMatchAtPoint(matches, doc, 140, 28, { within: blockEls[0] })
  assert.equal(onFirstWord?.match.lemma, 'cloud cover')

  // 点在 cloud 与 cover 之间的空格上：依然命中 cloud cover
  const onSpace = findEncounterMatchAtPoint(matches, doc, 165, 28, { multiWordOnly: true })
  assert.equal(onSpace?.match.lemma, 'cloud cover')

  // 点在虚线下划线正上方/正上（bottom + 3）：依然命中 cloud cover
  const onUnderline = findEncounterMatchAtPoint(matches, doc, 185, 41, { multiWordOnly: true })
  assert.equal(onUnderline?.match.lemma, 'cloud cover')

  // 点在旁边未划线的 dense 上：返回 null
  const onDense = findEncounterMatchAtPoint(matches, doc, 95, 28)
  assert.equal(onDense, null)

  // multiWordOnly=true 时忽略单词 strapped
  const singleOnly = findEncounterMatchAtPoint(matches, doc, 40, 28, { multiWordOnly: true })
  assert.equal(singleOnly, null)
  const allowSingle = findEncounterMatchAtPoint(matches, doc, 40, 28)
  assert.equal(allowSingle?.match.lemma, 'strapped')
})

check('SQLite 仓库集成：新建/编辑/毕业多词词组卡后 findEncounterByLemmas 实时命中、不误报离散词', () => {
  try {
    const now = Date.now()
    const wordCard = createCard(
      {
        kind: 'word',
        surface: 'strapped',
        lemma: 'strapped',
        gloss: '绑紧的',
        context: 'I was 37 then, strapped in my seat.'
      },
      'main',
      now
    )
    const phraseCard = createCard(
      {
        kind: 'phrase',
        surface: 'cloud cover',
        lemma: 'cloud cover',
        gloss: '云层',
        context: '747 plunged through dense cloud cover on approach.'
      },
      'main',
      now
    )
    const curlyPhraseCard = createCard(
      {
        kind: 'phrase',
        surface: 'bird’s eye',
        lemma: 'bird’s eye',
        gloss: '鸟瞰的',
        context: "A bird's eye view of the airport."
      },
      'main',
      now
    )
    const sentenceCard = createCard(
      {
        kind: 'sentence',
        surface: 'I was 37 then.',
        lemma: null,
        gloss: '',
        context: 'I was 37 then.'
      },
      'sentence',
      now
    )
    assert.ok(wordCard.created && phraseCard.created && curlyPhraseCard.created && sentenceCard.created)

    // 1. 同一页连续出现 cloud cover 与 bird's eye → 单词与多词词组均命中
    const page1 =
      "I was 37 then, strapped in my seat as 747 plunged through dense cloud cover.\nA bird's eye view."
    const hit1 = findEncounterByLemmas(extractEncounterWordsFromText(page1, 200), page1)
    assert.deepEqual(hit1.learningLemmas.sort(), ['bird’s eye', 'cloud cover', 'strapped'])

    // 2. 离散出现 cloud 与 cover（不相邻或隔逗号/跨段）→ 不命中 cloud cover，仅命中 strapped
    const page2 = 'The dark cloud hid the book cover.\nHe was strapped in.\ncloud, cover\ncloud\ncover'
    const hit2 = findEncounterByLemmas(extractEncounterWordsFromText(page2, 200), page2)
    assert.deepEqual(hit2.learningLemmas, ['strapped'])

    // 3. 新建含单字母词的词组卡 a lot of → 缓存立即失效，马上命中
    const lotCard = createCard(
      {
        kind: 'phrase',
        surface: 'a lot of',
        lemma: 'a lot of',
        gloss: '许多',
        context: 'There is a lot of rain.'
      },
      'main',
      now
    )
    assert.ok(lotCard.created)
    const hit3 = findEncounterByLemmas(['rain'], 'There is a lot of rain.')
    assert.deepEqual(hit3.learningLemmas, ['a lot of'])

    // 4. 标记 cloud cover 为已毕业（mastered=1）→ 不再返回 cloud cover
    writeSrs(phraseCard.card.id, { mastered: 1 })
    const hit4 = findEncounterByLemmas(extractEncounterWordsFromText(page1, 200), page1)
    assert.ok(!hit4.learningLemmas.includes('cloud cover'))
    assert.ok(hit4.learningLemmas.includes('strapped'))

    // 5. 恢复未毕业并把词条编辑为 cover version → 缓存失效并匹配新词组
    writeSrs(phraseCard.card.id, { mastered: 0 })
    const edited = editCard(phraseCard.card.id, { surface: 'cover version' })
    assert.ok(edited.ok)
    const hit5 = findEncounterByLemmas(
      ['orchestral', 'cover', 'version'],
      'a sweet orchestral cover version of the Beatles'
    )
    assert.deepEqual(hit5.learningLemmas, ['cover version'])

    // 6. 屈折词形双向匹配：生词本加了 drench / freeze / hope，正文出现 drenched / drenching / frozen / hoped 全部命中并划整词；
    //    且 hoped 归到 hope 不误撞 hop；生词本加了 strapped，正文出现 strap 也能反向命中
    const drenchCard = createCard(
      {
        kind: 'word',
        surface: 'drench',
        lemma: 'drench',
        gloss: '使湿透',
        context: 'Rain will drench the earth.'
      },
      'main',
      now
    )
    const freezeCard = createCard(
      {
        kind: 'word',
        surface: 'freeze',
        lemma: 'freeze',
        gloss: '冻结',
        context: 'Water will freeze.'
      },
      'main',
      now
    )
    const hopCard = createCard(
      {
        kind: 'word',
        surface: 'hop',
        lemma: 'hop',
        gloss: '单脚跳',
        context: 'A rabbit can hop.'
      },
      'main',
      now
    )
    assert.ok(drenchCard.created && freezeCard.created && hopCard.created)
    // 把 drench 卡的 updated_at 拨回昨天，模拟次日再遇见 drenched 时触发稳定度加成
    getDb()
      .prepare('UPDATE cards_srs SET updated_at = ?, stability = 5 WHERE card_id = ?')
      .run(now - 2 * 86_400_000, drenchCard.card.id)

    const pageInflect = 'Cold November rains drenched the earth under a dome of frozen blue. She hoped to strap the bag.'
    const hitInflect = findEncounterByLemmas(extractEncounterWordsFromText(pageInflect, 200), pageInflect)
    assert.ok(hitInflect.learningLemmas.includes('drenched'), 'drench 卡片应命中正文 drenched')
    assert.ok(hitInflect.learningLemmas.includes('frozen'), 'freeze 卡片应命中正文 frozen')
    assert.ok(hitInflect.learningLemmas.includes('strap'), 'strapped 卡片应反向命中正文 strap')
    assert.ok(!hitInflect.learningLemmas.includes('hoped'), 'CVC 保护：hop 卡片不应误命中 hoped')
    assert.ok(
      hitInflect.activeCards.some((item) => item.card.lemma === 'drench'),
      'drenched 命中应同步给 drench 卡片触发再遇见加成'
    )

    // 标记 drench 毕业后，drenched 立即不再命中
    writeSrs(drenchCard.card.id, { mastered: 1 })
    const hitAfterMaster = findEncounterByLemmas(['drenched'], 'Cold rains drenched the earth.')
    assert.ok(!hitAfterMaster.learningLemmas.includes('drenched'))
  } finally {
    closeDb()
  }
})

check('inflectionLemmaCandidates 覆盖常见屈折并避开 CVC 假碰撞', () => {
  const lemmasOf = (w) => inflectionLemmaCandidates(w).map((c) => c.lemma)
  assert.ok(lemmasOf('drenched').includes('drench'))
  assert.ok(lemmasOf('drenching').includes('drench'))
  assert.ok(lemmasOf('drenches').includes('drench'))
  assert.ok(lemmasOf('studied').includes('study'))
  assert.ok(lemmasOf('running').includes('run'))
  assert.ok(lemmasOf('frozen').includes('freeze'))
  assert.ok(lemmasOf('went').includes('go'))
  assert.ok(lemmasOf("reader's").includes('reader'))
  assert.ok(lemmasOf('hoped').includes('hope'))
  assert.ok(!lemmasOf('hoped').includes('hop'), 'hoped 不应拆成 hop')
  assert.ok(!lemmasOf('stared').includes('star'), 'stared 不应拆成 star')
  // 不做宽泛派生词（-ly / -ness）
  assert.equal(lemmasOf('actually').length, 0)
  assert.equal(lemmasOf('happiness').length, 0)
})

console.log(`\nencounter-test: ${passed} passed, ${failures.length} failed`)
if (failures.length > 0) process.exit(1)
