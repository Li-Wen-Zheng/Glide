/**
 * 平台无关的纯基础工具（无 Electron / Node 内置依赖）。
 */

/** 将数值夹紧在 `[min, max]` 闭区间内 */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * 将 `Uint8Array` 拷贝为独立的 `ArrayBuffer`。
 * 避免 `SharedArrayBuffer` / 非零偏移视图在 `Blob` 或 `AudioContext` 中的类型/别名问题。
 */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}
