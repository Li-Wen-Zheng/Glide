/**
 * 可优化项 #11（跨书/多例句动态语境轮换）与 #14（复习库 CSV/TSV/Markdown 导出）核心纯函数测试。
 * Run: node --experimental-strip-types scripts/opt-v2-test.mjs
 */

import assert from 'node:assert/strict'
import { dedupeCardContexts, selectDisplayContext } from '../src/core/srs/context.ts'
import {
  defaultReviewExportFileName,
  formatReviewCardSource,
  formatReviewCardsCsv,
  formatReviewCardsMarkdown,
  formatReviewCardsTsv
} from '../src/core/export/reviewCards.ts'

// ---------------- #11 跨书 / 多例句动态语境轮换 ----------------

const baseCard = {
  id: 'card-1',
  kind: 'word',
  surface: 'ephemeral',
  lemma: 'ephemeral',
  gloss: '短暂的；转瞬即逝的',
  context: 'Fame in that era was strictly ephemeral.',
  contextTranslation: '那个时代的名声转瞬即逝。',
  contextBefore: 'Previous paragraph.',
  contextAfter: 'Next paragraph.',
  hitStart: 31,
  hitEnd: 40,
  bookId: 'book-a',
  bookTitle: 'Old Book',
  cfi: 'epubcfi(/6/4!/4/2)',
  chapterLabel: 'Chapter 1',
  glossSource: 'dict',
  createdAt: 1000,
  updatedAt: 1000
}

// 1. 仅一条语境时不切换，保留前后文
const single = selectDisplayContext(baseCard, [], 3)
assert.equal(single.context, baseCard.context)
assert.equal(single.contextBefore, 'Previous paragraph.')

// 2. 去重后若无异句仍保持原卡
const dupes = dedupeCardContexts(baseCard, [
  {
    id: 1,
    context: 'Fame in that era   was strictly ephemeral.',
    contextTranslation: '',
    cfi: null,
    chapterLabel: '',
    hitStart: 31,
    hitEnd: 40,
    createdAt: 900,
    bookId: 'book-a',
    bookTitle: 'Old Book',
    sourceCardId: 'card-1',
    bookLastOpenedAt: 1000
  }
])
assert.equal(dupes.length, 1)
assert.equal(dupes[0].contextTranslation, baseCard.contextTranslation)

// 3. reps=0 首次复习保持原句，不提前切换锚点
const contexts = [
  {
    id: 1,
    context: baseCard.context,
    contextTranslation: baseCard.contextTranslation,
    cfi: baseCard.cfi,
    chapterLabel: 'Chapter 1',
    hitStart: 31,
    hitEnd: 40,
    createdAt: 1000,
    bookId: 'book-a',
    bookTitle: 'Old Book',
    sourceCardId: 'card-1',
    bookLastOpenedAt: 2000
  },
  {
    id: 2,
    context: 'An ephemeral glow lingered over the quiet bay.',
    contextTranslation: '一丝转瞬即逝的微光停留在静谧的海湾上。',
    cfi: 'epubcfi(/6/8!/4/6)',
    chapterLabel: 'Chapter 4',
    hitStart: 3,
    hitEnd: 12,
    createdAt: 1500,
    bookId: 'book-b',
    bookTitle: 'Middle Book',
    sourceCardId: 'card-2',
    bookLastOpenedAt: 4000
  },
  {
    id: 3,
    context: 'She distrusted ephemeral promises made under pressure.',
    contextTranslation: '',
    cfi: 'epubcfi(/6/12!/4/8)',
    chapterLabel: 'Chapter 7',
    hitStart: 15,
    hitEnd: 24,
    createdAt: 1800,
    bookId: 'book-c',
    bookTitle: 'Recent Book',
    sourceCardId: 'card-3',
    bookLastOpenedAt: 9000
  }
]

const rep0 = selectDisplayContext(baseCard, contexts, 0)
assert.equal(rep0.context, baseCard.context)
assert.equal(rep0.bookId, 'book-a')

