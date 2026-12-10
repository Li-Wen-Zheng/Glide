#!/usr/bin/env node
/**
 * AI 固定搭配提示词、AI 解释词条解析/文章原句自动联动匹配、以及侧边查询历史栈纯函数单测。
 *
 * 运行：node --experimental-strip-types scripts/ai-terms-history-test.mjs
 */

import assert from 'node:assert/strict'
import {
  AI_PROMPT_MAX_CHARS,
  BACKBONE_SYSTEM_PROMPT,
  BACKBONE_TEMPLATE_ID,
  EXPLAIN_SYSTEM_PROMPT,
  EXPLAIN_TEMPLATE_ID,
  WORD_SYSTEM_PROMPT,
  WORD_TEMPLATE_ID,
  buildMessagesFor,
  normalizeAiPromptOverride,
  normalizeAiPrompts
} from '../src/core/ai/prompt.ts'
import { normalizeAiConfig } from '../src/core/types.ts'
import {
  cleanAiTerm,
  findTermSpansInSentence,
  isAddableEnglishTerm,
  parseAiListTerm,
  resolveSourceSentenceForTerm,
  splitContextSegments
} from '../src/core/ai/terms.ts'
import { formatAiHttpError, probeAiConnection } from '../src/core/ai/stream.ts'
import { splitSentences } from '../src/core/text/sentence.ts'
import {
  createPanelHistory,
  getPanelHistoryNavInfo,
  pushPanelHistory,
  stepPanelHistory
} from '../src/core/panel-history.ts'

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

console.log('ai-terms-history-test:')

// ---- 1. AI 提示词：固定搭配与版本号 ----

check('AI 整句精读模板升至 explain.v6（精简三段式，固定搭配融入分句逐层拆解）', () => {
  assert.equal(EXPLAIN_TEMPLATE_ID, 'explain.v6')
  assert.ok(!EXPLAIN_SYSTEM_PROMPT.includes('## 2. 固定搭配与常用表达'))
  assert.ok(EXPLAIN_SYSTEM_PROMPT.includes('**翻译**'))
  assert.ok(EXPLAIN_SYSTEM_PROMPT.includes('## 2. 分句逐层拆解（含逐词/短语解析）'))
  assert.ok(EXPLAIN_SYSTEM_PROMPT.includes('固定搭配'))
  assert.ok(EXPLAIN_SYSTEM_PROMPT.includes('常用表达'))
  assert.ok(EXPLAIN_SYSTEM_PROMPT.includes('dark cloud'))
  assert.ok(EXPLAIN_SYSTEM_PROMPT.includes('## 3. 整体结构'))
  assert.ok(EXPLAIN_SYSTEM_PROMPT.length <= 500, `提示词过长：${EXPLAIN_SYSTEM_PROMPT.length} 字符`)

  const first = buildMessagesFor({
    bookId: 'b1',
    cfi: null,
    text: 'She took his kindness for granted.'
  })
  assert.equal(first.templateId, 'explain.v6')

  const follow = buildMessagesFor({
    bookId: 'b1',
    cfi: null,
    text: 'She took his kindness for granted.',
    followUp: {
      history: [{ role: 'assistant', content: '解释' }],
      question: '这里 for granted 可以省略吗？'
    }
  })
  assert.equal(follow.templateId, 'explain.v6.followup')
})

