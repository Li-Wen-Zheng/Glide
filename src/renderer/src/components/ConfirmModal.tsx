import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { prefersReducedMotion } from '../lib/reduced-motion'

export interface ConfirmOptions {
  title: string
  message: string
  detail?: string
  confirmLabel?: string
  cancelLabel?: string
  tone?: 'default' | 'danger'
}

interface PendingConfirm {
  options: ConfirmOptions
  closing: boolean
}

interface ConfirmModalProps {
  options: ConfirmOptions
  closing: boolean
  onFinish: (accepted: boolean) => void
}

function ConfirmModal({ options, closing, onFinish }: ConfirmModalProps) {
  const titleId = useId()
  const descId = useId()
  const confirmRef = useRef<HTMLButtonElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const tone = options.tone ?? 'default'

  useEffect(() => {
    const target = tone === 'danger' ? cancelRef.current : confirmRef.current
    target?.focus({ preventScroll: true })
  }, [tone, options])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onFinish(false)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onFinish])

  return (
    <div
      className={`modal-backdrop modal-backdrop--confirm${closing ? ' is-closing' : ''}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onFinish(false)
      }}
    >
      <div
        className="modal modal--confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
      >
        <div className="modal__header">
          <h2 id={titleId}>{options.title}</h2>
        </div>
        <div className="modal__body modal-confirm__body">
          <div className="modal-confirm__row">
            <span
              className={`modal-confirm__icon modal-confirm__icon--${tone}`}
              aria-hidden="true"
            >
              {tone === 'danger' ? (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M12 9v4.5M12 17h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              ) : (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.8" />
                  <path
                    d="M12 8v4M12 16h.01"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                  />
                </svg>
              )}
            </span>
            <div className="modal-confirm__copy" id={descId}>
              <p className="modal-confirm__message">{options.message}</p>
              {options.detail && <p className="modal-confirm__detail">{options.detail}</p>}
            </div>
          </div>
          <div className="modal__actions">
            <button
              ref={cancelRef}
              type="button"
              className="btn"
              disabled={closing}
              onClick={() => onFinish(false)}
            >
              {options.cancelLabel ?? '取消'}
            </button>
            <button
              ref={confirmRef}
              type="button"
              className={`btn ${tone === 'danger' ? 'btn--danger' : 'btn--primary'}`}
              disabled={closing}
              onClick={() => onFinish(true)}
            >
              {options.confirmLabel ?? '确认'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * 统一的二次确认弹窗：取代生硬的浏览器 window.confirm，
 * 继承纸墨/夜间主题，支持 Esc 拦截与平滑退场动画。
 */
export function useConfirmDialog() {
  const [pending, setPending] = useState<PendingConfirm | null>(null)
  const resolverRef = useRef<((accepted: boolean) => void) | null>(null)
  const timerRef = useRef<number | null>(null)

  const clearPendingTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  useEffect(() => {
    return () => {
      clearPendingTimer()
      resolverRef.current?.(false)
      resolverRef.current = null
    }
  }, [clearPendingTimer])

  const confirm = useCallback(
    (options: ConfirmOptions): Promise<boolean> => {
      clearPendingTimer()
      if (resolverRef.current) {
        resolverRef.current(false)
        resolverRef.current = null
      }
      setPending({ options, closing: false })
      return new Promise<boolean>((resolve) => {
        resolverRef.current = resolve
      })
    },
    [clearPendingTimer]
  )

  const finish = useCallback(
    (accepted: boolean) => {
      setPending((current) => {
        if (!current || current.closing) return current
        if (prefersReducedMotion()) {
          const resolve = resolverRef.current
          resolverRef.current = null
          queueMicrotask(() => resolve?.(accepted))
          return null
        }
        clearPendingTimer()
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null
          setPending(null)
          const resolve = resolverRef.current
          resolverRef.current = null
          resolve?.(accepted)
        }, 185)
        return { ...current, closing: true }
      })
    },
    [clearPendingTimer]
  )

  const dialog = pending ? (
    <ConfirmModal options={pending.options} closing={pending.closing} onFinish={finish} />
  ) : null

  return { confirm, dialog }
}