// 4. 第 2 次复习 (reps=1) 优先切到「近期在读书」的最新例句，并带对 bookId/cfi/contextSourceCardId 且清空旧前后句
const rep1 = selectDisplayContext(baseCard, contexts, 1)
assert.equal(rep1.context, 'She distrusted ephemeral promises made under pressure.')
assert.equal(rep1.bookId, 'book-c')
assert.equal(rep1.bookTitle, 'Recent Book')
assert.equal(rep1.cfi, 'epubcfi(/6/12!/4/8)')
assert.equal(rep1.contextSourceCardId, 'card-3')
assert.equal(rep1.contextBefore, null)
assert.equal(rep1.contextAfter, null)

// 5. 第 3 次复习 (reps=2) 轮换到下一条较近语境
const rep2 = selectDisplayContext(baseCard, contexts, 2)
assert.equal(rep2.bookId, 'book-b')
assert.equal(rep2.chapterLabel, 'Chapter 4')

// 6. 第 4 次复习 (reps=3) 再轮回到原句（完整循环，不遗漏任意条）
const rep3 = selectDisplayContext(baseCard, contexts, 3)
assert.equal(rep3.context, baseCard.context)
assert.equal(rep3.bookId, 'book-a')

// ---------------- #14 复习库独立导出（CSV / TSV / Markdown） ----------------

const exportSample = {
  scopeLabel: '筛选:due',
  exportedAt: new Date(2026, 11, 6, 17, 15, 0),
  cards: [
    {
      kind: 'word',
      surface: 'ephemeral',
      gloss: '短暂的；"瞬息的"',
      context: 'Fame in that era,\nwas strictly ephemeral.',
      contextTranslation: '那个时代的名声转瞬即逝。',
      bookTitle: 'The Time Machine',
      chapterLabel: 'Chapter 1'
    },
    {
      kind: 'phrase',
      surface: 'break out',
      gloss: '突发；挣脱',
      context: 'A sudden storm threatened to break out\tsoon.',
      contextTranslation: '暴风雨眼看就要袭来。',
      bookTitle: null,
      chapterLabel: ''
    },
    {
      kind: 'sentence',
      surface: '',
      gloss: '',
      context: 'Call me Ishmael.',
      contextTranslation: '叫我以实玛利吧。',
      bookTitle: 'Moby-Dick',
      chapterLabel: 'Loomings'
    }
  ]
}

assert.equal(formatReviewCardSource(exportSample.cards[0]), '《The Time Machine》 · Chapter 1')
assert.equal(formatReviewCardSource(exportSample.cards[1]), '')

const csv = formatReviewCardsCsv(exportSample)
assert.ok(csv.startsWith('\uFEFF'), 'CSV should carry UTF-8 BOM')
assert.ok(csv.includes('"词条","释义","原句","译文","出处","类型"'))
assert.ok(csv.includes('""瞬息的"""'), 'CSV should escape inner quotes')
assert.ok(csv.includes('"《The Time Machine》 · Chapter 1","单词"'))
assert.ok(csv.includes('"Call me Ishmael.","","Call me Ishmael.","叫我以实玛利吧。","《Moby-Dick》 · Loomings","句子"'))

const tsv = formatReviewCardsTsv(exportSample)
assert.ok(tsv.startsWith('\uFEFF'), 'TSV should carry UTF-8 BOM')
const tsvLines = tsv.slice(1).trim().split('\r\n')
assert.equal(tsvLines.length, 4, 'header + 3 rows, embedded tabs/newlines collapsed cleanly')
assert.equal(tsvLines[1].split('\t').length, 6)
assert.ok(tsvLines[2].includes('break out\t突发；挣脱\tA sudden storm threatened to break out soon.'))

const md = formatReviewCardsMarkdown(exportSample)
assert.ok(md.includes('# 复习卡片导出'))
assert.ok(md.includes('## 《The Time Machine》（1）'))
assert.ok(md.includes('### ephemeral `单词`'))
assert.ok(md.includes('## 导入卡片（无出处）（1）'))
assert.ok(md.includes('### 整句摘录 `句子`'))

assert.equal(defaultReviewExportFileName('csv', exportSample.exportedAt), 'glide-review-cards-2026-12-06.csv')
assert.equal(defaultReviewExportFileName('tsv', exportSample.exportedAt), 'glide-review-cards-2026-12-06.tsv')
assert.equal(defaultReviewExportFileName('markdown', exportSample.exportedAt), 'glide-review-cards-2026-12-06.md')

console.log('ALL_OK: opt-v2-test passed')