check('自定义 AI 精读提示词归一化与 buildMessagesFor 生效逻辑', () => {
  // 留空、纯空白、或与内置默认（含 CRLF 换行）一致时一律归一为空字符串（使用默认）
  assert.equal(normalizeAiPromptOverride('', EXPLAIN_SYSTEM_PROMPT), '')
  assert.equal(normalizeAiPromptOverride('   \n\t  ', EXPLAIN_SYSTEM_PROMPT), '')
  assert.equal(
    normalizeAiPromptOverride(EXPLAIN_SYSTEM_PROMPT.replace(/\n/g, '\r\n') + '\n', EXPLAIN_SYSTEM_PROMPT),
    ''
  )

  // 超出长度上限自动安全截断
  const oversized = 'A'.repeat(AI_PROMPT_MAX_CHARS + 50)
  assert.equal(normalizeAiPromptOverride(oversized, EXPLAIN_SYSTEM_PROMPT).length, AI_PROMPT_MAX_CHARS)

  // normalizeAiPrompts 兼容老数据/部分缺失键
  const normalized = normalizeAiPrompts({
    explain: '  只输出中文翻译与三个关键词  ',
    word: WORD_SYSTEM_PROMPT,
    backbone: ''
  })
  assert.deepEqual(normalized, {
    explain: '只输出中文翻译与三个关键词',
    word: '',
    backbone: ''
  })

  // normalizeAiConfig 对缺少 prompts 的历史配置自动补齐默认值
  const legacyCfg = normalizeAiConfig({
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-flash',
    thinking: false
  })
  assert.deepEqual(legacyCfg.prompts, { explain: '', word: '', backbone: '' })

  // 整句精读：使用自定义提示词时替换 system 消息并附加 .custom 后缀
  const customExplain = buildMessagesFor(
    { bookId: 'b1', cfi: null, text: 'She took his kindness for granted.' },
    { explain: '请用一句话总结句意，并列出 2 个搭配。' }
  )
  assert.equal(customExplain.templateId, `${EXPLAIN_TEMPLATE_ID}.custom`)
  assert.equal(customExplain.messages[0].content, '请用一句话总结句意，并列出 2 个搭配。')

  // 追问：在自定义系统提示词之后继续拼接追问规则，并保留 .custom.followup
  const customFollow = buildMessagesFor(
    {
      bookId: 'b1',
      cfi: null,
      text: 'She took his kindness for granted.',
      followUp: {
        history: [{ role: 'assistant', content: '上一轮回答' }],
        question: '这里为什么用 took？'
      }
    },
    { explain: '请用一句话总结句意。' }
  )
  assert.equal(customFollow.templateId, `${EXPLAIN_TEMPLATE_ID}.custom.followup`)
  assert.ok(customFollow.messages[0].content.startsWith('请用一句话总结句意。'))
  assert.ok(customFollow.messages[0].content.includes('这是一次追问'))

  // 词模式与主干拆解模式分别读取对应自定义提示词，不互相串味
  const customWord = buildMessagesFor(
    { bookId: 'b1', cfi: null, text: 'A vivid dream.', mode: 'word', word: 'vivid' },
    { explain: '整句自定义', word: '用极简中文解释该词。' }
  )
  assert.equal(customWord.templateId, `${WORD_TEMPLATE_ID}.custom`)
  assert.equal(customWord.messages[0].content, '用极简中文解释该词。')

  const defaultBackbone = buildMessagesFor(
    { bookId: 'b1', cfi: null, text: 'A vivid dream.', instruction: 'backbone' },
    { explain: '整句自定义', backbone: BACKBONE_SYSTEM_PROMPT }
  )
  assert.equal(defaultBackbone.templateId, BACKBONE_TEMPLATE_ID)
  assert.equal(defaultBackbone.messages[0].content, BACKBONE_SYSTEM_PROMPT)

  const customBackbone = buildMessagesFor(
    { bookId: 'b1', cfi: null, text: 'A vivid dream.', instruction: 'backbone' },
    { backbone: '只输出主语和谓语。' }
  )
  assert.equal(customBackbone.templateId, `${BACKBONE_TEMPLATE_ID}.custom`)
  assert.equal(customBackbone.messages[0].content, '只输出主语和谓语。')
})

// ---- 2. AI 解释词条解析与原句联动匹配 ----

