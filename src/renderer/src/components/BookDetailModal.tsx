import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  availableHeatmapYears,
  buildHeatmapGrid,
  buildMonthGrid,
  formatDayLabel,
  formatDurationChinese,
  heatmapLevelFor,
  localDateKey
} from '@core/reading-time'
import type { HeatmapCell } from '@core/reading-time'
import type { Book, BookDetailInfo } from '@core/types'
import { bytesToBlob } from '../lib/foliate'
import { useAnimatedHeight } from '../lib/use-animated-height'
import { prefersReducedMotion } from '../lib/reduced-motion'
import { Icon } from './Icon'
import '../styles/book-detail.css'

/** 热力图三级视图：年（整年日历）→ 月（当月日历）→ 日（24 个小时段） */
type HeatmapView = 'year' | 'month' | 'day'

const HEATMAP_VIEWS: { id: HeatmapView; label: string }[] = [
  { id: 'year', label: '年' },
  { id: 'month', label: '月' },
  { id: 'day', label: '日' }
]

const WEEKDAY_HEADS = ['一', '二', '三', '四', '五', '六', '日']

const EMPTY_HOURS: number[] = new Array<number>(24).fill(0)

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function dayText(day: string): string {
  const lbl = formatDayLabel(day)
  return lbl.sub ? `${lbl.title} (${lbl.sub})` : lbl.title
}

export interface BookDetailModalProps {
  book: Book
  onClose: () => void
  onOpenBook: (book: Book) => void
  onExportBook: (book: Book) => void
}

