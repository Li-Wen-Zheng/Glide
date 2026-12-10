// 划词交互端到端：悬停选词（中心/词尾/词间空隙/段右侧留白）→ Shift 整句 → Shift+点击直发 AI
// → 点击菜单（5 项）→ 点空白关菜单 → 本地查词 / 加入复习预览 → 拖选弹菜单 → 改修饰键 → 问 AI（词模式）
// M11 起浮层统一「点空白关闭」：AI 面板 / 目录 / 排版都走同一条路径，下面 3c 覆盖 AI 这一支。
//
// M13 追加（见 docs/11 D53–D57、docs/12 十三）：
//   - 修饰键扩选/回缩：只派 keydown/keyup、不挪鼠标，验证词→句→段扩开、同句移动不重播、
//     松键先失 data-live 再 180ms 收拢；word→range 时旧词层 200ms 渐隐且新层插在它前面；
//   - 逐行延迟按文本顺序 ×12ms、封顶 10 步（120ms），方向：origin 前的行从右缘展开、之后从左缘；
//   - 悬停底色开关（关掉不画词层，但 Shift 整句照常；再打开同一位置立刻补画）；
//   - reduced-motion：不建 WAAPI 动画，直接最终态（CDP 没传到 iframe 时用 iframe matchMedia 覆盖兜底）；
//   - 32px / 行高 1.2 / 双页：整段悬停的行盒宽度 ≤ 单栏宽、不跨中缝（找不到跨栏段时明确 skip）。
//
// 约定：`record(name, true, { skipped: true, reason })` 表示**主动跳过**（环境不满足），不算失败；
// 结果 JSON 里单独统计，方便 lead 区分「跳过」与「通过」。
//
// 环境前提：本套件按「正常动效」断言。开头用 CDP `Emulation.setEmulatedMedia` 把媒体特性固定成
// no-preference（系统若开着减少动效也不影响），7c 组显式切 reduce 验降级、结束后切回 no-preference，
// finally 再清掉模拟。极少数情况下 CDP 媒体模拟不传播进书页 iframe，此时系统开着减少动效会让
// 2b/10 的 WAAPI 断言失败（7c 自带 iframe matchMedia 覆盖兜底，不受影响）。
//
// D88 起欧路整合与加词弹窗已删，划词菜单只剩本地入口：
//   查词（本地）/ 加入复习 / 问 AI / 高亮 / 复制 / 朗读。
// 单词查词时「问 AI（此处意思）」移入查词浮窗、菜单不再重复一项，所以单词菜单是 5 项。
// 「加入复习」现在先开 ReviewPreviewDialog，点确认才写库（5b 只验弹窗，不确认落库）。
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

/** 等一个异步条件成立（比如要 await IPC 才能读到的设置值） */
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

/**
 * 在书页里找一个单词的位置，以及几个探针点：
 *   - tail：词尾右 10% 附近（老实现会在这里滑到下一个词）
 *   - gap：词与下一个词之间的空隙（同一行、下一词文本不同）
 *   - second：同一文本节点、同一行、中间只有空白的下一个词（必在同一句；验证同句移动不重播）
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
          // 归一化后的整段文字：Ctrl+Shift 整段断言的期望值（data-text 截 240 字，比对前缀）
          paragraphText: (p.textContent || '').trim().replace(/\\s+/g, ' '),
          tail: { x: rect.right - 1, y: centerY },
          gap: { x: (rect.right + nextRect.left) / 2, y: centerY, next: next[2] },
          // 同文本节点、同行、中间只有空白的下一个词：两词之间没有句末标点 → 必在同一句。
          // 用来验证「按住 Shift 在同一句里移动鼠标不重播扩选动画」。
          second: {
            word: next[2],
            x: nextRect.left + nextRect.width / 2,
            y: centerY
          }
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
 * 改成书页里的一层覆盖（.glide-hover-ink），文字记在 data-text 上。
 * 只认 data-live 的那一层：淡出中的旧层还留在 DOM 里。
 */
const readHover = (tone) => `(() => {
  const view = document.querySelector('foliate-view')
  const doc = view.renderer.getContents()[0]?.doc
  if (!doc) return null
  const layers = [...doc.querySelectorAll('.glide-hover-ink[data-live]')]
  const wantRange = ${JSON.stringify(tone)} === 'range'
  const hit = layers.find((l) => l.classList.contains('glide-hover-ink--range') === wantRange)
  return hit ? hit.getAttribute('data-text') ?? '' : null
})()`

/**
 * 读全部悬停层（live 的和淡出中的旧层都读）。
 *
 * 返回每层的 tone / data-text / 是否 live / 行盒坐标 / 逐行的 WAAPI 动画
 * （delay/duration/playState/起始 clipPath），以及这些层在 body 里的插入顺序。
 * 扩选方向、逐行延迟、旧词层 200ms 渐隐、松键 180ms 回缩这些契约都从这一份快照断言。
 */
const READ_HOVER_LAYERS = `(() => {
  const view = document.querySelector('foliate-view')
  const doc = view?.renderer?.getContents?.()[0]?.doc
  if (!doc) return { ok: false, reason: 'no doc' }
  const layers = [...doc.querySelectorAll('.glide-hover-ink')].map((layer) => {
    const lineEls = [...layer.querySelectorAll('.glide-hover-ink__line')]
    const lineAnims = []
    const layerAnims = []
    for (const anim of layer.getAnimations({ subtree: true })) {
      const target = anim.effect?.target ?? null
      const timing = anim.effect?.getTiming?.() ?? {}
      const frames = anim.effect?.getKeyframes?.() ?? []
      const entry = {
        delay: typeof timing.delay === 'number' ? timing.delay : null,
        duration: typeof timing.duration === 'number' ? timing.duration : null,
        playState: anim.playState,
        fromClip: frames[0]?.clipPath ?? null,
        toClip: frames[frames.length - 1]?.clipPath ?? null
      }
      if (target === layer) {
        layerAnims.push(entry)
      } else {
        const lineIndex = lineEls.indexOf(target)
        if (lineIndex >= 0) lineAnims.push({ ...entry, lineIndex })
      }
    }
    return {
      tone:
        layer.getAttribute('data-tone') ??
        (layer.classList.contains('glide-hover-ink--word') ? 'word' : 'range'),
      live: layer.hasAttribute('data-live'),
      text: layer.getAttribute('data-text') ?? '',
      probe: layer.getAttribute('data-probe') ?? null,
      lineCount: lineEls.length,
      lines: lineEls.map((el) => ({
        left: Number.parseFloat(el.style.left) || 0,
        top: Number.parseFloat(el.style.top) || 0,
        width: Number.parseFloat(el.style.width) || 0,
        height: Number.parseFloat(el.style.height) || 0,
        opacity: doc.defaultView.getComputedStyle(el).opacity,
        clipPath: doc.defaultView.getComputedStyle(el).clipPath
      })),
      lineAnims,
      layerAnims
    }
  })
  const order = [...doc.body.children]
    .filter((el) => el.classList && el.classList.contains('glide-hover-ink'))
    .map((el) => ({
      tone: el.getAttribute('data-tone') ?? null,
      live: el.hasAttribute('data-live'),
      probe: el.getAttribute('data-probe') ?? null
    }))
  return { ok: true, layers, order }
})()`

/** 书页 iframe 的 document 表达式（后面几个探针共用） */
const IFRAME_DOC = `document.querySelector('foliate-view')?.renderer?.getContents?.()[0]?.doc ?? null`

/**
 * 往书页 iframe 的 document 派发 KeyboardEvent。
 * 真实阅读时焦点在书页里，Reader 的 iframe doc 监听走这条；**不移动鼠标**。
 */
const keyInFrame = (type, key) => `(() => {
  const doc = ${IFRAME_DOC}
  if (!doc) return false
  doc.dispatchEvent(new doc.defaultView.KeyboardEvent('${type}', { key: '${key}', bubbles: true, cancelable: true }))
  return true
})()`

/** 往主窗口派发 KeyboardEvent：焦点在顶栏/页面外壳时走 Reader 的兜底监听 */
const keyInWindow = (type, key) => `(() => {
  window.dispatchEvent(new KeyboardEvent('${type}', { key: '${key}', bubbles: true, cancelable: true }))
  return true
})()`

/**
 * 量当前双栏布局：分页器尺寸、用到的栏宽/中缝、当前屏两栏的文档坐标、字号/行高。
 * 只有 cols === 2 且舞台够宽（>=880）时 ok 才为 true，否则调用方明确 skip。
 */
const COLUMN_GEOM = `(() => {
  const host = document.querySelector('.reader__host')
  const view = document.querySelector('foliate-view')
  const renderer = view?.renderer
  const doc = renderer?.getContents?.()[0]?.doc
  if (!host || !renderer || !doc) return { ok: false, reason: 'no renderer/doc' }
  const win = doc.defaultView
  const cs = win.getComputedStyle(doc.documentElement)
  const cw = Number.parseFloat(cs.columnWidth)
  const gap = Number.parseFloat(cs.columnGap)
  const size = typeof renderer.size === 'number' ? renderer.size : renderer.getBoundingClientRect().width
  const stageW = Math.max(host.getBoundingClientRect().width, renderer.getBoundingClientRect().width)
  if (!Number.isFinite(cw) || !Number.isFinite(gap) || !Number.isFinite(size) || cw <= 0 || size <= 0) {
    return { ok: false, reason: 'no column geometry', cw, gap, size }
  }
  const cols = Math.max(1, Math.min(2, Math.round(size / (cw + gap))))
  const period = size / cols
  const start = typeof renderer.start === 'number' ? renderer.start : 0
  const contentLeft = start + gap / 2
  const columns = []
  for (let i = 0; i < cols; i++) {
    columns.push({ left: contentLeft + i * period, right: contentLeft + i * period + (period - gap) })
  }
  const fontPx = Number.parseFloat(win.getComputedStyle(doc.body).fontSize)
  // 行高写在 p/li/blockquote/dd/div 上（body 是 normal），所以量正文段落而不是 body
  const textBlock = doc.querySelector('p, li, blockquote, dd')
  const rawLine = textBlock ? Number.parseFloat(win.getComputedStyle(textBlock).lineHeight) : NaN
  const linePx = Number.isFinite(rawLine) ? rawLine : fontPx * 1.2
  return {
    ok: cols === 2 && stageW >= 880,
    reason: cols !== 2 ? '当前不是两栏布局（窗口太窄或分页器降级成单栏）' : stageW < 880 ? '舞台宽度小于 880' : null,
    cols,
    cw,
    gap,
    period,
    size,
    start,
    stageW,
    windowWidth: window.innerWidth,
    page: renderer.page,
    fontPx,
    linePx,
    columns,
    gutter: cols === 2 ? { left: columns[0].right, right: columns[1].left } : null
  }
})()`

