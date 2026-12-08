#!/usr/bin/env node
/**
 * 书内排版与单双页切换纯函数单测（不启动 Electron / DOM）。
 *
 * 覆盖：
 *   - 窄窗 / 旧最小窗（900px）/ 新最小窗（760px）/ 半屏（960px）自动切单页；
 *   - 大字号（28–32px）在 1200px 窗口下 auto 退回单页、double 保持双栏；
 *   - 宽屏（1440–1920px）下按字号放缩的 maxInlineSize 与双栏 gap；
 *   - buildReaderCss 的字体优先级、div 对齐继承、标题换行/行高与 resolveDocumentLang。
 *
 * 运行：node --experimental-strip-types scripts/layout-spread-test.mjs
 */

import assert from 'node:assert/strict'
import { DEFAULT_READER_STYLE } from '../src/core/types.ts'
import { buildReaderCss, resolveDocumentLang } from '../src/core/epub/style.ts'
import {
  SPREAD_MIN_WIDTH,
  minSpreadWidthFor,
  spreadColumnsFor,
  spreadConfigFor,
  spreadGutterSpec
} from '../src/renderer/src/lib/page-spread.ts'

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

console.log('layout-spread-test:')

check('最小宽度（900px / 760px / 半屏 960px）下 auto 与 double 均切为单页', () => {
  assert.equal(SPREAD_MIN_WIDTH, 980)
  for (const width of [760, 884, 900, 960]) {
    assert.equal(spreadColumnsFor({ width, height: 680 }, 'auto', 18), 1)
    assert.equal(spreadColumnsFor({ width, height: 680 }, 'double', 18), 1)
  }
})

check('默认窗口（1200×700、18px）下 auto 与 double 为双页，single 为单页', () => {
  assert.equal(spreadColumnsFor({ width: 1200, height: 700 }, 'auto', 18), 2)
  assert.equal(spreadColumnsFor({ width: 1200, height: 700 }, 'double', 18), 2)
  assert.equal(spreadColumnsFor({ width: 1200, height: 700 }, 'single', 18), 1)
})

check('大字号下 auto 提高双页门槛防止窄栏空隙，1600px 宽屏仍保持双页', () => {
  assert.ok(minSpreadWidthFor('auto', 26) > 1100)
  assert.equal(spreadColumnsFor({ width: 1100, height: 700 }, 'auto', 26), 1)
  assert.equal(spreadColumnsFor({ width: 1200, height: 700 }, 'auto', 32), 1)
  assert.equal(spreadColumnsFor({ width: 1200, height: 700 }, 'double', 32), 2)
  assert.equal(spreadColumnsFor({ width: 1600, height: 900 }, 'auto', 32), 2)
})

check('竖高窗口下 auto 退回单页', () => {
  assert.equal(spreadColumnsFor({ width: 1020, height: 1000 }, 'auto', 18), 1)
  assert.equal(spreadColumnsFor({ width: 1020, height: 1000 }, 'double', 18), 2)
})

check('spreadConfigFor 随字号放缩版心并限制上下限，双栏 gap 更紧凑', () => {
  const c14 = spreadConfigFor(2, 14)
  const c18 = spreadConfigFor(2, 18)
  const c20 = spreadConfigFor(2, 20)
  const c32 = spreadConfigFor(2, 32)
  assert.equal(c14.maxInlineSize, 680)
  assert.equal(c18.maxInlineSize, 720)
  assert.equal(c20.maxInlineSize, 800)
  assert.equal(c32.maxInlineSize, 900)
  assert.equal(c18.gap, '5.5%')
  assert.equal(spreadConfigFor(1, 18).gap, '6%')
  assert.equal(spreadConfigFor(1, 18).maxInlineSize, 720)
})

check('buildReaderCss 强化字体优先级、保留 div 对齐继承并优化标题/代码块规则', () => {
  const css = buildReaderCss({ ...DEFAULT_READER_STYLE, lineHeight: 1.8 })
  assert.match(css, /body\s*\{[^}]*font-family:[^;]*!important;/s)
  assert.match(css, /p, li, blockquote, dd\s*\{[^}]*font-family:[^;]*!important;[^}]*text-wrap:\s*pretty;/s)
  assert.match(css, /h1, h2, h3, h4, h5, h6\s*\{[^}]*line-height:\s*1\.35;[^}]*text-wrap:\s*balance;/s)
  assert.match(css, /pre\s*\{[^}]*text-align:\s*start;/s)
  assert.doesNotMatch(css, /p, li, blockquote, dd, div\s*\{/)
})

check('resolveDocumentLang 优先已有 lang / xml:lang / 元数据，缺失时按文本语种补全', () => {
  assert.equal(resolveDocumentLang({ existingLang: 'en', bookLanguage: 'zh' }), '')
  assert.equal(resolveDocumentLang({ xmlLang: 'en-GB', bookLanguage: 'zh' }), 'en-GB')
  assert.equal(resolveDocumentLang({ bookLanguage: ['en-US'] }), 'en-US')
  assert.equal(
    resolveDocumentLang({
      sampleText: 'Here is a 15-year-old girl pinching pennies to buy strainers and whetstones.'
    }),
    'en'
  )
  assert.equal(
    resolveDocumentLang({
      sampleText: '那年夏天我们在山脚下的旧书店里度过了一个又一个安静的下午。'
    }),
    'zh-CN'
  )
})

check('spreadGutterSpec 与 reader.css 中缝几何及三档主题色标一致', () => {
  const light = spreadGutterSpec('light', 1200, 700, 48, 604)
  assert.equal(light.width, 1200 * 0.032)
  assert.equal(light.top, 48)
  assert.equal(light.height, 604)
  assert.equal(light.rgb, '71, 51, 28')
  assert.equal(light.midAlpha, 0.045)
  assert.equal(light.peakAlpha, 0.075)

  const sepia = spreadGutterSpec('sepia', 600, 700)
  assert.equal(sepia.width, 24)
  assert.equal(sepia.top, 48)
  assert.equal(sepia.height, 604)
  assert.equal(sepia.rgb, '71, 51, 28')
  assert.equal(sepia.midAlpha, 0.045)
  assert.equal(sepia.peakAlpha, 0.075)

  const dark = spreadGutterSpec('dark', 2500, 900, 48, 804)
  assert.equal(dark.width, 64)
  assert.equal(dark.rgb, '0, 0, 0')
  assert.equal(dark.midAlpha, 0.2)
  assert.equal(dark.peakAlpha, 0.34)
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) process.exit(1)
