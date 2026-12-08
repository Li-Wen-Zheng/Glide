#!/usr/bin/env node
/**
 * 免费机器翻译与快捷查词/放置查词配置的纯函数单测（不启动 Electron / 网络）。
 *
 * 覆盖：
 *   - DEFAULT_FREE_TRANSLATE 与 normalizeFreeTranslateConfig 默认值与兼容兜底
 *   - DEFAULT_INTERACTION 与 normalizeInteraction（quickClickLookup 默认开 / hoverLookup 默认关）
 *   - detectTargetLanguage 中英自动判向
 *   - splitTranslateChunks 按段/句切块且不超过字符上限
 *   - parseBingAuthTokens / parseBingTranslateResponse / parseYoudaoTranslateResponse 解析
 *
 * 运行：node --experimental-strip-types scripts/translate-lookup-test.mjs
 */

import assert from 'node:assert/strict'
import {
  DEFAULT_FREE_TRANSLATE,
  DEFAULT_INTERACTION,
  normalizeFreeTranslateConfig,
  normalizeInteraction
} from '../src/core/types.ts'
import {
  detectTargetLanguage,
  parseBingAuthTokens,
  parseBingTranslateResponse,
  parseYoudaoTranslateResponse,
  splitTranslateChunks
} from '../src/core/translate.ts'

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
    console.error(`        ${error instanceof Error ? error.stack || error.message : String(error)}`)
  }
}

console.log('translate-lookup-test:')

check('DEFAULT_FREE_TRANSLATE 与 normalizeFreeTranslateConfig 默认及非法回退', () => {
  assert.deepEqual(DEFAULT_FREE_TRANSLATE, {
    enabled: true,
    provider: 'auto',
    preferOverAi: false
  })
  assert.deepEqual(normalizeFreeTranslateConfig(undefined), DEFAULT_FREE_TRANSLATE)
  assert.deepEqual(
    normalizeFreeTranslateConfig({
      enabled: false,
      provider: 'youdao',
      preferOverAi: true
    }),
    { enabled: false, provider: 'youdao', preferOverAi: true }
  )
  assert.deepEqual(
    normalizeFreeTranslateConfig({ provider: 'unknown-vendor' }),
    DEFAULT_FREE_TRANSLATE
  )
})

check('DEFAULT_INTERACTION 与 normalizeInteraction 默认快捷查词开启、放置查词关闭', () => {
  assert.equal(DEFAULT_INTERACTION.quickClickLookup, true)
  assert.equal(DEFAULT_INTERACTION.hoverLookup, false)

  const legacy = normalizeInteraction({ sentenceModifier: 'Alt', hoverInk: false })
  assert.equal(legacy.sentenceModifier, 'Alt')
  assert.equal(legacy.hoverInk, false)
  assert.equal(legacy.quickClickLookup, true)
  assert.equal(legacy.hoverLookup, false)

  const custom = normalizeInteraction({ quickClickLookup: false, hoverLookup: true })
  assert.equal(custom.quickClickLookup, false)
  assert.equal(custom.hoverLookup, true)
})

check('detectTargetLanguage 自动判定中英翻译方向', () => {
  assert.equal(detectTargetLanguage('He had a quick glance at the horizon.'), 'zh-Hans')
  assert.equal(detectTargetLanguage('这是一个用于测试免费句译的中文句子。'), 'en')
  assert.equal(detectTargetLanguage('I read 史记 last week.'), 'zh-Hans')
})

check('splitTranslateChunks 按句界切块且遵守上限', () => {
  const short = 'This is a short English sentence.'
  assert.deepEqual(splitTranslateChunks(short, 450), [short])

  const longPara = Array.from({ length: 12 }, (_, i) => `Sentence number ${i + 1} is fairly long for testing.`).join(' ')
  const chunks = splitTranslateChunks(longPara, 160)
  assert.ok(chunks.length > 1)
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 160, `chunk too long: ${chunk.length}`)
  }

  const hugeToken = 'a'.repeat(350)
  const hardSplit = splitTranslateChunks(hugeToken, 120)
  assert.ok(hardSplit.length >= 3)
  for (const chunk of hardSplit) {
    assert.ok(chunk.length <= 120)
  }
})

check('parseBingAuthTokens 从必应首页脚本解析令牌与缺参兜底', () => {
  const html = `
    <script>
      _G={IG:"ABC123DEF",EventID:"x"};
      var params_AbusePreventionHelper = [1710000000000,"tok_secret_value",3600000];
    </script>
  `
  assert.deepEqual(parseBingAuthTokens(html), {
    ig: 'ABC123DEF',
    key: '1710000000000',
    token: 'tok_secret_value'
  })
  assert.equal(parseBingAuthTokens('<html>no tokens here</html>'), null)
})

check('parseBingTranslateResponse 解析正常译文与错误结构', () => {
  const ok = [{ translations: [{ text: '你好，', to: 'zh-Hans' }, { text: '世界。', to: 'zh-Hans' }] }]
  assert.equal(parseBingTranslateResponse(ok), '你好，世界。')
  assert.equal(parseBingTranslateResponse({ ShowCaptcha: true }), null)
  assert.equal(parseBingTranslateResponse([]), null)
})

check('parseYoudaoTranslateResponse 解析整句 fanyi 与短语网络释义', () => {
  assert.equal(
    parseYoudaoTranslateResponse({ fanyi: { tran: '这是一次成功的翻译。' } }, 'This is a test.'),
    '这是一次成功的翻译。'
  )
  assert.equal(
    parseYoudaoTranslateResponse(
      { web_trans: { 'web-translation': [{ trans: [{ value: '苹果' }] }] } },
      'apple'
    ),
    '苹果'
  )
  assert.equal(
    parseYoudaoTranslateResponse(
      { web_trans: { 'web-translation': [{ trans: [{ value: '噪声词条' }] }] } },
      'one two three four five six seven eight'
    ),
    null
  )
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) process.exit(1)
