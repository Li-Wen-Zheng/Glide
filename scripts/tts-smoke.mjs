// 朗读逐词高亮端到端冒烟（Windows 桌面版、构建产物 + 隔离 profile + CDP）
//
// 覆盖（D52）：
//   1. Edge 档合成带 XML 特殊字符的文本不再失败（& / < / 引号）
//   2. 词边界 sidecar：首次 network、第二次 cache 都带 words
//   3. 整段朗读：点击菜单 → 播放条 → 逐词高亮推进（±1 词内）
//   4. 暂停 / 继续 / 停止（暂停时时间与高亮都冻结）
//   5. 缓存命中仍然逐词高亮
//   6. 新朗读取消旧朗读
//   7. Esc 停止、回书库停止、切章停止
//   8. 单词读完自动收尾（bar 消失、高亮清空）
//   9. prefers-reduced-motion 下播放条不做入场动画
//  10. 超长段落（>800 字截断）降级整段高亮（找不到这样的可见段落则跳过）
//
// 用法：
//   npm.cmd run build
//   .\node_modules\electron\dist\electron.exe . --remote-debugging-port=9355 --user-data-dir=.tmp\tts\profile
//   $env:CDP_PORT='9355'; npm.cmd run smoke:tts
//
// 隔离 profile 用带书的 userData 副本（docs/11 D40/D51 的同一套做法）；本脚本会往该 profile 的
// TTS 缓存里写数据，跑完不会动真实用户目录。证据写到 .tmp/tts/。
import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const CDP_PORT = Number(process.env.CDP_PORT ?? 9355)
/** 隔离 profile 的 userData 目录（--user-data-dir 指向它）；TTS 缓存在 <profile>/cache/tts */
const PROFILE = process.env.TTS_PROFILE ?? join(ROOT, '.tmp', 'tts', 'profile')
const CACHE_DIR = join(PROFILE, 'cache', 'tts')
const OUT = join(ROOT, '.tmp', 'tts')
mkdirSync(OUT, { recursive: true })

const steps = []
const record = (name, ok, detail) => {
  steps.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail).slice(0, 400)}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---------------------------------------------------------------- CDP 基础

const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
if (!page) throw new Error(`CDP ${CDP_PORT} 上没有页面目标`)
const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 256 * 1024 * 1024 })
await new Promise((res, rej) => {
  ws.once('open', res)
  ws.once('error', rej)
})

let seq = 0
const pending = new Map()
const exceptions = []
ws.on('message', (raw) => {
  const m = JSON.parse(raw.toString())
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id)
    pending.delete(m.id)
    m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m)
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
  const r = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true
  })
  if (r.result?.exceptionDetails)
    throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text)
  return r.result?.result?.value
}
const waitFor = async (expression, timeout = 20000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    try {
      if (await evaluate(expression)) return true
    } catch {
      // 页面切换瞬间 evaluate 可能失败，继续等
    }
    await sleep(120)
  }
  return false
}
const shot = async (name) => {
  const s = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(OUT, name), Buffer.from(s.result.data, 'base64'))
}

/** 等播放条进入「朗读中」状态（合成完成、音频真正开播；合成中会显示「合成中…」） */
const waitPlaying = (timeout = 30000) =>
  waitFor(
    `(() => { const b = document.querySelector('.tts-bar'); return Boolean(b && b.textContent.includes('朗读中')) })()`,
    timeout
  )

const DOC = `(document.querySelector('foliate-view')?.renderer?.getContents?.()[0]?.doc)`

/** 书页文档里读状态：播放条文案 / glide-tts 高亮 / <audio> 状态 */
const READ_STATE = `(() => {
  const doc = ${DOC}
  const bar = document.querySelector('.tts-bar')
  let highlight = null
  try {
    const h = doc?.defaultView?.CSS?.highlights?.get('glide-tts')
    if (h) {
      const parts = []
      for (const r of h) parts.push(r.toString())
      highlight = parts.join(' | ')
    }
  } catch (e) {
    highlight = 'ERR ' + e.message
  }
  const a = window.__ttsAudios?.at(-1)
  return {
    bar: bar ? bar.textContent.trim() : null,
    highlight,
    audio: a
      ? { paused: a.paused, t: Math.round(a.currentTime * 1000) / 1000, dur: Number.isFinite(a.duration) ? Math.round(a.duration * 10) / 10 : null }
      : null
  }
})()`

