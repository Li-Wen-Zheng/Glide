#!/usr/bin/env node
/**
 * 可优化项 #9、#11、#13、#14、#16 真实 Electron + CDP 端到端冒烟（隔离 profile）。
 * Run:
 *   npm.cmd run build
 *   Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
 *   node --experimental-strip-types scripts/opt-v2-smoke.mjs
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { zipSync, strToU8 } from 'fflate'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const OUT = join(ROOT, '.tmp', 'opt-v2')
const PROFILE = join(OUT, 'profile')
const BOOK_A = join(OUT, 'book-a.epub')
const BOOK_B = join(OUT, 'book-b.epub')
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')

const steps = []
const pageExceptions = []
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function record(tag, name, ok, detail) {
  steps.push({ tag, name, ok: Boolean(ok), detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} [${tag}] ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail).slice(0, 420)}`)
}

function buildEpub({ id, title, chapters }) {
  const container = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`
  const manifest = chapters
    .map((c) => `<item id="${c.id}" href="${c.id}.xhtml" media-type="application/xhtml+xml"/>`)
    .join('\n    ')
  const spine = chapters.map((c) => `<itemref idref="${c.id}"/>`).join('\n    ')
  const navItems = chapters
    .map((c) => `<li><a href="${c.id}.xhtml">${c.title}</a></li>`)
    .join('\n      ')

  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${id}</dc:identifier>
    <dc:title>${title}</dc:title>
    <dc:creator>Glide Testbench</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-12-06T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    ${manifest}
  </manifest>
  <spine>${spine}</spine>
</package>`

  const nav = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
<head><meta charset="utf-8"/><title>TOC</title></head>
<body><nav epub:type="toc"><ol>${navItems}</ol></nav></body>
</html>`

  const files = {
    mimetype: strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8(container),
    'OEBPS/content.opf': strToU8(opf),
    'OEBPS/nav.xhtml': strToU8(nav)
  }
  for (const c of chapters) {
    files[`OEBPS/${c.id}.xhtml`] = strToU8(
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
<head><meta charset="utf-8"/><title>${c.title}</title></head>
<body>
  <h1>${c.title}</h1>
  ${c.body}
</body>
</html>`
    )
  }
  return Buffer.from(zipSync(files, { level: 0 }))
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      server.close((err) => (err ? reject(err) : resolve(port)))
    })
  })
}

async function connectCdp(port, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs
  let target = null
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`)
      const list = await res.json()
      target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      if (target) break
    } catch {
      /* waiting */
    }
    await sleep(250)
  }
  if (!target) throw new Error(`CDP timeout on port ${port}`)

  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r, j) => {
    ws.addEventListener('open', r, { once: true })
    ws.addEventListener('error', j, { once: true })
  })

  let seq = 0
  const pending = new Map()
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data)
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id)
      pending.delete(m.id)
      m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result)
      return
    }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params?.exceptionDetails
      pageExceptions.push(d?.exception?.description?.split('\n')[0] ?? d?.text ?? 'exception')
    }
  })

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true
    })
    if (r?.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'eval error')
    }
    return r?.result?.value
  }
  const waitFor = async (expr, timeout = 20000) => {
    const start = Date.now()
    while (Date.now() - start < timeout) {
      try {
        const val = await evaluate(`Boolean(${expr})`)
        if (val) return true
      } catch {
        /* ignore */
      }
      await sleep(150)
    }
    throw new Error(`waitFor timeout: ${expr}`)
  }
  const clickMouse = async (x, y, button = 'left') => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button,
      buttons: button === 'right' ? 2 : 1,
      clickCount: 1
    })
    await send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button,
      buttons: 0,
      clickCount: 1
    })
  }
  const pressKey = async (key, code = key) => {
    const vk = { Escape: 27, Enter: 13, ' ': 32, Space: 32 }[key]
    await send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key,
      code,
      ...(vk ? { windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk } : {})
    })
    await send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code,
      ...(vk ? { windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk } : {})
    })
  }
  await send('Runtime.enable')
  await send('Page.enable')
  return { evaluate, waitFor, clickMouse, pressKey, close: () => ws.close() }
}

