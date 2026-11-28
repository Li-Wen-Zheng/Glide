// M3 端到端：Ctrl+点击 → 收藏 → 生词本增改查 → CSV 导出 → 复习评分 → 去原文
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const CDP_PORT = Number(process.env.CDP_PORT ?? 9222)
const OUT = join(ROOT, '.tmp')
const CSV_PATH = join(OUT, 'm3-export.csv')
const KEY = process.env.AYREADER_TEST_KEY
mkdirSync(OUT, { recursive: true })

const steps = []
const record = (name, ok, detail) => {
  steps.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail).slice(0, 400)}`)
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

const CLICK_PARAGRAPH = `(() => {
  const view = document.querySelector('foliate-view')
  const doc = view.renderer.getContents()[0]?.doc
  const p = Array.from(doc?.querySelectorAll('p') ?? []).find(el => (el.innerText || '').trim().length > 30)
  if (!p) return { ok: false }
  const rect = p.getBoundingClientRect()
  const x = rect.left + Math.max(10, rect.width * 0.5)
  const y = rect.top + Math.min(rect.height - 3, Math.max(5, rect.height * 0.5))
  const fire = (type) => p.dispatchEvent(new doc.defaultView.MouseEvent(type, {
    bubbles: true, cancelable: true, shiftKey: true, button: 0,
    clientX: x, clientY: y, view: doc.defaultView
  }))
  fire('mousedown')
  fire('click')
  return { ok: true }
})()`

const ASK_AI = `(() => {
  const item = Array.from(document.querySelectorAll('.sel-menu__item')).find(b => b.textContent.includes('问 AI'))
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

  // 清空生词本，保证可重复
  const cleared = await evaluate(`(async () => {
    const list = await window.api.vocab.list()
    for (const w of list) await window.api.vocab.remove(w.id)
    return list.length
  })()`)
  record('清理历史生词', true, { cleared })

  if (!KEY) throw new Error('缺少 AYREADER_TEST_KEY')
  // 确保 AI 已配置（沿用已有 Key 时不会覆盖）
  const cfg = await evaluate(`window.api.ai.getConfig()`)
  if (!cfg.hasKey) {
    await evaluate(`window.api.ai.saveConfig({ baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', thinking: false, apiKey: ${JSON.stringify(KEY)} })`)
  }
  record('AI 已配置', (await evaluate(`window.api.ai.getConfig()`)).hasKey === true)

  // 打开一本书并跳到正文
  const opened = await evaluate(`(async () => {
    const books = await window.api.books.list()
    if (!books.length) return { ok: false, reason: 'no books' }
    const b = [...books].sort((a, b) => b.addedAt - a.addedAt)[0]
    const cards = Array.from(document.querySelectorAll('.book-card'))
    const card = cards.find(c => c.querySelector('.book-card__title')?.textContent === b.title) ?? cards[0]
    card.querySelector('.book-card__open').click()
    return { ok: true, title: b.title }
  })()`)
  record('打开书籍', opened.ok === true, opened)
  await evaluate(waitFor(`document.querySelector('foliate-view') && !document.querySelector('.reader__overlay')`, 30000))
  await evaluate(`document.querySelector('foliate-view').goToFraction(0.3)`)
  await sleep(2200)

  // ---- 1. Ctrl+点击 → 收藏 ----
  await evaluate(CLICK_PARAGRAPH)
  await evaluate(waitFor(`document.querySelector('.sel-menu')`, 8000))
  await evaluate(ASK_AI)
  await evaluate(waitFor(`document.querySelector('.ai-panel')`, 8000))
  const answerDone = await evaluate(`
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
  record('AI 回答完成', answerDone === 'ok', answerDone)

  const selection = await evaluate(`document.querySelector('.ai-panel__selection')?.textContent ?? ''`)
  await evaluate(`Array.from(document.querySelectorAll('.ai-panel__footer .btn')).find(b => /收藏/.test(b.textContent)).click()`)
  const collected = await evaluate(waitFor(`/已收藏|已在生词本/.test(document.querySelector('.ai-panel__footer')?.textContent ?? '')`, 10000))
  record('点击收藏成功', collected === 'ok')
  await shot('m3-1-collected.png')

  const stored = await evaluate(`window.api.vocab.list()`)
  record('生词本里能查到这条', stored.length === 1 && stored[0].term === selection.trim(), {
    count: stored.length,
    term: stored[0]?.term?.slice(0, 60),
    definition: stored[0]?.definition?.slice(0, 60),
    bookTitle: stored[0]?.bookTitle,
    hasCfi: !!stored[0]?.cfi,
    hasNote: !!stored[0]?.note
  })
  record('释义来自 AI 翻译、带书名与 CFI', !!stored[0]?.definition && !!stored[0]?.bookTitle && !!stored[0]?.cfi, {
    definition: stored[0]?.definition?.slice(0, 40)
  })
  // 释义必须是"翻译"那一句，而不是整篇答案
  const definition = stored[0]?.definition ?? ''
  record(
    '释义是纯翻译文本（不是整篇 Markdown）',
    definition.length > 0 && !definition.includes('**') && !definition.includes('结构分析'),
    { definition: definition.slice(0, 80) }
  )

  // 关闭面板 → 回书库 → 生词本
  await evaluate(`Array.from(document.querySelectorAll('.ai-panel__header .btn')).find(b => b.textContent.includes('关闭')).click()`)
  await sleep(400)
  await evaluate(`Array.from(document.querySelectorAll('.reader__bar .btn')).find(b => b.textContent.includes('书库')).click()`)
  await sleep(1200)
  await evaluate(`Array.from(document.querySelectorAll('.library__header-actions .btn')).find(b => b.textContent.includes('生词本')).click()`)
  await evaluate(waitFor(`document.querySelector('.vocab-item')`, 8000))
  record('生词本页显示条目', (await evaluate(`document.querySelectorAll('.vocab-item').length`)) === 1)
  await shot('m3-2-vocab.png')

  // ---- 2. 搜索 ----
  const searchHit = await evaluate(`(() => {
    const input = document.querySelector('.vocab__search')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, ${JSON.stringify(selection.trim().slice(0, 8))})
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
  await sleep(800)
  record('按内容搜索命中', searchHit && (await evaluate(`document.querySelectorAll('.vocab-item').length`)) === 1)
  await evaluate(`(() => {
    const input = document.querySelector('.vocab__search')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, '')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await sleep(500)

  // ---- 3. 改释义 ----
  await evaluate(`Array.from(document.querySelectorAll('.vocab-item__actions .btn')).find(b => b.textContent.includes('改释义')).click()`)
  await sleep(400)
  await evaluate(`(() => {
    const ta = document.querySelector('.vocab-item__textarea')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    setter.call(ta, '手动改过的释义')
    ta.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await evaluate(`Array.from(document.querySelectorAll('.vocab-item__edit-actions .btn')).find(b => b.textContent.trim() === '保存').click()`)
  await sleep(900)
  const edited = await evaluate(`(async () => (await window.api.vocab.list())[0]?.definition)()`)
  record('编辑释义并保存', edited === '手动改过的释义', { edited })

  // ---- 4. 导出 CSV ----
  if (existsSync(CSV_PATH)) rmSync(CSV_PATH)
  const exported = await evaluate(`window.api.vocab.exportCsv(${JSON.stringify(CSV_PATH)})`)
  await sleep(300)
  const csvOk = existsSync(CSV_PATH)
  const csvText = csvOk ? readFileSync(CSV_PATH, 'utf8') : ''
  const hasBom = csvText.charCodeAt(0) === 0xfeff
  record('导出 CSV 且带 BOM（Excel 中文不乱码）', csvOk && hasBom && csvText.includes('内容,释义'), {
    path: exported.path,
    count: exported.count,
    bom: hasBom,
    head: csvText.slice(0, 40)
  })
  record('CSV 里含手动改过的释义', csvText.includes('手动改过的释义'))

  // ---- 5. 复习 ----
  await evaluate(`Array.from(document.querySelectorAll('.vocab__header .btn')).find(b => b.textContent.includes('书库')).click()`)
  await sleep(1000)
  await evaluate(`Array.from(document.querySelectorAll('.library__header-actions .btn')).find(b => b.textContent.includes('复习')).click()`)
  const reviewReady = await evaluate(waitFor(`document.querySelector('.review-card') || document.querySelector('.review__done-title')`, 10000))
  record('复习页打开', reviewReady === 'ok')
  const hasCard = (await evaluate(`!!document.querySelector('.review-card')`)) === true
  record('今日队列里有刚收藏的卡', hasCard)
  await shot('m3-3-review-front.png')

  await evaluate(`Array.from(document.querySelectorAll('.review__flip .btn')).find(b => b.textContent.includes('显示答案')).click()`)
  await sleep(500)
  const backShown = await evaluate(`!!document.querySelector('.review-card__definition')`)
  const ratingButtons = await evaluate(`document.querySelectorAll('.review__rating').length`)
  record('翻面显示释义并出现四档评分', backShown === true && ratingButtons === 4, {
    backShown,
    ratingButtons
  })
  await shot('m3-4-review-back.png')

  await evaluate(`Array.from(document.querySelectorAll('.review__rating')).find(b => b.textContent.includes('记得')).click()`)
  await sleep(1500)

  const statsAfter = await evaluate(`window.api.review.stats()`)
  const wordAfter = await evaluate(`(async () => (await window.api.vocab.list())[0])()`)
  record('评分后写入复习记录', statsAfter.reviewedToday >= 1 && wordAfter.reps >= 1, {
    reviewedToday: statsAfter.reviewedToday,
    reps: wordAfter.reps,
    dueAt: wordAfter.dueAt
  })

  // ---- 6. 去原文 ----
  await evaluate(`Array.from(document.querySelectorAll('.review__header .btn')).find(b => b.textContent.includes('书库')).click()`)
  await sleep(900)
  await evaluate(`Array.from(document.querySelectorAll('.library__header-actions .btn')).find(b => b.textContent.includes('生词本')).click()`)
  await evaluate(waitFor(`document.querySelector('.vocab-item')`, 8000))
  await evaluate(`Array.from(document.querySelectorAll('.vocab-item__actions .btn')).find(b => b.textContent.includes('去原文')).click()`)
  const jumpBack = await evaluate(waitFor(`document.querySelector('foliate-view') && !document.querySelector('.reader__overlay')`, 25000))
  const percent = await evaluate(`document.querySelector('.reader__percent')?.textContent ?? ''`)
  record('从生词本跳回原文', jumpBack === 'ok', { percent })
  await shot('m3-5-jump-back.png')

  record('无未捕获异常', exceptions.length === 0, exceptions.slice(0, 3))
} catch (error) {
  record('执行异常', false, String(error))
  try {
    await shot('m3-error.png')
  } catch {
    // 截图失败不掩盖原始错误
  }
} finally {
  const failed = steps.filter((s) => !s.ok)
  writeFileSync(join(OUT, 'm3-result.json'), JSON.stringify({ steps, exceptions, failed: failed.length }, null, 2))
  console.log(`\n==== ${steps.length - failed.length}/${steps.length} passed ====`)
  ws.close()
  process.exit(failed.length ? 1 : 0)
}