/**
 * 在书页里找一段 200~700 字符、当前可见的段落，返回段落归一化文本 + 若干词内坐标。
 * 段落文本用主进程同款 normalizeWhitespace（压空白 + trim），保证和 Reader 送 TTS 的文本一致。
 */
const FIND_PARAGRAPH = `(() => {
  const doc = ${DOC}
  if (!doc) return { ok: false, reason: 'no doc' }
  const BLOCKS = 'p, li, blockquote, dd'
  const normalize = (t) => t.replace(/\\s+/g, ' ').trim()
  for (const p of doc.querySelectorAll(BLOCKS)) {
    const raw = p.textContent || ''
    const text = normalize(raw)
    if (text.length < 200 || text.length > 700) continue
    const range = doc.createRange()
    range.selectNodeContents(p)
    const rects = [...range.getClientRects()].filter((r) => r.width > 2 && r.height > 2)
    if (rects.length < 2) continue
    const words = []
    const walker = doc.createTreeWalker(p, doc.defaultView.NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const re = /[A-Za-z]{3,}/g
      let m
      while ((m = re.exec(node.data))) {
        const r = doc.createRange()
        r.setStart(node, m.index)
        r.setEnd(node, m.index + m[0].length)
        const rc = r.getBoundingClientRect()
        if (rc.width < 6 || rc.height < 6) continue
        const x = rc.left + rc.width / 2
        const y = rc.top + rc.height / 2
        const hit = doc.elementFromPoint(x, y)
        if (!hit || hit.closest(BLOCKS) !== p) continue
        words.push({ word: m[0], x, y })
      }
    }
    if (words.length < 20) continue
    return { ok: true, text, words, len: text.length }
  }
  return { ok: false, reason: 'no suitable paragraph' }
})()`

/** 找超长段落（>1200 字）：验证 800 字截断后 token 利用率不足 → 整段高亮降级 */
const FIND_LONG_PARAGRAPH = `(() => {
  const doc = ${DOC}
  if (!doc) return { ok: false, reason: 'no doc' }
  const normalize = (t) => t.replace(/\\s+/g, ' ').trim()
  for (const p of doc.querySelectorAll('p')) {
    const text = normalize(p.textContent || '')
    if (text.length < 1200) continue
    const range = doc.createRange()
    range.selectNodeContents(p)
    const rect = range.getBoundingClientRect()
    if (rect.width < 40 || rect.height < 20) continue
    const x = rect.left + Math.min(40, rect.width / 2)
    const y = rect.top + Math.min(12, rect.height / 2)
    const hit = doc.elementFromPoint(x, y)
    if (!hit || hit.closest('p') !== p) continue
    return { ok: true, text, x, y, len: text.length }
  }
  return { ok: false, reason: 'no long paragraph on page' }
})()`

const FIND_WORD = `(() => {
  const doc = ${DOC}
  if (!doc) return { ok: false, reason: 'no doc' }
  const BLOCKS = 'p, li, blockquote, dd'
  for (const p of doc.querySelectorAll(BLOCKS)) {
    const re0 = /[A-Za-z]{6,}/g
    const walker = doc.createTreeWalker(p, doc.defaultView.NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      let m
      re0.lastIndex = 0
      while ((m = re0.exec(node.data))) {
        const r = doc.createRange()
        r.setStart(node, m.index)
        r.setEnd(node, m.index + m[0].length)
        const rc = r.getBoundingClientRect()
        if (rc.width < 8 || rc.height < 8) continue
        const x = rc.left + rc.width / 2
        const y = rc.top + rc.height / 2
        const hit = doc.elementFromPoint(x, y)
        if (!hit || hit.closest(BLOCKS) !== p) continue
        return { ok: true, word: m[0], x, y }
      }
    }
  }
  return { ok: false, reason: 'no word' }
})()`

/** 书页里在 (x,y) 上派发一次右键（ctrl+shift 时 resolveAt 会取整段，shift 时取整句） */
const rightClickAt = (x, y, ctrlKey, shiftKey) => `(() => {
  const doc = ${DOC}
  const el = doc.elementFromPoint(${x}, ${y}) || doc.body
  el.dispatchEvent(new doc.defaultView.MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, clientX: ${x}, clientY: ${y}, button: 2,
    ctrlKey: ${ctrlKey}, shiftKey: ${shiftKey}, view: doc.defaultView
  }))
  return true
})()`

