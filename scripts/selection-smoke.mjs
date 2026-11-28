// 划词交互端到端：悬停选词 → Shift 整段 → 点击菜单 → 查词典 → 问 AI → 收藏 → 改修饰键
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const CDP_PORT = Number(process.env.CDP_PORT ?? 9222)
const OUT = join(ROOT, '.tmp')
mkdirSync(OUT, { recursive: true })

const steps = []
const record = (name, ok, detail) => {
  steps.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail).slice(0, 300)}`)
}

const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => ws.addEventListener('open', r, { once: true }))

let seq = 0
const pending = new Map()
const exceptions = []
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id)
    pending.delete(m.id)
    m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result)
    return
  }
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push(m.params.exceptionDetails.exception?.description?.split('\n')[0] ?? m.params.exceptionDetails.text)
  }
})
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
  return r.result.value
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const shot = async (name) => {
  const s = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(OUT, name), Buffer.from(s.data, 'base64'))
}
const waitFor = (expr, timeout = 20000) => `
  new Promise((resolve) => {
    const t0 = Date.now()
    const tick = () => {
      let ok = false
      try { ok = !!(${expr}) } catch (e) { ok = false }
      if (ok) return resolve('ok')
      if (Date.now() - t0 > ${timeout}) return resolve('timeout')
      setTimeout(tick, 200)
    }
    tick()
  })
