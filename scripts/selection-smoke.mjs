// 划词交互端到端：悬停选词（中心/词尾/词间空隙/段右侧留白）→ Shift 整句 → Shift+点击直发 AI
// → 点击菜单（5 项）→ 点空白关菜单 → 欧路查词 / 加入生词本 → 拖选弹菜单 → 改修饰键 → 问 AI（词模式）
// M11 起浮层统一「点空白关闭」：AI 面板 / 目录 / 排版都走同一条路径，下面 3c 覆盖 AI 这一支。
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

/**
 * 在书页里找一个单词的位置，以及两个探针点：
 *   - tail：词尾右 10% 附近（老实现会在这里滑到下一个词）
 *   - gap：词与下一个词之间的空隙（同一行、下一词文本不同）
 * 选词条件是"同一文本节点里后面还跟着同一行的另一个词"，这样 tail/gap 两条断言才有意义。
 */
const FIND_WORD = `(() => {
  const view = document.querySelector('foliate-view')
  const doc = view.renderer.getContents()[0]?.doc
  if (!doc) return { ok: false, reason: 'no doc' }
  const BLOCKS = 'p, li, blockquote, dd, figcaption, h1, h2, h3, h4, h5, h6'
  const rectOf = (node, start, end) => {
    const range = doc.createRange()
    range.setStart(node, start)
    range.setEnd(node, end)
    const rect = range.getBoundingClientRect()
    return rect.width > 2 && rect.height > 2 ? rect : null
  }
  // 挑一段**多句**的段落：单句段落里"整句"就等于整段，验不出区别
  const paragraphs = Array.from(doc.querySelectorAll('p')).filter((el) => {
    const t = (el.textContent || '').trim()
    if (t.length <= 120) return false
    return (t.match(/[.!?。！？]/g) || []).length >= 2
  })
  for (const p of paragraphs) {
    const walker = doc.createTreeWalker(p, doc.defaultView.NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.data
      const re = /[A-Za-z]{4,}/g
      let m
      while ((m = re.exec(text))) {
        const rect = rectOf(node, m.index, m.index + m[0].length)
        if (!rect) continue
        // 同一个文本节点里、同一行上紧跟在这个词后面的下一个词
        const next = text.slice(m.index + m[0].length).match(/^(\\s+)([A-Za-z]{4,})/)
        if (!next || next[2].toLowerCase() === m[0].toLowerCase()) continue
        const nextStart = m.index + m[0].length + next[1].length
        const nextRect = rectOf(node, nextStart, nextStart + next[2].length)
        if (!nextRect) continue
        if (Math.abs(nextRect.top - rect.top) > 4 || nextRect.left - rect.right < 2) continue
        const centerY = rect.top + rect.height / 2
        const x = rect.left + rect.width / 2
        // 探针点要真的落在当前可见的书页上，否则点到的是别处的元素
        const hit = doc.elementFromPoint(x, centerY)
        if (!hit || !hit.closest(BLOCKS)) continue
        return {
          ok: true,
          word: m[0],
          x,
          y: centerY,
          paragraphLen: (p.textContent || '').trim().length,
          tail: { x: rect.right - 1, y: centerY },
          gap: { x: (rect.right + nextRect.left) / 2, y: centerY, next: next[2] }
        }
      }
    }
  }
  return { ok: false, reason: 'no word with same-line next word' }
})()`

/**
 * 找一个"段落右侧留白"的探针点：段内最后一行文字结束之后、块级元素右边界之前的空白。
 *
 * 用块自身的 getClientRects（分页时一段可能被拆到多栏，所以按"片段"算），
 * 保证点在可见书页上、且 elementFromPoint 命中的仍是这个段落（不是别的块）。
 */