/** 书页里在 (x,y) 上派发一次左键 click（普通点击 → 词/句菜单） */
const clickAt = (x, y) => `(() => {
  const doc = ${DOC}
  const el = doc.elementFromPoint(${x}, ${y}) || doc.body
  el.dispatchEvent(new doc.defaultView.MouseEvent('click', {
    bubbles: true, cancelable: true, clientX: ${x}, clientY: ${y}, button: 0, view: doc.defaultView
  }))
  return true
})()`

const clickMenuItem = (label) => `(() => {
  const item = [...document.querySelectorAll('.sel-menu__item')].find((b) => b.textContent.includes(${JSON.stringify(label)}))
  if (!item) return false
  item.click()
  return true
})()`

const menuItems = () =>
  evaluate(`[...document.querySelectorAll('.sel-menu__item')].map((b) => b.textContent.trim())`)

/** 归一化词比对 key：去 XML 实体残留、弯引号、大小写、非字母数字 */
const keyOf = (text) =>
  String(text ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/[\u2018\u2019]/g, "'")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')

const keyOfTexts = (text) => String(text ?? '').match(/[A-Za-z0-9']+/g)?.map(keyOf) ?? []

const findExpectedIndex = (words, timeMs) => {
  let found = -1
  for (let i = 0; i < words.length; i += 1) {
    if (words[i].offsetMs <= timeMs) found = i
    else break
  }
  return found
}

/** 当前高亮可能是 words 里的哪几条边界（同一段里重复出现的词会有多个候选）；对不上返回 [] */
const locateHighlight = (highlight, words) => {
  if (!highlight) return []
  const hlKeys = keyOfTexts(highlight).filter(Boolean)
  if (!hlKeys.length) return []
  const hlJoined = hlKeys.join('')
  // 1) 整条高亮文本 = 某条边界文本（服务端边界通常是一词一条；合并边界的高亮是多个
  //    token 的拼接，join 后同样等于边界原文）。重复词会有多个候选，交给调用方按时间就近判断。
  const exact = []
  for (let i = 0; i < words.length; i += 1) {
    const key = keyOf(words[i].text)
    if (key && key === hlJoined) exact.push(i)
  }
  if (exact.length) return exact
  // 2) 前缀/包含兜底：要求两边都不短于 3 个字符，避免单词 "a"/"of" 造成假匹配
  const loose = []
  for (let i = 0; i < words.length; i += 1) {
    const key = keyOf(words[i].text)
    if (!key || Math.min(key.length, hlJoined.length) < 3) continue
    if (hlJoined.includes(key) || key.includes(hlJoined)) loose.push(i)
  }
  return loose
}

// ---------------------------------------------------------------- 开跑

await send('Page.enable')
await send('Runtime.enable')

try {
  // 0) 环境：确保 Edge 引擎
  await evaluate(`window.api.tts.saveConfig({ engine: 'edge' })`)
  const cfg = await evaluate(`window.api.tts.getConfig()`)
  record('引擎是 Edge', cfg.engine === 'edge', cfg)
  record('桌面版有 tts.speak 通道', (await evaluate(`typeof window.api.tts.speak`)) === 'function')

  // 1) XML 特殊字符不再让 Edge 合成失败（旧实现这里会断链）
  const special = await evaluate(`window.api.tts.speak('Tom & Jerry <3 "quotes" and R&D.', 'sentence')`)
  record(
    'Edge 合成含 & < > 的文本',
    Boolean(special.ok && (special.bytes?.byteLength || special.data) && special.words?.length >= 3),
    { ok: special.ok, source: special.source, words: special.words?.length, error: special.error }
  )
  const special2 = await evaluate(`window.api.tts.speak('Tom & Jerry <3 "quotes" and R&D.', 'sentence')`)
  record(
    '含特殊字符的第二次是缓存命中且仍有词边界',
    special2.source === 'cache' && (special2.words?.length ?? 0) === (special.words?.length ?? -1),
    { source: special2.source, words: special2.words?.length, ms: special2.ms }
  )

  // 回到书库 → 打开书
  if (await evaluate(`Boolean(document.querySelector('foliate-view'))`)) {
    await evaluate(`document.querySelector('.reader__back')?.click()`)
    await waitFor(`Boolean(document.querySelector('.library'))`, 15000)
  }
  await evaluate(`document.querySelector('.book-card__open')?.click()`)
  const readerReady = await waitFor(`Boolean(${DOC})`, 30000)
  record('打开书页', readerReady)
  await sleep(2200)

  // patch <audio>.play，拿到播放元素的 paused/currentTime
  await evaluate(`(() => {
    window.__ttsAudios = []
    if (!window.__ttsPlayPatched) {
      window.__ttsPlayPatched = true
      const orig = HTMLMediaElement.prototype.play
      HTMLMediaElement.prototype.play = function (...args) {
        if (!window.__ttsAudios.includes(this)) window.__ttsAudios.push(this)
        return orig.apply(this, args)
      }
    }
    return true
  })()`)

  const spot = await evaluate(FIND_PARAGRAPH)
  record('找到可测段落', spot?.ok === true, spot?.ok ? { len: spot.len, words: spot.words.length } : spot)
  if (!spot?.ok) throw new Error('没有可测段落')

  // 2) 预取 + 缓存命中：同一段文字第二次应当 cache + 同数量词边界
  const pre1 = await evaluate(`window.api.tts.speak(${JSON.stringify(spot.text)}, 'paragraph')`)
  record('整段首次合成成功', Boolean(pre1.ok && (pre1.bytes?.byteLength || pre1.data) && pre1.words?.length > 5), {
    source: pre1.source,
    ms: pre1.ms,
    words: pre1.words?.length,
    error: pre1.error
  })
  const words = pre1.words ?? []
  const pre2 = await evaluate(`window.api.tts.speak(${JSON.stringify(spot.text)}, 'paragraph')`)
  record('整段第二次：cache 命中且带词边界（sidecar）', pre2.source === 'cache' && (pre2.words?.length ?? 0) === words.length, {
    source: pre2.source,
    ms: pre2.ms,
    words: pre2.words?.length
  })
  const prep = await evaluate(`window.api.tts.prepare(${JSON.stringify(spot.text)}, 'paragraph')`)
  record('预取（prepare）回报 hasWords', prep.ok === true && prep.hasWords === true, prep)

  // 2b) 旧缓存没有 sidecar 的懒回填：手动删掉所有 .words.json（模拟升级前落盘的 mp3），
  //     再 speak 同一段，应重新合成并补回词边界，而不是静默降级。
  let removedSidecars = 0
  try {
    for (const name of readdirSync(CACHE_DIR)) {
      if (!name.endsWith('.words.json')) continue
      unlinkSync(join(CACHE_DIR, name))
      removedSidecars += 1
    }
  } catch {
    // 缓存目录不存在就算了，下面的断言会暴露问题
  }
  const backfill = await evaluate(`window.api.tts.speak(${JSON.stringify(spot.text)}, 'paragraph')`)
  record(
    '旧缓存缺 sidecar 时懒回填词边界',
    removedSidecars > 0 && backfill.ok && (backfill.words?.length ?? 0) === words.length,
    { removedSidecars, source: backfill.source, ms: backfill.ms, words: backfill.words?.length }
  )
  const afterBackfill = await evaluate(`window.api.tts.speak(${JSON.stringify(spot.text)}, 'paragraph')`)
  record('回填后再命中缓存', afterBackfill.source === 'cache' && (afterBackfill.words?.length ?? 0) === words.length, {
    source: afterBackfill.source,
    ms: afterBackfill.ms,
    words: afterBackfill.words?.length
  })

  // 3) 菜单（Ctrl+Shift 右键 = 整段）→ 朗读
  const w = spot.words[Math.min(10, spot.words.length - 1)]
  await evaluate(rightClickAt(w.x, w.y, true, true))
  await sleep(350)
  const items = await menuItems()
  record('整段菜单出现且含朗读', items.includes('朗读') && items.length >= 7, items)
  await evaluate(clickMenuItem('朗读'))
  record('播放条出现', await waitFor(`Boolean(document.querySelector('.tts-bar'))`, 8000))
  record('进入播放状态（缓存命中，很快）', await waitPlaying(15000))

  // 4) 逐词推进（±1 词）
  await sleep(500)
  const samples = []
  for (let i = 0; i < 7; i += 1) {
    const st = await evaluate(READ_STATE)
    if (st?.audio && !st.audio.paused) {
      const expected = findExpectedIndex(words, st.audio.t * 1000)
      const got = locateHighlight(st.highlight, words)
      const ok =
        expected < 0
          ? // 服务端首词前有 50~150ms 前导静音。这段静音里应用是**故意**先点亮第 1 个词的
            // （Reader.tsx 里 `setTtsHighlight(spans[0].ranges)`，否则播放条会先闪一下「整句」再跳到「1/N」）。
            // 所以 expected < 0 时允许高亮落在 0 号词（locateHighlight 会把 "He" 这类词的所有出现都列出来，
            // 所以用 includes 判 0 号词在不在候选里）；除此之外必须没有高亮。
            got.length === 0 || got.includes(0)
          : got.some((index) => Math.abs(index - expected) <= 1)
      samples.push({ t: st.audio.t, expected, got, ok, highlight: st.highlight ?? null, bar: st.bar })
    }
    await sleep(380)
  }
  record('逐词高亮推进（每帧 ±1 词内）', samples.length >= 4 && samples.every((s) => s.ok), samples)
  record(
    '高亮确实在换词（≥3 种不同词）',
    new Set(samples.map((s) => keyOf(s.highlight))).size >= 3,
    samples.map((s) => s.highlight)
  )
  record(
    '播放条分母 = 对齐后的词条数（>0）',
    /\d+\s*\/\s*\d+\s*词/.test((await evaluate(READ_STATE))?.bar ?? ''),
    (await evaluate(READ_STATE))?.bar
  )
  const highlightPriority = await evaluate(`(() => {
    const doc = ${DOC}
    return doc?.defaultView?.CSS?.highlights?.get('glide-tts')?.priority ?? null
  })()`)
  record('逐词高亮 priority=10（盖过 D51 存储高亮 2~6）', highlightPriority === 10, { highlightPriority })
  await shot('tts-1-playing-word.png')

  // 5) 暂停：时间与高亮都冻结
  await evaluate(`document.querySelector('.tts-bar__btn[aria-label="暂停朗读"]')?.click()`)
  await sleep(250)
  const paused1 = await evaluate(READ_STATE)
  await sleep(750)
  const paused2 = await evaluate(READ_STATE)
  record('暂停：音频停住、高亮冻结、文案变已暂停', Boolean(paused1?.audio?.paused) && paused1.audio.t === paused2?.audio?.t && paused1.highlight === paused2?.highlight && (paused1?.bar ?? '').startsWith('已暂停'), {
    paused1,
    paused2
  })
  await shot('tts-2-paused.png')

  // 6) 继续
  await evaluate(`document.querySelector('.tts-bar__btn[aria-label="继续朗读"]')?.click()`)
  await sleep(900)
  const resumed = await evaluate(READ_STATE)
  record('继续：从暂停处续播并继续换词', Boolean(resumed?.audio && !resumed.audio.paused && resumed.audio.t > (paused2?.audio?.t ?? 0)), {
    t: resumed?.audio?.t,
    bar: resumed?.bar,
    highlight: resumed?.highlight
  })

  // 7) 停止
  await evaluate(`document.querySelector('.tts-bar__btn[aria-label="停止朗读"]')?.click()`)
  await sleep(350)
  const stopped = await evaluate(READ_STATE)
  record('停止：播放条消失、高亮清空、音频归零', !stopped?.bar && !stopped?.highlight && Boolean(stopped?.audio?.paused) && (stopped?.audio?.t ?? 1) === 0, stopped)
  await shot('tts-3-stopped.png')

  // 8) 缓存命中仍逐词高亮：再点一次同一段，播放条/高亮应在缓存速度内出现
  const t0 = Date.now()
  await evaluate(rightClickAt(w.x, w.y, true, true))
  await sleep(300)
  await evaluate(clickMenuItem('朗读'))
  const barShown = await waitFor(`Boolean(document.querySelector('.tts-bar'))`, 5000)
  const cacheDelay = Date.now() - t0
  const cachePlaying = await waitPlaying(15000)
  await sleep(700)
  const cacheState = await evaluate(READ_STATE)
  const cacheWordOk = Boolean(cacheState?.highlight) && /\d+\s*\/\s*\d+\s*词/.test(cacheState?.bar ?? '')
  record('缓存命中仍然逐词高亮', barShown && cachePlaying && cacheWordOk, { cacheDelay, bar: cacheState?.bar, highlight: cacheState?.highlight })
  await evaluate(`document.querySelector('.tts-bar__btn[aria-label="停止朗读"]')?.click()`)
  await sleep(250)

  // 9) 新朗读取消旧朗读
  await evaluate(rightClickAt(w.x, w.y, true, true))
  await sleep(300)
  await evaluate(clickMenuItem('朗读'))
  record('旧朗读进入播放状态', await waitPlaying(15000))
  await sleep(500)
  await evaluate(rightClickAt(w.x, w.y, true, true))
  await sleep(300)
  await evaluate(clickMenuItem('朗读'))
  await waitPlaying(15000)
  await sleep(700)
  const restart = await evaluate(READ_STATE)
  record(
    '新的朗读取消旧的（只有一个播放条、时间从头开始）',
    (await evaluate(`document.querySelectorAll('.tts-bar').length`)) === 1 && Boolean(restart?.audio && !restart.audio.paused && restart.audio.t < 2),
    { barCount: await evaluate(`document.querySelectorAll('.tts-bar').length`), t: restart?.audio?.t, bar: restart?.bar }
  )
  await evaluate(`document.querySelector('.tts-bar__btn[aria-label="停止朗读"]')?.click()`)
  await sleep(250)

  // 10) Esc 停止
  await evaluate(rightClickAt(w.x, w.y, true, true))
  await sleep(300)
  await evaluate(clickMenuItem('朗读'))
  record('Esc 前已开播', await waitPlaying(15000))
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
  await sleep(400)
  const escState = await evaluate(READ_STATE)
  record('Esc 停止朗读并清高亮', !escState?.bar && !escState?.highlight && Boolean(escState?.audio?.paused), escState)

  // 11) 回书库停止
  await evaluate(rightClickAt(w.x, w.y, true, true))
  await sleep(300)
  await evaluate(clickMenuItem('朗读'))
  record('回书库前已开播', await waitPlaying(15000))
  await sleep(400)
  await evaluate(`document.querySelector('.reader__back')?.click()`)
  const backOk = await waitFor(`Boolean(document.querySelector('.library'))`, 15000)
  await sleep(500)
  const backAudio = await evaluate(`window.__ttsAudios?.at(-1) ? { paused: window.__ttsAudios.at(-1).paused, t: window.__ttsAudios.at(-1).currentTime } : null`)
  record('回书库：朗读停止、无播放条', backOk && backAudio?.paused === true && backAudio?.t === 0, { backOk, backAudio })
  await sleep(300)

  // 12) 切章停止
  await evaluate(`document.querySelector('.book-card__open')?.click()`)
  await waitFor(`Boolean(${DOC})`, 30000)
  await sleep(2200)
  // 先换到另一章，保证下面"播放中跳章"一定跨 section（免得打开位置恰好就是目标章）
  const readIndex = `(() => document.querySelector('foliate-view')?.renderer?.getContents?.()[0]?.index ?? null)()`
  const startIndex = await evaluate(readIndex)
  const otherFraction = startIndex !== null && startIndex < 4 ? 0.9 : 0.15
  await evaluate(`document.querySelector('foliate-view').goToFraction(${otherFraction})`)
  await sleep(2200)
  const spot2 = await evaluate(FIND_PARAGRAPH)
  if (spot2?.ok) {
    const w2 = spot2.words[Math.min(5, spot2.words.length - 1)]
    await evaluate(rightClickAt(w2.x, w2.y, true, true))
    await sleep(300)
    await evaluate(clickMenuItem('朗读'))
    record('切章前已开播', await waitPlaying(40000))
    await sleep(600)
    const playIndex = await evaluate(readIndex)
    const jumpFraction = playIndex !== null && playIndex < 4 ? 0.9 : 0.15
    // 跳到另一章：跨章会触发 relocate → stopTts
    await evaluate(`document.querySelector('foliate-view').goToFraction(${jumpFraction})`)
    await sleep(2400)
    const afterIndex = await evaluate(readIndex)
    const chapterState = await evaluate(READ_STATE)
    record(
      '切章：朗读停止并清高亮',
      afterIndex !== playIndex && !chapterState?.bar && !chapterState?.highlight && Boolean(chapterState?.audio?.paused),
      { playIndex, afterIndex, state: chapterState }
    )
  } else {
    record('切章：朗读停止并清高亮', false, { reason: '第二段没找到', spot2 })
  }

  // 13) 单词自然读完：播放条自动消失、高亮清空（不用点停止）
  const word = await evaluate(FIND_WORD)
  if (word?.ok) {
    await evaluate(clickAt(word.x, word.y))
    await sleep(350)
    const wordItems = await menuItems()
    await evaluate(clickMenuItem('朗读'))
    record('单词进入播放状态', await waitPlaying(15000))
    const wordEnded = await waitFor(`!document.querySelector('.tts-bar')`, 15000)
    await sleep(300)
    const wordState = await evaluate(READ_STATE)
    record('单词朗读自然结束：bar 自动消失 + 高亮清空', wordEnded && !wordState?.highlight, {
      menu: wordItems,
      word: word.word,
      ended: wordEnded,
      state: wordState
    })
  } else {
    record('单词朗读自然结束：bar 自动消失 + 高亮清空', false, { reason: '没找到词', word })
  }

  // 14) reduced-motion：播放条不做入场动画
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  try {
    const word2 = await evaluate(FIND_WORD)
    if (word2?.ok) {
      await evaluate(clickAt(word2.x, word2.y))
      await sleep(300)
      await evaluate(clickMenuItem('朗读'))
      record('减少动效前已开播', await waitPlaying(15000))
      const anim = await evaluate(`(() => {
        const bar = document.querySelector('.tts-bar')
        return bar ? getComputedStyle(bar).animationName : null
      })()`)
      record('减少动效：播放条无入场动画', anim === 'none', { animationName: anim })
      await evaluate(`document.querySelector('.tts-bar__btn[aria-label="停止朗读"]')?.click()`)
      await sleep(200)
    } else {
      record('减少动效：播放条无入场动画', false, { reason: '没找到词' })
    }
  } finally {
    await send('Emulation.setEmulatedMedia', { features: [] })
  }

  // 15) 超长段落：token 利用率不足 → 降级整段高亮（找不到就跳过，不算失败）
  await waitFor(`Boolean(${DOC})`, 10000)
  const long = await evaluate(FIND_LONG_PARAGRAPH)
  if (long?.ok) {
    await evaluate(rightClickAt(long.x, long.y, true, true))
    await sleep(350)
    const longMenu = await menuItems()
    await evaluate(clickMenuItem('朗读'))
    record('超长段进入播放状态', await waitPlaying(90000))
    await sleep(900)
    const longState = await evaluate(READ_STATE)
    record('超长段落降级整段高亮（播放条显示整句）', (longState?.bar ?? '').includes('整句') && Boolean(longState?.highlight), {
      len: long.len,
      menu: longMenu,
      bar: longState?.bar,
      highlightHead: longState?.highlight?.slice(0, 80)
    })
    await evaluate(`document.querySelector('.tts-bar__btn[aria-label="停止朗读"]')?.click()`)
  } else {
    record('超长段落降级整段高亮（跳过：当前页面没有 >1200 字段落）', true, long)
  }

  // 16) 清空缓存：sidecar 跟着删干净
  const cleared = await evaluate('window.api.tts.clearCache()')
  let leftover = []
  try {
    leftover = readdirSync(CACHE_DIR).filter((n) => n.endsWith('.mp3') || n.endsWith('.words.json'))
  } catch {
    // 目录不在也算干净
  }
  record('清空缓存会连 sidecar 一起删', cleared.files === 0 && leftover.length === 0, {
    cleared,
    leftover: leftover.slice(0, 5)
  })

  // 17) 页面异常
  record('渲染进程无未捕获异常', exceptions.length === 0, exceptions.slice(0, 5))
} catch (e) {
  record('脚本执行完成', false, { error: e instanceof Error ? `${e.message}\n${e.stack?.split('\n').slice(0, 4).join('\n')}` : String(e) })
} finally {
  const passed = steps.filter((s) => s.ok).length
  const failed = steps.filter((s) => !s.ok)
  const result = { at: new Date().toISOString(), cdpPort: CDP_PORT, passed, total: steps.length, failed: failed.map((s) => s.name), steps, exceptions }
  writeFileSync(join(OUT, 'smoke-result.json'), JSON.stringify(result, null, 2))
  console.log(`\n==== ${passed}/${steps.length} 通过 ====`)
  if (failed.length) console.log('失败：', failed.map((s) => s.name).join(' / '))
  ws.close()
  process.exit(failed.length ? 1 : 0)
}
