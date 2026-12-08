export type SpeakHandlers = {
  rate?: number
  voiceName?: string | null
  onWord?: (index: number) => void
  onDone?: () => void
  onError?: (message: string) => void
}

let fallbackTimer: number | null = null
let boundarySeen = false

export function speechSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window
}

export function getEnglishVoices(): SpeechSynthesisVoice[] {
  if (!speechSupported()) return []
  return window.speechSynthesis
    .getVoices()
    .filter((voice) => /^en([-_]|$)/i.test(voice.lang))
    .sort((a, b) => Number(b.localService) - Number(a.localService))
}

export function stopSpeaking() {
  if (!speechSupported()) return
  window.speechSynthesis.cancel()
  clearFallback()
}

function clearFallback() {
  if (fallbackTimer !== null) {
    window.clearInterval(fallbackTimer)
    fallbackTimer = null
  }
}

function wordIndexAt(text: string, charIndex: number): number {
  const head = text.slice(0, Math.max(0, charIndex))
  return head.split(/\s+/).filter(Boolean).length - 1
}

/**
 * 朗读一段英文。
 *
 * 优先用 speechSynthesis 的 boundary 事件做逐词高亮；部分系统语音（尤其是
 * 本地离线语音）不发 boundary，这时用按词长估算的时间轴兜底，保证演示不哑。
 * 只允许一条朗读在跑，和 App 里的 speech-bus 是同一个规矩。
 */
export function speak(text: string, handlers: SpeakHandlers = {}) {
  if (!speechSupported()) {
    handlers.onError?.('当前浏览器不支持语音合成，桌面版使用 Edge 神经网络音色。')
    return
  }

  window.speechSynthesis.cancel()
  clearFallback()
  boundarySeen = false

  const rate = handlers.rate ?? 1
  const utterance = new SpeechSynthesisUtterance(text)
  utterance.rate = rate
  utterance.lang = 'en-US'

  const voices = getEnglishVoices()
  const voice =
    (handlers.voiceName && voices.find((v) => v.name === handlers.voiceName)) ||
    voices.find((v) => /^en[-_]US/i.test(v.lang)) ||
    voices[0]
  if (voice) {
    utterance.voice = voice
    utterance.lang = voice.lang
  }

  const words = text.split(/\s+/).filter(Boolean)
  let lastIndex = -1

  const emit = (index: number) => {
    if (index === lastIndex) return
    lastIndex = index
    handlers.onWord?.(Math.min(index, Math.max(0, words.length - 1)))
  }

  utterance.onboundary = (event) => {
    if (event.name && event.name !== 'word') return
    boundarySeen = true
    clearFallback()
    emit(wordIndexAt(text, event.charIndex))
  }

  utterance.onend = () => {
    clearFallback()
    handlers.onWord?.(words.length)
    handlers.onDone?.()
  }

  utterance.onerror = (event) => {
    clearFallback()
    if (event.error === 'interrupted' || event.error === 'canceled') return
    handlers.onError?.('这次朗读没有成功，再点一次试试。')
  }

  // boundary 兜底：英文约 2.6 词/秒，按词长分配每词时长
  const totalWeight = words.reduce((sum, word) => sum + Math.max(2, word.length) + 1.2, 0)
  const estimatedMs = (totalWeight / 2.6 / rate) * 90
  let elapsed = 0
  const weights = words.map((word) => ((Math.max(2, word.length) + 1.2) / totalWeight) * estimatedMs)

  fallbackTimer = window.setInterval(() => {
    if (boundarySeen) {
      clearFallback()
      return
    }
    elapsed += 80
    let acc = 0
    let index = 0
    for (let i = 0; i < weights.length; i += 1) {
      acc += weights[i]
      if (elapsed <= acc) {
        index = i
        break
      }
      index = i
    }
    if (elapsed >= estimatedMs) {
      clearFallback()
      emit(words.length)
      handlers.onDone?.()
      return
    }
    emit(index)
  }, 80)

  window.speechSynthesis.speak(utterance)
}

export function speakWord(word: string, handlers: Omit<SpeakHandlers, 'onWord'> = {}) {
  speak(word, { ...handlers, rate: handlers.rate ?? 0.92 })
}