check('parseAiListTerm 正确识别英文单词与固定搭配并提炼简明中文释义', () => {
  const collocation = parseAiListTerm(
    'take ... for granted（原文：taken ... for granted）："认为……理所当然"，表示习惯接受而不知珍惜'
  )
  assert.deepEqual(collocation, {
    term: 'take ... for granted',
    gloss: '认为……理所当然'
  })

  const phrasal = parseAiListTerm('break out（原文：broke out）：动词短语，突然爆发；常用于风暴、战争')
  assert.deepEqual(phrasal, {
    term: 'break out',
    gloss: '突然爆发'
  })

  const word = parseAiListTerm('ephemeral：形容词，作表语，"短暂的"，修饰 fame')
  assert.deepEqual(word, {
    term: 'ephemeral',
    gloss: '短暂的'
  })

  const asciiColon = parseAiListTerm('in terms of: 就……而言，在……方面；用于限定讨论范围')
  assert.deepEqual(asciiColon, {
    term: 'in terms of',
    gloss: '就……而言，在……方面'
  })

  const darkCloudsSub = parseAiListTerm('dark clouds（原型：dark cloud）：名词短语，"乌云"，形容词 dark 修饰 clouds')
  assert.deepEqual(darkCloudsSub, {
    term: 'dark clouds',
    gloss: '乌云'
  })

  const darkCloudCollocation = parseAiListTerm('dark cloud（原文：dark clouds）："乌云"，常用修饰搭配')
  assert.deepEqual(darkCloudCollocation, {
    term: 'dark cloud',
    gloss: '乌云'
  })
})

check('parseAiListTerm 过滤纯中文标题、语法缩写与无固定搭配提示', () => {
  assert.equal(parseAiListTerm('第一层片段（按原文顺序）'), null)
  assert.equal(parseAiListTerm('本句无明显固定搭配。'), null)
  assert.equal(parseAiListTerm('主句：说明主要动作'), null)
  assert.equal(parseAiListTerm('adj.：形容词'), null)
  assert.equal(isAddableEnglishTerm('take for granted'), true)
  assert.equal(isAddableEnglishTerm('固定搭配'), false)
  assert.equal(cleanAiTerm('**break out**（原文：broke out）'), 'break out')
})

check('splitSentences 正确切分多句段落且保留缩写句点', () => {
  const passage =
    'Dr. Smith arrived early. The storm broke out just before midnight! Everyone had taken the calm weather for granted.'
  const parts = splitSentences(passage)
  assert.equal(parts.length, 3)
  assert.equal(parts[0].text, 'Dr. Smith arrived early.')
  assert.equal(parts[1].text, 'The storm broke out just before midnight!')
  assert.equal(parts[2].text, 'Everyone had taken the calm weather for granted.')
})

