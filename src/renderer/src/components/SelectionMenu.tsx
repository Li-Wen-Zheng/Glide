import { useEffect, useRef } from 'react'
import type { SelectionUnit } from '@core/types'
import { Icon } from './Icon'

interface SelectionMenuProps {
  /** 窗口坐标（px） */
  x: number
  y: number
  unit: SelectionUnit
  text: string
  /** 只有选中单词时才能查词 / 加生词本（整句 / 选区不查） */
  canLookup: boolean
  onClose: () => void
  onLookup: () => void
  /** 加入欧路生词本（按设置决定是否同时写笔记） */
  onAddWord: () => void
  onAskAi: () => void
  onCopy: () => void
  onSpeak: () => void
}

const UNIT_LABEL: Record<SelectionUnit, string> = {
  word: '单词',
  sentence: '句子',
  selection: '选区',
  paragraph: '段落'
}

/**
 * 划词菜单：点一下词/句/段后浮在鼠标旁边。
 *
 * 位置用 fixed 定位 + 边界翻转，避免贴边时跑到屏幕外。
 */
export default function SelectionMenu(props: SelectionMenuProps): React.JSX.Element {
  const { x, y, unit, text, canLookup, onClose } = props
  const ref = useRef<HTMLDivElement | null>(null)

  // 点外面或按 Esc 关闭
  useEffect(() => {
    const onPointerDown = (event: MouseEvent): void => {
      if (!ref.current) return
      if (!ref.current.contains(event.target as Node)) onClose()
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    // 捕获阶段监听：避免被书页里的单击先吞掉
    window.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  // 防止菜单超出窗口（宽度与 styles/menu.css 的 .sel-menu width 保持一致）
  const width = 218
  const estimatedHeight = 236
  const left = Math.min(x, window.innerWidth - width - 12)
  const above = y + estimatedHeight > window.innerHeight
  const top = above ? Math.max(12, y - estimatedHeight - 8) : y + 8

  return (
    <div
      ref={ref}
      className="sel-menu"
      style={{
        left: Math.max(8, left),
        top,
        transformOrigin: `14px ${above ? '100%' : '0%'}`
      }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="sel-menu__head" title={text}>
        <span className="sel-menu__unit">{UNIT_LABEL[unit]}</span>
        <span className="sel-menu__text">{text}</span>
      </div>

      <button className="sel-menu__item" onClick={props.onLookup} disabled={!canLookup}>
        <span className="sel-menu__icon">
          <Icon name="dict" size={14} />
        </span>
        查词（欧路）
        {!canLookup && <span className="sel-menu__note">仅单词</span>}
      </button>
      <button className="sel-menu__item" onClick={props.onAddWord} disabled={!canLookup}>
        <span className="sel-menu__icon">
          <Icon name="plus" size={14} />
        </span>
        加入生词本（欧路）
        {!canLookup && <span className="sel-menu__note">仅单词</span>}
      </button>
      <button className="sel-menu__item" onClick={props.onAskAi}>
        <span className="sel-menu__icon">
          <Icon name="sparkles" size={14} />
        </span>
        问 AI{unit === 'word' ? '（此处意思）' : ''}
      </button>
      <button className="sel-menu__item" onClick={props.onCopy}>
        <span className="sel-menu__icon">
          <Icon name="copy" size={14} />
        </span>
        复制
      </button>
      <button className="sel-menu__item" onClick={props.onSpeak}>
        <span className="sel-menu__icon">
          <Icon name="speaker" size={14} />
        </span>
        朗读
      </button>
    </div>
  )
}