`

/** 在书页里找一个单词的位置，返回坐标；后续用同一坐标做悬停/点击 */
const FIND_WORD = `(() => {
  const view = document.querySelector('foliate-view')
  const doc = view.renderer.getContents()[0]?.doc
  if (!doc) return { ok: false, reason: 'no doc' }
  const p = Array.from(doc.querySelectorAll('p')).find(el => (el.textContent || '').trim().length > 120)
  if (!p) return { ok: false, reason: 'no paragraph' }
  const walker = doc.createTreeWalker(p, (doc.defaultView).NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.data
    const m = text.match(/[A-Za-z]{4,}/)
    if (!m) continue
    const range = doc.createRange()
    range.setStart(node, m.index)
    range.setEnd(node, m.index + m[0].length)
    const rect = range.getBoundingClientRect()
    if (rect.width < 2 || rect.height < 2) continue
    return {
      ok: true,
      word: m[0],
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      paragraphLen: (p.textContent || '').trim().length
    }
  }
  return { ok: false, reason: 'no word' }
})()`

const dispatchAt = (type, x, y, extra = '') => `(() => {
  const view = document.querySelector('foliate-view')
  const doc = view.renderer.getContents()[0].doc
  const el = doc.elementFromPoint(${x}, ${y}) || doc.body
  el.dispatchEvent(new doc.defaultView.MouseEvent('${type}', {
    bubbles: true, cancelable: true, clientX: ${x}, clientY: ${y}, button: 0, view: doc.defaultView ${extra}
  }))
  return true
})()`

const readHighlight = (name) => `(() => {
  const view = document.querySelector('foliate-view')
  const win = view.renderer.getContents()[0]?.doc?.defaultView
  const hl = win?.CSS?.highlights?.get(${JSON.stringify(name)})
  if (!hl) return null
  const first = [...hl][0]
  return first ? first.toString() : null
})()`

try {
  await send('Page.enable')
  await send('Runtime.enable')

  await send('Page.reload')
  await sleep(3000)
  record('回到书库', (await evaluate(waitFor(`document.querySelector('.library')`, 15000))) === 'ok')

  // 清空生词本，保证"加入生词本"这条断言可重复
  const cleared = await evaluate(`(async () => {
    const list = await window.api.vocab.list()
    for (const w of list) await window.api.vocab.remove(w.id)
    return list.length
  })()`)
  record('清理历史生词', true, { cleared })

  // 打开最近的一本书
  await evaluate(`(() => {
    const cards = Array.from(document.querySelectorAll('.book-card'))
    cards[0]?.querySelector('.book-card__open').click()
  })()`)
  await evaluate(waitFor(`document.querySelector('foliate-view') && !document.querySelector('.reader__overlay')`, 30000))
  await evaluate(`document.querySelector('foliate-view').goToFraction(0.3)`)
  await sleep(2200)

  const spot = await evaluate(FIND_WORD)
  record('找到可悬停的单词', spot.ok === true, spot)

  // ---- 1. 悬停选词 ----
  await evaluate(dispatchAt('mousemove', spot.x, spot.y))
  await sleep(400)
  const hovered = await evaluate(readHighlight('ayreader-hover'))
  record('悬停时该词被高亮', typeof hovered === 'string' && hovered.toLowerCase() === spot.word.toLowerCase(), {
    hovered,
    expected: spot.word
  })
  await shot('sel-1-hover.png')

  // ---- 2. 按住 Shift 悬停 = 整段 ----
  await evaluate(dispatchAt('mousemove', spot.x, spot.y, ', shiftKey: true'))
  await sleep(400)
  const blockText = await evaluate(readHighlight('ayreader-hover-block'))
  const hoverAfterShift = await evaluate(readHighlight('ayreader-hover'))
  record(
    '按住 Shift 时高亮扩到整段',
    typeof blockText === 'string' && blockText.length > spot.paragraphLen * 0.8 && !hoverAfterShift,
    { blockLen: blockText?.length ?? 0, paragraphLen: spot.paragraphLen, wordStillHighlighted: hoverAfterShift }
  )
  await shot('sel-2-shift-block.png')

  // ---- 3. 点击出菜单 ----
  await evaluate(dispatchAt('mousedown', spot.x, spot.y))
  await evaluate(dispatchAt('click', spot.x, spot.y))
  const menuOpen = await evaluate(waitFor(`document.querySelector('.sel-menu')`, 6000))
  const menuItems = await evaluate(
    `Array.from(document.querySelectorAll('.sel-menu__item')).map(b => b.textContent.trim())`
  )
  record('点击弹出菜单且含五项', menuOpen === 'ok' && menuItems.length === 5, menuItems)
  await shot('sel-3-menu.png')

  // ---- 4. 查词典 ----
  await evaluate(
    `Array.from(document.querySelectorAll('.sel-menu__item')).find(b => b.textContent.includes('查词典')).click()`
  )
  const dictOpen = await evaluate(waitFor(`document.querySelector('.dict-panel__entry')`, 15000))
  const entryChars = await evaluate(`(() => {
    const f = document.querySelector('.dict-panel__entry')
    return f?.contentDocument?.body?.innerText?.length ?? 0
  })()`)
  record('查词典打开且词条有内容', dictOpen === 'ok' && entryChars > 100, { chars: entryChars })
  await shot('sel-4-dict.png')
  await evaluate(`Array.from(document.querySelectorAll('.dict-panel__header .btn')).find(b => b.textContent.includes('关闭')).click()`)
  await sleep(500)

  // ---- 5. 加入生词本 ----
  const beforeCount = (await evaluate(`window.api.vocab.list()`)).length
  await evaluate(dispatchAt('mousedown', spot.x, spot.y))
  await evaluate(dispatchAt('click', spot.x, spot.y))
  await evaluate(waitFor(`document.querySelector('.sel-menu')`, 6000))
  await evaluate(
    `Array.from(document.querySelectorAll('.sel-menu__item')).find(b => b.textContent.includes('加入生词本')).click()`
  )
  await sleep(1500)
  const afterCount = (await evaluate(`window.api.vocab.list()`)).length
  const newest = await evaluate(`(async () => { const l = await window.api.vocab.list(); return l[0] })()`)
  record('加入生词本成功且释义来自词典', afterCount === beforeCount + 1 && !!newest?.definition, {
    before: beforeCount,
    after: afterCount,
    term: newest?.term,
    definition: newest?.definition?.slice(0, 60)
  })

  // ---- 6. 在阅读器设置里改修饰键，行为随之改变 ----
  await evaluate(
    `Array.from(document.querySelectorAll('.reader__actions .btn')).find(b => b.textContent.trim() === '设置').click()`
  )
  await evaluate(waitFor(`document.querySelector('.settings-modifiers')`, 8000))
  await evaluate(
    `Array.from(document.querySelectorAll('.settings-modifiers .btn')).find(b => b.textContent.trim() === 'Alt').click()`
  )
  await sleep(600)
  await evaluate(
    `Array.from(document.querySelectorAll('.modal__header .btn')).find(b => b.textContent.includes('关闭')).click()`
  )
  await sleep(800)

  const savedModifier = await evaluate(`window.api.settings.getInteraction()`)
  await evaluate(dispatchAt('mousemove', spot.x, spot.y))
  await sleep(400)
  const wordWithAltOff = await evaluate(readHighlight('ayreader-hover'))
  await evaluate(dispatchAt('mousemove', spot.x, spot.y, ', altKey: true'))
  await sleep(400)
  const blockWithAlt = await evaluate(readHighlight('ayreader-hover-block'))
  record(
    '在设置里改修饰键后立即生效',
    savedModifier.paragraphModifier === 'Alt' &&
      !!wordWithAltOff &&
      (blockWithAlt?.length ?? 0) > spot.paragraphLen * 0.8,
    { modifier: savedModifier.paragraphModifier, word: wordWithAltOff, blockLen: blockWithAlt?.length ?? 0 }
  )

  // 改回 Shift（同样走界面，保证后续用例按默认键操作）
  await evaluate(
    `Array.from(document.querySelectorAll('.reader__actions .btn')).find(b => b.textContent.trim() === '设置').click()`
  )
  await evaluate(waitFor(`document.querySelector('.settings-modifiers')`, 8000))
  await evaluate(
    `Array.from(document.querySelectorAll('.settings-modifiers .btn')).find(b => b.textContent.trim() === 'Shift').click()`
  )
  await sleep(400)
  await evaluate(
    `Array.from(document.querySelectorAll('.modal__header .btn')).find(b => b.textContent.includes('关闭')).click()`
  )
  await sleep(700)

  // ---- 7. 问 AI（词模式）----
  await evaluate(dispatchAt('mousedown', spot.x, spot.y))
  await evaluate(dispatchAt('click', spot.x, spot.y))
  await evaluate(waitFor(`document.querySelector('.sel-menu')`, 6000))
  await evaluate(
    `Array.from(document.querySelectorAll('.sel-menu__item')).find(b => b.textContent.includes('问 AI')).click()`
  )
  const aiOpen = await evaluate(waitFor(`document.querySelector('.ai-panel')`, 10000))
  const aiDone = await evaluate(`
    new Promise((resolve) => {
      const t0 = Date.now()
      const tick = () => {
        if (document.querySelector('.ai-error')) return resolve('error')
        if (document.querySelector('.ai-markdown') && !document.querySelector('.ai-caret')) return resolve('ok')
        if (Date.now() - t0 > 90000) return resolve('timeout')
        setTimeout(tick, 300)
      }
      tick()
    })
  `)
  const aiText = await evaluate(`document.querySelector('.ai-markdown')?.innerText ?? ''`)
  record('问 AI 使用词模式模板', aiOpen === 'ok' && aiDone === 'ok' && aiText.includes('在此处的意思'), {
    title: await evaluate(`document.querySelector('.ai-panel__title')?.textContent`),
    head: aiText.slice(0, 80).replace(/\n+/g, ' | ')
  })
  await shot('sel-5-ai-word.png')

  record('无未捕获异常', exceptions.length === 0, exceptions.slice(0, 3))
} catch (error) {
  record('执行异常', false, String(error))
  try {
    await shot('sel-error.png')
  } catch {
    // 截图失败不掩盖原始错误
  }
} finally {
  const failed = steps.filter((s) => !s.ok)
  writeFileSync(join(OUT, 'selection-result.json'), JSON.stringify({ steps, exceptions, failed: failed.length }, null, 2))
  console.log(`\n==== ${steps.length - failed.length}/${steps.length} passed ====`)
  ws.close()
  process.exit(failed.length ? 1 : 0)
}