check('resolveSourceSentenceForTerm 从多句文章里自动匹配单词、动词短语变形与间隔固定搭配所在句', () => {
  const passage =
    'The storm broke out just before midnight. Everyone had taken the calm weather for granted. By morning, nothing remained of the wooden pier.'

  // 1) 不规则动词短语原型 break out -> 命中第 1 句 broke out
  const r1 = resolveSourceSentenceForTerm('break out', passage)
  assert.equal(r1.matched, true)
  assert.equal(r1.sentence, 'The storm broke out just before midnight.')
  assert.equal(r1.sentence.slice(r1.hitStart, r1.hitEnd), 'broke out')

  // 2) 间隔固定搭配 take ... for granted -> 命中第 2 句 taken the calm weather for granted
  const r2 = resolveSourceSentenceForTerm('take ... for granted', passage)
  assert.equal(r2.matched, true)
  assert.equal(r2.sentence, 'Everyone had taken the calm weather for granted.')
  assert.equal(r2.sentence.slice(r2.hitStart, r2.hitEnd), 'taken the calm weather for granted')

  // 3) 精确短语 wooden pier -> 命中第 3 句
  const r3 = resolveSourceSentenceForTerm('wooden pier', passage)
  assert.equal(r3.matched, true)
  assert.equal(r3.sentence, 'By morning, nothing remained of the wooden pier.')
  assert.equal(r3.sentence.slice(r3.hitStart, r3.hitEnd), 'wooden pier')

  // 4) 规则过去式 remain -> 命中第 3 句 remained
  const r4 = resolveSourceSentenceForTerm('remain', passage)
  assert.equal(r4.matched, true)
  assert.equal(r4.sentence, 'By morning, nothing remained of the wooden pier.')
  assert.equal(r4.sentence.slice(r4.hitStart, r4.hitEnd), 'remained')

  // 5) 带 sb 占位符的搭配 turn sb down -> 命中 turned him down
  const r5 = resolveSourceSentenceForTerm(
    'turn sb down',
    'He applied twice. They turned him down without hesitation.'
  )
  assert.equal(r5.matched, true)
  assert.equal(r5.sentence, 'They turned him down without hesitation.')
  assert.equal(r5.sentence.slice(r5.hitStart, r5.hitEnd), 'turned him down')

  // 6) 原文未命中但前后句命中 -> 联动前后句
  const r6 = resolveSourceSentenceForTerm('reluctant', 'He refused.', {
    contextBefore: 'She was reluctant to speak.',
    contextAfter: 'Nobody moved.'
  })
  assert.equal(r6.matched, true)
  assert.equal(r6.sentence, 'She was reluctant to speak.')
  assert.equal(r6.sentence.slice(r6.hitStart, r6.hitEnd), 'reluctant')

  // 6b) 常用名词搭配原型 dark cloud -> 命中原句复数 dark clouds
  const r6b = resolveSourceSentenceForTerm(
    'dark cloud',
    'I straightened up and looked out of the window at the dark clouds hanging over the North Sea.'
  )
  assert.equal(r6b.matched, true)
  assert.equal(r6b.sentence.slice(r6b.hitStart, r6b.hitEnd), 'dark clouds')

  // 7) 扩展补充词未在文章出现 -> 兜底锚定到查询原文首句（绝不为空）
  const r7 = resolveSourceSentenceForTerm('ubiquitous', passage)
  assert.equal(r7.matched, false)
  assert.equal(r7.sentence, 'The storm broke out just before midnight.')
})

