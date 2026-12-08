import '../styles/book-figure.css'

interface BookFigureProps {
  title: string
  author?: string | null
  coverSrc?: string | null
  /** 封面掀开（true）/ 合上（false）：开书与合书都用同一套翻转 */
  open?: boolean
  /** 是否挂载过场专用的多页纸扇与封面扫光层（设置页静态海报不需要） */
  leaves?: boolean
  className?: string
}

/**
 * 一本书的实体外观：封面 + 内页 + 书脊/书口。
 *
 * 纸页样式用它做飞行替身；光门 / 纸羽只在书卡位置渲染静态封面，
 * 不参与这套 3D 几何。尺寸由父级给的宽高决定，字号按 --book-w 等比缩放，
 * 避免在书库里只有 170px 宽、到舞台中央 315px 宽时排版比例变形。
 */
export default function BookFigure({
  title,
  author,
  coverSrc,
  open = false,
  leaves = false,
  className = ''
}: BookFigureProps): React.JSX.Element {
  const initial = title.trim().slice(0, 1) || '书'

  return (
    <div
      className={`book-figure${open ? ' book-figure--open' : ''}${className ? ` ${className}` : ''}`}
    >
      <div className="book-figure__page">
        <div className="book-figure__face">
          <span className="book-figure__eyebrow">GLIDE</span>
          <p className="book-figure__title">{title}</p>
          <p className="book-figure__author">{author || ''}</p>
          <span className="book-figure__rule" aria-hidden="true" />
          <span className="book-figure__line" aria-hidden="true" />
          <span className="book-figure__line book-figure__line--short" aria-hidden="true" />
          <span className="book-figure__line book-figure__line--tiny" aria-hidden="true" />
          <span className="book-figure__folio" aria-hidden="true">
            1
          </span>
        </div>
      </div>

      <span className="book-figure__cast" aria-hidden="true" />

      <div className="book-figure__cover">
        <div className="book-figure__front">
          {coverSrc ? (
            <img src={coverSrc} alt="" draggable={false} decoding="async" />
          ) : (
            <span className="book-figure__initial">{initial}</span>
          )}
          {leaves && <span className="book-figure__glint" aria-hidden="true" />}
          <span className="book-figure__shine" aria-hidden="true" />
          <span className="book-figure__spine" aria-hidden="true" />
        </div>
        <div className="book-figure__back" aria-hidden="true">
          <span className="book-figure__plate" />
        </div>
      </div>

      {leaves && (
        <>
          <span className="book-figure__leaf book-figure__leaf--3" aria-hidden="true">
            <span className="book-figure__leaf-lines" />
          </span>
          <span className="book-figure__leaf book-figure__leaf--2" aria-hidden="true">
            <span className="book-figure__leaf-lines" />
          </span>
          <span className="book-figure__leaf book-figure__leaf--1" aria-hidden="true">
            <span className="book-figure__leaf-lines" />
          </span>
        </>
      )}

      <span className="book-figure__edges" aria-hidden="true" />
    </div>
  )
}