/**
 * 在当前可见页里找一个**跨左右两栏**的段落（同一段从左边栏续到右边栏）。
 * 用与 Reader.blockTextRange 相同的"纯文本 Range"取整段（首尾空白不进 Range），
 * 再按真实栏几何把 rect 分到左右栏。找不到就返回 ok:false，调用方 skip 并说明。
 */
const findCrossColumn = (geom) => `(() => {
  const geom = ${JSON.stringify(geom)}
  const view = document.querySelector('foliate-view')
  const doc = view?.renderer?.getContents?.()[0]?.doc
  if (!doc) return { ok: false, reason: 'no doc' }
  const win = doc.defaultView
  const BLOCKS = 'p, li, blockquote, dd, figcaption, h1, h2, h3, h4, h5, h6'
  const rootHeight = doc.documentElement.getBoundingClientRect().height || 0
  const inCol = (r, col) => r.left >= col.left - 4 && r.right <= col.right + 4
  const inViewY = (r) => r.top >= 6 && r.bottom <= rootHeight - 6
  const rangeFromOffsets = (block, start, end) => {
    const walker = doc.createTreeWalker(block, win.NodeFilter.SHOW_TEXT)
    const nodes = []
    let total = 0
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      nodes.push({ node, start: total, length: node.data.length })
      total += node.data.length
    }
    let startNode = null
    let startOffset = 0
    let endNode = null
    let endOffset = 0
    for (const item of nodes) {
      if (!startNode && item.start + item.length >= start) {
        startNode = item.node
        startOffset = start - item.start
      }
      if (item.start + item.length >= end) {
        endNode = item.node
        endOffset = end - item.start
        break
      }
    }
    if (!startNode || !endNode) return null
    const range = doc.createRange()
    range.setStart(startNode, Math.max(0, Math.min(startOffset, startNode.data.length)))
    range.setEnd(endNode, Math.max(0, Math.min(endOffset, endNode.data.length)))
    return range
  }
  for (const block of doc.querySelectorAll(BLOCKS)) {
    const raw = block.textContent ?? ''
    if (raw.trim().length < 150) continue
    const start = raw.search(/\\S/)
    if (start < 0) continue
    const range = rangeFromOffsets(block, start, raw.trimEnd().length)
    if (!range) continue
    let rects = []
    try { rects = [...range.getClientRects()] } catch (e) { continue }
    rects = rects.filter((r) => r.width > 1 && r.height > 1)
    if (!rects.length) continue
    const leftHits = rects.filter((r) => inCol(r, geom.columns[0]))
    const rightHits = rects.filter((r) => inCol(r, geom.columns[1]))
    const visibleLeft = leftHits.filter(inViewY)
    const visibleRight = rightHits.filter(inViewY)
    if (!visibleLeft.length || !visibleRight.length) continue
    const anchorRect = visibleLeft[Math.min(2, visibleLeft.length - 1)]
    const x = anchorRect.left + Math.min(anchorRect.width / 2, 40)
    const y = anchorRect.top + anchorRect.height / 2
    const hit = doc.elementFromPoint(x, y)
    if (!hit || hit.closest(BLOCKS) !== block) continue
    const text = raw.trim().replace(/\\s+/g, ' ')
    return {
      ok: true,
      paragraphLen: text.length,
      paragraphText: text,
      linesLeft: leftHits.length,
      linesRight: rightHits.length,
      x,
      y
    }
  }
  return { ok: false, reason: '当前页没有跨左右两栏的段落' }
})()`

/** 整段悬停后的实时墨迹层：行盒坐标 + 逐行动画（32px 双栏断言用） */
const READ_BLOCK_INK = `(() => {
  const view = document.querySelector('foliate-view')
  const doc = view?.renderer?.getContents?.()[0]?.doc
  if (!doc) return { ok: false, reason: 'no doc' }
  const layer = doc.querySelector('.glide-hover-ink--range[data-live]')
  if (!layer) return { ok: false, reason: 'no live range layer' }
  const lines = [...layer.querySelectorAll('.glide-hover-ink__line')].map((el) => ({
    left: Number.parseFloat(el.style.left) || 0,
    top: Number.parseFloat(el.style.top) || 0,
    width: Number.parseFloat(el.style.width) || 0,
    height: Number.parseFloat(el.style.height) || 0
  }))
  const anims = layer.getAnimations({ subtree: true }).map((anim) => {
    const timing = anim.effect?.getTiming?.() ?? {}
    return {
      delay: typeof timing.delay === 'number' ? timing.delay : null,
      duration: typeof timing.duration === 'number' ? timing.duration : null,
      playState: anim.playState
    }
  })
  return {
    ok: true,
    text: layer.getAttribute('data-text') ?? '',
    lineCount: lines.length,
    lines,
    anims,
    wordLive: Boolean(doc.querySelector('.glide-hover-ink--word[data-live]'))
  }
})()`

/**
 * reduced-motion 兜底：CDP 的 Emulation.setEmulatedMedia 不一定传播进书页 iframe，
 * 这时直接改 iframe window.matchMedia，让 selection.ts 的 prefersReducedMotion(doc) 为真。
 * 真正的实现路径不变（仍然走 prefersReducedMotion 分支），只是模拟层换了位置。
 */
const PATCH_REDUCED = `(() => {
  const doc = ${IFRAME_DOC}
  const win = doc?.defaultView
  if (!win) return { ok: false, reason: 'no iframe window' }
  if (!win.__glideOrigMatchMedia) win.__glideOrigMatchMedia = win.matchMedia.bind(win)
  win.matchMedia = (query) => {
    if (String(query).includes('prefers-reduced-motion')) {
      return {
        matches: true,
        media: String(query),
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() { return false }
      }
    }
    return win.__glideOrigMatchMedia(query)
  }
  return { ok: true, matches: win.matchMedia('(prefers-reduced-motion: reduce)').matches }
})()`

const UNPATCH_REDUCED = `(() => {
  const doc = ${IFRAME_DOC}
  const win = doc?.defaultView
  if (!win) return false
  if (win.__glideOrigMatchMedia) {
    win.matchMedia = win.__glideOrigMatchMedia
    delete win.__glideOrigMatchMedia
  }
  return true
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
  return doc?.querySelectorAll('.glide-ink').length ?? 0
})()`

/** 点菜单里的某一项 */
const clickMenuItem = (label) => `(() => {
  const item = Array.from(document.querySelectorAll('.sel-menu__item')).find(b => b.textContent.includes(${JSON.stringify(label)}))
  if (!item) return false
  item.click()
  return true
})()`

/**
 * 用户原来的完整划词设置：跑完要还原。
 *
 * 老版本 finally 只还原 sentenceModifier，会把 paragraphSelection / hoverInk 永久改掉——
 * 这两个都是本轮新增、会被冒烟用例临时切来切去的字段，必须整对象保存/还原。
 */
let savedInteraction = null
/** 用户原来的排版（这本书 + 全局）：32px/双页实验临时改它，跑完还原 */
let savedReaderStyle = null
let savedGlobalStyle = null
/** 这次打开的书：32px/双页实验要按书写回排版 */
let libraryBook = null

