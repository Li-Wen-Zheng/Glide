/**
 * 书页舞台上的双页摊开装饰层（中缝、纸边、左右页码、当前页书签丝带）。
 * 单独订阅 progressStore 的 left / right，滚动进度微调或后台测页进度变化不会重渲染这里。
 */
import { useSyncExternalStore } from 'react'
import type { Bookmark, ReaderFlow } from '@core/types'
import type { SpreadGeometry } from '../../lib/page-spread'
import type { ReaderProgressStore } from '../../lib/reader-progress-store'

interface ReaderSpreadOverlayProps {
  spread: SpreadGeometry | null
  flow: ReaderFlow
  pageMarks: Bookmark[]
  progressStore: ReaderProgressStore
}

export default function ReaderSpreadOverlay({
  spread,
  flow,
  pageMarks,
  progressStore
}: ReaderSpreadOverlayProps): React.JSX.Element {
  const left = useSyncExternalStore(progressStore.subscribe, progressStore.getLeft)
  const right = useSyncExternalStore(progressStore.subscribe, progressStore.getRight)

  return (
    <div
      className={`reader__spread${spread && flow !== 'scrolled' ? ' is-ready' : ''}`}
      style={
        {
          '--spread-w': `${spread?.spreadWidth ?? 0}px`,
          '--spread-h': `${spread?.height ?? 0}px`,
          '--spread-top': `${spread?.top ?? 0}px`,
          '--page-w': `${spread?.pageWidth ?? 0}px`
        } as React.CSSProperties
      }
      aria-hidden="true"
    >
      {spread && spread.columns === 2 && (
        <>
          <span className="reader__spread-gutter" />
          <span className="reader__spread-edge reader__spread-edge--left" />
          <span className="reader__spread-edge reader__spread-edge--right" />
        </>
      )}
      <span
        className={`reader__folio reader__folio--left${
          spread && spread.columns === 1 ? ' reader__folio--single' : ''
        }`}
      >
        <b key={`l${left}`}>{left}</b>
      </span>
      {spread && spread.columns === 2 && (
        <span className="reader__folio reader__folio--right">
          <b key={`r${right}`}>{right}</b>
        </span>
      )}
      {pageMarks.length > 0 && flow !== 'scrolled' && (
        <span className={`reader__mark reader__mark--${pageMarks[0].color}`} />
      )}
    </div>
  )
}
