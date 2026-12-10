#!/usr/bin/env node
/**
 * 句末书签纯逻辑与数据库回归单测（不启动 Electron）：
 * - BookmarkScope 校验与默认值
 * - buildReaderCss 的句末 `/` 标记样式（六色 × 三档主题 + pulse + reduced-motion）
 * - SQLite V15 → V16 升级兼容（老书签自动归为 page）与 bookmarks repository 读写去重
 * - formatBookmarkExcerpt 截断与归一化
 * - sentenceEndAnchorFromRange / paintSentenceBookmarks / marksOnPage 行为回归
 *
 * 运行：node --experimental-strip-types scripts/bookmark-sentence-test.mjs
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  DEFAULT_READER_STYLE,
  HIGHLIGHT_COLORS,
  isBookmarkScope
} from '../src/core/types.ts'
import { buildReaderCss } from '../src/core/epub/style.ts'

const CORE_DIR = resolve(import.meta.dirname, '..', 'src', 'core')
const MAIN_PATHS_FILE = resolve(import.meta.dirname, '..', 'src', 'main', 'paths.ts')
const FOLIATE_LIB_FILE = resolve(import.meta.dirname, '..', 'src', 'renderer', 'src', 'lib', 'foliate.ts')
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
      if (resolvedTs === FOLIATE_LIB_FILE) {
        return {
          url: 'data:text/javascript,export function tocLabel(l){return typeof l==="string"?l:""}',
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

const { MIGRATIONS, SCHEMA_VERSION } = await import('../src/main/db/schema.ts')
const { getDb } = await import('../src/main/db/connection.ts')
const bookmarksRepo = await import('../src/main/db/repositories/bookmarks.ts')
const {
  BOOKMARK_MARKS_CLASS,
  BOOKMARK_MARK_CLASS,
  formatBookmarkExcerpt,
  marksOnPage,
  paintSentenceBookmarks,
  sentenceEndAnchorFromRange
} = await import('../src/renderer/src/lib/bookmarks.ts')

let passed = 0
/** @type {Array<{ name: string, error: unknown }>} */
const failures = []

/** @param {string} name @param {() => void} fn */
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

console.log('\n[bookmark-sentence-test]')

check('isBookmarkScope 仅放行 page / sentence', () => {
  assert.equal(isBookmarkScope('page'), true)
  assert.equal(isBookmarkScope('sentence'), true)
  assert.equal(isBookmarkScope('word'), false)
  assert.equal(isBookmarkScope(''), false)
  assert.equal(isBookmarkScope(null), false)
  assert.equal(isBookmarkScope(undefined), false)
})

check('formatBookmarkExcerpt 归一化空白并按 90 字截断补省略号', () => {
  assert.equal(formatBookmarkExcerpt('  Hello\n  world.  '), 'Hello world.')
  const longText = 'A'.repeat(120)
  const formatted = formatBookmarkExcerpt(longText)
  assert.equal(formatted.length, 90)
  assert.ok(formatted.endsWith('…'))
})

check('buildReaderCss 为三档主题与六色生成句末 `/` 标记样式并尊重 reduced-motion', () => {
  for (const theme of ['light', 'sepia', 'dark']) {
    const css = buildReaderCss({ ...DEFAULT_READER_STYLE, theme })
    assert.ok(css.includes(`.${BOOKMARK_MARKS_CLASS}`), `${theme} 缺少容器样式`)
    assert.ok(css.includes(`.${BOOKMARK_MARK_CLASS}::before`), `${theme} 缺少伪元素样式`)
    assert.ok(css.includes('rotate(20deg)'), `${theme} 缺少正斜杠角度`)
    assert.ok(css.includes(`.${BOOKMARK_MARK_CLASS}--pulse::before`), `${theme} 缺少 pulse 动画`)
    assert.ok(css.includes('@media (prefers-reduced-motion: reduce)'), `${theme} 缺少 reduced-motion`)
    for (const color of HIGHLIGHT_COLORS) {
      assert.ok(
        css.includes(`.${BOOKMARK_MARK_CLASS}--${color}`),
        `${theme} 缺少 ${color} 颜色变量`
      )
    }
  }
})