check('固定搭配含 doing/do/done/sb/sth 占位符时只标注实际固定搭配词，不标占位词与中间插入词', () => {
  const hitsOf = (input) =>
    splitContextSegments(input)
      .segments.filter((s) => s.hit)
      .map((s) => s.text)
  const joinedOf = (input) =>
    splitContextSegments(input)
      .segments.map((s) => s.text)
      .join('')

  // 1) 用户实测例：keep ... from doing ...（旧卡 hitStart/hitEnd 为 0/0 与新卡存外接范围都只标 keep 和 from）
  const skullSentence =
    'I bent forward, my face in my hands to keep my skull from splitting open.'
  const rKeep = resolveSourceSentenceForTerm('keep ... from doing ...', skullSentence)
  assert.equal(rKeep.matched, true)
  assert.deepEqual(
    rKeep.spans.map((s) => skullSentence.slice(s.start, s.end)),
    ['keep', 'from']
  )
  assert.deepEqual(
    hitsOf({ kind: 'phrase', surface: 'keep ... from doing ...', context: skullSentence, hitStart: 0, hitEnd: 0 }),
    ['keep', 'from']
  )
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'keep ... from doing ...',
      context: skullSentence,
      hitStart: rKeep.hitStart,
      hitEnd: rKeep.hitEnd
    }),
    ['keep', 'from']
  )
  assert.equal(
    joinedOf({ kind: 'phrase', surface: 'keep ... from doing ...', context: skullSentence, hitStart: 0, hitEnd: 0 }),
    skullSentence
  )

  // 2) 原句恰好包含 doing 时，占位词 doing 同样不标亮，只标 keep 和 from
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'keep ... from doing ...',
      context: 'Nothing can keep him from doing it.',
      hitStart: 0,
      hitEnd: 0
    }),
    ['keep', 'from']
  )

  // 3) never fail to do sth. -> 只标 never fails to，跳过 do 与 sth.
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'never fail to do sth.',
      context: 'That tune never fails to make me dizzy.',
      hitStart: 0,
      hitEnd: 0
    }),
    ['never fails to']
  )

  // 4) take ... for granted 已存外接区间时细分出 taken 与 for granted，不标中间 the calm weather
  const grantedSentence = 'Everyone had taken the calm weather for granted.'
  const rGranted = resolveSourceSentenceForTerm('take ... for granted', grantedSentence)
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'take ... for granted',
      context: grantedSentence,
      hitStart: rGranted.hitStart,
      hitEnd: rGranted.hitEnd
    }),
    ['taken', 'for granted']
  )

  // 5) turn sb down / make up one's mind -> 只标固定词
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'turn sb down',
      context: 'They turned him down without hesitation.',
      hitStart: 0,
      hitEnd: 0
    }),
    ['turned', 'down']
  )
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: "make up one's mind",
      context: 'She finally made up her mind to leave.',
      hitStart: 0,
      hitEnd: 0
    }),
    ['made up', 'mind']
  )

  // 6) 含可选冠词与括号可选介词：give sb. a hand / make a difference / have difficulty (in) doing sth.
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'give sb. a hand',
      context: 'He gave me a hand with the luggage.',
      hitStart: 0,
      hitEnd: 0
    }),
    ['gave', 'a hand']
  )
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'make a difference',
      context: 'One small act made a difference.',
      hitStart: 0,
      hitEnd: 0
    }),
    ['made a difference']
  )
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'make a difference',
      context: 'Her speech made the difference.',
      hitStart: 0,
      hitEnd: 0
    }),
    ['made', 'difference']
  )
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'have difficulty (in) doing sth.',
      context: 'I had difficulty in finding the exit.',
      hitStart: 0,
      hitEnd: 0
    }),
    ['had difficulty in']
  )
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'have difficulty (in) doing sth.',
      context: 'I had difficulty finding the exit.',
      hitStart: 0,
      hitEnd: 0
    }),
    ['had difficulty']
  )

  // 7) 实义 do / done 不被误当占位符：have nothing to do with / make do / do one's best / well done
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'have nothing to do with',
      context: 'It had nothing to do with money.',
      hitStart: 0,
      hitEnd: 0
    }),
    ['had nothing to do with']
  )
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'make do',
      context: 'We made do with whatever was left.',
      hitStart: 0,
      hitEnd: 0
    }),
    ['made do']
  )
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: "do one's best",
      context: 'She did her best to stay calm.',
      hitStart: 0,
      hitEnd: 0
    }),
    ['did', 'best']
  )
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'have sth. done',
      context: 'I had my watch repaired yesterday.',
      hitStart: 0,
      hitEnd: 0
    }),
    ['had']
  )

  // 8) 否定缩写与省略 be 的常见搭配：can't help doing sth. / be worth doing
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: "can't help doing sth.",
      context: "I couldn't help smiling at the memory.",
      hitStart: 0,
      hitEnd: 0
    }),
    ["couldn't help"]
  )
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'be worth doing',
      context: "It's worth trying once.",
      hitStart: 0,
      hitEnd: 0
    }),
    ['worth']
  )

  // 9) 常规词形变化、句子卡与已有精确偏移不回退
  assert.deepEqual(
    hitsOf({ kind: 'word', surface: 'split', context: skullSentence, hitStart: 0, hitEnd: 0 }),
    ['splitting']
  )
  assert.deepEqual(
    hitsOf({ kind: 'phrase', surface: 'bend forward', context: skullSentence, hitStart: 0, hitEnd: 0 }),
    ['bent forward']
  )
  assert.deepEqual(
    hitsOf({
      kind: 'word',
      surface: 'quayside',
      context: 'The quayside was empty at dawn.',
      hitStart: 4,
      hitEnd: 10
    }),
    ['quaysi']
  )
  assert.deepEqual(
    hitsOf({
      kind: 'sentence',
      surface: 'The ferry was late.',
      context: 'The ferry was late. It usually was.',
      hitStart: 0,
      hitEnd: 0
    }),
    ['The ferry was late.']
  )
  assert.equal(findTermSpansInSentence('keep ... from doing ...', skullSentence).length, 2)

  // 10) 常见搭配地点占位（somewhere / someplace / swh. / sw. / <place> / (somewhere)）与所有格/成对变量占位
  const windSentence =
    'A puff of wind swept across the meadow and through her hair before it slipped into the woods to rustle branches and send back snatches of distant barking - a hazy sound that seemed to reach us from the doorway to another world.'
  const rSlip = resolveSourceSentenceForTerm('slip into somewhere', windSentence)
  assert.equal(rSlip.matched, true)
  assert.equal(windSentence.slice(rSlip.hitStart, rSlip.hitEnd), 'slipped into')
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'slip into somewhere',
      context: windSentence,
      hitStart: rSlip.hitStart,
      hitEnd: rSlip.hitEnd
    }),
    ['slipped into']
  )
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'slip into somewhere',
      context: windSentence,
      hitStart: 0,
      hitEnd: 0
    }),
    ['slipped into']
  )
  // 原句实际包含 somewhere 时（如 get somewhere / somewhere between）保留完整高亮
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'get somewhere',
      context: 'We finally got somewhere with the project.',
      hitStart: 0,
      hitEnd: 0
    }),
    ['got somewhere']
  )
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'somewhere between',
      context: 'The price was somewhere between ten and twenty dollars.',
      hitStart: 0,
      hitEnd: 0
    }),
    ['somewhere between']
  )
  // 其他地点占位写法：someplace / swh. / sw. / <place> / (somewhere) / [somewhere]
  assert.equal(cleanAiTerm('slip into (somewhere)'), 'slip into (somewhere)')
  assert.equal(cleanAiTerm('(ephemeral)'), 'ephemeral')
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'slip into (somewhere)',
      context: windSentence,
      hitStart: 0,
      hitEnd: 0
    }),
    ['slipped into']
  )
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'slip into <place>',
      context: windSentence,
      hitStart: 0,
      hitEnd: 0
    }),
    ['slipped into']
  )
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'arrive at swh.',
      context: 'They arrived at the station before noon.',
      hitStart: 0,
      hitEnd: 0
    }),
    ['arrived at']
  )
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'go to sw.',
      context: 'She went to the library after class.',
      hitStart: 0,
      hitEnd: 0
    }),
    ['went to']
  )
  // 所有格占位（someone's / somebody's / sb.'s）与成对变量占位（A ... B，不误伤 Plan B）
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: "catch someone's eye",
      context: 'A bright red scarf caught his eye immediately.',
      hitStart: 0,
      hitEnd: 0
    }),
    ['caught', 'eye']
  )
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: "catch sb.'s eye",
      context: 'A bright red scarf caught his eye immediately.',
      hitStart: 0,
      hitEnd: 0
    }),
    ['caught', 'eye']
  )
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'tell A from B',
      context: "I couldn't tell the twins from each other.",
      hitStart: 0,
      hitEnd: 0
    }),
    ['tell', 'from']
  )
  assert.deepEqual(
    hitsOf({
      kind: 'phrase',
      surface: 'Plan B',
      context: 'We had to switch to Plan B at the last minute.',
      hitStart: 0,
      hitEnd: 0
    }),
    ['Plan B']
  )
})