// ---------------------------------------------------------------- Preparation

rmSync(OUT, { recursive: true, force: true })
mkdirSync(PROFILE, { recursive: true })

writeFileSync(
  BOOK_A,
  buildEpub({
    id: 'urn:uuid:opt-v2-book-a',
    title: 'Harbor Tales',
    chapters: [
      {
        id: 'ch1',
        title: 'Chapter 1 Harbor',
        body: [
          '<p>The lantern flickered by the stone pier while the tide turned.</p>',
          '<p>An ephemeral mist settled over the silent lantern house before dawn.</p>',
          '<p>Every sailor carried a warm lantern along the dark sea wall.</p>',
          '<p>Above the mast, a brass lantern swung in the cold wind.</p>'
        ].join('\n  ')
      },
      {
        id: 'ch2',
        title: 'Chapter 2 Sky',
        body: [
          '<p>At dusk the old lantern still guided small boats home.</p>',
          '<p>One lonely transient comet crossed the velvet night sky.</p>'
        ].join('\n  ')
      }
    ]
  })
)

writeFileSync(
  BOOK_B,
  buildEpub({
    id: 'urn:uuid:opt-v2-book-b',
    title: 'Windy Coast',
    chapters: [
      {
        id: 'ch1',
        title: 'Chapter 1 Coast',
        body: '<p>The ephemeral sunlight warmed every wet stone along the coast.</p>'
      }
    ]
  })
)

const port = await findFreePort()
const child = spawn(
  ELECTRON,
  ['.', `--remote-debugging-port=${port}`, `--user-data-dir=${PROFILE}`],
  {
    cwd: ROOT,
    env: {
      ...process.env,
      GLIDE_ALLOW_EXPLICIT_PATHS: '1'
    },
    stdio: 'ignore'
  }
)