check('SQLite V15 → V16 迁移：已有书签自动默认 page，新句末书签正常写入', () => {
  assert.equal(SCHEMA_VERSION, 16)
  const mem = new DatabaseSync(':memory:')
  mem.exec('PRAGMA foreign_keys = ON')
  for (const m of MIGRATIONS.filter((x) => x.version <= 15)) {
    if (m.sql) mem.exec(m.sql)
    else if (m.run) m.run(mem)
    mem.exec(`PRAGMA user_version = ${m.version}`)
  }
  const now = Date.now()
  mem
    .prepare(
      `INSERT INTO books (id, title, format, file_hash, file_path, added_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run('b1', 'Test Book', 'epub', 'hash-1', 'books/test.epub', now)
  mem
    .prepare(
      `INSERT INTO bookmarks (
         id, book_id, cfi, fraction, chapter_index, chapter_label, excerpt, note, color, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run('old-1', 'b1', 'epubcfi(/6/4!/4/2/2,/1:0,/1:50)', 0.1, 0, 'Ch 1', 'Old page', '', 'amber', now, now)

  // 运行 V16 迁移
  const v16 = MIGRATIONS.find((x) => x.version === 16)
  assert.ok(v16?.sql)
  mem.exec(v16.sql)
  mem.exec('PRAGMA user_version = 16')

  const migrated = mem.prepare('SELECT id, scope FROM bookmarks WHERE id = ?').get('old-1')
  assert.equal(migrated.scope, 'page')
  mem.close()
})

check('bookmarks repository 支持 page 与 sentence 粒度读写、去重与局部更新', () => {
  const db = getDb()
  const now = Date.now()
  db.prepare(
    `INSERT INTO books (id, title, format, file_hash, file_path, added_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run('book-1', 'Norwegian Wood', 'epub', 'hash-nw', 'books/nw.epub', now)

  const pageMark = bookmarksRepo.insertBookmark({
    bookId: 'book-1',
    cfi: 'epubcfi(/6/4!/4/2/2,/1:0,/1:120)',
    fraction: 0.12,
    chapterIndex: 1,
    chapterLabel: 'Chapter 1',
    excerpt: 'Now, though, that meadow scene...'
  })
  assert.equal(pageMark.scope, 'page')

  const sentMark = bookmarksRepo.insertBookmark({
    bookId: 'book-1',
    cfi: 'epubcfi(/6/4!/4/2/2/1:42)',
    fraction: 0.12,
    chapterIndex: 1,
    chapterLabel: 'Chapter 1',
    excerpt: 'No one.',
    scope: 'sentence'
  })
  assert.equal(sentMark.scope, 'sentence')

  // 重复插入同一句末 CFI 应幂等返回同一条
  const dup = bookmarksRepo.insertBookmark({
    bookId: 'book-1',
    cfi: 'epubcfi(/6/4!/4/2/2/1:42)',
    fraction: 0.12,
    chapterIndex: 1,
    chapterLabel: 'Chapter 1',
    excerpt: 'No one.',
    scope: 'sentence'
  })
  assert.equal(dup.id, sentMark.id)

  // 修改颜色与备注保持 scope 不变
  const updated = bookmarksRepo.updateBookmark(sentMark.id, { color: 'blue', note: '停在这里' })
  assert.ok(updated)
  assert.equal(updated.color, 'blue')
  assert.equal(updated.note, '停在这里')
  assert.equal(updated.scope, 'sentence')

  const list = bookmarksRepo.listBookmarks('book-1')
  assert.equal(list.length, 2)
  assert.deepEqual(
    list.map((b) => b.scope).sort(),
    ['page', 'sentence']
  )
})

/** 极简虚拟 DOM，用来测试 paintSentenceBookmarks 的坐标计算与 DOM 零文本注入约束 */
function createMockDoc(charRectsByKey, originRect = { left: 10, top: 20 }) {
  const children = []
  const makeElement = (tag) => {
    const attrs = new Map()
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      className: '',
      style: {},
      children: [],
      parentNode: null,
      get classList() {
        return {
          contains: (name) => this.className.split(/\s+/).includes(name)
        }
      },
      setAttribute(k, v) {
        attrs.set(k, String(v))
      },
      getAttribute(k) {
        return attrs.get(k) ?? null
      },
      append(child) {
        child.parentNode = el
        el.children.push(child)
      },
      remove() {
        const idx = children.indexOf(el)
        if (idx >= 0) children.splice(idx, 1)
      },
      getBoundingClientRect() {
        return { ...originRect, width: 0, height: 0, right: originRect.left, bottom: originRect.top }
      }
    }
    return el
  }

  const doc = {
    body: {
      nodeType: 1,
      tagName: 'BODY',
      append(node) {
        node.parentNode = doc.body
        children.push(node)
      }
    },
    createElement(tag) {
      return makeElement(tag)
    },
    querySelectorAll(selector) {
      if (selector === `.${BOOKMARK_MARKS_CLASS}`) {
        return children.filter((n) => n.className === BOOKMARK_MARKS_CLASS)
      }
      return []
    },
    createRange() {
      const range = {
        startContainer: null,
        startOffset: 0,
        endContainer: null,
        endOffset: 0,
        collapsed: false,
        setStart(node, offset) {
          this.startContainer = node
          this.startOffset = offset
        },
        setEnd(node, offset) {
          this.endContainer = node
          this.endOffset = offset
        },
        collapse(toStart) {
          if (toStart) {
            this.endContainer = this.startContainer
            this.endOffset = this.startOffset
          } else {
            this.startContainer = this.endContainer
            this.startOffset = this.endOffset
          }
          this.collapsed = true
        },
        getClientRects() {
          const key = `${this.startContainer?.id}:${this.startOffset}-${this.endOffset}`
          const rect = charRectsByKey.get(key)
          return rect ? [rect] : []
        },
        getBoundingClientRect() {
          return this.getClientRects()[0] ?? { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }
        },
        toString() {
          if (this.startContainer?.nodeType === 3 && this.endContainer === this.startContainer) {
            return this.startContainer.data.slice(this.startOffset, this.endOffset)
          }
          return ''
        }
      }
      return range
    },
    _layers: children
  }
  return doc
}

check('sentenceEndAnchorFromRange 将句末折叠为单点 CFI 并截取摘要', () => {
  const textNode = { id: 't1', nodeType: 3, data: 'Hello world. Next one.' }
  const doc = createMockDoc(new Map())
  const sentenceRange = doc.createRange()
  sentenceRange.setStart(textNode, 0)
  sentenceRange.setEnd(textNode, 12)

  let received = null
  const mockView = {
    getCFI(index, range) {
      received = { index, collapsed: range.collapsed, start: range.startOffset, end: range.endOffset }
      return `epubcfi(/6/4!/4/2/2/1:${range.startOffset})`
    }
  }

  const anchor = sentenceEndAnchorFromRange(mockView, doc, 2, sentenceRange, 'Hello world.')
  assert.ok(anchor)
  assert.equal(anchor.cfi, 'epubcfi(/6/4!/4/2/2/1:12)')
  assert.equal(anchor.excerpt, 'Hello world.')
  assert.equal(anchor.chapterIndex, 2)
  assert.deepEqual(received, { index: 2, collapsed: true, start: 12, end: 12 })
})

check('paintSentenceBookmarks 仅为 sentence 书签画 `/` 且坐标相对覆盖层原点精确对齐', () => {
  const emText = { id: 'em1', nodeType: 3, data: 'clarity.', parentNode: null, previousSibling: null }
  const emEl = {
    nodeType: 1,
    tagName: 'EM',
    className: '',
    lastChild: emText,
    previousSibling: null,
    parentNode: null
  }
  emText.parentNode = emEl
  const afterText = { id: 't2', nodeType: 3, data: ' Next.', previousSibling: emEl, parentNode: null }
  const pEl = { nodeType: 1, tagName: 'P', className: '', parentNode: null, previousSibling: null }
  emEl.parentNode = pEl
  afterText.parentNode = pEl

  // 句末点在 emText 末尾之后（即 afterText offset=0），应向左回退到 emText[7] ('.')
  const charRect = { left: 200, right: 206, top: 140, bottom: 164, width: 6, height: 24 }
  const doc = createMockDoc(new Map([['em1:7-8', charRect]]), { left: 10, top: 20 })
  pEl.parentNode = doc.body

  const mockView = {
    resolveCFI(cfi) {
      if (cfi === 'epubcfi(/6/4!/sentence-1)') {
        return {
          index: 1,
          anchor: () => {
            const r = doc.createRange()
            r.setStart(afterText, 0)
            r.collapse(true)
            return r
          }
        }
      }
      if (cfi === 'epubcfi(/6/4!/page-1)') {
        return {
          index: 1,
          anchor: () => {
            const r = doc.createRange()
            r.setStart(emText, 0)
            r.setEnd(afterText, 6)
            return r
          }
        }
      }
      return null
    }
  }

  const bookmarks = [
    {
      id: 'bm-page',
      bookId: 'b1',
      cfi: 'epubcfi(/6/4!/page-1)',
      fraction: 0.1,
      chapterIndex: 1,
      chapterLabel: 'Ch 1',
      excerpt: 'clarity.',
      note: '',
      color: 'amber',
      scope: 'page',
      createdAt: 1,
      updatedAt: 1
    },
    {
      id: 'bm-sent',
      bookId: 'b1',
      cfi: 'epubcfi(/6/4!/sentence-1)',
      fraction: 0.1,
      chapterIndex: 1,
      chapterLabel: 'Ch 1',
      excerpt: 'clarity.',
      note: '',
      color: 'pink',
      scope: 'sentence',
      createdAt: 2,
      updatedAt: 2
    }
  ]

  const count = paintSentenceBookmarks(doc, mockView, 1, bookmarks, 'bm-sent')
  assert.equal(count, 1, '只绘制 sentence 粒度书签，不给 page 书签画 /')
  assert.equal(doc._layers.length, 1)
  const layer = doc._layers[0]
  assert.equal(layer.children.length, 1)
  const mark = layer.children[0]
  assert.equal(mark.getAttribute('data-bookmark-id'), 'bm-sent')
  assert.ok(mark.className.includes(`${BOOKMARK_MARK_CLASS}--pink`))
  assert.ok(mark.className.includes(`${BOOKMARK_MARK_CLASS}--pulse`))
  assert.equal(mark.style.left, `${206 - 10}px`)
  assert.equal(mark.style.top, `${140 - 20}px`)
  assert.equal(mark.style.height, '24px')

  // 同时检验 marksOnPage：page 与 sentence 书签都应点亮页右上角丝带
  const pageRange = { comparePoint: () => 0 }
  const onPage = marksOnPage(mockView, doc, 1, pageRange, bookmarks)
  assert.deepEqual(
    onPage.map((m) => m.id),
    ['bm-page', 'bm-sent']
  )

  // 删除书签后应彻底移除覆盖层
  const afterDelete = paintSentenceBookmarks(doc, mockView, 1, [bookmarks[0]])
  assert.equal(afterDelete, 0)
  assert.equal(doc._layers.length, 0)
})

console.log(`\nDone: ${passed} passed, ${failures.length} failed.`)
if (failures.length) process.exit(1)
