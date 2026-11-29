import type { ReaderTheme } from '@core/types'
import BookFigure from './BookFigure'
import '../styles/book-stage.css'

interface BookStageProps {
  title: string
  author?: string | null
  coverSrc?: string | null
  theme: ReaderTheme
  /** 屏幕阅读器听到的一句话：正在打开 / 正在合上 */
  label: string
  rootRef: React.RefObject<HTMLDivElement | null>
  reduced: boolean
  /** 合书阶段不让过场层吃掉点击（书库已经在下面了） */
  passive?: boolean
  /** 过场进行中允许"点一下跳过" */
  onPointerDown?: () => void
}

/**
 * 开书 / 合书共用的舞台外观。
 *
 * 这一层只负责"舞台上有什么"：一层压淡的背景、一本会飞的书、一层用来对齐阅读主题的纸色；
 * 怎么动全交给 lib/book-motion.ts 的 WAAPI 时间线。两段过场因此共用同一份 DOM，
 * 反着播就是另一段动画，不存在"开书有一套、合书另有一套"的漂移。
 */
export default function BookStage({
  title,
  author,
  coverSrc,
  theme,
  label,
  rootRef,
  reduced,
  passive = false,
  onPointerDown
}: BookStageProps): React.JSX.Element {
  return (
    <div
      ref={rootRef}
      className={`book-stage book-stage--theme-${theme}${reduced ? ' book-stage--reduced' : ''}${passive ? ' book-stage--passive' : ''}`}
      role="status"
      aria-live="polite"
      aria-label={label}
      onPointerDown={onPointerDown}
    >
      <div className="book-stage__scrim" data-stage="scrim" aria-hidden="true" />
      <div className="book-stage__book" data-stage="book" aria-hidden="true">
        <div className="book-stage__lift" data-stage="lift">
          <BookFigure title={title} author={author} coverSrc={coverSrc} />
        </div>
      </div>
      <div className="book-stage__tint" data-stage="tint" aria-hidden="true" />
    </div>
  )
}