export default function BookDetailModal({
  book,
  onClose,
  onOpenBook,
  onExportBook
}: BookDetailModalProps) {
  const titleId = useId()
  const [closing, setClosing] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [detail, setDetail] = useState<BookDetailInfo | null>(null)
  const [year, setYear] = useState<number>(() => new Date().getFullYear())
  const [view, setView] = useState<HeatmapView>('year')
  const [hasSwitchedView, setHasSwitchedView] = useState(false)
  const [monthCursor, setMonthCursor] = useState(() => {
    const now = new Date()
    return { year: now.getFullYear(), month: now.getMonth() + 1 }
  })
  const [hoveredCell, setHoveredCell] = useState<HeatmapCell | null>(null)
  const [hoveredHour, setHoveredHour] = useState<number | null>(null)
  const [selectedDay, setSelectedDay] = useState<string | null>(null)
  const [hours, setHours] = useState<number[]>(EMPTY_HOURS)
  const [hoursLoading, setHoursLoading] = useState(false)
  const [coverUrl, setCoverUrl] = useState<string | null>(null)
  const closeTimerRef = useRef<number | null>(null)
  const modalRef = useRef<HTMLDivElement | null>(null)
  const heatmapStageRef = useRef<HTMLDivElement | null>(null)
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map())

  const beginClose = useCallback(() => {
    if (closing) return
    if (prefersReducedMotion()) {
      onClose()
      return
    }
    setClosing(true)
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null
      onClose()
    }, 180)
  }, [closing, onClose])

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current)
    }
  }, [])

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError(null)
    void window.api.books
      .detail(book.id)
      .then((res) => {
        if (!alive) return
        if (!res) {
          setError('未找到该书籍的详细记录')
          setLoading(false)
          return
        }
        setDetail(res)
        const years = availableHeatmapYears(res.stats.daily)
        setYear(years[years.length - 1] ?? new Date().getFullYear())
        setLoading(false)
      })
      .catch((err) => {
        if (!alive) return
        setError(err instanceof Error ? err.message : String(err))
        setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [book.id])

  useEffect(() => {
    if (!(detail?.book.hasCover ?? book.hasCover)) {
      setCoverUrl(null)
      return
    }
    let alive = true
    let objectUrl: string | null = null
    void window.api.books
      .getCover(book.id)
      .then((cover) => {
        if (!alive || !cover) return
        objectUrl = URL.createObjectURL(bytesToBlob(cover.bytes, cover.mime))
        setCoverUrl(objectUrl)
      })
      .catch(() => setCoverUrl(null))
    return () => {
      alive = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [book.id, book.hasCover, detail?.book.hasCover])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        beginClose()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [beginClose])

  const daily = detail?.stats.daily ?? []
  const years = useMemo(() => availableHeatmapYears(daily), [daily])
  const heatmap = useMemo(() => buildHeatmapGrid(daily, year), [daily, year])
  const monthGrid = useMemo(
    () => buildMonthGrid(daily, monthCursor.year, monthCursor.month),
    [daily, monthCursor]
  )
  const maxDaySeconds = useMemo(
    () => daily.reduce((acc, item) => Math.max(acc, item.durationSeconds), 0),
    [daily]
  )

  /** 日视图看哪一天：优先用户选中的那天，否则最近读过的那天，再否则今天 */
  const activeDay = selectedDay ?? daily[0]?.day ?? localDateKey(Date.now())

  // 换视图时上一级悬停的格子已经不在屏幕上，别让页脚继续报它的时长
  useEffect(() => {
    setHoveredCell(null)
    setHoveredHour(null)
  }, [view])

  useEffect(() => {
    if (view !== 'day') return
    let alive = true
    setHoursLoading(true)
    void window.api.readingTime
      .getDayHours(book.id, activeDay)
      .then((next) => {
        if (!alive) return
        setHours(Array.isArray(next) && next.length === 24 ? next : EMPTY_HOURS)
        setHoursLoading(false)
      })
      .catch(() => {
        if (!alive) return
        setHours(EMPTY_HOURS)
        setHoursLoading(false)
      })
    return () => {
      alive = false
    }
  }, [view, book.id, activeDay])

  const focusDay = (day: string): void => {
    setSelectedDay(day)
    const [y, m] = day.split('-').map(Number)
    if (Number.isFinite(y) && Number.isFinite(m)) {
      setMonthCursor({ year: y, month: m })
      setYear(y)
    }
  }

  const switchHeatmapView = useCallback(
    (next: HeatmapView) => {
      if (next !== view) {
        setHasSwitchedView(true)
      }
      setView(next)
    },
    [view]
  )

  useAnimatedHeight(modalRef, [
    loading,
    Boolean(error),
    Boolean(detail),
    view,
    monthGrid.weeks.length,
    year
  ])
  useAnimatedHeight(heatmapStageRef, [view, monthGrid.weeks.length, year])

  const handleSelectDay = (cell: HeatmapCell): void => {
    focusDay(cell.day)
    // 点格子就是下钻：年 / 月 → 日
    switchHeatmapView('day')
    const row = rowRefs.current.get(cell.day)
    if (row) row.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'nearest' })
  }

  const shiftMonth = (delta: number): void => {
    const moved = new Date(monthCursor.year, monthCursor.month - 1 + delta, 1)
    setMonthCursor({ year: moved.getFullYear(), month: moved.getMonth() + 1 })
    setYear(moved.getFullYear())
  }

  const shiftDay = (delta: number): void => {
    const [y, m, d] = activeDay.split('-').map(Number)
    const moved = new Date(y, (m || 1) - 1, (d || 1) + delta)
    focusDay(localDateKey(moved.getTime()))
  }

  const dayTotalSeconds = useMemo(
    () => hours.reduce((sum, value) => sum + value, 0),
    [hours]
  )
  const peakHour = useMemo(() => {
    let best = -1
    let bestSeconds = 0
    hours.forEach((value, hour) => {
      if (value > bestSeconds) {
        best = hour
        bestSeconds = value
      }
    })
    return best
  }, [hours])

  const activeInfo = hoveredCell ?? (selectedDay ? (() => {
    const found = daily.find((d) => d.day === selectedDay)
    return found
      ? ({
          day: found.day,
          durationSeconds: found.durationSeconds,
          sessionCount: found.sessionCount,
          crossMidnightCount: found.crossMidnightCount,
          level: 1,
          weekday: 0,
          isToday: false
        } satisfies HeatmapCell)
      : null
  })() : null)

  const progressPct = Math.round(((detail?.book.percent ?? book.percent ?? 0) || 0) * 100)
  const bookTitle = detail?.book.title ?? book.title
  const bookAuthor = detail?.book.author ?? book.author

  return createPortal(
    <div
      className={`modal-backdrop${closing ? ' is-closing' : ''}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) beginClose()
      }}
    >
      <div
        ref={modalRef}
        className="modal modal--book-detail"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="modal__header">
          <h2 id={titleId}>书籍详情与阅读时长</h2>
          <button type="button" className="icon-btn" onClick={beginClose} aria-label="关闭详情">
            <Icon name="close" size={16} />
          </button>
        </div>

        <div className="book-detail__body">
          <div className="book-detail__hero">
            <div className="book-detail__cover">
              {coverUrl ? (
                <img src={coverUrl} alt="" />
              ) : (
                <span>{bookTitle.trim().slice(0, 1) || '书'}</span>
              )}
            </div>
            <div className="book-detail__meta">
              <h3 className="book-detail__title">{bookTitle}</h3>
              {bookAuthor && <p className="book-detail__author">{bookAuthor}</p>}
              <div className="book-detail__chips">
                <span className="book-detail__chip">已读 {progressPct}%</span>
                {detail && <span className="book-detail__chip">{detail.highlightCount} 处划线</span>}
                {detail && <span className="book-detail__chip">{detail.noteCount} 条笔记</span>}
                {detail?.publisher && <span className="book-detail__chip">{detail.publisher}</span>}
              </div>
              {detail?.description && <p className="book-detail__desc">{detail.description}</p>}
            </div>
            <div className="book-detail__actions">
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => {
                  onClose()
                  onOpenBook(detail?.book ?? book)
                }}
              >
                <Icon name="book" size={14} />
                <span>继续阅读</span>
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  onClose()
                  onExportBook(detail?.book ?? book)
                }}
              >
                <Icon name="download" size={14} />
                <span>导出 Markdown…</span>
              </button>
            </div>
          </div>

          {loading ? (
            <div className="book-detail__empty">正在加载书籍详情与阅读记录…</div>
          ) : error ? (
            <div className="book-detail__empty">{error}</div>
          ) : detail ? (
            <div className="book-detail__loaded modal__panel-enter">
              <div className="book-detail__kpis">
                <div className="book-detail__kpi">
                  <span className="book-detail__kpi-label">累计阅读时长</span>
                  <span className="book-detail__kpi-value">
                    {formatDurationChinese(detail.stats.totalSeconds)}
                  </span>
                </div>
                <div className="book-detail__kpi">
                  <span className="book-detail__kpi-label">累计阅读天数</span>
                  <span className="book-detail__kpi-value">{detail.stats.activeDays} 天</span>
                </div>
                <div className="book-detail__kpi">
                  <span className="book-detail__kpi-label">阅读会话数</span>
                  <span className="book-detail__kpi-value">{detail.stats.sessionCount} 次</span>
                </div>
              </div>

              {/* 日历热力图：年 → 月 → 日 三级 */}
              <section className="book-detail__section" aria-label="阅读日历热力图">
                <div className="book-detail__sec-head">
                  <h4 className="book-detail__sec-title">
                    <Icon name="calendar" size={15} />
                    <span>
                      {view === 'year'
                        ? `${year} 年阅读日历热力图`
                        : view === 'month'
                          ? `${monthCursor.year} 年 ${monthCursor.month} 月阅读热力图`
                          : `${activeDay} 阅读时段（每小时一段）`}
                    </span>
                  </h4>
                  <div className="heatmap__controls">
                    {view === 'year' && (
                      <div className="heatmap__years" role="tablist" aria-label="选择年份">
                        {years.map((y) => (
                          <button
                            key={y}
                            type="button"
                            role="tab"
                            aria-selected={y === year}
                            className={`heatmap__year-btn${y === year ? ' is-active' : ''}`}
                            onClick={() => setYear(y)}
                          >
                            {y}
                          </button>
                        ))}
                      </div>
                    )}
                    {view === 'month' && (
                      <div className="heatmap__nav heatmap__view-enter">
                        <button
                          type="button"
                          className="heatmap__nav-btn"
                          onClick={() => shiftMonth(-1)}
                          aria-label="上个月"
                        >
                          ‹
                        </button>
                        <span className="heatmap__nav-label">
                          {monthCursor.year} 年 {monthCursor.month} 月
                        </span>
                        <button
                          type="button"
                          className="heatmap__nav-btn"
                          onClick={() => shiftMonth(1)}
                          aria-label="下个月"
                        >
                          ›
                        </button>
                      </div>
                    )}
                    {view === 'day' && (
                      <div className="heatmap__nav heatmap__view-enter">
                        <button
                          type="button"
                          className="heatmap__nav-btn"
                          onClick={() => shiftDay(-1)}
                          aria-label="前一天"
                        >
                          ‹
                        </button>
                        <span className="heatmap__nav-label">{dayText(activeDay)}</span>
                        <button
                          type="button"
                          className="heatmap__nav-btn"
                          onClick={() => shiftDay(1)}
                          aria-label="后一天"
                        >
                          ›
                        </button>
                      </div>
                    )}
                    <div className="heatmap__years" role="tablist" aria-label="切换热力图视图">
                      {HEATMAP_VIEWS.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          role="tab"
                          aria-selected={view === item.id}
                          className={`heatmap__year-btn${view === item.id ? ' is-active' : ''}`}
                          onClick={() => switchHeatmapView(item.id)}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div ref={heatmapStageRef} className="heatmap__stage">
                  {view === 'year' && (
                    <div
                      key={`year-${year}`}
                      className={`heatmap__wrap${hasSwitchedView ? ' heatmap__view-enter' : ''}`}
                    >
                      <div
                        className="heatmap__months"
                        style={{ width: `${Math.max(1, heatmap.weeks.length) * 12.5}px` }}
                      >
                        {heatmap.monthLabels.map((m) => (
                          <button
                            key={`${m.weekIndex}-${m.label}`}
                            type="button"
                            className="heatmap__month"
                            style={{ left: `${m.weekIndex * 12.5}px` }}
                            title={`查看 ${year} 年 ${m.label}`}
                            onClick={() => {
                              setMonthCursor({ year, month: Number(m.label.replace('月', '')) })
                              switchHeatmapView('month')
                            }}
                          >
                            {m.label}
                          </button>
                        ))}
                      </div>
                      <div className="heatmap__grid-row">
                        <div className="heatmap__weekdays" aria-hidden="true">
                          <span>一</span>
                          <span />
                          <span>三</span>
                          <span />
                          <span>五</span>
                          <span />
                          <span>日</span>
                        </div>
                        <div className="heatmap__weeks" role="grid" aria-label={`${year} 年每日阅读格子`}>
                          {heatmap.weeks.map((week, wIdx) => (
                            <div key={wIdx} className="heatmap__week">
                              {week.map((cell, rIdx) =>
                                cell ? (
                                  <button
                                    key={cell.day}
                                    type="button"
                                    className={`heatmap__cell${
                                      cell.durationSeconds > 0 ? ' heatmap__cell--active' : ''
                                    }${selectedDay === cell.day ? ' is-selected' : ''}${
                                      cell.isToday ? ' heatmap__cell--today' : ''
                                    }`}
                                    data-level={cell.level}
                                    data-day={cell.day}
                                    title={`${dayText(cell.day)}：${formatDurationChinese(
                                      cell.durationSeconds
                                    )}${cell.crossMidnightCount > 0 ? '（含跨零点会话）' : ''}`}
                                    aria-label={`${dayText(cell.day)}：${formatDurationChinese(
                                      cell.durationSeconds
                                    )}`}
                                    onMouseEnter={() => setHoveredCell(cell)}
                                    onMouseLeave={() => setHoveredCell((cur) => (cur?.day === cell.day ? null : cur))}
                                    onFocus={() => setHoveredCell(cell)}
                                    onClick={() => handleSelectDay(cell)}
                                  />
                                ) : (
                                  <span key={`empty-${wIdx}-${rIdx}`} className="heatmap__cell heatmap__cell--empty" />
                                )
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}

                  {view === 'month' && (
                    <div
                      key="month"
                      className={`heatmap__month-cal${hasSwitchedView ? ' heatmap__view-enter' : ''}`}
                      role="grid"
                      aria-label={`${monthCursor.year} 年 ${monthCursor.month} 月每日阅读格子`}
                    >
                      <div className="heatmap__month-head" aria-hidden="true">
                        {WEEKDAY_HEADS.map((label) => (
                          <span key={label}>{label}</span>
                        ))}
                      </div>
                      {monthGrid.weeks.map((week, wIdx) => (
                        <div key={wIdx} className="heatmap__month-week">
                          {week.map((cell, rIdx) =>
                            cell ? (
                              <button
                                key={cell.day}
                                type="button"
                                className={`heatmap__day${
                                  cell.durationSeconds > 0 ? ' heatmap__day--active' : ''
                                }${selectedDay === cell.day ? ' is-selected' : ''}${
                                  cell.isToday ? ' heatmap__day--today' : ''
                                }`}
                                data-level={cell.level}
                                data-day={cell.day}
                                title={`${dayText(cell.day)}：${formatDurationChinese(
                                  cell.durationSeconds
                                )}${cell.crossMidnightCount > 0 ? '（含跨零点会话）' : ''}`}
                                aria-label={`${dayText(cell.day)}：${formatDurationChinese(
                                  cell.durationSeconds
                                )}`}
                                onMouseEnter={() => setHoveredCell(cell)}
                                onMouseLeave={() => setHoveredCell((cur) => (cur?.day === cell.day ? null : cur))}
                                onFocus={() => setHoveredCell(cell)}
                                onClick={() => handleSelectDay(cell)}
                              >
                                {Number(cell.day.slice(8))}
                              </button>
                            ) : (
                              <span key={`empty-${wIdx}-${rIdx}`} className="heatmap__day heatmap__day--empty" />
                            )
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {view === 'day' && (
                    <div
                      key="day"
                      className={`heatmap__hours${hasSwitchedView ? ' heatmap__view-enter' : ''}`}
                      role="group"
                      aria-label={`${activeDay} 每小时阅读时长`}
                    >
                      {hours.map((seconds, hour) => (
                        <button
                          key={hour}
                          type="button"
                          className={`heatmap__hour${seconds > 0 ? ' heatmap__hour--active' : ''}${
                            hoveredHour === hour ? ' is-hovered' : ''
                          }`}
                          data-level={heatmapLevelFor(seconds)}
                          title={`${pad2(hour)}:00–${pad2((hour + 1) % 24)}:00：${formatDurationChinese(seconds)}`}
                          aria-label={`${pad2(hour)} 点：${formatDurationChinese(seconds)}`}
                          onMouseEnter={() => setHoveredHour(hour)}
                          onMouseLeave={() => setHoveredHour((cur) => (cur === hour ? null : cur))}
                          onFocus={() => setHoveredHour(hour)}
                        >
                          <span className="heatmap__hour-fill" aria-hidden="true" />
                          <span className="heatmap__hour-label" aria-hidden="true">
                            {hour}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="heatmap__footer">
                  <span>
                    {view === 'day'
                      ? hoursLoading
                        ? '正在读取当天时段…'
                        : hoveredHour !== null
                          ? `${pad2(hoveredHour)}:00–${pad2((hoveredHour + 1) % 24)}:00 · ${formatDurationChinese(
                              hours[hoveredHour] ?? 0
                            )}`
                          : `${dayText(activeDay)} · 共 ${formatDurationChinese(dayTotalSeconds)}${
                              peakHour >= 0 ? ` · 读得最多的是 ${peakHour}:00 那一段` : ''
                            } · 跨零点部分并入 23 点那一段`
                      : activeInfo
                        ? `${dayText(activeInfo.day)} · ${formatDurationChinese(
                            activeInfo.durationSeconds
                          )}${
                            activeInfo.sessionCount > 0
                              ? `（${activeInfo.sessionCount} 段${
                                  activeInfo.crossMidnightCount > 0 ? '，含跨零点整段归属' : ''
                                }）`
                              : ''
                          }`
                        : view === 'month'
                          ? `${monthCursor.year} 年 ${monthCursor.month} 月共 ${monthGrid.activeDays} 天 / ${formatDurationChinese(
                              monthGrid.totalSeconds
                            )} · 点格子看当天时段`
                          : `跨零点连续阅读整段计入开始那天 · ${year} 年共 ${heatmap.activeDays} 天 / ${formatDurationChinese(
                              heatmap.totalSeconds
                            )}`}
                  </span>
                  <div className="heatmap__legend" aria-hidden="true">
                    <span>少</span>
                    <span className="heatmap__cell" data-level="0" />
                    <span className="heatmap__cell" data-level="1" />
                    <span className="heatmap__cell" data-level="2" />
                    <span className="heatmap__cell" data-level="3" />
                    <span className="heatmap__cell" data-level="4" />
                    <span>多</span>
                  </div>
                </div>
              </section>

              {/* 按天阅读列表 */}
              <section className="book-detail__section" aria-label="按天阅读明细">
                <div className="book-detail__sec-head">
                  <h4 className="book-detail__sec-title">
                    <Icon name="clock" size={15} />
                    <span>按天列表（最近在先）</span>
                  </h4>
                  <span className="book-detail__sec-hint">跨零点整段算开始那天</span>
                </div>

                {daily.length === 0 ? (
                  <div className="book-detail__empty">
                    暂无阅读时长记录，打开本书开始阅读后会自动按天累计。
                  </div>
                ) : (
                  <div className="daily-list">
                    {daily.map((item) => {
                      const pct =
                        maxDaySeconds > 0
                          ? Math.max(6, Math.round((item.durationSeconds / maxDaySeconds) * 100))
                          : 0
                      return (
                        <div
                          key={item.day}
                          ref={(el) => {
                            if (el) rowRefs.current.set(item.day, el)
                            else rowRefs.current.delete(item.day)
                          }}
                          data-day={item.day}
                          className={`daily-row${selectedDay === item.day ? ' is-selected' : ''}`}
                          onClick={() => setSelectedDay(item.day)}
                        >
                          <span className="daily-row__day">
                            {formatDayLabel(item.day).title}
                            {formatDayLabel(item.day).sub ? ` ${formatDayLabel(item.day).sub}` : ''}
                          </span>
                          <div className="daily-row__bar-wrap" aria-hidden="true">
                            <div className="daily-row__bar" style={{ width: `${pct}%` }} />
                          </div>
                          <div className="daily-row__badges">
                            <span className="daily-row__tag">{item.sessionCount} 段</span>
                            {item.crossMidnightCount > 0 && (
                              <span
                                className="daily-row__tag daily-row__tag--cross"
                                title="包含跨零点连续阅读会话，整段时长计入开始那天"
                              >
                                跨零点
                              </span>
                            )}
                          </div>
                          <span className="daily-row__dur">
                            {formatDurationChinese(item.durationSeconds)}
                          </span>
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>
            </div>
          ) : null}
        </div>
      </div>
    </div>,
    document.body
  )
}
