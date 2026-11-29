import { useCallback, useEffect, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { ReviewRating, ReviewStats, VocabWord } from '@core/types'
import { Icon } from '../components/Icon'
import '../styles/review.css'

interface ReviewProps {
  onBack: () => void
}

const RATINGS: Array<{ rating: ReviewRating; label: string; hint: string; tone: string }> = [
  { rating: 1, label: '忘记了', hint: '1', tone: 'again' },
  { rating: 2, label: '有点难', hint: '2', tone: 'hard' },
  { rating: 3, label: '记得', hint: '3', tone: 'good' },
  { rating: 4, label: '很简单', hint: '4', tone: 'easy' }
]

/** 完成时的纸屑，位置/角度写死，保证每次构图一致 */
const CONFETTI = [
  { x: 8, d: 0.1, r: -18, c: 'gold' },
  { x: 18, d: 0.35, r: 26, c: 'accent' },
  { x: 27, d: 0.05, r: 8, c: 'jade' },
  { x: 36, d: 0.52, r: -34, c: 'gold' },
  { x: 44, d: 0.22, r: 14, c: 'ink' },
  { x: 53, d: 0.62, r: -8, c: 'accent' },
  { x: 62, d: 0.18, r: 32, c: 'gold' },
  { x: 70, d: 0.47, r: -24, c: 'jade' },
  { x: 78, d: 0.08, r: 18, c: 'accent' },
  { x: 86, d: 0.4, r: -12, c: 'gold' },
  { x: 92, d: 0.58, r: 22, c: 'ink' },
  { x: 13, d: 0.7, r: -28, c: 'jade' }
]

export default function Review({ onBack }: ReviewProps): React.JSX.Element {
  const [queue, setQueue] = useState<VocabWord[]>([])
  const [index, setIndex] = useState(0)
  const [flipped, setFlipped] = useState(false)
  const [stats, setStats] = useState<ReviewStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [doneCount, setDoneCount] = useState(0)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [due, s] = await Promise.all([window.api.review.due(50), window.api.review.stats()])
      setQueue(due)
      setStats(s)
      setIndex(0)
      setFlipped(false)
      setDoneCount(0)
    } catch (e) {
      setError(String(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const grade = useCallback(
    async (rating: ReviewRating) => {
      const current = queue[index]
      if (!current || busy) return
      setBusy(true)
      try {
        await window.api.review.grade(current.id, rating)
        setDoneCount((n) => n + 1)
        setStats(await window.api.review.stats())
        setFlipped(false)
        setIndex((i) => i + 1)
      } catch (e) {
        setError(String(e))
      } finally {
        setBusy(false)
      }
    },
    [queue, index, busy]
  )

  // 空格翻面、1–4 评分：复习是高频操作，手不用离开键盘
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === ' ') {
        e.preventDefault()
        setFlipped((v) => !v)
      } else if (flipped && ['1', '2', '3', '4'].includes(e.key)) {
        e.preventDefault()
        void grade(Number(e.key) as ReviewRating)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [flipped, grade])

  const current = queue[index]
  const finished = !loading && (!current || index >= queue.length)
  const progress = queue.length ? Math.round((index / queue.length) * 100) : 0

  return (
    <div className="review">
      <header className="review__header">
        <button className="btn btn--ghost btn--small review__back" onClick={onBack} title="返回书库">
          <Icon name="arrow-left" size={15} />
          书库
        </button>
        <span className="review__mark" aria-hidden="true">
          <Icon name="review" size={17} />
        </span>
        <h1 className="review__title">复习</h1>
        {stats && (
          <span className="review__stats">
            今日待复习 <b>{stats.dueToday}</b> · 已完成 <b>{doneCount}</b> · 明日{' '}
            <b>{stats.dueTomorrow}</b>
          </span>
        )}
        <span className="review__keys" aria-hidden="true">
          <kbd>空格</kbd> 翻面 <kbd>1</kbd>–<kbd>4</kbd> 评分
        </span>
      </header>

      {error && (
        <div className="review__error" role="alert">
          <Icon name="alert" size={14} />
          {error}
        </div>
      )}

      {loading ? (
        <div className="review__center">
          <span className="review__loading-ring" aria-hidden="true" />
          <p>正在取出今天要复习的卡片…</p>
        </div>
      ) : finished ? (
        <div className="review__center review__center--done">
          {doneCount > 0 && (
            <div className="review__confetti" aria-hidden="true">
              {CONFETTI.map((piece, i) => (
                <i
                  key={i}
                  className={`review__confetti-piece review__confetti-piece--${piece.c}`}
                  style={
                    {
                      '--x': `${piece.x}%`,
                      '--d': `${piece.d}s`,
                      '--r': `${piece.r}deg`
                    } as React.CSSProperties
                  }
                />
              ))}
            </div>
          )}
          <div className="review__done-badge" aria-hidden="true">
            <Icon name={doneCount > 0 ? 'check' : 'clock'} size={28} />
          </div>
          <p className="review__done-title">
            {doneCount > 0 ? '今天的复习完成了' : '今天没有要复习的'}
          </p>
          <p className="review__done-line">
            已完成 {doneCount} 张 · 明天还有 {stats?.dueTomorrow ?? 0} 张
          </p>
          <p className="review__done-note">
            {doneCount > 0 ? '记忆是把今天的努力，存进明天。' : '去读几页书，遇到喜欢的词就收进来。'}
          </p>
          <div className="review__done-actions">
            <button className="btn" onClick={() => void load()}>
              <Icon name="review" size={14} />
              刷新队列
            </button>
            <button className="btn btn--primary" onClick={onBack}>
              <Icon name="book" size={14} />
              回书库
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="review__progress">
            <div className="review__progress-track" aria-hidden="true">
              <span style={{ width: `${progress}%` }} />
            </div>
            <span className="review__progress-text">
              第 {index + 1} / {queue.length} 张
            </span>
            <span className="review__progress-percent">{progress}%</span>
          </div>

          <div className="review__panel">
            <div
              key={current.id}
              className={`review-card${flipped ? ' is-flipped' : ''}`}
              onClick={() => setFlipped((v) => !v)}
              role="button"
              tabIndex={0}
              aria-label={flipped ? '收起答案' : '显示答案'}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && e.target === e.currentTarget) {
                  e.preventDefault()
                  setFlipped((v) => !v)
                }
              }}
            >
              <div
                className={`review-card__inner review-card__inner--${flipped ? 'back' : 'front'}`}
              >
                {flipped ? (
                  <div className="review-card__face review-card__face--back">
                    <span className="review-card__eyebrow">答案</span>
                    <div className="review-card__term review-card__term--small">{current.term}</div>
                    <div className="review-card__back">
                      {current.definition && (
                        <p className="review-card__definition">{current.definition}</p>
                      )}
                      {current.note && (
                        <details className="review-card__note" onClick={(e) => e.stopPropagation()}>
                          <summary>查看完整解释</summary>
                          <div className="review-card__note-body">
                            <ReactMarkdown remarkPlugins={[remarkGfm]}>{current.note}</ReactMarkdown>
                          </div>
                        </details>
                      )}
                      {current.bookTitle && (
                        <p className="review-card__source">出自《{current.bookTitle}》</p>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="review-card__face review-card__face--front">
                    <span className="review-card__quote" aria-hidden="true">
                      <Icon name="quote" size={30} />
                    </span>
                    <span className="review-card__eyebrow">今天要记住的词</span>
                    <div className="review-card__term">{current.term}</div>
                    {current.bookTitle && (
                      <p className="review-card__source">出自《{current.bookTitle}》</p>
                    )}
                    <div className="review-card__hint">
                      <span className="review-card__tap" aria-hidden="true" />
                      点一下卡片，或按空格显示答案
                    </div>
                  </div>
                )}
              </div>
            </div>

            {flipped ? (
              <div className="review__ratings">
                {RATINGS.map((item) => (
                  <button
                    key={item.rating}
                    className={`review__rating review__rating--${item.tone}`}
                    onClick={() => void grade(item.rating)}
                    disabled={busy}
                  >
                    <span className="review__rating-label">{item.label}</span>
                    <span className="review__rating-hint">{item.hint}</span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="review__flip">
                <button className="btn btn--primary" onClick={() => setFlipped(true)}>
                  <Icon name="sparkles" size={15} />
                  显示答案
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