let cdp = null
try {
  cdp = await connectCdp(port)
  await cdp.waitFor(`typeof window.api?.books?.import === 'function'`, 20000)
  await cdp.waitFor(`document.querySelector('.library') && !document.querySelector('.splash')`, 20000)

  // 导入两本测试书
  const bookABytes = Array.from(readFileSync(BOOK_A))
  const bookBBytes = Array.from(readFileSync(BOOK_B))
  const imported = await cdp.evaluate(`(async () => {
    const a = await window.api.books.import('book-a.epub', new Uint8Array(${JSON.stringify(bookABytes)}))
    const b = await window.api.books.import('book-b.epub', new Uint8Array(${JSON.stringify(bookBBytes)}))
    return { a, b }
  })()`)
  record('setup', '导入两本测试书 A/B', Boolean(imported?.a?.bookId && imported?.b?.bookId), imported)

  // 触发书架刷新显示测试书（或 reload 让 Library 重读）
  await cdp.evaluate(`location.reload()`)
  await cdp.waitFor(
    `document.querySelector('.book-card[data-book-id="${imported.a.bookId}"] .book-card__open') && !document.querySelector('.splash')`,
    20000
  )

  const VIEW_DOC = `(document.querySelector('foliate-view')?.renderer?.getContents?.()[0]?.doc ?? null)`
  const waitReaderReady = async () => {
    await cdp.waitFor(
      `(() => {
        const doc = ${VIEW_DOC}
        return Boolean(document.querySelector('.reader') && doc && doc.body && (doc.body.textContent || '').trim().length > 10 && !document.querySelector('.reader__overlay'))
      })()`,
      20000
    )
    await sleep(400)
  }

  const selectWord = async (word) => {
    const res = await cdp.evaluate(`(() => {
      const doc = ${VIEW_DOC}
      if (!doc) return { ok: false, reason: 'no-doc' }
      const target = ${JSON.stringify(String(word).toLowerCase())}
      const token = /[a-z']/i
      for (const p of doc.querySelectorAll('p')) {
        const walker = doc.createTreeWalker(p, doc.defaultView.NodeFilter.SHOW_TEXT)
        while (walker.nextNode()) {
          const node = walker.currentNode
          const value = node.nodeValue || ''
          const lower = value.toLowerCase()
          let at = lower.indexOf(target)
          while (at >= 0) {
            const before = lower[at - 1] || ''
            const after = lower[at + target.length] || ''
            if (!token.test(before) && !token.test(after)) {
              const range = doc.createRange()
              range.setStart(node, at)
              range.setEnd(node, at + target.length)
              const selection = doc.getSelection()
              selection.removeAllRanges()
              selection.addRange(range)
              const rect = range.getBoundingClientRect()
              if (rect.width <= 0) { at = lower.indexOf(target, at + 1); continue }
              const x = rect.left + rect.width / 2
              const y = rect.top + rect.height / 2
              const fire = (type, cx, cy) => {
                const el = doc.elementFromPoint(cx, cy) || doc.body
                el.dispatchEvent(new doc.defaultView.MouseEvent(type, {
                  bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0, view: doc.defaultView
                }))
              }
              fire('mousedown', x - Math.min(10, rect.width / 3), y)
              fire('mousemove', x, y)
              fire('mouseup', x, y)
              return { ok: true, x, y, text: value.slice(at, at + target.length) }
            }
            at = lower.indexOf(target, at + 1)
          }
        }
      }
      return { ok: false, reason: 'word-not-found' }
    })()`)
    if (!res?.ok) throw new Error('selectWord failed for ' + word + ': ' + JSON.stringify(res))
    return res
  }

  // ---- 测试 #16：查词区分「过客词」与「枢纽词」 ----
  await cdp.evaluate(`document.querySelector('.book-card[data-book-id="${imported.a.bookId}"] .book-card__open')?.click()`)
  await waitReaderReady()

  await selectWord('lantern')
  await cdp.waitFor(`document.querySelector('.sel-menu__item')`, 8000)
  await cdp.evaluate(`Array.from(document.querySelectorAll('.sel-menu__item')).find(b => b.textContent.includes('查词'))?.click()`)
  await cdp.waitFor(
    `/本书出现\\s*5\\s*次/.test(document.querySelector('.dict-panel__occ-label')?.textContent ?? '')`,
    15000
  )
  const hubInfo = await cdp.evaluate(`({
    label: document.querySelector('.dict-panel__occ-label')?.textContent?.trim(),
    after: document.querySelector('.dict-panel__occ-after')?.textContent?.trim(),
    tier: document.querySelector('.dict-panel__occ-tier')?.textContent?.trim(),
    tierAttr: document.querySelector('.dict-panel__occ-tier')?.getAttribute('data-occ-tier')
  })`)
  record(
    'item16',
    '枢纽词 lantern：显示本书出现 5 次 + 后续还会出现 4 次 + 枢纽词徽标',
    hubInfo.label === '本书出现 5 次' &&
      /后续还会出现\s*4\s*次/.test(hubInfo.after ?? '') &&
      hubInfo.tier === '枢纽词' &&
      hubInfo.tierAttr === 'hub',
    hubInfo
  )

  // 关闭查词面板，翻到 Chapter 2 查最后一处且全书仅 1 次的 transient
  await cdp.pressKey('Escape', 'Escape')
  await cdp.waitFor(`!document.querySelector('.dict-panel')`, 5000)
  await cdp.evaluate(`(async () => {
    const view = document.querySelector('foliate-view')
    await view.goTo(1)
  })()`)
  await cdp.waitFor(
    `(${VIEW_DOC}?.body?.innerText ?? '').includes('transient')`,
    10000
  )
  await sleep(350)
  await selectWord('transient')
  await cdp.waitFor(`document.querySelector('.sel-menu__item')`, 8000)
  await cdp.evaluate(`Array.from(document.querySelectorAll('.sel-menu__item')).find(b => b.textContent.includes('查词'))?.click()`)
  await cdp.waitFor(
    `/本书出现\\s*1\\s*次/.test(document.querySelector('.dict-panel__occ-label')?.textContent ?? '')`,
    15000
  )
  const transientInfo = await cdp.evaluate(`({
    label: document.querySelector('.dict-panel__occ-label')?.textContent?.trim(),
    after: document.querySelector('.dict-panel__occ-after')?.textContent?.trim(),
    tier: document.querySelector('.dict-panel__occ-tier')?.textContent?.trim(),
    tierAttr: document.querySelector('.dict-panel__occ-tier')?.getAttribute('data-occ-tier')
  })`)
  record(
    'item16',
    '过客词 transient：显示本书出现 1 次 + 后续不再出现 + 过客词徽标',
    transientInfo.label === '本书出现 1 次' &&
      transientInfo.after?.includes('后续不再出现') &&
      transientInfo.tier === '过客词' &&
      transientInfo.tierAttr === 'transient',
    transientInfo
  )

  // ---- 获取 Book A 中 "ephemeral" 与 Book B 中 "ephemeral" 的真实 CFI，并构造跨书卡 + 今日阅读时长 ----
  await cdp.pressKey('Escape', 'Escape')
  await cdp.evaluate(`document.querySelector('.reader__back')?.click()`)
  await cdp.waitFor(`document.querySelector('.library')`, 15000)

  // 从两本书直接拿到真实 CFI（用 foliate 计算每本书对应段落 CFI 后调 window.api.review.create）
  const createCardAtBook = async (bookId, targetWord, gloss, chapterLabel) => {
    await cdp.waitFor(`!document.querySelector('.book-closing') && !document.querySelector('.book-opening')`, 15000)
    await cdp.evaluate(`document.querySelector('.book-card[data-book-id="' + ${JSON.stringify(bookId)} + '"] .book-card__open')?.click()`)
    await waitReaderReady()
    await cdp.evaluate(`(async () => {
      const view = document.querySelector('foliate-view')
      await view?.goTo?.(0)
    })()`)
    await cdp.waitFor(
      `(${VIEW_DOC}?.body?.innerText ?? '').toLowerCase().includes(${JSON.stringify(targetWord)}.toLowerCase())`,
      15000
    )
    const created = await cdp.evaluate(`(async () => {
      const view = document.querySelector('foliate-view')
      const doc = ${VIEW_DOC}
      const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
      let node
      const re = new RegExp('\\\\b' + ${JSON.stringify(targetWord)} + '\\\\b', 'i')
      while ((node = walker.nextNode())) {
        const m = re.exec(node.data)
        if (!m) continue
        const p = node.parentElement?.closest('p') ?? node.parentElement
        const sentence = (p?.textContent ?? '').trim()
        const r = doc.createRange()
        r.selectNodeContents(p)
        const cfi = view.getCFI(0, r)
        const hitStart = sentence.toLowerCase().indexOf(${JSON.stringify(targetWord)}.toLowerCase())
        return await window.api.review.create({
          kind: 'word',
          surface: m[0],
          lemma: ${JSON.stringify(targetWord)}.toLowerCase(),
          gloss: ${JSON.stringify(gloss)},
          context: sentence,
          contextTranslation: sentence.includes('mist') ? '清晨薄雾笼罩了寂静的灯塔码头。' : '短暂的阳光温暖了海岸上每块潮湿的石头。',
          hitStart,
          hitEnd: hitStart + m[0].length,
          bookId: ${JSON.stringify(bookId)},
          cfi,
          chapterLabel: ${JSON.stringify(chapterLabel)},
          glossSource: 'user'
        })
      }
      return null
    })()`)
    await cdp.evaluate(`document.querySelector('.reader__back')?.click()`)
    await cdp.waitFor(`document.querySelector('.library')`, 15000)
    return created
  }

  const cardA = await createCardAtBook(imported.a.bookId, 'ephemeral', '转瞬即逝的', 'Chapter 1 Harbor')
  const cardB = await createCardAtBook(imported.b.bookId, 'ephemeral', '短暂的（新书）', 'Chapter 1 Coast')
  record('setup', '在书 A 与书 B 分别创建同词卡 ephemeral', Boolean(cardA?.card?.id && cardB?.card?.id), {
    cardA: cardA?.card?.id,
    cardB: cardB?.card?.id
  })

  // 记录一段今日 125 秒的阅读会话到 book-a（给 #13 复盘卡片验证真实汇总）
  const now = Date.now()
  await cdp.evaluate(`window.api.readingTime.record({
    sessionId: 'opt-v2-test-session',
    bookId: ${JSON.stringify(imported.a.bookId)},
    startedAt: ${now - 125000},
    endedAt: ${now},
    durationSeconds: 125
  })`)

  // 调整 SQLite：
  // 1) 让 book-b 的 last_opened_at 更新为更大值（近期在读），book-a 较早
  // 2) cardA 设 reps = 1 且立刻到期；cardB 推迟到明天，确保本次只抽到 cardA 并观察其是否跨书轮换到 book-b 语境！
  const db = new DatabaseSync(join(PROFILE, 'glide.db'))
  db.exec('PRAGMA busy_timeout = 5000')
  db.prepare('UPDATE books SET last_opened_at = ? WHERE id = ?').run(now - 600_000, imported.a.bookId)
  db.prepare('UPDATE books SET last_opened_at = ? WHERE id = ?').run(now + 10_000, imported.b.bookId)
  db.prepare('UPDATE cards_srs SET reps = 1, due = ? WHERE card_id = ?').run(now - 60_000, cardA.card.id)
  db.prepare('UPDATE cards_srs SET due = ? WHERE card_id = ?').run(now + 86_400_000, cardB.card.id)
  db.close()

  // ---- 进入复习页验证 #11 跨书语境轮换 ----
  await cdp.evaluate(`document.querySelector('[data-nav="review"], .library__review-btn')?.click()`)
  await cdp.waitFor(`document.querySelector('.route--review.is-active .review-card')`, 15000)

  const rotatedFront = await cdp.evaluate(`({
    surface: document.querySelector('.review-card__hit')?.textContent?.trim(),
    context: document.querySelector('.review-card__context')?.textContent?.trim()
  })`)
  record(
    'item11',
    '第 2 次复习 cardA 时自动轮换为近期在读书 book-b 的新原句',
    rotatedFront.surface === 'ephemeral' &&
      rotatedFront.context?.includes('The ephemeral sunlight warmed every wet stone'),
    rotatedFront
  )

  // 揭示答案并校验出处标签 +「回书中原位」按钮 (#9)
  await cdp.pressKey(' ', 'Space')
  await cdp.waitFor(`document.querySelector('[data-review-jump-book]')`, 8000)
  const revealedMeta = await cdp.evaluate(`({
    sourceText: document.querySelector('.review-card__source')?.textContent?.trim(),
    hasJumpBtn: Boolean(document.querySelector('[data-review-jump-book]'))
  })`)
  record(
    'item11',
    '轮换后的卡片出处胶囊也同步指向《Windy Coast / book-b》· 2 个语境',
    (revealedMeta.sourceText?.includes('Windy Coast') || revealedMeta.sourceText?.includes('book-b')) &&
      revealedMeta.sourceText?.includes('2 个语境'),
    revealedMeta
  )

  // 点击「回书中原位」→ 应直接打开 book-b 并设置 CSS Custom Highlight「glide-occurrence」
  await cdp.evaluate(`document.querySelector('[data-review-jump-book]')?.click()`)
  await waitReaderReady()
  await cdp.waitFor(`(() => {
    const doc = ${VIEW_DOC}
    const h = doc?.defaultView?.CSS?.highlights?.get('glide-occurrence')
    return Boolean(h && h.size > 0 && (doc.body.textContent ?? '').includes('ephemeral sunlight'))
  })()`, 12000)
  const jumpBackFromReviewInfo = await cdp.evaluate(`(() => {
    const doc = ${VIEW_DOC}
    const hl = doc?.defaultView?.CSS?.highlights?.get('glide-occurrence')
    const first = hl ? hl.values().next().value : null
    return {
      title: document.querySelector('.reader__title')?.textContent?.trim(),
      backBtn: document.querySelector('.reader__back')?.textContent?.trim(),
      highlightSize: hl?.size ?? 0,
      highlightText: first?.toString?.() ?? null
    }
  })()`)
  record(
    'item9',
    '复习卡点击「回书中原位」跳回原书对应句并临时高亮',
    (jumpBackFromReviewInfo.title === 'Windy Coast' || jumpBackFromReviewInfo.title === 'book-b') &&
      jumpBackFromReviewInfo.backBtn?.includes('返回复习') &&
      jumpBackFromReviewInfo.highlightSize > 0 &&
      jumpBackFromReviewInfo.highlightText?.toLowerCase() === 'ephemeral',
    jumpBackFromReviewInfo
  )

  // 点「返回复习」回到复习页
  await cdp.evaluate(`document.querySelector('.reader__back')?.click()`)
  await cdp.waitFor(`document.querySelector('.route--review.is-active .review-card')`, 15000)

  // 完成当前复习卡片，检查 #13 完成态小复盘卡片
  // 卡片重置到 front；等 300ms 过防连击后按 2 揭示 → 再等 300ms 按 Space 通过
  for (let round = 0; round < 5; round += 1) {
    const hasCard = await cdp.evaluate(`Boolean(document.querySelector('.review-card'))`)
    if (!hasCard) break
    await sleep(340)
    await cdp.pressKey(' ', 'Space')
    await sleep(380)
    await cdp.pressKey(' ', 'Space')
    await sleep(450)
  }
  await cdp.waitFor(`document.querySelector('[data-review-today-recap]')`, 15000)
  const recap = await cdp.evaluate(`Array.from(document.querySelectorAll('[data-review-today-recap] .review__recap-item')).map(el => ({
    label: el.querySelector('.review__recap-label')?.textContent?.trim(),
    value: el.querySelector('.review__recap-value')?.textContent?.trim()
  }))`)
  record(
    'item13',
    '完成当日复习队列后出现今日学习小复盘卡片（新收词 / 已复习 / 阅读时长）',
    recap.length === 3 &&
      recap.some((x) => x.label === '今日新收词' && x.value === '2 张') &&
      recap.some((x) => x.label === '今日已复习' && x.value === '1 张') &&
      recap.some((x) => x.label === '今日阅读时长' && x.value?.includes('2 分')),
    recap
  )

  // ---- 测试 #14（复习库导出 UI + CSV/TSV/Markdown 导出）与 #9（全部卡片详情页回书中原位）----
  await cdp.evaluate(`document.querySelector('[data-review-catalog-entry]')?.click()`)
  await cdp.waitFor(`document.querySelector('.catalog__row')`, 15000)

  // 打开导出弹窗检查 UI 选项
  await cdp.evaluate(`document.querySelector('[data-catalog-export]')?.click()`)
  await cdp.waitFor(`document.querySelector('[data-review-export-modal]')`, 8000)
  const exportUi = await cdp.evaluate(`({
    formats: Array.from(document.querySelectorAll('[data-export-format]')).map(el => el.getAttribute('data-export-format')),
    scopes: Array.from(document.querySelectorAll('[data-export-scope]')).map(el => el.getAttribute('data-export-scope'))
  })`)
  record(
    'item14',
    '全部卡片「导出」弹窗包含 CSV / TSV / Markdown 与范围选择',
    exportUi.formats.join(',') === 'csv,tsv,markdown' && exportUi.scopes.includes('all'),
    exportUi
  )
  await cdp.pressKey('Escape', 'Escape')
  await cdp.waitFor(`!document.querySelector('[data-review-export-modal]')`, 5000)

  // 通过 IPC 导出 CSV / TSV / Markdown 到临时目录校验真实输出文件
  const csvOut = join(OUT, 'review-export.csv')
  const tsvOut = join(OUT, 'review-export.tsv')
  const mdOut = join(OUT, 'review-export.md')
  const exportRes = await cdp.evaluate(`(async () => {
    const rCsv = await window.api.review.exportCards({ format: 'csv', scope: 'all' }, ${JSON.stringify(csvOut)})
    const rTsv = await window.api.review.exportCards({ format: 'tsv', scope: 'all' }, ${JSON.stringify(tsvOut)})
    const rMd = await window.api.review.exportCards({ format: 'markdown', scope: 'all' }, ${JSON.stringify(mdOut)})
    return { rCsv, rTsv, rMd }
  })()`)
  const csvFile = existsSync(csvOut) ? readFileSync(csvOut, 'utf8') : ''
  const tsvFile = existsSync(tsvOut) ? readFileSync(tsvOut, 'utf8') : ''
  const mdFile = existsSync(mdOut) ? readFileSync(mdOut, 'utf8') : ''
  record(
    'item14',
    'IPC review.exportCards 成功写出 CSV / TSV / Markdown 且字段完整',
    exportRes?.rCsv?.count === 2 &&
      exportRes?.rTsv?.count === 2 &&
      exportRes?.rMd?.count === 2 &&
      csvFile.includes('ephemeral') &&
      (csvFile.includes('Harbor Tales') || csvFile.includes('book-a')) &&
      tsvFile.includes('\t') &&
      mdFile.includes('# 复习卡片导出'),
    exportRes
  )

  // 展开「全部卡片」首行，点「回书中原位」再测一次 (#9)
  await cdp.evaluate(`document.querySelector('.catalog__row')?.click()`)
  await cdp.waitFor(`document.querySelector('[data-catalog-jump-book]')`, 8000)
  await cdp.evaluate(`document.querySelector('[data-catalog-jump-book]')?.click()`)
  await waitReaderReady()
  await cdp.waitFor(`(() => {
    const doc = ${VIEW_DOC}
    const h = doc?.defaultView?.CSS?.highlights?.get('glide-occurrence')
    return Boolean(h && h.size > 0)
  })()`, 12000)
  const catalogJumpOk = await cdp.evaluate(`(() => {
    const doc = ${VIEW_DOC}
    const hl = doc?.defaultView?.CSS?.highlights?.get('glide-occurrence')
    const first = hl ? hl.values().next().value : null
    return {
      title: document.querySelector('.reader__title')?.textContent?.trim(),
      highlightSize: hl?.size ?? 0,
      highlightText: first?.toString?.() ?? null
    }
  })()`)
  record(
    'item9',
    '全部卡片详情点击「回书中原位」也能准确跳回原书高亮定位',
    catalogJumpOk.highlightSize > 0 && catalogJumpOk.highlightText?.toLowerCase() === 'ephemeral',
    catalogJumpOk
  )

  record('runtime', '运行期无未捕获页面异常', pageExceptions.length === 0, pageExceptions)
} finally {
  try {
    cdp?.close()
  } catch {
    /* ignore */
  }
  try {
    child.kill()
  } catch {
    /* ignore */
  }
}

const passed = steps.filter((s) => s.ok).length
const failed = steps.filter((s) => !s.ok).length
console.log(`\n==== opt-v2-smoke: ${passed}/${steps.length} PASS (${failed} FAIL) ====`)
if (failed > 0) process.exit(1)
