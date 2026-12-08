/**
 * 阅读器底部控制栏：章节快捷入口、带章节刻度的进度滑块、页码/百分比与快捷书签。
 * 直接通过 useSyncExternalStore 订阅 progressStore，翻页/拖滑块时仅重渲染本页脚。
 */
import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react'
import type { ShortcutAction } from '@core/shortcuts'
import {
  chapterAtFraction,
  visibleSliderTicks,
  type ChapterMarker
} from '../../lib/reader-helpers'
import type { ReaderProgressStore } from '../../lib/reader-progress-store'
import { Icon } from '../Icon'

export interface QuickAddBadgeState {
  id: number
  text: string
  kind: 'ok' | 'repeat' | 'fail'
}

interface ReaderFooterProps {
  progressStore: ReaderProgressStore
  showPages: boolean
  flow: 'paginated' | 'scrolled'
  chapter: string
  chapterMarkers: readonly ChapterMarker[]
  showToc: boolean
  ready: boolean
  isBookmarked: boolean
  quickAddBadge: QuickAddBadgeState | null
  withKey: (text: string, action: ShortcutAction) => string
  onStep: (dir: 1 | -1) => void
  onJumpTo: (fractionValue: number) => void
  onToggleToc: () => void
  onToggleBookmark: () => void
}

export default function ReaderFooter({
  progressStore,
  showPages,
  flow,
  chapter,
  chapterMarkers,
  showToc,
  ready,
  isBookmarked,
  quickAddBadge,
  withKey,
  onStep,
  onJumpTo,
  onToggleToc,
  onToggleBookmark
}: ReaderFooterProps): React.JSX.Element {
  const { fraction, left, right, total, measuring } = useSyncExternalStore(
    progressStore.subscribe,
    progressStore.getSnapshot
  )
  const sliderTipRef = useRef<HTMLSpanElement | null>(null)
  const ticks = useMemo(() => visibleSliderTicks(chapterMarkers), [chapterMarkers])

  const showSliderTip = useCallback(
    (ratio: number) => {
      const tip = sliderTipRef.current
      if (!tip) return
      const pct = `${Math.round(ratio * 100)}%`
      const targetChapter = chapterAtFraction(chapterMarkers, ratio)
      tip.style.left = `${ratio * 100}%`
      tip.textContent = targetChapter ? `${targetChapter} · ${pct}` : pct
      tip.classList.add('is-visible')
    },
    [chapterMarkers]
  )

  const hideSliderTip = useCallback(() => {
    sliderTipRef.current?.classList.remove('is-visible')
  }, [])

  const percent = Math.round(fraction * 100)
  const prevLabel = withKey(flow === 'scrolled' ? '上一屏' : '上一页', 'prev')
  const nextLabel = withKey(flow === 'scrolled' ? '下一屏' : '下一页', 'next')
  const bookmarkTitle = !ready
    ? '书页还没就绪'
    : withKey(isBookmarked ? '取消这一页书签' : '在当前位置加书签', 'bookmark')

  return (
    <footer className="reader__foot">
      <div className="reader__foot-inner">
        <button
          className={`btn btn--ghost btn--small reader__foot-chapter${showToc ? ' is-active' : ''}`}
          onClick={onToggleToc}
          title={chapter ? `目录 · ${chapter}` : '打开目录'}
          aria-label={chapter ? `目录：${chapter}` : '打开目录'}
        >
          <Icon name="book" size={13} />
          <span className="reader__foot-chapter-text">{chapter || '目录'}</span>
        </button>

        <div className="reader__foot-scrubber">
          <button
            className="btn btn--ghost btn--icon reader__nav"
            onClick={() => onStep(-1)}
            title={prevLabel}
            aria-label={prevLabel}
          >
            <Icon name="arrow-left" size={15} />
          </button>

          <div
            className="reader__progress"
            onPointerMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect()
              if (rect.width <= 0) return
              const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
              showSliderTip(ratio)
            }}
            onPointerLeave={hideSliderTip}
          >
            <span ref={sliderTipRef} className="reader__slider-tip" aria-hidden="true" />
            {ticks.length > 0 && (
              <div className="reader__slider-ticks" aria-hidden="true">
                {ticks.map((tick) => (
                  <span
                    key={tick}
                    className="reader__slider-tick"
                    style={{ left: `${tick * 100}%` }}
                  />
                ))}
              </div>
            )}
            <input
              className="reader__slider"
              type="range"
              min={0}
              max={1}
              step={0.001}
              value={fraction}
              style={{ '--fill': `${Math.min(100, Math.max(0, fraction * 100))}%` } as React.CSSProperties}
              onChange={(e) => {
                const val = Number(e.target.value)
                showSliderTip(val)
                onJumpTo(val)
              }}
              onBlur={hideSliderTip}
              aria-label="阅读进度"
            />
          </div>

          <button
            className="btn btn--ghost btn--icon reader__nav"
            onClick={() => onStep(1)}
            title={nextLabel}
            aria-label={nextLabel}
          >
            <Icon name="arrow-right" size={15} />
          </button>
        </div>

        <div className="reader__foot-meta">
          {quickAddBadge && (
            <span
              key={quickAddBadge.id}
              className="reader__quickadd"
              data-quick-add={quickAddBadge.kind}
              role="status"
              aria-live="polite"
            >
              {quickAddBadge.text}
            </span>
          )}
          {showPages && (
            <span className="reader__pages" aria-label="页码">
              第{' '}
              <b key={`l${left}`} className="reader__page-num">
                {left}
              </b>
              {right !== left && (
                <>
                  –
                  <b key={`r${right}`} className="reader__page-num">
                    {right}
                  </b>
                </>
              )}
              {total ? ` / ${total} 页` : ' 页'}
              {measuring && !total && <em className="reader__pages-tip"> · 计算页数…</em>}
            </span>
          )}
          <span className="reader__percent">
            {percent}
            <em>%</em>
          </span>
          <button
            className={`btn btn--ghost btn--icon reader__bookmark-btn${isBookmarked ? ' is-active' : ''}`}
            onClick={onToggleBookmark}
            disabled={!ready}
            title={bookmarkTitle}
            aria-label={bookmarkTitle}
            aria-pressed={isBookmarked}
          >
            <Icon name="bookmark" size={14} />
          </button>
        </div>
      </div>
    </footer>
  )
}
