import { Fragment, useEffect, useRef, useState, type CSSProperties } from 'react'
import { Pause, Play, Square, Volume2 } from 'lucide-react'
import { SectionHead } from '../components/SectionHead'
import { AI_QUOTE } from '../data/chapter'
import { getEnglishVoices, speak, speakWord, speechSupported, stopSpeaking } from '../lib/speech'
import './tts.css'

const WORDS = AI_QUOTE.split(' ')
const WAVE = Array.from({ length: 64 }, (_, index) => 0.18 + 0.82 * Math.abs(Math.sin(index * 1.37) * Math.cos(index * 0.43)))
const RATES = [0.8, 1, 1.2]

export function TtsSection() {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([])
  const [voiceName, setVoiceName] = useState('')
  const [rate, setRate] = useState(1)
  const [playing, setPlaying] = useState(false)
  const [cursor, setCursor] = useState(-1)
  const [error, setError] = useState<string | null>(null)
  const [fallbackNote, setFallbackNote] = useState(false)
  const mounted = useRef(true)
  const visualTimer = useRef<number | null>(null)

  const clearVisual = () => {
    if (visualTimer.current !== null) {
      window.clearInterval(visualTimer.current)
      visualTimer.current = null
    }
  }

  // 没有可用语音时（例如 Linux 或静音环境），用时间轴把逐词高亮演完
  const startVisual = () => {
    clearVisual()
    setPlaying(true)
    setFallbackNote(true)
    setError(null)
    setCursor(0)
    let index = 0
    visualTimer.current = window.setInterval(() => {
      index += 1
      if (index >= WORDS.length) {
        setCursor(WORDS.length)
        setPlaying(false)
        clearVisual()
        return
      }
      setCursor(index)
    }, 240 / rate)
  }

  useEffect(() => {
    mounted.current = true
    const load = () => {
      const list = getEnglishVoices()
      setVoices(list)
      setVoiceName((current) => {
        if (current) return current
        const preferred =
          list.find((voice) => /aria|jenny|guy|andrew/i.test(voice.name)) ??
          list.find((voice) => /^en[-_]US/i.test(voice.lang)) ??
          list[0]
        return preferred?.name ?? ''
      })
    }
    load()
    window.speechSynthesis?.addEventListener('voiceschanged', load)
    return () => {
      mounted.current = false
      window.speechSynthesis?.removeEventListener('voiceschanged', load)
      clearVisual()
      stopSpeaking()
    }
  }, [])

  const play = () => {
    if (playing) {
      clearVisual()
      stopSpeaking()
      setPlaying(false)
      setCursor(-1)
      setFallbackNote(false)
      return
    }
    if (!speechSupported()) {
      startVisual()
      return
    }
    setError(null)
    setFallbackNote(false)
    setPlaying(true)
    setCursor(0)
    speak(AI_QUOTE, {
      rate,
      voiceName,
      onWord: (index) => {
        if (mounted.current) setCursor(index)
      },
      onDone: () => {
        if (!mounted.current) return
        clearVisual()
        setPlaying(false)
        setCursor(WORDS.length)
      },
      onError: () => {
        if (!mounted.current) return
        startVisual()
      },
    })
  }

  const stop = () => {
    clearVisual()
    stopSpeaking()
    setPlaying(false)
    setCursor(-1)
    setFallbackNote(false)
    setError(null)
  }

  const speakOne = (word: string, index: number) => {
    if (!speechSupported()) return
    clearVisual()
    setFallbackNote(false)
    setError(null)
    stopSpeaking()
    setPlaying(false)
    setCursor(index)
    speakWord(word, {
      rate,
      voiceName,
      onDone: () => {
        if (mounted.current) setCursor(-1)
      },
      onError: (message) => {
        if (mounted.current) setError(message)
      },
    })
  }

  const progress = cursor < 0 ? 0 : cursor / WORDS.length

  return (
    <section className="section tts" id="tts">
      <div className="page">
        <SectionHead
          no="05"
          label="朗读 · Listen"
          title={
            <>
              让书自己读，
              <br />
              让眼睛歇一会儿。
            </>
          }
          lede="Edge 的神经网络音色，免 Key、免费用；读到哪里，哪个词就亮起来。点一个词，也可以只听那一个。"
          aside={
            <div className="tts__quick">
              <span className="status-dot" />
              逐词高亮 · 长文预取 · 本地缓存
            </div>
          }
        />

        <div className="tts__stage">
          <header className="tts__top">
            <span className="tts__engine">
              <i className={playing ? 'is-live' : ''} />
              Edge 神经网络音色
            </span>
            <span className="tts__lang">en-US · 逐词高亮</span>

            <label className="tts__voice">
              音色
              <select
                value={voiceName}
                onChange={(event) => setVoiceName(event.target.value)}
                disabled={voices.length === 0}
              >
                {voices.length === 0 ? (
                  <option value="">系统默认语音</option>
                ) : (
                  voices.map((voice) => (
                    <option key={voice.name} value={voice.name}>
                      {voice.name
                        .replace(/^Microsoft\s+/i, '')
                        .replace(/\s*-\s*English.*$/i, '')}
                    </option>
                  ))
                )}
              </select>
            </label>

            <div className="tts__rate" role="group" aria-label="语速">
              {RATES.map((item) => (
                <button
                  key={item}
                  type="button"
                  className={rate === item ? 'is-active' : ''}
                  onClick={() => setRate(item)}
                >
                  {item}×
                </button>
              ))}
            </div>
          </header>

          <div className="tts__body">
            <p className={`tts__line${playing ? ' is-playing' : ''}`}>
              {WORDS.map((word, index) => (
                <Fragment key={`${word}-${index}`}>
                  <button
                    type="button"
                    className={`tts__w${index < cursor ? ' is-said' : ''}${index === cursor ? ' is-now' : ''}`}
                    onClick={() => speakOne(word, index)}
                    title={`单独听 ${word}`}
                  >
                    {word}
                  </button>{' '}
                </Fragment>
              ))}
            </p>

            <div className={`tts__wave${playing ? ' is-playing' : ''}`} aria-hidden>
              {WAVE.map((height, index) => (
                <i
                  key={index}
                  className={index / WAVE.length <= progress ? 'is-played' : ''}
                  style={{
                    height: `${height * 100}%`,
                    animationDelay: `${(index % 9) * 0.07}s`,
                  }}
                />
              ))}
            </div>
          </div>

          <div className="tts__controls">
            <button
              type="button"
              className={`tts__play${playing ? ' is-playing' : ''}`}
              onClick={play}
              aria-label={playing ? '停止朗读' : '开始朗读'}
            >
              {playing ? <Pause size={18} strokeWidth={1.8} /> : <Play size={18} strokeWidth={1.8} />}
            </button>

            <div className="tts__progress">
              <span style={{ width: `${progress * 100}%` }} />
              <i style={{ left: `${progress * 100}%` }} />
            </div>

            <span className="tts__count">
              <b className="num">{Math.min(cursor + 1, WORDS.length)}</b>
              <span className="num">/ {WORDS.length} 词</span>
            </span>

            <button type="button" className="tts__stop" onClick={stop} aria-label="停止">
              <Square size={12} strokeWidth={2} />
            </button>
          </div>

          <p className="tts__hint">
            {fallbackNote ? (
              <span className="tts__fallback">
                当前环境没有可用英文语音，正在用时间轴演示逐词高亮；桌面版使用 Edge 神经网络音色。
              </span>
            ) : error ? (
              <span className="tts__error">{error}</span>
            ) : (
              <>
                点播放，跟着声音读一遍；点任意单词可以只听那个词。
                <span className="tts__hint-note">网页演示使用浏览器系统语音；桌面版使用 Edge 神经网络音色。</span>
              </>
            )}
          </p>
        </div>

        <div className="tts__features">
          <article data-reveal>
            <span className="tts__feature-icon">
              <Volume2 size={15} strokeWidth={1.7} />
            </span>
            <h3>逐词高亮</h3>
            <p>词边界时间轴映射回书页 Range，声音走到哪里，哪个词就亮起来。翻页也不会断。</p>
          </article>
          <article data-reveal style={{ '--d': 1 } as CSSProperties}>
            <span className="tts__feature-icon">
              <i className="tts__feature-bar" />
            </span>
            <h3>长文预取</h3>
            <p>读到这一段，下一段已经在合成。缓存按「引擎 + 音色 + 语速 + 文本」存本地，重复段落不再等。</p>
          </article>
          <article data-reveal style={{ '--d': 2 } as CSSProperties}>
            <span className="tts__feature-icon tts__feature-icon--jade">
              <i className="tts__feature-dot" />
            </span>
            <h3>一个窗口，一个声音</h3>
            <p>查词发音、AI 朗读原文、整本书朗读共享一条 speech bus：新的声音响起，旧的自动停。</p>
          </article>
        </div>
      </div>
    </section>
  )
}
