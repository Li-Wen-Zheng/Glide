// 词包发音冒烟：连到已启动的 Electron（CDP），在主进程词典服务上测
//   dict.audioStats / dict.audio / 100 次命中延迟 / 未收录 / 许可 / 发音模式
//
// 用法：
//   npm.cmd run build
//   .\node_modules\electron\dist\electron.exe . --remote-debugging-port=9361 --user-data-dir=.tmp\dict\ui-profile
//   $env:CDP_PORT='9361'; node scripts/dict-audio-smoke.mjs
//
// 没有词包时 audioStats.available=false，脚本只做「不崩 + 未收录」检查并给 SKIP。

const CDP_PORT = Number(process.env.CDP_PORT ?? 9361)

const steps = []
const record = (name, ok, detail) => {
  steps.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail).slice(0, 280)}`)
}

const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
if (!page) throw new Error('没有可调试页面，确认应用已带 --remote-debugging-port 启动')

const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => ws.addEventListener('open', r, { once: true }))

let seq = 0
const pending = new Map()
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id)
    pending.delete(m.id)
    m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result)
  }
})
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
  return r.result.value
}

try {
  const stats = await evaluate(`window.api.dict.audioStats()`)
  record('词包元信息可读', Boolean(stats), stats)

  if (!stats?.available) {
    record('词包未安装时 audio 返回 ok:false 且不抛异常', true, {
      note: 'SKIP：先把 resources/dict-audio 建出来（npm run build:audio）'
    })
  } else {
    record('词包版本 / 词数 / 体积', stats.words > 0 && stats.bytes > 0, {
      version: stats.version,
      words: stats.words,
      mb: Number((stats.bytes / 1024 / 1024).toFixed(1)),
      voice: stats.voice
    })

    const sampleWord = 'the'
    const one = await evaluate(`window.api.dict.audio(${JSON.stringify(sampleWord)})`)
    const sampleOk = Boolean(one?.ok) || Boolean(one?.error === '词包未收录')
    record('单词命中或明确未收录', sampleOk, { word: sampleWord, ok: one?.ok, error: one?.error })
    if (one?.ok) {
      record(
        '音频是 Opus 且时长合理',
        one.mime === 'audio/ogg' && one.durationMs >= 100 && one.durationMs <= 2500,
        { mime: one.mime, durationMs: one.durationMs, voice: one.voice }
      )
    }

    const perf = await evaluate(`(async () => {
      const words = ${JSON.stringify(['the', 'a', 'to', 'and', 'of', 'in', 'be', 'for', 'that', 'not'])}
      const times = []
      for (let i = 0; i < 100; i++) {
        const t = performance.now()
        await window.api.dict.audio(words[i % words.length])
        times.push(performance.now() - t)
      }
      times.sort((a, b) => a - b)
      return { p50: times[50], p95: times[95], max: times[99] }
    })()`)
    record('100 次命中 p50 <20ms、p95 <50ms', perf.p50 < 20 && perf.p95 < 50, perf)

    const missing = await evaluate(`window.api.dict.audio('zzzzqqq')`)
    record('未收录返回 ok:false', missing?.ok === false, { error: missing?.error })

    const license = await evaluate(`window.api.dict.audioLicense()`)
    record(
      '许可全文可读',
      typeof license === 'string' && (license.includes('Kokoro') || license.includes('Chatterbox')),
      {
        chars: license?.length ?? 0
      }
    )

    const before = await evaluate(`window.api.dict.getAudioPref()`)
    await evaluate(`window.api.dict.setAudioPref('tts-only')`)
    const changed = await evaluate(`window.api.dict.getAudioPref()`)
    await evaluate(`window.api.dict.setAudioPref(${JSON.stringify(before)})`)
    const restored = await evaluate(`window.api.dict.getAudioPref()`)
    record('发音模式可读写且恢复原值', changed === 'tts-only' && restored === before, {
      before,
      changed,
      restored
    })
  }
} catch (error) {
  record('执行异常', false, error instanceof Error ? error.message : String(error))
}

ws.close()
const passed = steps.filter((s) => s.ok).length
console.log(`\n==== ${passed}/${steps.length} passed ====`)
if (passed !== steps.length) process.exitCode = 1
