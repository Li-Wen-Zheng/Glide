import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  autoUpdate,
  computePosition,
  flip,
  offset,
  shift,
  type VirtualElement
} from '@floating-ui/dom'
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
  /** canLookup 为 false 时右侧的小字说明（中文词与整句的原因不一样） */
  lookupNote?: string
  onClose: () => void
  onLookup: () => void
  /** 加入欧路生词本（按设置决定是否同时写笔记） */
  onAddWord: () => void
  onAskAi: () => void
  /** 把当前选区存成高亮 / 带笔记的高亮 */
  onHighlight: () => void
  onNote: () => void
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
  const { x, y, unit, text, canLookup, onClose, lookupNote = '仅单词' } = props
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

  // 贴边定位交给 floating-ui：虚拟参考点 = 鼠标位置，菜单实测尺寸后自动翻转/平移。
  // 以前是手算 `Math.min(x, innerWidth - width - 12)` + 估高，菜单长一点就会算出界。
  const [pos, setPos] = useState<{ left: number; top: number; placement: 'top' | 'bottom' } | null>(
    null
  )

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const reference: VirtualElement = {
      getBoundingClientRect: () => ({
        x,
        y,
        width: 0,
        height: 0,
        top: y,
        left: x,
        right: x,
        bottom: y
      })
    }
    const update = (): void => {
      void computePosition(reference, el, {
        placement: 'bottom-start',
        strategy: 'fixed',
        middleware: [offset(8), flip({ padding: 12 }), shift({ padding: 12 })]
      }).then((result) => {
        setPos({
          left: result.x,
          top: result.y,
          placement: result.placement.startsWith('top') ? 'top' : 'bottom'
        })
      })
    }
    // autoUpdate 负责窗口缩放 / 滚动 / 菜单自身尺寸变化时的重算
    return autoUpdate(reference, el, update)
  }, [x, y])

  return (
    <div
      ref={ref}
      className="sel-menu"
      style={{
        left: pos?.left ?? 0,
        top: pos?.top ?? 0,
        // 首帧还没量出位置：先藏起来，避免在左上角闪一下
        visibility: pos ? 'visible' : 'hidden',
        transformOrigin: `14px ${pos?.placement === 'top' ? '100%' : '0%'}`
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
        {!canLookup && <span className="sel-menu__note">{lookupNote}</span>}
      </button>
      <button className="sel-menu__item" onClick={props.onAddWord} disabled={!canLookup}>
        <span className="sel-menu__icon">
          <Icon name="plus" size={14} />
        </span>
        加入生词本（欧路）
        {!canLookup && <span className="sel-menu__note">{lookupNote}</span>}
      </button>
      <button className="sel-menu__item" onClick={props.onAskAi}>
        <span className="sel-menu__icon">
          <Icon name="sparkles" size={14} />
        </span>
        问 AI{unit === 'word' ? '（此处意思）' : ''}
      </button>
      <button className="sel-menu__item" onClick={props.onHighlight}>
        <span className="sel-menu__icon">
          <Icon name="highlight" size={14} />
        </span>
        高亮
      </button>
      <button className="sel-menu__item" onClick={props.onNote}>
        <span className="sel-menu__icon">
          <Icon name="note" size={14} />
        </span>
        笔记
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
