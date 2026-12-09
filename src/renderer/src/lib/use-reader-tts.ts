/**
 * 阅读器正文朗读 Hook：统一管理主进程 Edge 合成 + Blob URL 播放 + rAF 逐词高亮 + 演讲总线互斥。
 */
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { SelectionUnit } from '@core/types'
import { createManagedAudioSource, disposeAudioElement } from './tts-audio'
import { announceSpeech, onOtherSpeech } from './speech-bus'
import {
  alignTtsWords,
  clearTtsHighlight,
  collectTtsTokens,
  indexAtTime,
  setTtsHighlight,
  type TtsWordSpan
} from './tts-highlight'
import type { ToastKind } from '../components/Toast'
import type { TtsPlaybackState, TtsSourceRange } from './reader-helpers'

export interface UseReaderTtsOptions {
  showToast: (text: string, kind?: ToastKind) => void
  toggleTtsRef: MutableRefObject<() => void>
}

export function useReaderTts({ showToast, toggleTtsRef }: UseReaderTtsOptions) {
  const [ttsPlayback, setTtsPlayback] = useState<TtsPlaybackState | null>(null)
  const ttsAudioRef = useRef<HTMLAudioElement | null>(null)
  const ttsAudioRevokeRef = useRef<(() => void) | null>(null)
  const ttsPhaseRef = useRef<'idle' | TtsPlaybackState['phase']>('idle')
  const ttsRequestIdRef = useRef(0)
  const ttsIndexRef = useRef(-1)
  const ttsSpansRef = useRef<TtsWordSpan[] | null>(null)
  const ttsRafRef = useRef<number | null>(null)
  const ttsDocRef = useRef<Document | null>(null)
  const ttsSourceRef = useRef<TtsSourceRange | null>(null)
  const stopTtsRef = useRef<() => void>(() => {})

  const paintTtsProgress = useCallback(() => {
    const spans = ttsSpansRef.current
    const audio = ttsAudioRef.current
    const doc = ttsDocRef.current
    if (!spans?.length || !audio || !doc) return
    const index = indexAtTime(spans, audio.currentTime * 1000)
    if (index < 0 || index === ttsIndexRef.current) return
    ttsIndexRef.current = index
    try {
      setTtsHighlight(doc, spans[index].ranges)
    } catch {
      // doc 已随换章销毁时忽略
    }
  }, [])

  const startTtsPump = useCallback(() => {
    if (ttsRafRef.current !== null) return
    const loop = (): void => {
      ttsRafRef.current = null
      if (ttsPhaseRef.current !== 'playing') return
      paintTtsProgress()
      ttsRafRef.current = requestAnimationFrame(loop)
    }
    ttsRafRef.current = requestAnimationFrame(loop)
  }, [paintTtsProgress])

  const stopTtsPump = useCallback(() => {
    if (ttsRafRef.current !== null) {
      cancelAnimationFrame(ttsRafRef.current)
      ttsRafRef.current = null
    }
  }, [])

  const stopTts = useCallback(() => {
    ttsRequestIdRef.current += 1
    ttsPhaseRef.current = 'idle'
    stopTtsPump()
    try {
      disposeAudioElement(ttsAudioRef.current, ttsAudioRevokeRef)
    } catch {
      // 元素不可用时忽略
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel()
      } catch {
        // 忽略环境差异
      }
    }
    ttsSpansRef.current = null
    ttsIndexRef.current = -1
    const doc = ttsDocRef.current
    ttsDocRef.current = null
    ttsSourceRef.current = null
    if (doc) {
      try {
        clearTtsHighlight(doc)
      } catch {
        // doc 已销毁
      }
    }
    setTtsPlayback(null)
  }, [stopTtsPump])

  useEffect(() => {
    stopTtsRef.current = stopTts
  }, [stopTts])

  useEffect(() => onOtherSpeech('book', () => stopTtsRef.current()), [])

  useEffect(
    () => () => {
      stopTtsRef.current()
    },
    []
  )

  // 朗读播放期间阻止系统息屏/休眠，暂停、停止或离开阅读器立即释放
  const keepAwake = ttsPlayback?.phase === 'playing'
  useEffect(() => {
    window.api?.app?.setKeepAwake?.(keepAwake)
    return () => {
      if (keepAwake) window.api?.app?.setKeepAwake?.(false)
    }
  }, [keepAwake])

  const pauseTts = useCallback(() => {
    if (ttsPhaseRef.current !== 'playing') return
    const audio = ttsAudioRef.current
    if (audio && audio.currentSrc) {
      audio.pause()
    } else if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.pause()
      } catch {
        return
      }
    } else {
      return
    }
    ttsPhaseRef.current = 'paused'
    stopTtsPump()
    setTtsPlayback((prev) => (prev ? { ...prev, phase: 'paused' } : prev))
  }, [stopTtsPump])

  const resumeTts = useCallback(() => {
    if (ttsPhaseRef.current !== 'paused') return
    const audio = ttsAudioRef.current
    if (audio && audio.currentSrc) {
      void audio
        .play()
        .then(() => {
          if (ttsPhaseRef.current !== 'paused') return
          ttsPhaseRef.current = 'playing'
          setTtsPlayback((prev) => (prev ? { ...prev, phase: 'playing' } : prev))
          startTtsPump()
        })
        .catch(() => {
          stopTts()
        })
      return
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.resume()
        ttsPhaseRef.current = 'playing'
        setTtsPlayback((prev) => (prev ? { ...prev, phase: 'playing' } : prev))
      } catch {
        stopTts()
      }
    }
  }, [startTtsPump, stopTts])

  const toggleTts = useCallback(() => {
    if (ttsPhaseRef.current === 'playing') pauseTts()
    else if (ttsPhaseRef.current === 'paused') resumeTts()
  }, [pauseTts, resumeTts])
  toggleTtsRef.current = toggleTts

  const speakSelectionAudio = useCallback(
    async (text: string, unit: SelectionUnit, source: TtsSourceRange | null): Promise<void> => {
      if (!text.trim()) return

      if (!window.api.tts) {
        stopTts()
        if (!('speechSynthesis' in window)) {
          showToast('当前环境不支持语音朗读', 'bad')
          return
        }
        const reqId = ttsRequestIdRef.current
        announceSpeech('book')
        const utterance = new SpeechSynthesisUtterance(text)
        utterance.lang = /[\u4e00-\u9fa5]/.test(text) ? 'zh-CN' : 'en-US'
        utterance.rate = 0.92
        ttsPhaseRef.current = 'playing'
        setTtsPlayback({ phase: 'playing', wordIndex: -1, wordCount: 0, engine: null })
        utterance.onend = () => {
          if (reqId === ttsRequestIdRef.current) stopTtsRef.current()
        }
        utterance.onerror = () => {
          if (reqId === ttsRequestIdRef.current) stopTtsRef.current()
        }
        window.speechSynthesis.speak(utterance)
        return
      }

      stopTts()
      const requestId = ttsRequestIdRef.current
      ttsSourceRef.current = source
      ttsPhaseRef.current = 'synth'
      setTtsPlayback({ phase: 'synth', wordIndex: -1, wordCount: 0, engine: null })

      try {
        const result = await window.api.tts.speak(text, unit)
        if (requestId !== ttsRequestIdRef.current) return
        if (!result.ok) {
          stopTts()
          showToast(result.error ?? '朗读失败：去「设置 → 朗读」检查配置', 'bad')
          return
        }

        const media = createManagedAudioSource(result, 'audio/mpeg')
        if (!media) {
          if (result.source === 'system') {
            announceSpeech('book')
            ttsPhaseRef.current = 'playing'
            setTtsPlayback({ phase: 'playing', wordIndex: -1, wordCount: 0, engine: null })
            return
          }
          stopTts()
          showToast(result.error ?? '朗读失败：未返回音频内容', 'bad')
          return
        }

        let spans: TtsWordSpan[] | null = null
        if (source && result.words?.length) {
          try {
            const tokens = collectTtsTokens(source.doc, source.range)
            spans = alignTtsWords(tokens, result.words)
          } catch {
            spans = null
          }
        }
        ttsSpansRef.current = spans
        ttsDocRef.current = source?.doc ?? null
        let initialWordIndex = -1
        if (spans?.length && source) {
          try {
            setTtsHighlight(source.doc, spans[0].ranges)
            initialWordIndex = 0
          } catch {
            initialWordIndex = -1
          }
        }
        ttsIndexRef.current = initialWordIndex

        disposeAudioElement(ttsAudioRef.current, ttsAudioRevokeRef)
        const audio = ttsAudioRef.current ?? new Audio()
        ttsAudioRef.current = audio
        ttsAudioRevokeRef.current = media.revoke
        audio.onended = () => stopTts()
        audio.onerror = () => {
          if (ttsPhaseRef.current === 'idle') return
          stopTts()
          showToast('朗读音频播放失败', 'bad')
        }
        audio.src = media.src
        audio.playbackRate =
          result.playbackRate && result.playbackRate > 0 ? result.playbackRate : 1
        ttsPhaseRef.current = 'playing'
        announceSpeech('book')
        setTtsPlayback({
          phase: 'playing',
          wordIndex: initialWordIndex,
          wordCount: spans?.length ?? 0,
          engine: result.engine ?? null
        })
        if ((!spans || !spans.length) && source) {
          try {
            setTtsHighlight(source.doc, [source.range])
          } catch {
            // Range 失效时只是没有高亮
          }
        }
        await audio.play()
        if (requestId !== ttsRequestIdRef.current) return
        startTtsPump()
      } catch (e) {
        if (requestId !== ttsRequestIdRef.current) return
        stopTts()
        showToast(`朗读失败：${e instanceof Error ? e.message : String(e)}`, 'bad')
      }
    },
    [showToast, stopTts, startTtsPump]
  )

  return {
    ttsPlayback,
    ttsPhaseRef,
    ttsIndexRef,
    ttsSourceRef,
    stopTts,
    stopTtsRef,
    toggleTts,
    speakSelectionAudio
  }
}