const FIND_BLANK = `(() => {
  const view = document.querySelector('foliate-view')
  const doc = view.renderer.getContents()[0]?.doc
  if (!doc) return { ok: false, reason: 'no doc' }
  const BLOCKS = 'p, li, blockquote, dd, figcaption, h1, h2, h3, h4, h5, h6'
  let best = null
  for (const p of doc.querySelectorAll('p')) {
    const frags = Array.from(p.getClientRects()).filter((r) => r.width > 120 && r.height > 20)
    if (!frags.length) continue
    const range = doc.createRange()
    range.selectNodeContents(p)
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 2 && r.height > 2)
    if (rects.length < 2) continue
    const lastTop = Math.max(...rects.map((r) => r.top))
    const line = rects.filter((r) => Math.abs(r.top - lastTop) < 6)
    const lineRight = Math.max(...line.map((r) => r.right))
    const frag = frags.find(
      (f) => lastTop >= f.top - 2 && lastTop <= f.bottom + 2 && lineRight <= f.right + 2
    )
    if (!frag) continue
    const gap = frag.right - lineRight
    // 留白至少 28px：探针点要在"字格容差 max(4px, 0.4 字高)"之外
    if (gap < 28) continue
    const x = lineRight + gap * 0.75
    const y = line[0].top + line[0].height / 2
    const hit = doc.elementFromPoint(x, y)
    if (!hit || hit.closest(BLOCKS) !== p) continue
    if (hit.closest('a[href]')) continue
    if (!best || gap > best.gap) {
      best = { ok: true, x, y, gap, lineRight, blockRight: frag.right, tag: p.tagName }
    }
  }
  return best ?? { ok: false, reason: 'no paragraph with right whitespace' }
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

/**
 * 读当前悬停高亮（词 / 整句）。
 *
 * M8 起悬停高亮不再是 CSS Custom Highlight（它不支持过渡，换词只能硬切），
 * 改成书页里的一层覆盖（.ayreader-hover-ink），文字记在 data-text 上。
 * 只认 data-live 的那一层：淡出中的旧层还留在 DOM 里。
 */
const readHover = (tone) => `(() => {
  const view = document.querySelector('foliate-view')
  const doc = view.renderer.getContents()[0]?.doc
  if (!doc) return null
  const layers = [...doc.querySelectorAll('.ayreader-hover-ink[data-live]')]
  const wantRange = ${JSON.stringify(tone)} === 'range'
  const hit = layers.find((l) => l.classList.contains('ayreader-hover-ink--range') === wantRange)
  return hit ? hit.getAttribute('data-text') ?? '' : null
})()`

/** 清掉书页里的原生选区（模拟用户点了别处） */
const CLEAR_SELECTION = `(() => {
  const view = document.querySelector('foliate-view')
  view.renderer.getContents()[0]?.doc?.getSelection()?.removeAllRanges()
  return true
})()`

/** 书页里墨迹选中层的行数：菜单/选区是否还留着看它 */
const INK_COUNT = `(() => {
  const view = document.querySelector('foliate-view')
  const doc = view?.renderer?.getContents?.()[0]?.doc
  return doc?.querySelectorAll('.ayreader-ink').length ?? 0
})()`

/** 点菜单里的某一项 */
const clickMenuItem = (label) => `(() => {
  const item = Array.from(document.querySelectorAll('.sel-menu__item')).find(b => b.textContent.includes(${JSON.stringify(label)}))
  if (!item) return false
  item.click()
  return true
})()`

/** 用户原来的修饰键设置：跑完要还原，别把用户设置改成 Shift */
let savedInteraction = null

try {
  await send('Page.enable')
  await send('Runtime.enable')

  await send('Page.reload')
  await sleep(3000)
  record('回到书库', (await evaluate(waitFor(`document.querySelector('.library')`, 15000))) === 'ok')

  /*
   * 这套用例按"默认修饰键 Shift"写。用户可能把设置改成了 Alt / Ctrl
   * （存的是真实数据库，不是测试专用库），那后面所有 Shift 断言都会假失败。
   * 这里先记下、临时改成 Shift，跑完在 finally 里还原。
   */
  savedInteraction = await evaluate(`window.api.settings.getInteraction()`)
  if (savedInteraction?.sentenceModifier !== 'Shift') {
    await evaluate(`window.api.settings.saveInteraction({ sentenceModifier: 'Shift' })`)
    record('临时把修饰键设为 Shift（跑完还原）', true, savedInteraction)
  }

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
  const hovered = await evaluate(readHover('word'))
  record('悬停时该词被高亮', typeof hovered === 'string' && hovered.toLowerCase() === spot.word.toLowerCase(), {
    hovered,
    expected: spot.word
  })
  await shot('sel-1-hover.png')

  // ---- 1b. 词尾右半：命中判定用的是"指针底下的字"，不是 caret 的最近间隙 ----
  // 老实现停在这里会滑到词后的间隙，wordAtOffset 向右一找就高亮下一个词
  await evaluate(dispatchAt('mousemove', spot.tail.x, spot.tail.y))
  await sleep(400)
  const tailHover = await evaluate(readHover('word'))
  record('词尾右 10% 的位置高亮仍是该词', typeof tailHover === 'string' && tailHover.toLowerCase() === spot.word.toLowerCase(), {
    hovered: tailHover,
    expected: spot.word,
    point: spot.tail
  })

  // ---- 1c. 词间空隙：高亮相邻两词之一（不能飘到更远的词，也不能没有） ----
  await evaluate(dispatchAt('mousemove', spot.gap.x, spot.gap.y))
  await sleep(400)
  const gapHover = await evaluate(readHover('word'))
  const gapExpected = [spot.word, spot.gap.next].map((word) => word.toLowerCase())
  record('词间空隙高亮相邻两词之一', typeof gapHover === 'string' && gapExpected.includes(gapHover.toLowerCase()), {
    hovered: gapHover,
    expected: gapExpected,
    point: spot.gap
  })

  // ---- 1d. 段右侧留白：没有高亮，点它也不该弹菜单 ----
  const blank = await evaluate(FIND_BLANK)
  record('找到段落右侧留白点', blank.ok === true, blank)
  await evaluate(dispatchAt('mousemove', blank.x, blank.y))
  await sleep(400)
  const blankWordHover = await evaluate(readHover('word'))
  const blankRangeHover = await evaluate(readHover('range'))
  record('段落右侧留白不出现悬停高亮', blankWordHover === null && blankRangeHover === null, {
    word: blankWordHover,
    range: blankRangeHover,
    point: { x: blank.x, y: blank.y }
  })
  // 按真实点击顺序按下/抬起：不弹菜单、不留墨迹，也要把 pointerDown 复位
  await evaluate(dispatchAt('mousedown', blank.x, blank.y))
  await evaluate(dispatchAt('click', blank.x, blank.y))
  await evaluate(dispatchAt('mouseup', blank.x, blank.y))
  await sleep(600)
  const blankMenu = await evaluate(`Boolean(document.querySelector('.sel-menu'))`)
  const blankInk = await evaluate(INK_COUNT)
  record('点段落右侧留白不弹菜单', blankMenu === false && blankInk === 0, {
    menu: blankMenu,
    ink: blankInk
  })
  await shot('sel-1b-blank.png')

  // ---- 2. 按住 Shift 悬停 = 整句（不再是整段）----
  await evaluate(dispatchAt('mousemove', spot.x, spot.y, ', shiftKey: true'))
  await sleep(400)
  const sentenceText = await evaluate(readHover('range'))
  const hoverAfterShift = await evaluate(readHover('word'))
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
  const inkCount = await evaluate(`(() => {
    const view = document.querySelector('foliate-view')
    const doc = view?.renderer?.getContents?.()[0]?.doc
    return doc?.querySelectorAll('.ayreader-ink span').length ?? 0
  })()`)
  record('Shift+点击后出现墨迹选中层', inkCount > 0, { inkCount })

  // ---- 3b. AI 弹窗：字号控件 + 弹窗里右键单词（M11）----
  const readPanelFont = `(() => {
    const panel = document.querySelector('.ai-panel')
    if (!panel) return null
    const cs = getComputedStyle(panel)
    return {
      value: Number(panel.querySelector('.ai-panel__font-value')?.textContent ?? 0),
      fs: cs.getPropertyValue('--ai-fs').trim(),
      fontSize: cs.fontSize
    }
  })()`
  const panelFontBefore = await evaluate(readPanelFont)
  await evaluate(`document.querySelectorAll('.ai-panel__font-btn')[1].click()`)
  await sleep(500)
  const panelFontAfter = await evaluate(readPanelFont)
  record(
    'AI 弹窗点 A+ 字号 +1 并作用到弹窗',
    panelFontBefore?.value > 0 &&
      panelFontAfter?.value === panelFontBefore.value + 1 &&
      panelFontAfter?.fs === `${panelFontAfter.value}px`,
    { before: panelFontBefore, after: panelFontAfter }
  )

  // 弹窗原文（选区那一句）里的一个英文单词：右键应该弹出同一个划词菜单
  const panelWord = await evaluate(`(() => {
    const box = document.querySelector('.ai-panel__selection')
    if (!box) return null
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const m = /[A-Za-z]{4,}/.exec(node.data)
      if (!m) continue
      const range = document.createRange()
      range.setStart(node, m.index)
      range.setEnd(node, m.index + m[0].length)
      const rect = range.getBoundingClientRect()
      if (!rect.width || !rect.height) continue
      return { word: m[0], x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    }
    return null
  })()`)
  await evaluate(`(() => {
    const hit = document.elementFromPoint(${panelWord?.x ?? 0}, ${panelWord?.y ?? 0})
    hit?.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: ${panelWord?.x ?? 0}, clientY: ${panelWord?.y ?? 0}
    }))
    return true
  })()`)
  const panelMenuOpen = await evaluate(waitFor(`document.querySelector('.sel-menu')`, 5000))
  const panelMenu = await evaluate(`(() => {
    const m = document.querySelector('.sel-menu')
    if (!m) return null
    return {
      unit: m.querySelector('.sel-menu__unit')?.textContent,
      text: m.querySelector('.sel-menu__text')?.textContent,
      items: Array.from(m.querySelectorAll('.sel-menu__item')).map((b) => b.textContent.replace(/\\s+/g, ' ').trim())
    }
  })()`)
  record(
    '弹窗里右键单词弹出划词菜单',
    panelMenuOpen === 'ok' &&
      panelMenu?.unit === '单词' &&
      panelMenu?.text === panelWord?.word &&
      panelMenu?.items.includes('高亮') &&
      panelMenu?.items.includes('笔记') &&
      panelMenu.items.length === 7,
    { expected: panelWord?.word, menu: panelMenu }
  )
  await shot('sel-3b-ai-word-menu.png')
  // 关菜单：点 AI 面板内部（菜单外、面板内），菜单收起但面板本身不能被"点空白关闭"误关
  await evaluate(
    `document.querySelector('.ai-panel__selection')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`
  )
  await sleep(300)
  for (let i = 0; i < panelFontAfter.value - panelFontBefore.value; i++) {
    await evaluate(`document.querySelectorAll('.ai-panel__font-btn')[0].click()`)
    await sleep(120)
  }
  await sleep(400)

  await evaluate(`Array.from(document.querySelectorAll('.ai-panel__header .btn')).find(b => b.textContent.includes('关闭')).click()`)
  await sleep(600)
  const inkAfter = await evaluate(`(() => {
    const view = document.querySelector('foliate-view')
    const doc = view?.renderer?.getContents?.()[0]?.doc
    return doc?.querySelectorAll('.ayreader-ink').length ?? 0
  })()`)
  record('关闭 AI 后墨迹层被清掉', inkAfter === 0, { inkAfter })

  // ---- 3c. AI 面板打开时点书页空白：面板收起、墨迹清空 ----
  //     先 Shift+点击重新打开一次 AI：上一步关面板时墨迹已经清掉，这次才能验证"点空白"确实清了墨迹
  await evaluate(dispatchAt('mousedown', spot.x, spot.y, ', shiftKey: true'))
  await evaluate(dispatchAt('click', spot.x, spot.y, ', shiftKey: true'))
  const aiReopened = await evaluate(waitFor(`document.querySelector('.ai-panel')`, 10000))
  const inkWithAi = await evaluate(INK_COUNT)
  // 点段落右侧留白（书页空白）：走 iframe 里 click 的"点空白"分支
  await evaluate(dispatchAt('mousedown', blank.x, blank.y))
  await evaluate(dispatchAt('click', blank.x, blank.y))
  await evaluate(dispatchAt('mouseup', blank.x, blank.y))
  await sleep(500)
  const aiAfterBlank = await evaluate(`Boolean(document.querySelector('.ai-panel'))`)
  const inkAfterAiBlank = await evaluate(INK_COUNT)
  record(
    'AI 面板打开时点书页空白：面板关闭且墨迹清空',
    aiReopened === 'ok' && inkWithAi > 0 && aiAfterBlank === false && inkAfterAiBlank === 0,
    { aiReopened, inkWithAi, aiAfterBlank, inkAfterAiBlank }
  )
  await shot('sel-3c-ai-blank-close.png')

  // ---- 4. 普通点击出菜单 ----
  await evaluate(dispatchAt('mousedown', spot.x, spot.y))
  await evaluate(dispatchAt('click', spot.x, spot.y))
  const menuOpen = await evaluate(waitFor(`document.querySelector('.sel-menu')`, 6000))
  const menuItems = await evaluate(
    `Array.from(document.querySelectorAll('.sel-menu__item')).map(b => b.textContent.trim())`
  )
  const menuUnit = await evaluate(`document.querySelector('.sel-menu__unit')?.textContent ?? ''`)
  // D51 起菜单多了「高亮 / 笔记」两项：仍要求原有五项都在，并新增这两项
  const requiredMenuItems = ['查词（欧路）', '加入生词本（欧路）', '问 AI', '高亮', '笔记', '复制', '朗读']
  record(
    '点击弹出菜单且含七项（含高亮/笔记）',
    menuOpen === 'ok' &&
      menuItems.length === requiredMenuItems.length &&
      requiredMenuItems.every((label) => menuItems.some((item) => item.includes(label))),
    menuItems
  )
  record('菜单标记选中的是单词', menuUnit === '单词', { menuUnit })
  await shot('sel-4-menu.png')

  // ---- 4b. 菜单开着时点书页空白：菜单和墨迹一起收起 ----
  const inkWithMenu = await evaluate(INK_COUNT)
  await evaluate(dispatchAt('mousedown', blank.x, blank.y))
  await evaluate(dispatchAt('click', blank.x, blank.y))
  await evaluate(dispatchAt('mouseup', blank.x, blank.y))
  await sleep(600)
  const menuAfterBlank = await evaluate(`Boolean(document.querySelector('.sel-menu'))`)
  const inkAfterBlank = await evaluate(INK_COUNT)
  record(
    '菜单开着时点书页空白：菜单消失且墨迹清空',
    inkWithMenu > 0 && menuAfterBlank === false && inkAfterBlank === 0,
    { inkWithMenu, menuAfterBlank, inkAfterBlank }
  )

  // 下一步还要用菜单：重新点词打开
  await evaluate(dispatchAt('mousedown', spot.x, spot.y))
  await evaluate(dispatchAt('click', spot.x, spot.y))
  await evaluate(dispatchAt('mouseup', spot.x, spot.y))
  await evaluate(waitFor(`document.querySelector('.sel-menu')`, 6000))

  // ---- 5. 欧路查词 ----
  // 装了欧路：只校验菜单项，绝不点击（点了会真的拉起外部程序）。
  // 没装欧路（浏览器预览/没安装的桌面机）：点一下应该复制单词并弹提示。
  const eudicInfo = await evaluate(`window.api.eudic.detect()`)
  const hasEudicItem = await evaluate(
    `Array.from(document.querySelectorAll('.sel-menu__item')).some(b => b.textContent.includes('查词（欧路）'))`
  )
  record('菜单里有欧路查词入口', hasEudicItem === true, { eudic: eudicInfo })

  if (!eudicInfo?.found) {
    await evaluate(clickMenuItem('查词（欧路）'))
    const copyToast = await evaluate(waitFor(`document.querySelector('.toast')`, 6000))
    const copyToastText = await evaluate(`document.querySelector('.toast')?.textContent ?? ''`)
    record('未安装欧路时点击复制单词并提示', copyToast === 'ok' && copyToastText.includes('复制'), {
      copyToastText
    })
    await shot('sel-5-eudic-clipboard.png')
  } else {
    record('已安装欧路时只校验入口，不启动外部程序', hasEudicItem === true, {
      exePath: eudicInfo.exePath,
      protocol: eudicInfo.protocol
    })
    await shot('sel-5-eudic-installed.png')
  }

  // ---- 5b. 加入生词本 ----
  // 没授权码时点一下：应给出提示并跳到词典配置，而且不能写任何数据。
  // 已授权时不点（会真的往生词本里加词，污染用户数据）。
  const hasAddItem = await evaluate(
    `Array.from(document.querySelectorAll('.sel-menu__item')).some(b => b.textContent.includes('加入生词本（欧路）'))`
  )
  record('菜单里有加入生词本入口', hasAddItem === true)

  const eudicConfig = await evaluate(`window.api.eudic.getConfig()`)
  if (!eudicConfig?.hasToken) {
    await evaluate(clickMenuItem('加入生词本（欧路）'))
    const addToastText = await evaluate(`(async () => {
      const started = Date.now()
      while (Date.now() - started < 8000) {
        const text = document.querySelector('.toast')?.textContent ?? ''
        if (text && !text.includes('正在')) return text
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      return document.querySelector('.toast')?.textContent ?? ''
    })()`)
    record('未授权时加词给出授权提示', /授权码|设置/.test(addToastText), { addToastText })
    await shot('sel-5b-eudic-add-no-token.png')
    // 提示的同时会打开设置弹窗；按 Esc 关掉，别影响后面的划词步骤
    await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
    await evaluate(waitFor(`!document.querySelector('.modal-backdrop')`, 6000))
  } else {
    record('已授权时不点击加词（避免污染真实生词本）', hasAddItem === true)
  }

  // 没点击的那支菜单还开着：统一 Esc 收起，让下一步从干净状态开始
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
  // 等复制提示自己消失：后面的截图/断言不需要它
  await evaluate(waitFor(`!document.querySelector('.toast')`, 8000))
  await sleep(300)

  // ---- 6. 拖选：松手弹菜单；选区存在时不自动选词 ----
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
  const hoverWithSelection = await evaluate(readHover('word'))
  const rangeWithSelection = await evaluate(readHover('range'))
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
  const hoverBack = await evaluate(readHover('word'))
  record('选区消失后悬停选词恢复', typeof hoverBack === 'string', { hoverBack })

  // ---- 7. 在阅读器设置里改修饰键，行为随之改变 ----
  await evaluate(
    `Array.from(document.querySelectorAll('.reader__actions .btn')).find(b => b.textContent.trim() === '设置').click()`
  )
  await evaluate(waitFor(`document.querySelector('.settings-nav__item')`, 8000))
  await evaluate(`document.querySelector('#settings-tab-appearance')?.click()`)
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
  const wordWithAltOff = await evaluate(readHover('word'))
  await evaluate(dispatchAt('mousemove', spot.x, spot.y, ', altKey: true'))
  await sleep(400)
  const rangeWithAlt = await evaluate(readHover('range'))
  record(
    '在设置里改修饰键后立即生效',
    savedModifier.sentenceModifier === 'Alt' &&
      !!wordWithAltOff &&
      (rangeWithAlt?.length ?? 0) < spot.paragraphLen * 0.98,
    { modifier: savedModifier.sentenceModifier, word: wordWithAltOff, rangeLen: rangeWithAlt?.length ?? 0 }
  )

  // 改回 Shift（同样走界面，保证后续用例按默认键操作）
  // 阅读器里的「设置」默认停在「模型设置」，划词交互在「界面」分类
  await evaluate(
    `Array.from(document.querySelectorAll('.reader__actions .btn')).find(b => b.textContent.trim() === '设置').click()`
  )
  await evaluate(waitFor(`document.querySelector('.settings-nav__item')`, 8000))
  await evaluate(`document.querySelector('#settings-tab-appearance')?.click()`)
  await evaluate(waitFor(`document.querySelector('.settings-modifiers')`, 8000))
  await evaluate(
    `Array.from(document.querySelectorAll('.settings-modifiers .btn')).find(b => b.textContent.trim() === 'Shift').click()`
  )
  await sleep(400)
  await evaluate(
    `Array.from(document.querySelectorAll('.modal__header .btn')).find(b => b.textContent.includes('关闭')).click()`
  )
  await sleep(700)

  // ---- 8. 问 AI（词模式）----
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

  // ---- 9. 页脚页码（这一套另在 e2e 里验总页数随字号变化）----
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
  // 还原用户原来的修饰键（用例只借它跑一遍）
  if (savedInteraction && savedInteraction.sentenceModifier !== 'Shift') {
    try {
      await evaluate(`window.api.settings.saveInteraction(${JSON.stringify(savedInteraction)})`)
      console.log(`已还原修饰键设置：${savedInteraction.sentenceModifier}`)
    } catch (e) {
      console.warn('还原修饰键失败', String(e))
    }
  }
  const failed = steps.filter((s) => !s.ok)
  writeFileSync(join(OUT, 'selection-result.json'), JSON.stringify({ steps, exceptions, failed: failed.length }, null, 2))
  console.log(`\n==== ${steps.length - failed.length}/${steps.length} passed ====`)
  ws.close()
  process.exit(failed.length ? 1 : 0)
}
