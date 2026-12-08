import type { MotionStageProps } from '../lib/book-motion-shared'
import BookFigure from './BookFigure'
import '../styles/book-stage.css'

export type BookStageProps = MotionStageProps

interface StageFrameProps extends MotionStageProps {
  children: React.ReactNode
}

/**
 * 舞台根壳：所有开合样式共用同一块满屏层——纸色 scrim、阅读主题纸色 tint、
 * aria 播报、以及验收用的 data-* 时间钩子。每套样式只负责往中间塞自己的图层。
 *
 * 新样式的 Stage 直接复用它（`import { StageFrame } from './BookStage'`），
 * 这样"根节点 class / 无障碍 / 测试钩子"永远只有一份实现。
 */
export function StageFrame(props: StageFrameProps): React.JSX.Element {
  const {
    theme,
    phase,
    motion,
    label,
    rootRef,
    reduced,
    preview = false,
    decorative = false,
    passive = false,
    onPointerDown,
    timing,
    children
  } = props

  return (
    <div
      ref={rootRef}
      className={`book-stage book-stage--theme-${theme} book-stage--motion-${motion}${
        reduced ? ' book-stage--reduced' : ''
      }${passive ? ' book-stage--passive' : ''}${preview ? ' book-stage--preview' : ''}`}
      role={decorative ? undefined : 'status'}
      aria-live={decorative ? undefined : 'polite'}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative ? true : undefined}
      onPointerDown={decorative ? undefined : onPointerDown}
      data-motion={motion}
      data-phase={phase}
      data-total={timing?.total}
      data-filled-at={timing?.filledAt}
      data-reveal-for={timing?.revealFor}
      data-reader-cover-ms={timing?.readerCoverMs}
      data-landed-at={timing?.landedAt}
    >
      <div className="book-stage__scrim" data-stage="scrim" aria-hidden="true" />

      {children}

      <div className="book-stage__tint" data-stage="tint" aria-hidden="true" />
    </div>
  )
}

/**
 * 纸页（paper）样式的舞台：一本 BookFigure 飞起来、封面掀开、纸页铺满全屏。
 *
 * 这是 M9 的默认样式，也是回归基准：根节点的 class、书层/掀封层/纸色层的
 * DOM 顺序与 `data-stage` 必须保持原样，`book-motion-paper.ts` 的时间线依赖它们。
 * 新样式不要改这里，各自写自己的 Stage。
 */
export default function BookStage(props: BookStageProps): React.JSX.Element {
  return (
    <StageFrame {...props}>
      <div className="book-stage__shadow" data-stage="shadow" aria-hidden="true" />
      <div className="book-stage__landing" data-stage="landing" aria-hidden="true" />
      <div className="book-stage__book" data-stage="book" aria-hidden="true">
        <div className="book-stage__lift" data-stage="lift">
          <BookFigure
            title={props.title}
            author={props.author}
            coverSrc={props.coverSrc}
            leaves
          />
        </div>
      </div>
      <div className="book-stage__motes" data-stage="motes" aria-hidden="true">
        <span className="book-stage__mote" data-stage-mote="0" />
        <span className="book-stage__mote" data-stage-mote="1" />
        <span className="book-stage__mote" data-stage-mote="2" />
        <span className="book-stage__mote" data-stage-mote="3" />
        <span className="book-stage__mote" data-stage-mote="4" />
        <span className="book-stage__mote" data-stage-mote="5" />
      </div>
    </StageFrame>
  )
}