// ---- 3. 侧边吸附/固定面板的前后历史栈 ----

check('PanelHistory 支持查词与 AI 翻译混合记录、前后返回、去重与前进分支截断', () => {
  const keyOf = (e) => `${e.kind}:${e.label}`
  const labelOf = (e) => e.label

  let h = createPanelHistory()
  assert.equal(getPanelHistoryNavInfo(h, labelOf).canBack, false)
  assert.equal(getPanelHistoryNavInfo(h, labelOf).canForward, false)

  h = pushPanelHistory(h, { kind: 'dict', label: 'ephemeral' }, keyOf)
  // 连续重复查同一个词原地更新，不新增重复条
  h = pushPanelHistory(h, { kind: 'dict', label: 'ephemeral', refreshed: true }, keyOf)
  assert.equal(h.entries.length, 1)
  assert.equal(h.entries[0].refreshed, true)

  h = pushPanelHistory(h, { kind: 'ai', label: 'AI 精读：The storm…' }, keyOf)
  h = pushPanelHistory(h, { kind: 'dict', label: 'pier' }, keyOf)

  let nav = getPanelHistoryNavInfo(h, labelOf)
  assert.equal(nav.canBack, true)
  assert.equal(nav.canForward, false)
  assert.equal(nav.backLabel, 'AI 精读：The storm…')
  assert.equal(nav.position, 3)
  assert.equal(nav.total, 3)

  // 后退一步 -> AI 精读
  const b1 = stepPanelHistory(h, -1)
  assert.ok(b1)
  h = b1.state
  assert.equal(b1.entry.kind, 'ai')
  nav = getPanelHistoryNavInfo(h, labelOf)
  assert.equal(nav.canBack, true)
  assert.equal(nav.canForward, true)
  assert.equal(nav.backLabel, 'ephemeral')
  assert.equal(nav.forwardLabel, 'pier')

  // 再后退一步 -> ephemeral
  const b2 = stepPanelHistory(h, -1)
  assert.ok(b2)
  h = b2.state
  assert.equal(b2.entry.label, 'ephemeral')
  assert.equal(stepPanelHistory(h, -1), null)

  // 前进一步 -> AI 精读
  const f1 = stepPanelHistory(h, 1)
  assert.ok(f1)
  h = f1.state
  assert.equal(f1.entry.kind, 'ai')

  // 在中间位置查新词 -> 截断旧前进分支（pier）
  h = pushPanelHistory(h, { kind: 'dict', label: 'midnight' }, keyOf)
  nav = getPanelHistoryNavInfo(h, labelOf)
  assert.equal(nav.canForward, false)
  assert.equal(nav.total, 3)
  assert.equal(nav.backLabel, 'AI 精读：The storm…')
})

