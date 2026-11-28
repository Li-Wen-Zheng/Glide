import { useEffect } from 'react'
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

/**
 * 轻提示：加入生词本、复制、在线查词失败这类"知道了就行"的反馈。
 *
 * 不用模态弹窗：读书时被打断比看不到反馈更烦。2.4 秒自动消失，
 * 新提示会顶掉旧的（id 变化 → effect 重排计时器）。
 */
export default function Toast({ toast, onClose }: ToastProps): React.JSX.Element {
  useEffect(() => {
    const timer = setTimeout(onClose, 2400)
    return () => clearTimeout(timer)
  }, [toast.id, onClose])

  return (
    <div className={`toast toast--${toast.kind}`} role="status" aria-live="polite">
      {toast.text}
    </div>
  )
}
