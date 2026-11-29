import '../styles/book-figure.css'

interface BookFigureProps {
  title: string
  author?: string | null
  coverSrc?: string | null
  /** 封面掀开（true）/ 合上（false）：开书与合书都用同一套翻转 */
  open?: boolean
  className?: string
}

/**
 * 一本书的实体外观：封面 + 内页 + 书脊/书口。
 *
 * 开书过场和合书过场共用这一份几何，所以"点开时封面是怎么掀开的"
 * 与"返回时封面是怎么合上的"天然是同一个动作的正反放。
 * 尺寸由父级给的宽高决定，字号按 --book-w 等比缩放，避免在书库里
 * 只有 170px 宽、到舞台中央 315px 宽时排版比例变形。
 *
 * 内页正文包在 __face 里：过场把整页放大成屏幕时，需要单独把书页内容淡掉
 * （否则书名会被拉成一张糊纸），纸本身留在原地继续长大。
 */
export default function BookFigure({
  title,
  author,
  coverSrc,
  open = false,
  className = ''
}: BookFigureProps): React.JSX.Element {
  const initial = title.trim().slice(0, 1) || '书'

  return (
    <div
      className={`book-figure${open ? ' book-figure--open' : ''}${className ? ` ${className}` : ''}`}
    >
      <div className="book-figure__page">
        <div className="book-figure__face">
          <span className="book-figure__eyebrow">AYREADER</span>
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
          <span className="book-figure__shine" aria-hidden="true" />
          <span className="book-figure__spine" aria-hidden="true" />
        </div>
        <div className="book-figure__back" aria-hidden="true">
          <span className="book-figure__plate" />
        </div>
      </div>

      <span className="book-figure__edges" aria-hidden="true" />
    </div>
  )
}