check('PanelHistory 超过上限自动裁剪最旧记录', () => {
  const keyOf = (e) => e.label
  let h = createPanelHistory()
  for (let i = 1; i <= 5; i += 1) {
    h = pushPanelHistory(h, { label: `w${i}` }, keyOf, 3)
  }
  assert.equal(h.entries.length, 3)
  assert.equal(h.index, 2)
  assert.deepEqual(
    h.entries.map((e) => e.label),
    ['w3', 'w4', 'w5']
  )
})

async function checkAsync(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  PASS  ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`  FAIL  ${name}`)
    const detail = error instanceof Error ? error.message : String(error)
    console.log(`        ${detail.split('\n').join('\n        ')}`)
  }
}

// ---- 4. AI HTTP 错误格式化与真实推理连通测试 ----

check('formatAiHttpError 正确识别 TokenHub 402 免费额度用完并解码 \\u003e', () => {
  const raw = JSON.stringify({
    error: {
      type: 'permission_error',
      code: '401008',
      message:
        'The free trial quota for the service has been exhausted and postpaid billing is not enabled, so the service cannot be accessed. Please go to Console > Online Inference Service to enable postpaid billing.'
    }
  }).replace('>', '\\u003e')
  const msg = formatAiHttpError(402, raw, {
    baseUrl: 'https://tokenhub.tencentmaas.com/v1',
    model: 'deepseek-v4.1-flash'
  })
  assert.ok(msg.includes('免费试用额度已用完且未开启后付费'))
  assert.ok(msg.includes('HTTP 402'))
  assert.ok(msg.includes('tokenhub.tencentmaas.com/plan/v3'))
  assert.ok(msg.includes('Console > Online Inference Service'))
  assert.ok(!msg.includes('\\u003e'))
})

