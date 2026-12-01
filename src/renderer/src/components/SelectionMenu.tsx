import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  autoUpdate,
  computePosition,
  flip,
  offset,
  shift,
  type VirtualElement
} from '@floating-ui/dom'
import { HIGHLIGHT_COLORS, HIGHLIGHT_STYLES } from '@core/types'
import type { Highlight, HighlightColor, HighlightStyle, SelectionUnit } from '@core/types'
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
  /** 这次点 / 选中的位置落在已有的笔记或高亮上时带出那一条 */
  annotation?: Highlight | null
  /** 子菜单动作：编辑笔记（关菜单并打开笔记面板定位到这一条） */
  onEditNote?: () => void
  onDeleteNote?: () => void
  /** 换笔记 / 高亮的显示样式与颜色 */
  onSetStyle?: (style: HighlightStyle) => void
  onSetColor?: (color: HighlightColor) => void
  /** 纯高亮子菜单里的「取消高亮」 */
  onClearHighlight?: () => void
}

const UNIT_LABEL: Record<SelectionUnit, string> = {
  word: '单词',
  sentence: '句子',
  selection: '选区',
  paragraph: '段落'
}

/** 样式档位与颜色档位：和设置页、笔记面板共用 @core/types 里的同一套固定值 */
const STYLE_LABEL: Record<HighlightStyle, string> = {
  underline: '下划线',
  background: '底色',
  wavy: '波浪',
  dashed: '虚线'
}

const COLOR_LABEL: Record<HighlightColor, string> = {
  amber: '琥珀',
  green: '绿',
  blue: '蓝',
  pink: '粉',
  purple: '紫',
  gray: '灰'
}

/** 子菜单宽度（与 menu.css 的 .sel-sub 保持一致）：用来判断贴窗口右边时要不要向左翻 */
const SUBMENU_WIDTH = 208
/** 触屏档子菜单宽一点，才放得下放大的色点和 chip */
const SUBMENU_WIDTH_TOUCH = 232
/** 子菜单和主菜单之间留 4px 重叠，鼠标从触发项移进子菜单时不会经过"缝"而收起来 */
const SUBMENU_GAP = 4
/** 子菜单大致高度：判断靠窗口底部时向上展开（差一点也只是贴边，不会跑出屏幕） */
const SUBMENU_HEIGHT = 250

/**
 * 划词菜单：点一下词/句/段后浮在鼠标旁边。
 *
 * 位置用 fixed 定位 + 边界翻转，避免贴边时跑到屏幕外。
 * 如果这次点中的位置已经在一条笔记 / 高亮上，菜单里会多一项「笔记 ▸ / 高亮 ▸」，
 * 展开的子菜单可以就地改样式、换颜色或删除。
 */
