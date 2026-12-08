import { useCallback, useEffect, useRef, useState } from 'react'
import type { SelectionUnit } from '@core/types'
import { announceSpeech, onOtherSpeech } from './speech-bus'
import { createManagedAudioSource, disposeAudioElement, SYSTEM_SPEECH_POLL_MS } from './tts-audio'

/**
 * AI 面板里的「朗读原文」：打开即读、重播复用已合成音频，并与书页/复习页通过 `speech-bus` 互斥。
 */

export type QuoteSpeechPhase = 'idle' | 'loading' | 'playing' | 'paused' | 'error'

export interface QuoteSpeech {
  phase: QuoteSpeechPhase
  error: string | null
  replayable: boolean
  toggle: () => void
}

export function useQuoteSpeech(text: string, unit: SelectionUnit = 'selection'): QuoteSpeech {
  const [phase, setPhase] = useState<QuoteSpeechPhase>('idle')
  const [error, setError] = useState<string | null>(null)
  const [replayable, setReplayable] = useState(false)

  const audioRef = useRef<HTMLAudioElement | null>(null)
  const revokeRef = useRef<(() => void) | null>(null)
  const seqRef = useRef(0)
  const pollRef = useRef<number | null>(null)

  const stopPoll = useCallback((): void => {
    if (pollRef.current === null) return
    window.clearTimeout(pollRef.current)
    pollRef.current = null
  }, [])

  const pollSystemSpeech = useCallback(
    (seq: number): void => {
      stopPoll()
      const tick = (): void => {
        if (seq !== seqRef.current) return
        if (!window.speechSynthesis || !window.speechSynthesis.speaking) {
          setPhase('idle')
          return
        }
        pollRef.current = window.setTimeout(tick, SYSTEM_SPEECH_POLL_MS)
      }
      pollRef.current = window.setTimeout(tick, SYSTEM_SPEECH_POLL_MS)
    },
    [stopPoll]
  )

  const pause = useCallback((): void => {
    seqRef.current += 1
    stopPoll()
    const audio = audioRef.current
    if (audio && audio.src) {
      audio.pause()
      setPhase('paused')
      return
    }
    if (window.speechSynthesis) {
      window.speechSynthesis.pause()
      setPhase('paused')
      return
    }
    setPhase('idle')
  }, [stopPoll])

  const halt = useCallback((): void => {
    seqRef.current += 1
    stopPoll()
    disposeAudioElement(audioRef.current, revokeRef)
    if (window.speechSynthesis) window.speechSynthesis.cancel()
    setReplayable(false)
    setPhase('idle')
    setError(null)
  }, [stopPoll])

  const play = useCallback(async (): Promise<void> => {
    const clean = text.trim()
    if (!clean) return

    const ready = audioRef.current
    if (ready && ready.src) {
      seqRef.current += 1
      const seq = seqRef.current
      announceSpeech('ai')
      setError(null)
      setPhase('playing')
      try {
        ready.currentTime = 0
        await ready.play()
      } catch {
        if (seq === seqRef.current) setPhase('paused')
      }
      return
    }

    const api = window.api?.tts
    if (!api) {
      setError('当前版本没有朗读接口')
      setPhase('error')
      return
    }

    const seq = ++seqRef.current
    setError(null)
    setPhase('loading')
    announceSpeech('ai')

    try {
      const result = await api.speak(clean, unit)
      if (seq !== seqRef.current) return
      if (!result.ok) {
        setError(result.error ?? '朗读合成失败')
        setPhase('error')
        return
      }
      const media = createManagedAudioSource(result, 'audio/mpeg')
      if (!media) {
        setPhase('playing')
        pollSystemSpeech(seq)
        return
      }
      disposeAudioElement(audioRef.current, revokeRef)
      const audio = audioRef.current ?? new Audio()
      audioRef.current = audio
      revokeRef.current = media.revoke
      audio.onended = () => {
        if (audioRef.current === audio) setPhase('idle')
      }
      audio.onerror = () => {
        if (audioRef.current !== audio) return
        setError('音频播放失败')
        setPhase('error')
      }
      audio.src = media.src
      audio.playbackRate =
        result.playbackRate && result.playbackRate > 0 ? result.playbackRate : 1
      setReplayable(true)
      setPhase('playing')
      try {
        await audio.play()
      } catch {
        if (seq === seqRef.current) setPhase('paused')
      }
    } catch (e) {
      if (seq !== seqRef.current) return
      setError(e instanceof Error ? e.message : String(e))
      setPhase('error')
    }
  }, [text, unit, pollSystemSpeech])

  const resume = useCallback((): void => {
    const audio = audioRef.current
    if (audio && audio.src) {
      seqRef.current += 1
      const seq = seqRef.current
      announceSpeech('ai')
      setPhase('playing')
      void audio.play().catch(() => {
        if (seq === seqRef.current) setPhase('paused')
      })
      return
    }
    if (window.speechSynthesis?.paused) {
      seqRef.current += 1
      window.speechSynthesis.resume()
      setPhase('playing')
      pollSystemSpeech(seqRef.current)
      return
    }
    void play()
  }, [play, pollSystemSpeech])

  const toggle = useCallback((): void => {
    if (phase === 'loading') return
    if (phase === 'playing') {
      pause()
      return
    }
    if (phase === 'paused') {
      resume()
      return
    }
    void play()
  }, [phase, pause, resume, play])

  useEffect(() => {
    if (!text.trim()) return
    void play()
    return () => halt()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, unit])

  useEffect(() => onOtherSpeech('ai', () => halt()), [halt])

  return { phase, error, replayable, toggle }
}
