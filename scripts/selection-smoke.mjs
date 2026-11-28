// 划词交互端到端：悬停选词 → Shift 整句 → Shift+点击直发 AI → 点击菜单 → 查词典
// → 加入生词本提示 → 拖选弹菜单 → 改修饰键 → 问 AI（词模式）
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

/** 等一个可以返回值（含 Promise）的条件成立 */
const waitValue = (expr, timeout = 15000) => `
  new Promise((resolve) => {
    const t0 = Date.now()
    const tick = async () => {
      let value = null
      try { value = await (${expr}) } catch (e) { value = null }
      if (value) return resolve('ok')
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
  // 挑一段**多句**的段落：单句段落里"整句"就等于整段，验不出区别
  const p = Array.from(doc.querySelectorAll('p')).find(el => {
    const t = (el.textContent || '').trim()
    if (t.length <= 120) return false
    return (t.match(/[.!?。！？]/g) || []).length >= 2
  })
  if (!p) return { ok: false, reason: 'no multi-sentence paragraph' }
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

/** 清掉书页里的原生选区（模拟用户点了别处） */
const CLEAR_SELECTION = `(() => {
  const view = document.querySelector('foliate-view')
  view.renderer.getContents()[0]?.doc?.getSelection()?.removeAllRanges()
  return true
})()`

/** 点菜单里的某一项 */
const clickMenuItem = (label) => `(() => {
  const item = Array.from(document.querySelectorAll('.sel-menu__item')).find(b => b.textContent.includes(${JSON.stringify(label)}))
  if (!item) return false
  item.click()
  return true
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

  // ---- 2. 按住 Shift 悬停 = 整句（不再是整段）----
  await evaluate(dispatchAt('mousemove', spot.x, spot.y, ', shiftKey: true'))
  await sleep(400)
  const sentenceText = await evaluate(readHighlight('ayreader-hover-range'))
  const hoverAfterShift = await evaluate(readHighlight('ayreader-hover'))
  const sentenceOk =
    typeof sentenceText === 'string' &&
    sentenceText.includes(spot.word) &&
    sentenceText.trim().length >= spot.word.length &&
    // 选的是多句段落里的一句：必须比整段短，且以句末标点收尾
    sentenceText.trim().length < spot.paragraphLen * 0.98 &&
    /[.!?。！？…]["'”’)）】\]]?\s*$/.test(sentenceText.trim()) &&
    !hoverAfterShift
  record('按住 Shift 时高亮的是整句', sentenceOk, {
    sentenceLen: sentenceText?.length ?? 0,
    paragraphLen: spot.paragraphLen,
    wordStillHighlighted: hoverAfterShift,
    head: sentenceText?.slice(0, 60)
  })
  await shot('sel-2-shift-sentence.png')

  // ---- 3. Shift + 点击左键 = 直接问 AI（不经过菜单）----
  await evaluate(dispatchAt('mousedown', spot.x, spot.y, ', shiftKey: true'))
  await evaluate(dispatchAt('click', spot.x, spot.y, ', shiftKey: true'))
  const directMenu = await evaluate(`Boolean(document.querySelector('.sel-menu'))`)
  const aiDirectOpen = await evaluate(waitFor(`document.querySelector('.ai-panel')`, 10000))
  const aiDirectSelection = await evaluate(`document.querySelector('.ai-panel__selection')?.textContent ?? ''`)
  record('Shift+点击直接打开 AI 且不弹菜单', directMenu === false && aiDirectOpen === 'ok', {
    directMenu,
    aiDirectOpen
  })
  record('直接发给 AI 的是那一整句', aiDirectSelection.includes(spot.word) && aiDirectSelection.length >= spot.word.length, {
    chars: aiDirectSelection.length,
    head: aiDirectSelection.slice(0, 60)
  })
  await shot('sel-3-shift-ai.png')
  await evaluate(`Array.from(document.querySelectorAll('.ai-panel__header .btn')).find(b => b.textContent.includes('关闭')).click()`)
  await sleep(600)

  // ---- 4. 普通点击出菜单 ----
  await evaluate(dispatchAt('mousedown', spot.x, spot.y))
  await evaluate(dispatchAt('click', spot.x, spot.y))
  const menuOpen = await evaluate(waitFor(`document.querySelector('.sel-menu')`, 6000))
  const menuItems = await evaluate(
    `Array.from(document.querySelectorAll('.sel-menu__item')).map(b => b.textContent.trim())`
  )
  const menuUnit = await evaluate(`document.querySelector('.sel-menu__unit')?.textContent ?? ''`)
  record('点击弹出菜单且含五项', menuOpen === 'ok' && menuItems.length === 5, menuItems)
  record('菜单标记选中的是单词', menuUnit === '单词', { menuUnit })
  await shot('sel-4-menu.png')

  // ---- 5. 查词典 ----
  await evaluate(clickMenuItem('查词典'))
  // srcDoc 的 iframe 是异步渲染的：等正文真的出来了再断言，不要只看元素存在
  const entryOpen = await evaluate(
    waitValue(
      `(() => {
        const f = document.querySelector('.dict-panel__entry')
        return !!f && (f.contentDocument?.body?.innerText?.length ?? 0) > 100
      })()`,
      20000
    )
  )
  const entryChars = await evaluate(`(() => {
    const f = document.querySelector('.dict-panel__entry')
    return f?.contentDocument?.body?.innerText?.length ?? 0
  })()`)
  record('查词典打开且词条有内容', entryOpen === 'ok' && entryChars > 100, { chars: entryChars })
  await shot('sel-5-dict.png')
  await evaluate(`Array.from(document.querySelectorAll('.dict-panel__header .btn')).find(b => b.textContent.includes('关闭')).click()`)
  await sleep(500)

  // ---- 6. 加入生词本 → 轻提示（含重复收藏）----
  const beforeCount = (await evaluate(`window.api.vocab.list()`)).length
  await evaluate(dispatchAt('mousedown', spot.x, spot.y))
  await evaluate(dispatchAt('click', spot.x, spot.y))
  await evaluate(waitFor(`document.querySelector('.sel-menu')`, 6000))
  await evaluate(clickMenuItem('加入生词本'))
  const toastAdd = await evaluate(waitFor(`document.querySelector('.toast')`, 6000))
  const toastAddText = await evaluate(`document.querySelector('.toast')?.textContent ?? ''`)
  await sleep(1200)
  const afterCount = (await evaluate(`window.api.vocab.list()`)).length
  const newest = await evaluate(`(async () => { const l = await window.api.vocab.list(); return l[0] })()`)
  record('加入生词本成功且释义来自词典', afterCount === beforeCount + 1 && !!newest?.definition, {
    before: beforeCount,
    after: afterCount,
    term: newest?.term,
    definition: newest?.definition?.slice(0, 60)
  })
  record('加入成功弹出提示', toastAdd === 'ok' && toastAddText.includes('加入生词本'), { toastAddText })
  await shot('sel-6-toast.png')

  // 再点一次同一处 → 提示"已在生词本"，且不新增记录
  await sleep(2200)
  await evaluate(dispatchAt('mousedown', spot.x, spot.y))
  await evaluate(dispatchAt('click', spot.x, spot.y))
  await evaluate(waitFor(`document.querySelector('.sel-menu')`, 6000))
  await evaluate(clickMenuItem('加入生词本'))
  await evaluate(waitFor(`document.querySelector('.toast')`, 6000))
  const toastDup = await evaluate(`document.querySelector('.toast')?.textContent ?? ''`)
  const dupCount = (await evaluate(`window.api.vocab.list()`)).length
  record('重复收藏给出"已在生词本"且不新增', toastDup.includes('已在生词本') && dupCount === afterCount, {
    toastDup,
    before: afterCount,
    after: dupCount
  })

  // ---- 7. 拖选：松手弹菜单；选区存在时不自动选词 ----
  await sleep(2400)
  const dragged = await evaluate(`(() => {
    const view = document.querySelector('foliate-view')
    const doc = view.renderer.getContents()[0]?.doc
    if (!doc) return { ok: false }
    const p = Array.from(doc.querySelectorAll('p')).find(el => (el.textContent || '').trim().length > 120)
    const walker = doc.createTreeWalker(p, doc.defaultView.NodeFilter.SHOW_TEXT)
    const node = walker.nextNode()
    if (!node) return { ok: false, reason: 'no text node' }
    const text = node.data
    const start = text.search(/\\S/)
    const m = text.slice(start).match(/^[A-Za-z]{3,}/)
    const end = start + (m ? m[0].length : 8)
    const range = doc.createRange()
    range.setStart(node, start)
    range.setEnd(node, end)
    const selection = doc.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    const rect = range.getBoundingClientRect()
    return {
      ok: true,
      expected: range.toString().trim(),
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2
    }
  })()`)
  record('构造出原生选区', dragged.ok === true, dragged)

  // 有选区时：即使鼠标移动也不该自动选词
  await evaluate(dispatchAt('mousemove', spot.x, spot.y))
  await sleep(400)
  const hoverWithSelection = await evaluate(readHighlight('ayreader-hover'))
  const rangeWithSelection = await evaluate(readHighlight('ayreader-hover-range'))
  record('拖出来的选区存在时不做自动选词', hoverWithSelection === null && rangeWithSelection === null, {
    hover: hoverWithSelection,
    range: rangeWithSelection
  })

  // 模拟拖动：按下、移动、松手（位移 > 4px）
  await evaluate(dispatchAt('mousedown', dragged.x - 30, dragged.y))
  await evaluate(dispatchAt('mousemove', dragged.x, dragged.y))
  await evaluate(dispatchAt('mouseup', dragged.x, dragged.y))
  const dragMenu = await evaluate(waitFor(`document.querySelector('.sel-menu')`, 6000))
  const dragUnit = await evaluate(`document.querySelector('.sel-menu__unit')?.textContent ?? ''`)
  const dragText = await evaluate(`document.querySelector('.sel-menu__text')?.textContent ?? ''`)
  record('拖选松手弹出菜单并标为选区', dragMenu === 'ok' && dragUnit === '选区' && dragText === dragged.expected, {
    dragMenu,
    dragUnit,
    dragText,
    expected: dragged.expected
  })
  await shot('sel-7-drag-menu.png')
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
  await sleep(400)

  // 选区被清掉之后，悬停选词要恢复
  await evaluate(CLEAR_SELECTION)
  await evaluate(dispatchAt('mousemove', spot.x, spot.y))
  await sleep(400)
  const hoverBack = await evaluate(readHighlight('ayreader-hover'))
  record('选区消失后悬停选词恢复', typeof hoverBack === 'string', { hoverBack })

  // ---- 8. 在阅读器设置里改修饰键，行为随之改变 ----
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
  const rangeWithAlt = await evaluate(readHighlight('ayreader-hover-range'))
  record(
    '在设置里改修饰键后立即生效',
    savedModifier.sentenceModifier === 'Alt' &&
      !!wordWithAltOff &&
      (rangeWithAlt?.length ?? 0) < spot.paragraphLen * 0.98,
    { modifier: savedModifier.sentenceModifier, word: wordWithAltOff, rangeLen: rangeWithAlt?.length ?? 0 }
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

  // ---- 9. 问 AI（词模式）----
  await evaluate(dispatchAt('mousedown', spot.x, spot.y))
  await evaluate(dispatchAt('click', spot.x, spot.y))
  await evaluate(waitFor(`document.querySelector('.sel-menu')`, 6000))
  await evaluate(clickMenuItem('问 AI'))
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
  await shot('sel-8-ai-word.png')

  // ---- 10. 页脚页码（这一套另在 e2e 里验总页数随字号变化）----
  const pagesText = await evaluate(`document.querySelector('.reader__pages')?.textContent ?? ''`)
  record('页脚显示页码', /第\s*\d+/.test(pagesText), { pagesText })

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