export default function SelectionMenu(props: SelectionMenuProps): React.JSX.Element {
  const { x, y, unit, text, canLookup, onClose, lookupNote = '仅单词', annotation } = props
  const ref = useRef<HTMLDivElement | null>(null)
  /** 子菜单挂载点：打开时读它的位置算展开方向 */
  const subWrapRef = useRef<HTMLDivElement | null>(null)
  const [subOpen, setSubOpen] = useState(false)
  /** 子菜单位置：left 是相对触发行的偏移，宽度/上下方向打开时按窗口边界算好 */
  const [subPos, setSubPos] = useState<{ left: number; width: number; up: boolean } | null>(null)
  /** 最近一次"靠悬浮打开"的时刻：触屏点击前会补一个 mouseenter，别把它当成第二次点击 */
  const subOpenedAtRef = useRef(0)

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

  /**
   * 展开子菜单：先按窗口边界定位置，再打开。
   * 默认贴主菜单右侧；右边放不下就向左翻；两边都放不下（窄屏）就贴窗口边，
   * 宁可压住主菜单也不能出界。下方放不下时改成贴着这一行往上展开。
   */
  const openSubmenu = (): void => {
    const wrap = subWrapRef.current
    if (!wrap) return
    const rect = wrap.getBoundingClientRect()
    const coarse = window.matchMedia('(pointer: coarse)').matches
    const width = Math.min(
      coarse ? SUBMENU_WIDTH_TOUCH : SUBMENU_WIDTH,
      Math.max(160, window.innerWidth - 24)
    )
    let left = rect.width - SUBMENU_GAP
    if (rect.left + left + width > window.innerWidth - 8) {
      left = SUBMENU_GAP - width
      if (rect.left + left < 8) left = 8 - rect.left
    }
    setSubPos({ left, width, up: rect.bottom + SUBMENU_HEIGHT + 12 > window.innerHeight })
    subOpenedAtRef.current = performance.now()
    setSubOpen(true)
  }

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

      {/* 点中的位置已有笔记 / 高亮：多一个子菜单，就地做修改（触屏点击、桌面悬浮都能展开） */}
      {annotation && (
        <div
          className="sel-menu__sub-wrap"
          ref={subWrapRef}
          onMouseEnter={openSubmenu}
          onMouseLeave={() => setSubOpen(false)}
        >
          <button
            className={`sel-menu__item${subOpen ? ' is-open' : ''}`}
            aria-haspopup="true"
            aria-expanded={subOpen}
            onClick={() => {
              // 触屏 tap 会先补一个 mouseenter 把子菜单打开，紧接着的 click 不能又把它关掉
              if (performance.now() - subOpenedAtRef.current < 300) return
              if (subOpen) setSubOpen(false)
              else openSubmenu()
            }}
          >
            <span className="sel-menu__icon">
              <Icon name={annotation.kind === 'note' ? 'note' : 'highlight'} size={14} />
            </span>
            {annotation.kind === 'note' ? '本条笔记' : '本条高亮'}
            <span className="sel-menu__caret" aria-hidden="true">
              ▸
            </span>
          </button>

          {subOpen && subPos && (
            <div
              className={`sel-sub${subPos.up ? ' sel-sub--up' : ''}`}
              style={{ left: subPos.left, width: subPos.width }}
              role="menu"
              onMouseDown={(e) => e.stopPropagation()}
            >
              <div className="sel-sub__head">
                {annotation.kind === 'note' ? '笔记' : '高亮'}
              </div>

              {annotation.kind === 'note' && (
                <button
                  className="sel-sub__item"
                  role="menuitem"
                  onClick={() => props.onEditNote?.()}
                  disabled={!props.onEditNote}
                >
                  <span className="sel-sub__icon">
                    <Icon name="note" size={13} />
                  </span>
                  编辑笔记
                </button>
              )}

              {annotation.kind === 'note' && (
                <div className="sel-sub__group">
                  <span className="sel-sub__label">样式</span>
                  <div className="sel-sub__chips" role="group" aria-label="笔记样式">
                    {HIGHLIGHT_STYLES.map((style) => (
                      <button
                        key={style}
                        type="button"
                        className={`sel-sub__chip${annotation.style === style ? ' is-on' : ''}`}
                        title={STYLE_LABEL[style]}
                        aria-pressed={annotation.style === style}
                        onClick={() => props.onSetStyle?.(style)}
                        disabled={!props.onSetStyle}
                      >
                        {STYLE_LABEL[style]}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="sel-sub__group">
                <span className="sel-sub__label">颜色</span>
                <div
                  className="sel-sub__chips sel-sub__chips--colors"
                  role="group"
                  aria-label={annotation.kind === 'note' ? '笔记颜色' : '高亮颜色'}
                >
                  {HIGHLIGHT_COLORS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className={`sel-sub__color sel-sub__color--${color}${
                        annotation.color === color ? ' is-on' : ''
                      }`}
                      title={COLOR_LABEL[color]}
                      aria-label={`换成${COLOR_LABEL[color]}色`}
                      aria-pressed={annotation.color === color}
                      onClick={() => props.onSetColor?.(color)}
                      disabled={!props.onSetColor}
                    />
                  ))}
                </div>
              </div>

              {annotation.kind === 'note' ? (
                <button
                  className="sel-sub__item sel-sub__item--danger"
                  role="menuitem"
                  onClick={() => props.onDeleteNote?.()}
                  disabled={!props.onDeleteNote}
                >
                  <span className="sel-sub__icon">
                    <Icon name="trash" size={13} />
                  </span>
                  删除笔记
                </button>
              ) : (
                <button
                  className="sel-sub__item sel-sub__item--danger"
                  role="menuitem"
                  onClick={() => props.onClearHighlight?.()}
                  disabled={!props.onClearHighlight}
                >
                  <span className="sel-sub__icon">
                    <Icon name="close" size={13} />
                  </span>
                  取消高亮
                </button>
              )}
            </div>
          )}
        </div>
      )}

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
