import { toArrayBuffer } from '@core/utils'

export interface AudioBinaryPayload {
  bytes?: Uint8Array
  data?: string
  mime?: string
}

export interface ManagedAudioSource {
  src: string
  revoke: () => void
}

/**
 * 将主进程返回的二进制音频（或兼容的 base64 字符串）转为可供 `<audio>` 播放的 URL。
 * 优先走 `Uint8Array -> Blob -> ObjectURL`，避免 base64 编码开销与内存膨胀；
 * 返回的 `revoke()` 须在换源 / 卸载时调用。
 */
export function createManagedAudioSource(
  payload: AudioBinaryPayload | null | undefined,
  defaultMime = 'audio/mpeg'
): ManagedAudioSource | null {
  if (!payload) return null
  const mime = payload.mime ?? defaultMime
  if (payload.bytes && payload.bytes.byteLength > 0) {
    const url = URL.createObjectURL(new Blob([toArrayBuffer(payload.bytes)], { type: mime }))
    return { src: url, revoke: () => URL.revokeObjectURL(url) }
  }
  if (payload.data) {
    return {
      src: `data:${mime};base64,${payload.data}`,
      revoke: () => undefined
    }
  }
  return null
}

/** 从 `<audio>` 停播并清理绑定句柄与底层 ObjectURL */
export function disposeAudioElement(
  audio: HTMLAudioElement | null,
  revokeRef?: { current: (() => void) | null }
): void {
  if (audio) {
    audio.onended = null
    audio.onerror = null
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
  }
  if (revokeRef?.current) {
    revokeRef.current()
    revokeRef.current = null
  }
}

/** 系统语音无原生 onend（部分 WebView 不稳定），复用 400ms 轮询器检测 speaking 结束 */
export const SYSTEM_SPEECH_POLL_MS = 400
