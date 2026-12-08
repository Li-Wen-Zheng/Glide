import { useEffect, useId, useRef, useState } from 'react'

export interface GroupNameModalProps {
  mode: 'create' | 'rename'
  initialName?: string
  bookCount?: number
  onClose: () => void
  onSubmit: (name: string) => Promise<void>
}

export default function GroupNameModal({
  mode,
  initialName = '',
  bookCount = 0,
  onClose,
  onSubmit
}: GroupNameModalProps) {
  const titleId = useId()
  const inputId = useId()
  const [name, setName] = useState(initialName)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.focus({ preventScroll: true })
    input.select()
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (!submitting) onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onClose, submitting])

  const trimmed = name.trim()

  const handleSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (!trimmed || submitting) return
    setSubmitting(true)
    setError(null)
    try {
      await onSubmit(trimmed)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setSubmitting(false)
    }
  }

  return (
    <div
      className="modal-backdrop modal-backdrop--confirm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting) onClose()
      }}
    >
      <div
        className="modal modal--group-name"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="modal__header">
          <h2 id={titleId}>{mode === 'create' ? '新建书架分组' : '重命名分组'}</h2>
        </div>

        <form className="modal__body modal-group__form" onSubmit={(e) => void handleSubmit(e)}>
          {mode === 'create' && bookCount > 0 && (
            <p className="modal-group__hint">将把已选的 {bookCount} 本书一起放进这个分组</p>
          )}
          <label className="modal-group__label" htmlFor={inputId}>
            分组名称
          </label>
          <input
            id={inputId}
            ref={inputRef}
            className="modal-group__input"
            type="text"
            value={name}
            maxLength={60}
            placeholder="例如：经典文学、英文原著、工具书"
            disabled={submitting}
            onChange={(e) => {
              setName(e.target.value)
              if (error) setError(null)
            }}
          />
          {error && (
            <p className="modal-group__error" role="alert">
              {error}
            </p>
          )}
          <div className="modal__actions">
            <button
              type="button"
              className="btn"
              disabled={submitting}
              onClick={onClose}
            >
              取消
            </button>
            <button
              type="submit"
              className="btn btn--primary"
              disabled={!trimmed || submitting}
            >
              {submitting ? '保存中…' : mode === 'create' ? '创建分组' : '保存名称'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
