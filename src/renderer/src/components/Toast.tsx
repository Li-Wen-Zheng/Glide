import { useEffect, useState } from 'react'
import { Icon } from './Icon'
import type { IconName } from './Icon'
import '../styles/toast.css'

export type ToastKind = 'ok' | 'info' | 'bad'

export interface ToastState {
  /** 每次弹都换一个 id，用来重置自动关闭的计时器 */
  id: number
  kind: ToastKind
  text: string
}

interface ToastProps {
  toast: ToastState
  onClose: () => void
}

const ICONS: Record<ToastKind, IconName> = {
  ok: 'check',
  info: 'info',
  bad: 'alert'
}

/**
 * 轻提示：复制、欧路词典没找到、加载书失败这类"知道了就行"的反馈。
 *
 * 不用模态弹窗：读书时被打断比看不到反馈更烦。2.2 秒后先播放退场动画，
 * 再通知父层卸载，否则提示会“啪”地消失。
 */
export default function Toast({ toast, onClose }: ToastProps): React.JSX.Element {
  const [leaving, setLeaving] = useState(false)

  useEffect(() => {
    setLeaving(false)
    const startLeave = setTimeout(() => setLeaving(true), 2150)
    const close = setTimeout(onClose, 2450)
    return () => {
      clearTimeout(startLeave)
      clearTimeout(close)
    }
  }, [toast.id, onClose])

  return (
    <div
      className={`toast toast--${toast.kind}${leaving ? ' toast--leaving' : ''}`}
      role="status"
      aria-live="polite"
    >
      <span className="toast__icon" aria-hidden="true">
        <Icon name={ICONS[toast.kind]} size={13} />
      </span>
      <span className="toast__text">{toast.text}</span>
      <span className="toast__timer" aria-hidden="true" />
    </div>
  )
}
