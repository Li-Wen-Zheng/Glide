import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DictAudioMode, SelectionUnit } from '@core/types'
import { announceSpeech, onOtherSpeech, type SpeechOwner } from './speech-bus'
import { createManagedAudioSource, disposeAudioElement, SYSTEM_SPEECH_POLL_MS } from './tts-audio'

/**
 * 一个「朗读格」：复习卡 / 查词面板上的单词与整句各用一格。
 *
 * - **不自动强开**；同一页内多个格互斥，跨播放器靠 `speech-bus` 互相按停；
 * - 主进程回传原始 `Uint8Array`（经 `createManagedAudioSource` 转为 `Blob` URL），
 *   并在换格 / 卸载时精确回收 ObjectURL；浏览器端回落系统语音并 400ms 轮询状态。
 */

export type TtsSlotPhase = 'idle' | 'loading' | 'playing' | 'paused' | 'error'

export interface TtsSlotPreloaded {
  src: string
  revoke?: () => void
  playbackRate?: number
}

export interface WordPackResolution {
  mode: DictAudioMode
  hit: boolean
  preloaded: TtsSlotPreloaded | null
  error?: string
}

/** 查离线发音词包与用户偏好（pack-first / pack-only / tts-only）；浏览器或未安装词包时回退 TTS */
export async function resolveWordPackAudio(word: string): Promise<WordPackResolution> {
  const clean = word.trim()
  const dictApi = window.api?.dict
  if (!clean || !dictApi?.audio) {
    return { mode: 'pack-first', hit: false, preloaded: null }
  }
  const mode = (await dictApi.getAudioPref?.().catch(() => 'pack-first' as DictAudioMode)) ?? 'pack-first'
  if (mode === 'tts-only') {
    return { mode, hit: false, preloaded: null }
  }
  try {
    const res = await dictApi.audio(clean)
    const media = res?.ok ? createManagedAudioSource(res, 'audio/ogg') : null
    if (media) {
      return {
        mode,
        hit: true,
        preloaded: { src: media.src, revoke: media.revoke }
      }
    }
    return { mode, hit: false, preloaded: null, error: res?.error }
  } catch (error) {
    return {
      mode,
      hit: false,
      preloaded: null,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

let activeStop: (() => void) | null = null

export interface TtsPlayOptions {
  /** 自动播放场景下合成/播音失败时不弹出错误态，静默退回 idle */
  silentError?: boolean
}

export interface TtsSlot {
  phase: TtsSlotPhase
  error: string | null
  toggle: () => void
  play: (opts?: TtsPlayOptions) => Promise<void>
  stop: () => void
  prefetch: (delayMs?: number) => void
}

export function useTtsSlot(
  text: string,
  unit: SelectionUnit,
  owner: SpeechOwner = 'review',
  preloaded?: TtsSlotPreloaded | null,
  audioMode?: DictAudioMode
): TtsSlot {
  const [phase, setPhaseState] = useState<TtsSlotPhase>('idle')
  const phaseRef = useRef<TtsSlotPhase>('idle')
  const setPhase = useCallback((next: TtsSlotPhase): void => {
    phaseRef.current = next
    setPhaseState(next)
  }, [])
  const [error, setError] = useState<string | null>(null)

  const preloadedExplicitRef = useRef<boolean>(preloaded !== undefined)
  preloadedExplicitRef.current = preloaded !== undefined
  const preloadedRef = useRef<TtsSlotPreloaded | null>(preloaded ?? null)
  preloadedRef.current = preloaded ?? null
  const audioModeRef = useRef<DictAudioMode | undefined>(audioMode)
  audioModeRef.current = audioMode
  const playRef = useRef<
    ((skipPreloaded?: boolean, opts?: TtsPlayOptions) => Promise<void>) | null
  >(null)

  const audioRef = useRef<HTMLAudioElement | null>(null)
  const ownedRevokeRef = useRef<(() => void) | null>(null)
  const internalPackRevokeRef = useRef<(() => void) | null>(null)
  const seqRef = useRef(0)
  const pollRef = useRef<number | null>(null)
  const prefetchRef = useRef<number | null>(null)
  const systemRef = useRef(false)
  const textRef = useRef(text)
  textRef.current = text
  const unitRef = useRef(unit)
  unitRef.current = unit

  const stopPoll = useCallback((): void => {
    if (pollRef.current === null) return
    window.clearTimeout(pollRef.current)
    pollRef.current = null
  }, [])

  const halt = useCallback((): void => {
    seqRef.current += 1
    stopPoll()
    disposeAudioElement(audioRef.current, ownedRevokeRef)
    if (systemRef.current && window.speechSynthesis) window.speechSynthesis.cancel()
    systemRef.current = false
    setPhase('idle')
    setError(null)
  }, [setPhase, stopPoll])

  const haltRef = useRef(halt)
  haltRef.current = halt
  const selfStop = useMemo(() => () => haltRef.current(), [])
  const release = useCallback((): void => {
    if (activeStop === selfStop) activeStop = null
  }, [selfStop])

  const pollSystemSpeech = useCallback(
    (seq: number): void => {
      stopPoll()
      const tick = (): void => {
        if (seq !== seqRef.current) return
        if (!window.speechSynthesis || !window.speechSynthesis.speaking) {
          systemRef.current = false
          setPhase('idle')
          return
        }
        pollRef.current = window.setTimeout(tick, SYSTEM_SPEECH_POLL_MS)
      }
      pollRef.current = window.setTimeout(tick, SYSTEM_SPEECH_POLL_MS)
    },
    [setPhase, stopPoll]
  )

  const claim = useCallback((): void => {
    if (activeStop && activeStop !== selfStop) activeStop()
    activeStop = selfStop
    announceSpeech(owner)
  }, [owner, selfStop])

  const play = useCallback(
    async (skipPreloaded = false, opts?: TtsPlayOptions): Promise<void> => {
      const clean = textRef.current.trim()
      if (!clean) return
      const fail = (message: string): void => {
        if (opts?.silentError) {
          setError(null)
          setPhase('idle')
          return
        }
        setError(message)
        setPhase('error')
      }

      const playPreloaded = async (pre: TtsSlotPreloaded, mode?: DictAudioMode): Promise<void> => {
        const seq = ++seqRef.current
        claim()
        setError(null)
        setPhase('playing')
        disposeAudioElement(audioRef.current, ownedRevokeRef)
        const audio = audioRef.current ?? new Audio()
        audioRef.current = audio
        audio.onended = () => {
          if (audioRef.current === audio) setPhase('idle')
        }
        audio.onerror = () => {
          if (audioRef.current !== audio) return
          preloadedRef.current = null
          audioRef.current = null
          if (mode === 'pack-only') {
            fail('词包音频播放失败')
            return
          }
          void playRef.current?.(true, opts)
        }
        audio.src = pre.src
        audio.playbackRate = pre.playbackRate && pre.playbackRate > 0 ? pre.playbackRate : 1
        try {
          await audio.play()
        } catch {
          if (seq === seqRef.current) setPhase('paused')
        }
      }

      const pre = skipPreloaded ? null : preloadedRef.current
      if (pre?.src) {
        await playPreloaded(pre, audioModeRef.current)
        return
      }

      const ready = audioRef.current
      if (ready && ready.src) {
        seqRef.current += 1
        const seq = seqRef.current
        claim()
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

      if (!skipPreloaded && !preloadedExplicitRef.current && unitRef.current === 'word') {
        const seq = ++seqRef.current
        const pack = await resolveWordPackAudio(clean)
        if (seq !== seqRef.current) {
          pack.preloaded?.revoke?.()
          return
        }
        if (pack.hit && pack.preloaded) {
          internalPackRevokeRef.current?.()
          internalPackRevokeRef.current = pack.preloaded.revoke ?? null
          preloadedRef.current = pack.preloaded
          audioModeRef.current = pack.mode
          await playPreloaded(pack.preloaded, pack.mode)
          return
        }
        if (pack.mode === 'pack-only') {
          claim()
          fail(pack.error ?? '词包未收录')
          return
        }
      } else if (audioModeRef.current === 'pack-only') {
        claim()
        fail('词包未收录')
        return
      }

      const api = window.api?.tts
      if (!api?.speak) {
        fail('当前版本没有朗读接口')
        return
      }

      const seq = ++seqRef.current
      claim()
      setError(null)
      setPhase('loading')
      try {
        const result = await api.speak(clean, unitRef.current)
        if (seq !== seqRef.current) return
        if (!result || !result.ok) {
          fail(result?.error ?? '朗读合成失败')
          return
        }
        const media = createManagedAudioSource(result, 'audio/mpeg')
        if (!media) {
          systemRef.current = true
          setPhase('playing')
          pollSystemSpeech(seq)
          return
        }
        disposeAudioElement(audioRef.current, ownedRevokeRef)
        const audio = audioRef.current ?? new Audio()
        audioRef.current = audio
        ownedRevokeRef.current = media.revoke
        audio.onended = () => {
          if (audioRef.current === audio) setPhase('idle')
        }
        audio.onerror = () => {
          if (audioRef.current !== audio) return
          fail('音频播放失败')
        }
        audio.src = media.src
        audio.playbackRate =
          result.playbackRate && result.playbackRate > 0 ? result.playbackRate : 1
        setPhase('playing')
        try {
          await audio.play()
        } catch {
          if (seq === seqRef.current) setPhase('paused')
        }
      } catch (e) {
        if (seq !== seqRef.current) return
        fail(e instanceof Error ? e.message : String(e))
      }
    },
    [claim, pollSystemSpeech, setPhase]
  )
  playRef.current = play

  const pause = useCallback((): void => {
    seqRef.current += 1
    stopPoll()
    const audio = audioRef.current
    if (audio && audio.src) {
      audio.pause()
      setPhase('paused')
      return
    }
    if (systemRef.current && window.speechSynthesis) {
      window.speechSynthesis.pause()
      setPhase('paused')
      return
    }
    setPhase('idle')
  }, [setPhase, stopPoll])

  const resume = useCallback((): void => {
    const audio = audioRef.current
    if (audio && audio.src) {
      const seq = (seqRef.current += 1)
      claim()
      setPhase('playing')
      void audio.play().catch(() => {
        if (seq === seqRef.current) setPhase('paused')
      })
      return
    }
    if (systemRef.current && window.speechSynthesis?.paused) {
      window.speechSynthesis.resume()
      const seq = (seqRef.current += 1)
      claim()
      setPhase('playing')
      pollSystemSpeech(seq)
      return
    }
    void play()
  }, [claim, play, pollSystemSpeech, setPhase])

  const startPlay = useCallback(
    async (opts?: TtsPlayOptions): Promise<void> => {
      if (phaseRef.current === 'loading' || phaseRef.current === 'playing') return
      await play(false, opts)
    },
    [play]
  )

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
    if (prefetchRef.current !== null) {
      window.clearTimeout(prefetchRef.current)
      prefetchRef.current = null
    }
    internalPackRevokeRef.current?.()
    internalPackRevokeRef.current = null
    if (!preloadedExplicitRef.current) preloadedRef.current = null
    haltRef.current()
    release()
  }, [text, unit, release])

  useEffect(
    () => () => {
      if (prefetchRef.current !== null) {
        window.clearTimeout(prefetchRef.current)
        prefetchRef.current = null
      }
      internalPackRevokeRef.current?.()
      internalPackRevokeRef.current = null
      haltRef.current()
      release()
    },
    [release]
  )

  useEffect(() => onOtherSpeech(owner, () => haltRef.current()), [owner])

  const prefetch = useCallback((delayMs = 600): void => {
    const api = window.api?.tts
    if (!api?.prepare) return
    if (preloadedRef.current?.src || audioModeRef.current === 'pack-only') return
    if (prefetchRef.current !== null) window.clearTimeout(prefetchRef.current)
    prefetchRef.current = window.setTimeout(() => {
      prefetchRef.current = null
      const clean = textRef.current.trim()
      if (!clean) return
      void (async () => {
        if (!preloadedExplicitRef.current && unitRef.current === 'word') {
          const pack = await resolveWordPackAudio(clean)
          pack.preloaded?.revoke?.()
          if (pack.hit || pack.mode === 'pack-only') return
        }
        await Promise.resolve(api.prepare(clean, unitRef.current)).catch(() => undefined)
      })()
    }, delayMs)
  }, [])

  return { phase, error, toggle, play: startPlay, stop: halt, prefetch }
}
