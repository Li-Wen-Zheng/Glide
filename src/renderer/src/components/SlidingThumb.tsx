import type { SlidingThumbRefs } from '../lib/use-sliding-thumb'

/**
 * 分段控件底部的共享滑块层：
 * 外层负责 translate3d + width/height 弹性滑动；内层 __body 承载形变，__sheen 与 __accent 提供光效反馈。
 */
export function SlidingThumb({ thumbProps }: { thumbProps: SlidingThumbRefs }): React.JSX.Element {
  return (
    <span
      ref={thumbProps.thumbRef}
      className="sliding-thumb"
      data-ready={thumbProps.ready ? 'true' : 'false'}
      data-scrubbing={thumbProps.scrubbing ? 'true' : 'false'}
      data-axis={thumbProps.axis}
      aria-hidden="true"
    >
      <span ref={thumbProps.bodyRef} className="sliding-thumb__body">
        <span ref={thumbProps.sheenRef} className="sliding-thumb__sheen" />
        <span ref={thumbProps.accentRef} className="sliding-thumb__accent" />
      </span>
    </span>
  )
}