check('formatAiHttpError 正确分类 401 / 403 / 429 / 404 与非 JSON 错误', () => {
  const m401 = formatAiHttpError(401, JSON.stringify({ error: { message: 'Invalid API key' } }))
  assert.ok(m401.includes('API Key 无效'))
  assert.ok(m401.includes('Invalid API key'))

  const m403 = formatAiHttpError(
    403,
    JSON.stringify({ error: { message: 'Model not enabled' } }),
    { model: 'hy4-flash' }
  )
  assert.ok(m403.includes('无权调用「hy4-flash」'))

  const m429 = formatAiHttpError(429, JSON.stringify({ message: 'Too many requests' }))
  assert.ok(m429.includes('限流'))

  const m404 = formatAiHttpError(404, 'not found')
  assert.ok(m404.includes('HTTP 404'))
  assert.ok(m404.includes('not found'))
})

await checkAsync('probeAiConnection 实测推理：402 必须判为失败而非误报连接正常', async () => {
  const origFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body })
    return new Response(
      JSON.stringify({
        error: {
          type: 'permission_error',
          code: '401008',
          message:
            'The free trial quota for the service has been exhausted and postpaid billing is not enabled.'
        }
      }),
      { status: 402, headers: { 'Content-Type': 'application/json' } }
    )
  }
  try {
    const res = await probeAiConnection({
      config: {
        baseUrl: 'https://tokenhub.tencentmaas.com/v1',
        model: 'deepseek-v4.1-flash',
        thinking: false
      },
      apiKey: 'sk-test'
    })
    assert.equal(res.ok, false)
    assert.ok(res.message.includes('免费试用额度已用完'))
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, 'https://tokenhub.tencentmaas.com/v1/chat/completions')
    assert.equal(calls[0].method, 'POST')
  } finally {
    globalThis.fetch = origFetch
  }
})

await checkAsync('probeAiConnection 支持不带 /v1 的地址自动回退到 /v1/chat/completions', async () => {
  const origFetch = globalThis.fetch
  const urls = []
  globalThis.fetch = async (url) => {
    urls.push(String(url))
    if (String(url).endsWith('/v1/chat/completions')) {
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'Hi' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }
    return new Response('Not Found', { status: 404 })
  }
  try {
    const res = await probeAiConnection({
      config: {
        baseUrl: 'https://example.com',
        model: 'hy4-flash',
        thinking: false
      },
      apiKey: 'sk-test'
    })
    assert.equal(res.ok, true)
    assert.ok(res.message.includes('hy4-flash'))
    assert.deepEqual(urls, [
      'https://example.com/chat/completions',
      'https://example.com/v1/chat/completions'
    ])
  } finally {
    globalThis.fetch = origFetch
  }
})

await checkAsync('probeAiConnection 识别 HTTP 200 包裹 error 的代理错误响应', async () => {
  const origFetch = globalThis.fetch
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: { message: 'insufficient balance' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })
  try {
    const res = await probeAiConnection({
      config: {
        baseUrl: 'https://example.com/v1',
        model: 'hy4-flash',
        thinking: false
      },
      apiKey: 'sk-test'
    })
    assert.equal(res.ok, false)
    assert.ok(res.message.includes('余额不足'))
  } finally {
    globalThis.fetch = origFetch
  }
})

console.log(`\nai-terms-history-test: ${passed} passed, ${failures.length} failed`)
if (failures.length > 0) process.exit(1)
