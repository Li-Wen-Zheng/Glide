import { useCallback, useEffect, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { ReviewRating, ReviewStats, VocabWord } from '@core/types'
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

  return (
    <div className="review">
      <header className="review__header">
        <button className="btn btn--ghost btn--small" onClick={onBack}>
          ← 书库
        </button>
        <h1 className="review__title">复习</h1>
        {stats && (
          <span className="review__stats">
            今日待复习 {stats.dueToday} · 已完成 {doneCount} · 明日 {stats.dueTomorrow}
          </span>
        )}
      </header>

      {error && <div className="review__error">{error}</div>}

      {loading ? (
        <div className="review__center">读取中…</div>
      ) : finished ? (
        <div className="review__center">
          <p className="review__done-title">{doneCount > 0 ? '今天的复习完成了' : '今天没有要复习的'}</p>
          <p className="review__done-line">
            已完成 {doneCount} 张 · 明天还有 {stats?.dueTomorrow ?? 0} 张
          </p>
          <div className="review__done-actions">
            <button className="btn" onClick={() => void load()}>
              刷新队列
            </button>
            <button className="btn btn--primary" onClick={onBack}>
              回书库
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="review__progress">
            第 {index + 1} / {queue.length} 张
          </div>

          <div className="review__panel">
            <div className="review-card" onClick={() => setFlipped((v) => !v)}>
              <div className="review-card__term">{current.term}</div>

              {flipped ? (
                <div className="review-card__back">
                  {current.definition && (
                    <p className="review-card__definition">{current.definition}</p>
                  )}
                  {current.note && (
                    <details className="review-card__note">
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
              ) : (
                <div className="review-card__hint">点一下卡片，或按空格显示答案</div>
              )}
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