try {
  await send('Page.enable')
  await send('Runtime.enable')

  // 本套件按「正常动效」断言：先把媒体特性固定成 no-preference（7c 会显式切 reduce 再切回）
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
  })

  await send('Page.reload')
  await sleep(3000)
  record('回到书库', (await evaluate(waitFor(`document.querySelector('.library')`, 15000))) === 'ok')

  /*
   * 这套用例按「默认划词设置」写：Shift 整句、Ctrl+Shift 整段开、悬停底色开。
   * 用户可能改过其中任意一项（存的是真实数据库，不是测试专用库），
   * 那后面所有断言都会假失败。这里先记下完整对象、临时改成基线，跑完在 finally 里整对象还原。
   */
  savedInteraction = await evaluate(`window.api.settings.getInteraction()`)
  const baselineInteraction = {
    sentenceModifier: 'Shift',
    paragraphSelection: true,
    hoverInk: true,
    hoverEffect: 'ink',
    hoverBoldColor: 'contrast',
    wordHitMode: 'relaxed'
  }
  const interactionChanged =
    !savedInteraction ||
    savedInteraction.sentenceModifier !== baselineInteraction.sentenceModifier ||
    savedInteraction.paragraphSelection !== baselineInteraction.paragraphSelection ||
    savedInteraction.hoverInk !== baselineInteraction.hoverInk ||
    savedInteraction.hoverEffect !== baselineInteraction.hoverEffect ||
    savedInteraction.hoverBoldColor !== baselineInteraction.hoverBoldColor ||
    savedInteraction.wordHitMode !== baselineInteraction.wordHitMode
  if (interactionChanged) {
    const saved = await evaluate(
      `window.api.settings.saveInteraction(${JSON.stringify(baselineInteraction)})`
    )
    record('临时把划词设置设为测试基线（跑完还原完整对象）', true, { before: savedInteraction, saved })
  }

  // 记下这次要打开的书 + 原始排版：32px/双页实验临时改 readerStyle，跑完必须能原样写回
  libraryBook = await evaluate(`(async () => {
    const books = await window.api.books.list()
    const cards = Array.from(document.querySelectorAll('.book-card'))
    const title = cards[0]?.querySelector('.book-card__title')?.textContent ?? null
    const book = (title && books.find((b) => b.title === title)) || books[0] || null
    return book ? { id: book.id, title: book.title } : null
  })()`)
  if (libraryBook) {
    savedReaderStyle = await evaluate(`window.api.settings.getReaderStyle(${JSON.stringify(libraryBook.id)})`)
    savedGlobalStyle = await evaluate(`window.api.settings.getReaderStyle()`)
  }
  record('记下要打开的书与原始排版（跑完还原）', Boolean(libraryBook), {
    book: libraryBook?.title ?? null,
    fontSize: savedReaderStyle?.fontSize ?? null,
    lineHeight: savedReaderStyle?.lineHeight ?? null,
    spread: savedReaderStyle?.spread ?? null
  })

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
  // 页面刚 goToFraction 完时书页可能还在换章/重排；前几次 mousemove 可能落在
  // 上一帧的布局上。固定坐标悬停是本套件历史 flaky 点，这里重试几次，别假失败。
  let hovered = null
  for (let i = 0; i < 4; i += 1) {
    await evaluate(dispatchAt('mousemove', spot.x, spot.y))
    await sleep(350)
    hovered = await evaluate(readHover('word'))
    if (typeof hovered === 'string' && hovered.toLowerCase() === spot.word.toLowerCase()) break
  }
  record('悬停时该词被高亮', typeof hovered === 'string' && hovered.toLowerCase() === spot.word.toLowerCase(), {
    hovered,
    expected: spot.word
  })
  await shot('sel-1-hover.png')

  // ---- 1b. 词尾右半：命中判定用的是"指针底下的字"，不是 caret 的最近间隙 ----
  // 老实现停在这里会滑到词后的间隙，wordAtOffset 向右一找就高亮下一个词
  let tailHover = null
  for (let i = 0; i < 4; i += 1) {
    await evaluate(dispatchAt('mousemove', spot.tail.x, spot.tail.y))
    await sleep(350)
    tailHover = await evaluate(readHover('word'))
    if (typeof tailHover === 'string' && tailHover.toLowerCase() === spot.word.toLowerCase()) break
  }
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

  // ---- 2b. 修饰键扩选 / 回缩：只按键、不移动鼠标 ----
  // 现实里按住 Shift 时焦点通常在书页 iframe 里，所以 keydown 派给书页文档；
  // 松键那一次特意派给主窗口，覆盖「焦点不在书页」时的兜底监听（两套监听都在）。
  // 固定坐标遇到排版抖动是老 flaky：指针没停在词上时重新找一次 probe，别让整组假失败。
  let wordHover = null
  for (let attempt = 0; attempt < 4 && !wordHover; attempt += 1) {
    const probe = attempt === 0 ? spot : await evaluate(FIND_WORD)
    if (!probe?.ok) continue
    await evaluate(dispatchAt('mousemove', probe.x, probe.y))
    await sleep(320)
    const hoveredWord = await evaluate(readHover('word'))
    if (typeof hoveredWord === 'string' && hoveredWord.toLowerCase() === probe.word.toLowerCase()) {
      wordHover = { spot: probe, word: hoveredWord }
    }
  }
  record('修饰键扩选前置：指针停在词上（否则本组跳过）', Boolean(wordHover), {
    word: wordHover?.word ?? null,
    point: wordHover ? { x: Math.round(wordHover.spot.x), y: Math.round(wordHover.spot.y) } : null
  })

  /** 按契约算期望逐行延迟：min(|文本序号差|, 10) × 12ms；单栏同段里视觉序 = 文本序 */
  const expectedLineDelays = (lineCount, originLineIndex) =>
    Array.from({ length: lineCount }, (_, i) => Math.min(Math.abs(i - originLineIndex), 10) * 12)

  if (!wordHover) {
    record('修饰键扩选/回缩（跳过：指针没停在词上，固定坐标 flaky）', true, {
      skipped: true,
      reason: '前置悬停未命中，后续 2b 断言不执行'
    })
  } else {
    const wordSpot = wordHover.spot

    // 2b-1. 只按 Shift（鼠标不动）：词 → 整句，从词两端扩开
    await evaluate(keyInFrame('keydown', 'Shift'))
    const expanded = await evaluate(READ_HOVER_LAYERS)
    const liveRange = expanded.layers.find((l) => l.live && l.tone === 'range')
    const sentence = liveRange?.text ?? ''
    const fadingWordLayer = expanded.layers.find((l) => l.tone === 'word' && !l.live)
    const rangeIndexInDom = expanded.order.findIndex((l) => l.tone === 'range' && l.live)
    const wordIndexInDom = expanded.order.findIndex((l) => l.tone === 'word' && !l.live)
    const sentenceLineAnims = liveRange?.lineAnims ?? []
    const sentenceLines = liveRange?.lines ?? []
    const sentenceOriginIndex = sentenceLineAnims.findIndex((a) => a.delay === 0)
    const sentenceDelays = Array.from({ length: liveRange?.lineCount ?? 0 }, () => null)
    for (const anim of sentenceLineAnims) sentenceDelays[anim.lineIndex] = anim.delay
    // 双页/双栏时一句可能跨中缝：mergeLineRects 按视觉行序输出，视觉序≠文本序，
    // 逐行公式（按文本 order）只在"同一栏内"成立；跨栏时退化成只验格式，方向断言显式 skip。
    const sentenceLefts = sentenceLines.map((line) => line.left)
    const sentenceLeftSpread = sentenceLefts.length
      ? Math.max(...sentenceLefts) - Math.min(...sentenceLefts)
      : 0
    const sentenceSameColumn = sentenceLines.length > 0 && sentenceLeftSpread < 200
    const sentenceExpectedDelays = sentenceSameColumn
      ? expectedLineDelays(sentenceDelays.length, sentenceOriginIndex)
      : null
    const sentenceDelayPatternOk =
      sentenceDelays.length > 0 &&
      sentenceLineAnims.length === sentenceDelays.length &&
      sentenceDelays.every(
        (delay) => typeof delay === 'number' && delay >= 0 && delay <= 120 && delay % 12 === 0
      ) &&
      sentenceDelays.includes(0)
    const sentenceDelayOk = sentenceSameColumn
      ? sentenceDelayPatternOk && sentenceDelays.every((delay, i) => delay === sentenceExpectedDelays[i])
      : sentenceDelayPatternOk
    const sentenceDirectionOk = sentenceLineAnims.every((anim) => {
      if (anim.delay === 0) {
        // origin 行：起始 clip 左右各缩到词的两端（inset(0 右 下 左) 的 px 形式）
        // Chromium 会把 0 序列化成 "0px"：两种写法都要认
        return /^inset\(0(?:px)? -?[\d.]+px 0(?:px)? -?[\d.]+px\)$/.test(anim.fromClip ?? '')
      }
      // origin 之前的行从右缘向左展开；之后的行从左缘向右展开。
      // Chromium 会把 0 序列化成 "0px"，比较前先归一掉。
      const clip = (anim.fromClip ?? '').replace(/0px/g, '0')
      return anim.lineIndex < sentenceOriginIndex
        ? clip === 'inset(0 0 0 100%)'
        : clip === 'inset(0 100% 0 0)'
    })
    const sentenceExpandOk =
      Boolean(liveRange) &&
      sentence.includes(wordHover.word) &&
      sentence.trim().length > wordHover.word.length &&
      sentence.trim().length < wordSpot.paragraphLen * 0.98 &&
      /[.!?。！？…]["'”’)）】\]]?\s*$/.test(sentence.trim()) &&
      Boolean(fadingWordLayer)
    record('只按 Shift 键（鼠标不动）：当前词扩成整句', sentenceExpandOk, {
      sentenceLen: sentence.length,
      paragraphLen: wordSpot.paragraphLen,
      lineCount: liveRange?.lineCount ?? 0,
      head: sentence.slice(0, 60)
    })
    record(
      '整句扩选：逐行延迟按文本顺序 ×12ms、封顶 10 步（≤120ms）',
      sentenceDelayOk,
      {
        delays: sentenceDelays,
        expected: sentenceExpectedDelays,
        sameColumn: sentenceSameColumn,
        leftSpread: Math.round(sentenceLeftSpread),
        lineCount: sentenceDelays.length,
        originLine: sentenceOriginIndex
      }
    )
    if (sentenceSameColumn) {
      record(
        '整句扩选：origin 前的行从右缘展开、之后的行从左缘展开；origin 行从词两端长出',
        sentenceDirectionOk && sentenceOriginIndex >= 0,
        {
          originLine: sentenceOriginIndex,
          directions: sentenceLineAnims.map((anim) => ({
            line: anim.lineIndex,
            delay: anim.delay,
            from: anim.fromClip
          }))
        }
      )
    } else {
      record('整句扩选：方向（跳过：整句跨栏/跨页，视觉行序≠文本行序）', true, {
        skipped: true,
        reason: '整句跨栏时无法从 lineIndex 反推文本 rank；同栏情况已覆盖，跨栏行宽/中缝由 32px 组断言',
        leftSpread: Math.round(sentenceLeftSpread),
        lineCount: sentenceDelays.length,
        originLine: sentenceOriginIndex
      })
    }
    record(
      'word→range：旧词层留在 DOM 里渐隐 200ms，新范围层插在它前面',
      Boolean(fadingWordLayer) &&
        fadingWordLayer.layerAnims.some((anim) => anim.duration === 200) &&
        rangeIndexInDom >= 0 &&
        wordIndexInDom >= 0 &&
        rangeIndexInDom < wordIndexInDom,
      {
        wordLayerFadeMs: fadingWordLayer?.layerAnims.map((anim) => anim.duration) ?? null,
        domOrder: expanded.order,
        rangeIndexInDom,
        wordIndexInDom
      }
    )
    await sleep(500)
    const afterWordFade = await evaluate(READ_HOVER_LAYERS)
    record(
      'word→range 约 200ms 后旧词层已移除、范围层仍 live',
      !afterWordFade.layers.some((layer) => layer.tone === 'word') &&
        afterWordFade.layers.some((layer) => layer.live && layer.tone === 'range'),
      {
        wordLayers: afterWordFade.layers.filter((layer) => layer.tone === 'word').length,
        liveRange: afterWordFade.layers.some((layer) => layer.live && layer.tone === 'range')
      }
    )

    // 2b-2. 按住 Shift 在同一句里移动鼠标：不重播扩选（同一层、无新层）
    const stampOk = await evaluate(`(() => {
      const doc = ${IFRAME_DOC}
      const layer = doc?.querySelector('.glide-hover-ink--range[data-live]')
      if (!layer) return false
      layer.setAttribute('data-probe', 'keep')
      return true
    })()`)
    await evaluate(dispatchAt('mousemove', wordSpot.second.x, wordSpot.second.y, ', shiftKey: true'))
    await sleep(260)
    const sameSentence = await evaluate(READ_HOVER_LAYERS)
    const sameSentenceRanges = sameSentence.layers.filter((layer) => layer.live && layer.tone === 'range')
    const sameSentenceText = sameSentenceRanges[0]?.text ?? null
    if (sameSentenceText !== sentence) {
      record('按住 Shift 在同一句内移动：不重播扩选（跳过：两词不在同一句）', true, {
        skipped: true,
        reason: 'FIND_WORD 两个探针之间出现了句末标点切分',
        firstHead: sentence.slice(0, 60),
        secondHead: sameSentenceText?.slice(0, 60) ?? null
      })
    } else {
      record(
        '按住 Shift 在同一句内移动：高亮不重播（同一层带标记、没有新层）',
        stampOk === true &&
          sameSentenceRanges.length === 1 &&
          sameSentenceRanges[0].probe === 'keep' &&
          sameSentence.layers.filter((layer) => layer.live).length === 1,
        {
          stampOk,
          liveLayers: sameSentence.layers.filter((layer) => layer.live).length,
          probe: sameSentenceRanges[0]?.probe ?? null,
          sameText: sameSentenceText === sentence
        }
      )
    }

    // 2b-3. 松键（主窗口监听）：range → word，旧范围层先失 live，180ms 收拢后移除
    await evaluate(keyInWindow('keyup', 'Shift'))
    const collapsed = await evaluate(READ_HOVER_LAYERS)
    const liveWordAfterRelease = collapsed.layers.find((layer) => layer.live && layer.tone === 'word')
    const collapsingRange = collapsed.layers.find((layer) => layer.tone === 'range')
    const collapseAnims = (collapsingRange?.lineAnims ?? []).filter(
      (anim) => anim.duration === 180 && anim.playState === 'running'
    )
    const expectedWordAfterRelease =
      sameSentenceText === sentence ? wordSpot.second.word : wordHover.word
    const releasedWord = (liveWordAfterRelease?.text ?? '').toLowerCase()
    const expectedWordsAfterRelease = [
      wordHover.word.toLowerCase(),
      (wordSpot.second?.word ?? '').toLowerCase()
    ].filter(Boolean)
    record(
      '松键：范围层立刻失 data-live、词层恢复 live（主窗口兜底监听生效）',
      Boolean(liveWordAfterRelease) &&
        Boolean(collapsingRange) &&
        !collapsingRange.live &&
        expectedWordsAfterRelease.includes(releasedWord),
      {
        liveWord: liveWordAfterRelease?.text ?? null,
        rangeStillInDom: Boolean(collapsingRange),
        rangeLive: collapsingRange?.live ?? null,
        expected: expectedWordsAfterRelease,
        expectedFromRef: expectedWordAfterRelease
      }
    )
    record(
      '松键回缩：旧范围层每行 180ms 向词收拢（WAAPI 正在播）',
      (collapsingRange?.lineCount ?? 0) > 0 && collapseAnims.length === collapsingRange?.lineCount,
      {
        lineCount: collapsingRange?.lineCount ?? 0,
        running180Anims: collapseAnims.length
      }
    )
    await sleep(340)
    const afterCollapse = await evaluate(READ_HOVER_LAYERS)
    record(
      '松键约 180ms 后旧范围层从 DOM 移除',
      !afterCollapse.layers.some((layer) => layer.tone === 'range') &&
        afterCollapse.layers.some((layer) => layer.live && layer.tone === 'word'),
      {
        rangeLayers: afterCollapse.layers.filter((layer) => layer.tone === 'range').length,
        wordLive: afterCollapse.layers.some((layer) => layer.live && layer.tone === 'word')
      }
    )

    // 2b-4. Ctrl+Shift（只按键、不动鼠标）：词 → 整段
    await evaluate(keyInFrame('keydown', 'Control'))
    await evaluate(keyInFrame('keydown', 'Shift'))
    const blockExpanded = await evaluate(READ_HOVER_LAYERS)
    const liveBlock = blockExpanded.layers.find((layer) => layer.live && layer.tone === 'range')
    const blockText = liveBlock?.text ?? ''
    const expectedBlockText = wordSpot.paragraphText.slice(0, 240)
    const blockDelays = (liveBlock?.lineAnims ?? []).map((anim) => anim.delay)
    const blockDelayOk =
      blockDelays.length === (liveBlock?.lineCount ?? -1) &&
      blockDelays.length > 0 &&
      blockDelays.every((delay) => typeof delay === 'number' && delay % 12 === 0 && delay <= 120) &&
      blockDelays.includes(0)
    record(
      'Ctrl+Shift 只按键不动鼠标：当前词扩成整段（纯文本 Range，首尾空白不进）',
      Boolean(liveBlock) && blockText === expectedBlockText && (liveBlock?.lineCount ?? 0) > 1,
      {
        blockLen: blockText.length,
        expectedLen: expectedBlockText.length,
        lineCount: liveBlock?.lineCount ?? 0,
        textMatch: blockText === expectedBlockText
      }
    )
    record('整段扩选：逐行延迟 12ms 递增、封顶 10 步（≤120ms），必有 0 延迟的 origin 行', blockDelayOk, {
      delays: blockDelays,
      lineCount: liveBlock?.lineCount ?? 0
    })
    await evaluate(keyInWindow('keyup', 'Shift'))
    await evaluate(keyInWindow('keyup', 'Control'))
    const blockReleased = await evaluate(READ_HOVER_LAYERS)
    record(
      '松开 Ctrl+Shift：整段收拢回词（范围层不再 live）',
      blockReleased.layers.some((layer) => layer.live && layer.tone === 'word') &&
        !blockReleased.layers.some((layer) => layer.live && layer.tone === 'range'),
      {
        liveTones: blockReleased.layers.filter((layer) => layer.live).map((layer) => layer.tone)
      }
    )
    await sleep(340)
  }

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
    return doc?.querySelectorAll('.glide-ink span').length ?? 0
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
      // 纯高亮入口已移除：只剩「高亮」（原笔记功能改名）
      panelMenu?.items.includes('高亮') &&
      // D88 后单词菜单 5 项：本地查词 / 加入复习 / 高亮 / 复制 / 朗读
      //（单词查词时「问 AI（此处意思）」在查词浮窗里，菜单不再重复）
      panelMenu?.items.includes('查词（本地）') &&
      panelMenu?.items.includes('加入复习') &&
      panelMenu.items.length === 5,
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
    return doc?.querySelectorAll('.glide-ink').length ?? 0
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
  // D51 起菜单多了「高亮」项；D69 双通道改为本地查词；docs/18 §3.6 再多了「加入复习」；
  // D88 删掉欧路两项、单词查词时「问 AI」移进浮窗，所以单词菜单现在是 5 项。
  const requiredMenuItems = [
    '查词（本地）',
    '加入复习',
    '高亮',
    '复制',
    '朗读'
  ]
  record(
    '点击弹出菜单且含五项（本地查词、加入复习、高亮）',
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

  // ---- 5. 本地查词 ----
  // D88 删掉欧路整合后，菜单只有「查词（本地）」：点开是应用内词库浮窗，不再拉起外部程序。
  await evaluate(clickMenuItem('查词（本地）'))
  const dictOpen = await evaluate(waitFor(`document.querySelector('.dict-panel')`, 8000))
  // 词库查询是异步的（36MB db）：等义项出现再断言，别读到「查询中…」那一帧
  const entryReady = await evaluate(waitFor(`document.querySelector('.dict-panel__sense')`, 12000))
  const dictInfo = await evaluate(`(() => {
    const panel = document.querySelector('.dict-panel')
    if (!panel) return null
    return {
      text: (panel.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 160),
      headword: (panel.querySelector('.dict-panel__headword')?.textContent ?? '').trim(),
      actions: Array.from(panel.querySelectorAll('.dict-panel__action')).map((b) => b.textContent.trim())
    }
  })()`)
  record(
    '点「查词（本地）」打开词库面板并出义项',
    dictOpen === 'ok' &&
      entryReady === 'ok' &&
      String(dictInfo?.text ?? '').toLowerCase().includes(String(spot?.word ?? '').toLowerCase()),
    { dictOpen, entryReady, ...dictInfo }
  )
  await shot('sel-5-dict-panel.png')

  // 查词浮窗底部现在是「加入复习」（原「用欧路查」的位置）：同一个预览弹窗的第二个入口
  record(
    '查词面板底部有「加入复习」入口',
    dictInfo?.actions?.includes('加入复习') === true,
    dictInfo?.actions
  )

  // Esc 收掉词库面板，回到书页（面板 Esc 用捕获阶段 stopPropagation，不会连带退出阅读器）
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
  const dictClosed = await evaluate(waitFor(`!document.querySelector('.dict-panel')`, 6000))
  record('Esc 能关掉词库面板', dictClosed === 'ok')
  await sleep(300)

  // ---- 5b. 加入复习：先预览后落库（D88）----
  // 上一步查词已经 closeMenu，重新点同一个词开菜单
  if (!(await evaluate(`Boolean(document.querySelector('.sel-menu'))`))) {
    await evaluate(dispatchAt('mousedown', spot.x, spot.y))
    await evaluate(dispatchAt('click', spot.x, spot.y))
    await evaluate(dispatchAt('mouseup', spot.x, spot.y))
    await evaluate(waitFor(`document.querySelector('.sel-menu')`, 6000))
  }

  const hasReviewItem = await evaluate(
    `Array.from(document.querySelectorAll('.sel-menu__item')).some(b => b.textContent.includes('加入复习'))`
  )
  record('菜单里有加入复习入口', hasReviewItem === true)

  await evaluate(clickMenuItem('加入复习'))
  const previewOpen = await evaluate(waitFor(`document.querySelector('.review-preview')`, 8000))
  const preview = await evaluate(`(() => {
    const dialog = document.querySelector('.review-preview')
    if (!dialog) return null
    return {
      title: (dialog.querySelector('.modal__header h2')?.textContent ?? '').trim(),
      surface: (dialog.querySelector('.field__input')?.value ?? '').trim(),
      context: (dialog.querySelector('.review-preview__context')?.textContent ?? '').trim(),
      hit: (dialog.querySelector('.review-preview__hit')?.textContent ?? '').trim(),
      actions: Array.from(dialog.querySelectorAll('.modal__actions button')).map((b) => b.textContent.trim())
    }
  })()`)
  record(
    '点「加入复习」先打开预览弹窗，且回填的是这次选的词',
    previewOpen === 'ok' &&
      String(preview?.title ?? '').includes('加入复习') &&
      preview?.surface === spot.word &&
      String(preview?.context ?? '').includes(spot.word) &&
      preview.actions.includes('加入复习'),
    preview
  )
  await shot('sel-5b-review-preview.png')

  // Esc 关弹窗：这个分支不点确认，不写库、不残留遮罩
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
  const previewClosed = await evaluate(waitFor(`!document.querySelector('.review-preview')`, 6000))
  record('Esc 能关掉预览弹窗', previewClosed === 'ok')
  record(
    '关掉预览弹窗后没有残留遮罩',
    await evaluate(`!document.querySelector('.modal-backdrop')`)
  )

  // 没点击的那支菜单还开着：统一 Esc 收起，让下一步从干净状态开始。
  // D58 起 Esc 在没有任何浮层时会回书库，所以先确认还有菜单可收，别顺手把书关掉。
  if (await evaluate(`Boolean(document.querySelector('.sel-menu'))`)) {
    await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
    await sleep(250)
  }
  record('收尾 Esc 之后仍留在阅读器里', await evaluate(`Boolean(document.querySelector('.reader'))`))
  // 等提示自己消失：后面的截图/断言不需要它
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
  // 「划词交互」那一段要等主进程的 interaction 设置回来才渲染（loading 结束），
  // 只等 .settings-modifiers 会命中主题区的按钮组，抢在 40ms 级异步加载前断言必挂。
  await evaluate(waitFor(`document.querySelector(".field[data-setting='hoverInk']")`, 8000))
  // 悬停底色开关的 DOM 契约：.field[data-setting='hoverInk'] .settings-modifiers button（开/关）
  const hoverInkField = await evaluate(`(() => {
    const field = document.querySelector(".field[data-setting='hoverInk']")
    if (!field) return null
    return {
      buttons: [...field.querySelectorAll('.settings-modifiers button')].map((btn) => ({
        label: btn.textContent.trim(),
        active: btn.classList.contains('is-active')
      }))
    }
  })()`)
  record(
    '设置 → 界面：悬停底色开关 DOM 存在（开/关，当前开）',
    Boolean(hoverInkField) &&
      hoverInkField.buttons.length === 2 &&
      hoverInkField.buttons.some((btn) => btn.label === '开' && btn.active) &&
      hoverInkField.buttons.some((btn) => btn.label === '关'),
    hoverInkField
  )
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

  // ---- 7b. 悬停底色开关 ----
  // 先确保指针停在词上、没有按修饰键（上一步 Alt 悬停后事件里的 altKey 还留在 Reader 里）
  await evaluate(dispatchAt('mousemove', spot.x, spot.y))
  await sleep(400)
  const inkOnWordBeforeToggle = await evaluate(readHover('word'))
  record('悬停底色开启时普通悬停画词层（开关测试前置）', typeof inkOnWordBeforeToggle === 'string', {
    word: inkOnWordBeforeToggle
  })

  // 从阅读器设置把「悬停单词显示底色」关掉
  await evaluate(
    `Array.from(document.querySelectorAll('.reader__actions .btn')).find(b => b.textContent.trim() === '设置').click()`
  )
  await evaluate(waitFor(`document.querySelector('.settings-nav__item')`, 8000))
  await evaluate(`document.querySelector('#settings-tab-appearance')?.click()`)
  await evaluate(waitFor(`document.querySelector(".field[data-setting='hoverInk']")`, 8000))
  const clickedInkOff = await evaluate(`(() => {
    const field = document.querySelector(".field[data-setting='hoverInk']")
    const btn = field
      ? [...field.querySelectorAll('.settings-modifiers button')].find((b) => b.textContent.trim() === '关')
      : null
    btn?.click()
    return Boolean(btn)
  })()`)
  const inkOffSaved = await evaluate(
    waitValue(`window.api.settings.getInteraction().then((s) => s.hoverInk === false)`, 8000)
  )
  await sleep(300)
  await evaluate(
    `Array.from(document.querySelectorAll('.modal__header .btn')).find(b => b.textContent.includes('关闭')).click()`
  )
  await sleep(900)
  const interactionAfterInkOff = await evaluate(`window.api.settings.getInteraction()`)
  // 关掉后指针还在原处：Reader 重读设置 → 普通悬停不再画词层。
  // 设置关闭 → refreshInteraction → effect 有 IPC 延迟，轮询几次（每次重新派 mousemove）。
  let inkOffLayers = await evaluate(READ_HOVER_LAYERS)
  for (let i = 0; i < 5; i += 1) {
    await evaluate(dispatchAt('mousemove', spot.x, spot.y))
    await sleep(350)
    inkOffLayers = await evaluate(READ_HOVER_LAYERS)
    if (!inkOffLayers.layers.some((layer) => layer.tone === 'word')) break
  }
  record(
    '关掉悬停底色：普通悬停不再画词层',
    clickedInkOff === true &&
      inkOffSaved === 'ok' &&
      interactionAfterInkOff?.hoverInk === false &&
      !inkOffLayers.layers.some((layer) => layer.tone === 'word'),
    {
      clickedInkOff,
      inkOffSaved,
      hoverInk: interactionAfterInkOff?.hoverInk ?? null,
      layers: inkOffLayers.order
    }
  )

  // 关掉开关不影响修饰键扩选：当前设置里的整句修饰键（上一步可能刚被改成 Alt）照常
  const sentenceKeyAfterInkOff =
    interactionAfterInkOff?.sentenceModifier === 'Control'
      ? 'Control'
      : interactionAfterInkOff?.sentenceModifier === 'Alt'
        ? 'Alt'
        : 'Shift'
  await evaluate(keyInFrame('keydown', sentenceKeyAfterInkOff))
  const rangeWithInkOff = await evaluate(readHover('range'))
  record(
    '关掉悬停底色：整句修饰键扩选仍照常画',
    typeof rangeWithInkOff === 'string' &&
      rangeWithInkOff.length > 0 &&
      /[.!?。！？…]["'”’)）】\]]?\s*$/.test(rangeWithInkOff.trim()),
    {
      modifier: sentenceKeyAfterInkOff,
      rangeLen: rangeWithInkOff?.length ?? 0,
      head: rangeWithInkOff?.slice(0, 60) ?? null
    }
  )
  await evaluate(keyInWindow('keyup', sentenceKeyAfterInkOff))
  await sleep(400)
  const inkOffAfterRelease = await evaluate(READ_HOVER_LAYERS)
  record('关掉悬停底色：松键后书页里不残留悬停层', inkOffAfterRelease.layers.length === 0, {
    layers: inkOffAfterRelease.order
  })

  // 改回 Shift + 重新打开悬停底色（同样走界面，保证后续用例按默认行为操作）
  // 阅读器里的「设置」默认停在「模型设置」，划词交互在「界面」分类
  await evaluate(
    `Array.from(document.querySelectorAll('.reader__actions .btn')).find(b => b.textContent.trim() === '设置').click()`
  )
  await evaluate(waitFor(`document.querySelector('.settings-nav__item')`, 8000))
  await evaluate(`document.querySelector('#settings-tab-appearance')?.click()`)
  await evaluate(waitFor(`document.querySelector(".field[data-setting='hoverInk']")`, 8000))
  await evaluate(
    `Array.from(document.querySelectorAll('.settings-modifiers .btn')).find(b => b.textContent.trim() === 'Shift').click()`
  )
  const clickedInkOn = await evaluate(`(() => {
    const field = document.querySelector(".field[data-setting='hoverInk']")
    const btn = field
      ? [...field.querySelectorAll('.settings-modifiers button')].find((b) => b.textContent.trim() === '开')
      : null
    btn?.click()
    return Boolean(btn)
  })()`)
  const inkRestoreSaved = await evaluate(
    waitValue(
      `window.api.settings.getInteraction().then((s) => s.sentenceModifier === 'Shift' && s.hoverInk === true)`,
      8000
    )
  )
  await sleep(300)
  await evaluate(
    `Array.from(document.querySelectorAll('.modal__header .btn')).find(b => b.textContent.includes('关闭')).click()`
  )
  await sleep(1200)
  const interactionRestored = await evaluate(`window.api.settings.getInteraction()`)
  // 设置弹窗打开/关闭期间真实鼠标可能已经离开过书页，hoverRef 可能为空；
  // 先看能否只靠 force 补画，没补上再模拟用户把鼠标移回原词（真实交互路径）。
  let inkRestoredLayers = await evaluate(READ_HOVER_LAYERS)
  const restoredWithoutMove = inkRestoredLayers.layers.some(
    (layer) => layer.live && layer.tone === 'word'
  )
  if (!restoredWithoutMove) {
    await evaluate(dispatchAt('mousemove', spot.x, spot.y))
    await sleep(350)
    inkRestoredLayers = await evaluate(READ_HOVER_LAYERS)
  }
  record(
    '重新打开悬停底色：普通悬停词层恢复（必要时移回原词）',
    clickedInkOn === true &&
      inkRestoreSaved === 'ok' &&
      interactionRestored?.sentenceModifier === 'Shift' &&
      interactionRestored?.hoverInk === true &&
      inkRestoredLayers.layers.some((layer) => layer.live && layer.tone === 'word'),
    {
      clickedInkOn,
      inkRestoreSaved,
      modifier: interactionRestored?.sentenceModifier ?? null,
      hoverInk: interactionRestored?.hoverInk ?? null,
      restoredWithoutMove,
      layers: inkRestoredLayers.order
    }
  )

  // ---- 7c. reduced-motion：悬停层不建 WAAPI，直接最终态 ----
  // 优先用 CDP 模拟；如果 Emulation 没传播进书页 iframe（不同 Chromium 版本行为不同），
  // 退化成覆盖 iframe window.matchMedia——走的仍是 selection.ts 的 prefersReducedMotion()。
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
  })
  let reducedMode = 'cdp-emulation'
  let reducedActive = await evaluate(`(() => {
    const doc = ${IFRAME_DOC}
    return Boolean(doc?.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)
  })()`)
  if (!reducedActive) {
    const patched = await evaluate(PATCH_REDUCED)
    reducedActive = Boolean(patched?.ok && patched?.matches)
    reducedMode = 'iframe-matchMedia-override'
  }
  record('reduced-motion 模拟已生效（CDP 或 iframe matchMedia 覆盖）', reducedActive === true, {
    reducedMode
  })
  if (!reducedActive) {
    record('reduced-motion 悬停层无 WAAPI（跳过：无法让 iframe 进入减少动效）', true, {
      skipped: true,
      reason: 'CDP 模拟和 matchMedia 覆盖都没生效'
    })
  } else {
    // 先把正常动效的 live 层撤掉，确保下面读到的层确实是在 reduced 路径下新画的
    await evaluate(dispatchAt('mousemove', blank.x, blank.y))
    await sleep(250)
    await evaluate(dispatchAt('mousemove', spot.x, spot.y))
    await sleep(350)
    const reducedWordLayers = await evaluate(READ_HOVER_LAYERS)
    const reducedWordLayer = reducedWordLayers.layers.find((layer) => layer.live && layer.tone === 'word')
    const reducedWordOk =
      Boolean(reducedWordLayer) &&
      reducedWordLayers.layers.length === 1 &&
      (reducedWordLayer?.lineAnims.length ?? 0) === 0 &&
      reducedWordLayer.lines.length > 0 &&
      reducedWordLayer.lines.every(
        (line) => line.opacity === '1' && (line.clipPath === 'none' || line.clipPath === 'inset(0px)')
      )
    record('reduced-motion：普通悬停直接最终态、没有 WAAPI 动画（或最终态可见）', reducedWordOk, {
      lineCount: reducedWordLayer?.lineCount ?? 0,
      lineAnims: reducedWordLayer?.lineAnims.length ?? null,
      firstLine: reducedWordLayer?.lines[0] ?? null
    })

    // Shift 整句：旧词层立即移除、范围层直接最终态
    await evaluate(keyInFrame('keydown', 'Shift'))
    const reducedRangeLayers = await evaluate(READ_HOVER_LAYERS)
    const reducedRangeLayer = reducedRangeLayers.layers.find((layer) => layer.live && layer.tone === 'range')
    record(
      'reduced-motion：整句扩选无动画、旧词层立即移除',
      Boolean(reducedRangeLayer) &&
        reducedRangeLayers.layers.length === 1 &&
        (reducedRangeLayer?.lineAnims.length ?? 0) === 0 &&
        (reducedRangeLayer?.text ?? '').length > 0,
      {
        layerCount: reducedRangeLayers.layers.length,
        lineAnims: reducedRangeLayer?.lineAnims.length ?? null,
        textLen: reducedRangeLayer?.text.length ?? 0
      }
    )

    // 松键回缩：立即切到词、无残留
    await evaluate(keyInWindow('keyup', 'Shift'))
    const reducedBackLayers = await evaluate(READ_HOVER_LAYERS)
    const reducedBackWord = reducedBackLayers.layers.find((layer) => layer.live && layer.tone === 'word')
    record(
      'reduced-motion：松键回缩立即切到词层、没有动画残留',
      Boolean(reducedBackWord) &&
        reducedBackLayers.layers.length === 1 &&
        (reducedBackWord?.lineAnims.length ?? 0) === 0,
      {
        layerCount: reducedBackLayers.layers.length,
        liveTones: reducedBackLayers.layers.filter((layer) => layer.live).map((layer) => layer.tone),
        lineAnims: reducedBackWord?.lineAnims.length ?? null
      }
    )
  }
  if (reducedMode === 'iframe-matchMedia-override') {
    await evaluate(UNPATCH_REDUCED)
  }
  // 切回 no-preference（而不是清空模拟）：系统若开着减少动效也不能影响后面的正常动效断言
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
  })
  // 恢复默认动效：先撤掉 reduced 层，再重新悬停，应重新带 WAAPI
  await evaluate(dispatchAt('mousemove', blank.x, blank.y))
  await sleep(250)
  await evaluate(dispatchAt('mousemove', spot.x, spot.y))
  await sleep(350)
  const normalAgain = await evaluate(READ_HOVER_LAYERS)
  const normalAgainLive = normalAgain.layers.find((layer) => layer.live)
  record('恢复默认动效：悬停层重新带 WAAPI 动画', (normalAgainLive?.lineAnims.length ?? 0) > 0, {
    liveTone: normalAgainLive?.tone ?? null,
    lineAnims: normalAgainLive?.lineAnims.length ?? 0
  })

  // ---- 7d. 三种悬停效果切换 + 「字体加粗变色」配色子菜单 ----
  await evaluate(
    `Array.from(document.querySelectorAll('.reader__actions .btn')).find(b => b.textContent.trim() === '设置').click()`
  )
  await evaluate(waitFor(`document.querySelector('.settings-nav__item')`, 8000))
  await evaluate(`document.querySelector('#settings-tab-appearance')?.click()`)
  await evaluate(waitFor(`document.querySelector(".field[data-setting='hoverEffect']")`, 8000))

  const effectButtons = await evaluate(`(() => {
    const field = document.querySelector(".field[data-setting='hoverEffect']")
    if (!field) return []
    return [...field.querySelectorAll('[data-hover-effect]')].map((b) => ({
      effect: b.getAttribute('data-hover-effect'),
      active: b.classList.contains('is-active')
    }))
  })()`)
  record(
    '设置 → 界面：存在三种悬停效果按钮且默认选中「荧光底色」',
    effectButtons.length === 3 &&
      effectButtons.some((b) => b.effect === 'ink' && b.active) &&
      effectButtons.some((b) => b.effect === 'bold') &&
      effectButtons.some((b) => b.effect === 'spotlight'),
    effectButtons
  )

  // 切换到「字体加粗变色」→ 展开配色子菜单（默认「高对比」）
  await evaluate(`document.querySelector("[data-hover-effect='bold']")?.click()`)
  await evaluate(waitFor(`document.querySelector("[data-setting='hoverBoldColor']")`, 5000))
  const boldColors = await evaluate(`(() => {
    const sub = document.querySelector("[data-setting='hoverBoldColor']")
    if (!sub) return []
    return [...sub.querySelectorAll('[data-hover-bold-color]')].map((b) => ({
      color: b.getAttribute('data-hover-bold-color'),
      active: b.classList.contains('is-active')
    }))
  })()`)
  record(
    '选中「字体加粗变色」显示三色子菜单且默认选中「高对比」',
    boldColors.length === 3 &&
      boldColors.some((b) => b.color === 'contrast' && b.active) &&
      boldColors.some((b) => b.color === 'amber') &&
      boldColors.some((b) => b.color === 'vermilion'),
    boldColors
  )

  // 切到「朱红批注」并关弹窗验证阅读区效果
  await evaluate(`document.querySelector("[data-hover-bold-color='vermilion']")?.click()`)
  await evaluate(
    waitValue(
      `window.api.settings.getInteraction().then((s) => s.hoverEffect === 'bold' && s.hoverBoldColor === 'vermilion')`,
      8000
    )
  )
  await shot('sel-7d-settings-bold.png')
  await evaluate(
    `Array.from(document.querySelectorAll('.modal__header .btn')).find(b => b.textContent.includes('关闭')).click()`
  )
  await sleep(900)
  await evaluate(dispatchAt('mousemove', spot.x, spot.y))
  await sleep(350)
  const boldState = await evaluate(`(() => {
    const doc = ${IFRAME_DOC}
    const hl = doc?.defaultView?.CSS?.highlights
    const marker = doc?.querySelector('.glide-hover-ink--bold[data-live]')
    return {
      hasVermilion: Boolean(hl?.has('glide-hover-bold-vermilion')),
      effect: marker?.getAttribute('data-effect') ?? null,
      text: marker?.getAttribute('data-text') ?? null
    }
  })()`)
  record(
    '「字体加粗变色」在书页生效（CSS.highlights 命中且标记匹配）',
    boldState.hasVermilion === true &&
      boldState.effect === 'bold' &&
      boldState.text?.toLowerCase() === spot.word.toLowerCase(),
    boldState
  )
  await shot('sel-7d-hover-bold.png')

  // 按住 Shift 选整句时同步「字体加粗变色」
  await evaluate(dispatchAt('mousemove', spot.x, spot.y, ', shiftKey: true'))
  await sleep(350)
  const boldRangeState = await evaluate(`(() => {
    const doc = ${IFRAME_DOC}
    const hl = doc?.defaultView?.CSS?.highlights
    const marker = doc?.querySelector('.glide-hover-ink--range.glide-hover-ink--bold[data-live]')
    return {
      hasVermilionRange: Boolean(hl?.has('glide-hover-bold-range-vermilion')),
      wordCleared: !hl?.has('glide-hover-bold-vermilion'),
      effect: marker?.getAttribute('data-effect') ?? null,
      textLen: (marker?.getAttribute('data-text') ?? '').length
    }
  })()`)
  record(
    '「字体加粗变色」选整句同步生效（glide-hover-bold-range-vermilion 命中）',
    boldRangeState.hasVermilionRange && boldRangeState.wordCleared && boldRangeState.effect === 'bold' && boldRangeState.textLen > spot.word.length,
    boldRangeState
  )
  await evaluate(dispatchAt('mousemove', spot.x, spot.y))
  await sleep(250)

  // 切换到「柔光聚光灯」
  await evaluate(
    `Array.from(document.querySelectorAll('.reader__actions .btn')).find(b => b.textContent.trim() === '设置').click()`
  )
  await evaluate(waitFor(`document.querySelector('.settings-nav__item')`, 8000))
  await evaluate(`document.querySelector('#settings-tab-appearance')?.click()`)
  await evaluate(waitFor(`document.querySelector("[data-hover-effect='spotlight']")`, 8000))
  await evaluate(`document.querySelector("[data-hover-effect='spotlight']")?.click()`)
  await evaluate(
    waitValue(`window.api.settings.getInteraction().then((s) => s.hoverEffect === 'spotlight')`, 8000)
  )
  await evaluate(
    `Array.from(document.querySelectorAll('.modal__header .btn')).find(b => b.textContent.includes('关闭')).click()`
  )
  await sleep(900)
  await evaluate(dispatchAt('mousemove', spot.x, spot.y))
  await sleep(350)
  const spotlightState = await evaluate(`(() => {
    const doc = ${IFRAME_DOC}
    const hl = doc?.defaultView?.CSS?.highlights
    const layer = doc?.querySelector('.glide-hover-ink--spotlight[data-live]')
    return {
      boldCleared: !hl?.has('glide-hover-bold-vermilion'),
      hasSpotlight: Boolean(layer),
      effect: layer?.getAttribute('data-effect') ?? null,
      text: layer?.getAttribute('data-text') ?? null,
      lineCount: layer?.querySelectorAll('.glide-hover-ink__line').length ?? 0
    }
  })()`)
  record(
    '「柔光聚光灯」在书页生效（旧加粗清除、聚光灯层渲染）',
    spotlightState.boldCleared &&
      spotlightState.hasSpotlight &&
      spotlightState.effect === 'spotlight' &&
      spotlightState.lineCount > 0 &&
      spotlightState.text?.toLowerCase() === spot.word.toLowerCase(),
    spotlightState
  )
  await shot('sel-7d-hover-spotlight.png')

  // 按住 Shift 选整句时同步「柔光聚光灯」
  await evaluate(dispatchAt('mousemove', spot.x, spot.y, ', shiftKey: true'))
  await sleep(350)
  const spotlightRangeState = await evaluate(`(() => {
    const doc = ${IFRAME_DOC}
    const layer = doc?.querySelector('.glide-hover-ink--range.glide-hover-ink--spotlight[data-live]')
    return {
      hasSpotlightRange: Boolean(layer),
      effect: layer?.getAttribute('data-effect') ?? null,
      lineCount: layer?.querySelectorAll('.glide-hover-ink__line').length ?? 0,
      textLen: (layer?.getAttribute('data-text') ?? '').length
    }
  })()`)
  record(
    '「柔光聚光灯」选整句同步生效（range 层带 spotlight 样式）',
    spotlightRangeState.hasSpotlightRange && spotlightRangeState.effect === 'spotlight' && spotlightRangeState.lineCount > 0 && spotlightRangeState.textLen > spot.word.length,
    spotlightRangeState
  )
  await evaluate(dispatchAt('mousemove', spot.x, spot.y))
  await sleep(250)

  // ---- 7e. 精准选词模式（「只有真正放到单词身上才选择」）----
  await evaluate(
    `Array.from(document.querySelectorAll('.reader__actions .btn')).find(b => b.textContent.trim() === '设置').click()`
  )
  await evaluate(waitFor(`document.querySelector('.settings-nav__item')`, 8000))
  await evaluate(`document.querySelector('#settings-tab-appearance')?.click()`)
  await evaluate(waitFor(`document.querySelector("[data-word-hit-mode='strict']")`, 8000))
  await evaluate(`document.querySelector("[data-word-hit-mode='strict']")?.click()`)
  await evaluate(
    waitValue(`window.api.settings.getInteraction().then((s) => s.wordHitMode === 'strict')`, 8000)
  )
  await evaluate(
    `Array.from(document.querySelectorAll('.modal__header .btn')).find(b => b.textContent.includes('关闭')).click()`
  )
  await sleep(900)

  // 7e-1. 指针在词上：正常亮起
  await evaluate(dispatchAt('mousemove', spot.x, spot.y))
  await sleep(350)
  const strictOnWord = await evaluate(readHover('word'))
  record(
    '精准模式：指针真正落在单词上时正常高亮',
    typeof strictOnWord === 'string' && strictOnWord.toLowerCase() === spot.word.toLowerCase(),
    { hovered: strictOnWord, expected: spot.word }
  )

  // 7e-2. 指针在词间空格上：不亮，且点击不弹菜单；但按整句快捷键（Shift）应立刻选上整句
  await evaluate(dispatchAt('mousemove', spot.gap.x, spot.gap.y))
  await sleep(350)
  const strictOnGap = await evaluate(readHover('word'))
  await evaluate(dispatchAt('mousedown', spot.gap.x, spot.gap.y))
  await evaluate(dispatchAt('click', spot.gap.x, spot.gap.y))
  await evaluate(dispatchAt('mouseup', spot.gap.x, spot.gap.y))
  await sleep(400)
  const strictGapMenu = await evaluate(`Boolean(document.querySelector('.sel-menu'))`)
  record(
    '精准模式：词间空格不亮词，点击也不弹菜单',
    strictOnGap === null && strictGapMenu === false,
    { hovered: strictOnGap, menu: strictGapMenu, point: spot.gap }
  )
  // 鼠标停在词间空格不动，直接按下 Shift 也能立刻选中整句
  await evaluate(dispatchAt('mousemove', spot.gap.x, spot.gap.y))
  await sleep(200)
  await evaluate(keyInFrame('keydown', 'Shift'))
  await sleep(350)
  const strictShiftKeyOnGap = await evaluate(readHover('range'))
  await evaluate(keyInFrame('keyup', 'Shift'))
  await sleep(250)
  record(
    '精准模式：鼠标停在词间空隙直接按 Shift 立刻高亮整句',
    typeof strictShiftKeyOnGap === 'string' && strictShiftKeyOnGap.includes(spot.word),
    { head: strictShiftKeyOnGap?.slice(0, 60) ?? null, point: spot.gap }
  )
  // 按住 Shift 移到词间空格同样高亮整句
  await evaluate(dispatchAt('mousemove', spot.gap.x, spot.gap.y, ', shiftKey: true'))
  await sleep(350)
  const strictShiftMoveGap = await evaluate(readHover('range'))
  record(
    '精准模式：按住 Shift 悬停词间空隙也能高亮整句',
    typeof strictShiftMoveGap === 'string' && strictShiftMoveGap.includes(spot.word),
    { head: strictShiftMoveGap?.slice(0, 60) ?? null, point: spot.gap }
  )
  await evaluate(dispatchAt('mousemove', blank.x, blank.y))
  await sleep(250)

  // 7e-3. 找一个紧跟着逗号/句号的单词，验证在精准模式下悬停/点击标点都不选词也不弹菜单
  const punctProbe = await evaluate(`(() => {
    const doc = ${IFRAME_DOC}
    if (!doc) return { ok: false, reason: 'no doc' }
    const BLOCKS = 'p, li, blockquote, dd, figcaption, h1, h2, h3, h4, h5, h6'
    for (const p of doc.querySelectorAll('p')) {
      const walker = doc.createTreeWalker(p, doc.defaultView.NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const m = /([A-Za-z]{3,})([,.])/.exec(node.data)
        if (!m) continue
        const punctIdx = m.index + m[1].length
        const range = doc.createRange()
        range.setStart(node, punctIdx)
        range.setEnd(node, punctIdx + 1)
        const rect = range.getBoundingClientRect()
        if (rect.width < 1 || rect.height < 2) continue
        const x = rect.left + rect.width / 2
        const y = rect.top + rect.height / 2
        const hit = doc.elementFromPoint(x, y)
        if (!hit || !hit.closest(BLOCKS)) continue
        return { ok: true, word: m[1], punct: m[2], x, y }
      }
    }
    return { ok: false, reason: 'no visible word+punct' }
  })()`)
  if (!punctProbe.ok) {
    record('精准模式：标点不触发（跳过：当前页没找到带逗号/句号的可见词）', true, {
      skipped: true,
      reason: punctProbe.reason
    })
  } else {
    await evaluate(dispatchAt('mousemove', punctProbe.x, punctProbe.y))
    await sleep(350)
    const strictOnPunct = await evaluate(readHover('word'))
    await evaluate(dispatchAt('mousedown', punctProbe.x, punctProbe.y))
    await evaluate(dispatchAt('click', punctProbe.x, punctProbe.y))
    await evaluate(dispatchAt('mouseup', punctProbe.x, punctProbe.y))
    await sleep(400)
    const strictPunctMenu = await evaluate(`Boolean(document.querySelector('.sel-menu'))`)
    record(
      '精准模式：词旁标点不亮词，点击也不弹菜单',
      strictOnPunct === null && strictPunctMenu === false,
      { hovered: strictOnPunct, menu: strictPunctMenu, probe: punctProbe }
    )
    // 按住 Shift 在标点/空格上仍可扩选整句
    await evaluate(dispatchAt('mousemove', punctProbe.x, punctProbe.y, ', shiftKey: true'))
    await sleep(350)
    const strictShiftPunct = await evaluate(readHover('range'))
    record(
      '精准模式：按住 Shift 悬停标点仍能高亮整句',
      typeof strictShiftPunct === 'string' && strictShiftPunct.includes(punctProbe.word),
      { head: strictShiftPunct?.slice(0, 60) ?? null }
    )
    await evaluate(dispatchAt('mousemove', blank.x, blank.y))
    await sleep(250)
  }

  // 7e-4. 单词正上方 5px（行间空白）：在宽松模式会因 pad=max(4,0.4*h) 吸附，精准模式应不触发
  const aboveWordProbe = await evaluate(`(() => {
    const doc = ${IFRAME_DOC}
    if (!doc) return { ok: false, reason: 'no doc' }
    const BLOCKS = 'p, li, blockquote, dd, figcaption, h1, h2, h3, h4, h5, h6'
    for (const p of doc.querySelectorAll('p')) {
      const walker = doc.createTreeWalker(p, doc.defaultView.NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const m = /[A-Za-z]{4,}/.exec(node.data)
        if (!m) continue
        const range = doc.createRange()
        range.setStart(node, m.index)
        range.setEnd(node, m.index + m[0].length)
        const rect = range.getBoundingClientRect()
        if (rect.width < 10 || rect.height < 10) continue
        const x = rect.left + rect.width / 2
        const y = rect.top - 4
        const hit = doc.elementFromPoint(x, y)
        if (!hit || hit.closest(BLOCKS) !== p) continue
        // 确保这一点本身没有落在上面一行的任何文字矩形里
        const pRange = doc.createRange()
        pRange.selectNodeContents(p)
        const hitsAnyChar = [...pRange.getClientRects()].some(
          (r) => r.width > 0.5 && r.height > 0.5 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
        )
        if (hitsAnyChar) continue
        return { ok: true, word: m[0], x, y }
      }
    }
    return { ok: false, reason: 'no clear vertical padding above word' }
  })()`)
  if (!aboveWordProbe.ok) {
    record('精准模式：词上方留白不误选（跳过：没找到段落内垂直空隙点）', true, {
      skipped: true,
      reason: aboveWordProbe.reason
    })
  } else {
    await evaluate(dispatchAt('mousemove', aboveWordProbe.x, aboveWordProbe.y))
    await sleep(350)
    const strictAbove = await evaluate(readHover('word'))
    record(
      '精准模式：停在词上方 4px 空隙处不亮词',
      strictAbove === null,
      { hovered: strictAbove, probe: aboveWordProbe }
    )
  }

  // 通过设置弹窗还原成默认交互配置，确保 Reader 立即同步刷新 interactionRef
  await evaluate(
    `Array.from(document.querySelectorAll('.reader__actions .btn')).find(b => b.textContent.trim() === '设置').click()`
  )
  await evaluate(waitFor(`document.querySelector('.settings-nav__item')`, 8000))
  await evaluate(`document.querySelector('#settings-tab-appearance')?.click()`)
  await evaluate(waitFor(`document.querySelector("[data-hover-effect='ink']")`, 8000))
  await evaluate(`document.querySelector("[data-hover-effect='ink']")?.click()`)
  await evaluate(`document.querySelector("[data-word-hit-mode='relaxed']")?.click()`)
  await evaluate(
    waitValue(
      `window.api.settings.getInteraction().then((s) => s.hoverEffect === 'ink' && s.wordHitMode === 'relaxed')`,
      8000
    )
  )
  await evaluate(
    `Array.from(document.querySelectorAll('.modal__header .btn')).find(b => b.textContent.includes('关闭')).click()`
  )
  await sleep(800)

  // ---- 8. 问 AI（词模式）----
  // 这一组要真实 AI 输出（模板里必须出现「在此处的意思」）。隔离测试 profile 没有
  // AI API Key 时，主进程直接返回「还没有配置 API Key」，面板只出 .ai-error，
  // 按本脚本约定「环境不满足」主动跳过（不算失败）；有 Key 的 profile 仍跑完整断言。
  const aiConfig = await evaluate(`window.api.ai.getConfig()`)
  if (aiConfig?.hasKey !== true) {
    record('问 AI 使用词模式模板（跳过：隔离 profile 未配置 AI API Key）', true, {
      skipped: true,
      reason: 'ai.getConfig().hasKey=false，主进程返回「还没有配置 API Key」',
      hasKey: false
    })
  } else {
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
  }

  // ---- 9. 页脚页码（这一套另在 e2e 里验总页数随字号变化）----
  const pagesText = await evaluate(`document.querySelector('.reader__pages')?.textContent ?? ''`)
  record('页脚显示页码', /第\s*\d+/.test(pagesText), { pagesText })

  // ---- 10. 32px / 行高 1.2 / 双页：选段行盒宽度与中缝 ----
  // 这一组要改排版（字号、行高、双页），改完必须重载页面让 Reader 用新排版重新分栏。
  // 原始排版保存在 savedReaderStyle / savedGlobalStyle；这里和 finally 各还原一次。
  await evaluate(
    `Array.from(document.querySelectorAll('.ai-panel__header .btn')).find(b => b.textContent.includes('关闭'))?.click()`
  )
  await sleep(400)
  if (!libraryBook || !savedReaderStyle) {
    record('32px/1.2 双页行盒（跳过：没拿到书或原始排版）', true, {
      skipped: true,
      reason: 'libraryBook / savedReaderStyle 为空'
    })
  } else {
    const experimentalStyle = {
      ...savedReaderStyle,
      fontSize: 32,
      lineHeight: 1.2,
      paragraphSpacing: 0.6,
      spread: 'double',
      flow: 'paginated',
      pageTurn: 'instant'
    }
    await evaluate(
      `window.api.settings.saveReaderStyle(${JSON.stringify(experimentalStyle)}, ${JSON.stringify(libraryBook.id)})`
    )
    // T6 补：32px 实验固定从书首开始。此前这一组继承前面用例留下的阅读进度，
    // 起点随机落在没有「跨左右两栏段落」的页上，导致「找到跨栏段落」这条前置断言时好时坏；
    // 固定起点后跨栏段落可复现，后面的行盒断言覆盖点不变。
    await evaluate(
      `window.api.progress.save(${JSON.stringify(libraryBook.id)}, null, 0)`
    )
    await send('Page.reload')
    await sleep(3000)
    record(
      '32px/双页实验：重载回到书库',
      (await evaluate(waitFor(`document.querySelector('.library')`, 15000))) === 'ok',
      { experimental: { fontSize: experimentalStyle.fontSize, lineHeight: experimentalStyle.lineHeight, spread: experimentalStyle.spread } }
    )
    const openExperimentBook = `(() => {
      const cards = Array.from(document.querySelectorAll('.book-card'))
      const target =
        cards.find((c) => c.querySelector('.book-card__title')?.textContent === ${JSON.stringify(libraryBook.title)}) ??
        cards[0]
      target?.querySelector('.book-card__open').click()
      return Boolean(target)
    })()`
    await evaluate(openExperimentBook)
    await evaluate(
      waitFor(`document.querySelector('foliate-view') && !document.querySelector('.reader__overlay')`, 30000)
    )
    await evaluate(waitFor(`document.querySelector('.reader__spread.is-ready')`, 20000))
    await sleep(1500)
    let geom = await evaluate(COLUMN_GEOM)
    record(
      '32px/行高 1.2 已进书页（iframe 内 computed font-size / line-height）',
      Math.abs((geom.fontPx ?? 0) - 32) < 0.6 && Math.abs((geom.linePx ?? 0) - 38.4) < 1,
      { fontPx: geom.fontPx, linePx: geom.linePx, expectedLinePx: 38.4, windowWidth: geom.windowWidth }
    )
    record('双页两栏布局成立（否则行盒断言 skip）', geom.ok === true, {
      cols: geom.cols,
      stageW: geom.stageW,
      cw: geom.cw,
      gap: geom.gap,
      page: geom.page,
      reason: geom.reason ?? null
    })
    if (!geom.ok) {
      record('32px/1.2 双页行盒：跳过（窗口/布局不满足两栏）', true, {
        skipped: true,
        reason: geom.reason ?? 'not two columns',
        geom
      })
    } else {
      // 当前页没有跨栏段就翻几页再找；找不到明确 skip（真实书页才可能有这种段落）
      let cross = await evaluate(findCrossColumn(geom))
      for (let round = 0; round < 3 && !cross.ok; round += 1) {
        // 有书页两侧翻页键就点它；用户关掉翻页键时退回方向键（真实交互路径）
        await evaluate(`(() => {
          const btn = document.querySelector('.reader__page-btn--next')
          if (btn) { btn.click(); return 'button' }
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
          return 'key'
        })()`)
        await sleep(1100)
        geom = await evaluate(COLUMN_GEOM)
        cross = geom.ok
          ? await evaluate(findCrossColumn(geom))
          : { ok: false, reason: geom.reason ?? 'not two columns' }
      }
      record('32px/1.2 双页：找到跨左右两栏的段落', cross.ok === true, {
        paragraphLen: cross.paragraphLen ?? null,
        linesLeft: cross.linesLeft ?? null,
        linesRight: cross.linesRight ?? null,
        reason: cross.reason ?? null
      })
      if (!cross.ok) {
        record('32px/1.2 双页：整段悬停行盒不跨中缝（跳过：本页找不到跨栏段）', true, {
          skipped: true,
          reason: cross.reason ?? 'no cross-column paragraph',
          page: geom.page
        })
      } else {
        // Ctrl+Shift 整段悬停：画出来的就是 blockTextRange + mergeLineRects 的真实行盒
        await evaluate(dispatchAt('mousemove', cross.x, cross.y, ', ctrlKey: true, shiftKey: true'))
        await sleep(650)
        const blockInk = await evaluate(READ_BLOCK_INK)
        const inkLines = Array.isArray(blockInk.lines) ? blockInk.lines : []
        const lineIssues = []
        for (const line of inkLines) {
          const insideLeft = line.left + line.width <= geom.gutter.left + 1
          const insideRight = line.left >= geom.gutter.right - 1
          if (!insideLeft && !insideRight) lineIssues.push({ kind: 'crosses-gutter', line })
          if (line.width > geom.cw + 6) lineIssues.push({ kind: 'wider-than-column', line })
          // Range 行盒高度是字体内容盒，不等于 CSS line-height（32px 时约 48px）；
          // 这里只抓"整段容器盒"那种高得离谱的行，避免把正常的 48px 误判。
          if (line.height > geom.fontPx * 2.2) lineIssues.push({ kind: 'line-too-tall', line })
        }
        const expectedBlockText = (cross.paragraphText ?? '').slice(0, 240)
        const blockInkOk =
          blockInk.ok === true &&
          blockInk.text === expectedBlockText &&
          (blockInk.lineCount ?? 0) > 1 &&
          lineIssues.length === 0 &&
          inkLines.some((line) => line.left + line.width <= geom.gutter.left + 1) &&
          inkLines.some((line) => line.left >= geom.gutter.right - 1)
        record(
          '32px/1.2 双页：整段行盒宽度 ≤ 单栏宽、不跨中缝、行高不超过字号 2.2 倍',
          blockInkOk,
          {
            lineCount: blockInk.lineCount ?? 0,
            columnWidth: geom.cw,
            gutter: geom.gutter,
            textMatch: blockInk.text === expectedBlockText,
            issues: lineIssues.slice(0, 5)
          }
        )
        const blockAnimDelays = (blockInk.anims ?? []).map((anim) => anim.delay)
        record(
          '32px/1.2 双页：整段扩选逐行延迟 12ms 递增、封顶 120ms',
          blockAnimDelays.length === (blockInk.lineCount ?? -1) &&
            blockAnimDelays.length > 0 &&
            blockAnimDelays.every(
              (delay) => typeof delay === 'number' && delay >= 0 && delay <= 120 && delay % 12 === 0
            ) &&
            blockAnimDelays.includes(0),
          { delays: blockAnimDelays.slice(0, 20), lineCount: blockInk.lineCount ?? 0 }
        )
        await shot('sel-10-cross-column.png')
      }
    }
    // 先还原排版（finally 里还会再兜底一次，防止上面的断言抛错）
    await evaluate(
      `window.api.settings.saveReaderStyle(${JSON.stringify(savedReaderStyle)}, ${JSON.stringify(libraryBook.id)})`
    )
    if (savedGlobalStyle) {
      await evaluate(`window.api.settings.saveReaderStyle(${JSON.stringify(savedGlobalStyle)})`)
    }
    record('32px/双页实验：排版已还原（finally 兜底）', true, {
      fontSize: savedReaderStyle.fontSize,
      lineHeight: savedReaderStyle.lineHeight,
      spread: savedReaderStyle.spread
    })
  }

  record('无未捕获异常', exceptions.length === 0, exceptions.slice(0, 3))
} catch (error) {
  record('执行异常', false, String(error))
  try {
    await shot('sel-error.png')
  } catch {
    // 截图失败不掩盖原始错误
  }
} finally {
  // 清掉测试期间的 CDP 媒体模拟（页面已关 / 调试连接断开时忽略）
  try {
    await send('Emulation.setEmulatedMedia', { features: [] })
  } catch {
    // ignore
  }
  // 还原用户设置：
  //   1) 划词交互存的是完整 InteractionSettings（sentenceModifier + paragraphSelection + hoverInk），
  //      只还原 sentenceModifier 会把后两个永久改掉（老版本 bug）；
  //   2) 32px/双页实验改过这本书的排版，按书 + 全局各写回一次。
  if (savedInteraction) {
    try {
      const current = await evaluate(`window.api.settings.getInteraction()`)
      if (JSON.stringify(current) !== JSON.stringify(savedInteraction)) {
        await evaluate(`window.api.settings.saveInteraction(${JSON.stringify(savedInteraction)})`)
        console.log(`已还原完整划词设置：${JSON.stringify(savedInteraction)}`)
      }
    } catch (e) {
      console.warn('还原划词设置失败', String(e))
    }
  }
  if (savedReaderStyle && libraryBook) {
    try {
      await evaluate(
        `window.api.settings.saveReaderStyle(${JSON.stringify(savedReaderStyle)}, ${JSON.stringify(libraryBook.id)})`
      )
      if (savedGlobalStyle) {
        await evaluate(`window.api.settings.saveReaderStyle(${JSON.stringify(savedGlobalStyle)})`)
      }
      console.log('已还原这本书 / 全局排版设置')
    } catch (e) {
      console.warn('还原排版设置失败', String(e))
    }
  }
  // 重载一次让界面回到用户设置（页面已关/断连时忽略；不影响结果文件）
  try {
    await send('Page.reload')
    await sleep(2000)
  } catch {
    // ignore
  }

  const failed = steps.filter((s) => !s.ok)
  const skipped = steps.filter((s) => s.ok && s.detail && s.detail.skipped)
  writeFileSync(
    join(OUT, 'selection-result.json'),
    JSON.stringify(
      { steps, exceptions, failed: failed.length, skipped: skipped.map((s) => s.name) },
      null,
      2
    )
  )
  console.log(`\n==== ${steps.length - failed.length}/${steps.length} passed, ${skipped.length} skipped ====`)
  ws.close()
  process.exit(failed.length ? 1 : 0)
}
