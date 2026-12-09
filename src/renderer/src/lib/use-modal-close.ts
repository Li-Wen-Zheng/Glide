import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import { prefersReducedMotion } from './reduced-motion'

export interface BackdropDismissProps {
  onPointerDownCapture: (event: ReactPointerEvent<HTMLElement>) => void
  onClick: (event: ReactMouseEvent<HTMLElement>) => void
}

/**
 * 安全的遮罩点击关闭：必须主按钮在遮罩本身按下、且仍在遮罩本身松开触发 click 才关闭。
 * 避免在弹窗输入框/正文里拖选文字时鼠标移出窗口到模糊遮罩上松手而误关弹窗。
 */
export function useBackdropDismiss(
  onDismiss: () => void,
  blocked = false
): BackdropDismissProps {
  const startedOnBackdropRef = useRef(false)

  const onPointerDownCapture = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    startedOnBackdropRef.current =
      event.button === 0 && event.target === event.currentTarget
  }, [])

  const onClick = useCallback(
    (event: ReactMouseEvent<HTMLElement>) => {
      const startedOnBackdrop = startedOnBackdropRef.current
      startedOnBackdropRef.current = false
      if (blocked || !startedOnBackdrop) return
      if (event.target === event.currentTarget) {
        onDismiss()
      }
    },
    [blocked, onDismiss]
  )

  return useMemo(
    () => ({ onPointerDownCapture, onClick }),
    [onPointerDownCapture, onClick]
  )
}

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
): { closing: boolean; beginClose: () => void; backdropProps: BackdropDismissProps } {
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

  const backdropProps = useBackdropDismiss(beginClose, blocked || closing)

  return { closing, beginClose, backdropProps }
}
