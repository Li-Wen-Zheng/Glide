import { useCallback, useEffect, useRef, useState } from 'react'
import { prefersReducedMotion } from './reduced-motion'

/**
 * 弹窗退场：先挂上 is-closing 跑完退场动画，再真正卸载。
 *
 * 入场是 340ms 的弹性动画，退场如果直接卸载，观感上就是"卡了一下"。
 * 动画时长与 .modal-backdrop.is-closing 的 200ms 对齐，留 20ms 余量。
 * reduced-motion 下不做无意义的等待，直接关。
 */
export function useModalClose(
  onClose: () => void,
  blocked = false
): { closing: boolean; beginClose: () => void } {
  const [closing, setClosing] = useState(false)
  const timerRef = useRef<number | null>(null)

  const beginClose = useCallback(() => {
    if (closing || blocked) return
    if (prefersReducedMotion()) {
      onClose()
      return
    }
    setClosing(true)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      onClose()
    }, 220)
  }, [blocked, closing, onClose])

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    },
    []
  )

  return { closing, beginClose }
}
