import { useCallback, useEffect, useState } from 'react'
import type { VocabWord } from '@core/types'
import '../styles/vocab.css'

interface VocabProps {
  onBack: () => void
  onOpenBook: (bookId: string, cfi: string | null) => void
}

const formatDate = (ms: number): string =>
  new Date(ms).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })

export default function Vocab({ onBack, onOpenBook }: VocabProps): React.JSX.Element {
  const [words, setWords] = useState<VocabWord[]>([])
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [message, setMessage] = useState<string | null>(null)

  const load = useCallback(async (q: string) => {
    setLoading(true)
    try {
      setWords(await window.api.vocab.list(q))
    } catch (e) {
      setMessage(String(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(query)
  }, [query, load])

  const saveEdit = async (id: string): Promise<void> => {
    await window.api.vocab.update(id, { definition: draft.trim() || null })
    setEditingId(null)
    await load(query)
  }

  const remove = async (word: VocabWord): Promise<void> => {
    if (!window.confirm(`从生词本删除这条？\n\n${word.term}`)) return
    await window.api.vocab.remove(word.id)
    await load(query)
  }

  const exportCsv = async (): Promise<void> => {
    setMessage(null)
    const result = await window.api.vocab.exportCsv()
    setMessage(
      result.path ? `已导出 ${result.count} 条到 ${result.path}` : '已取消导出'
    )
  }

  return (
    <div className="vocab">
      <header className="vocab__header">
        <button className="btn btn--ghost btn--small" onClick={onBack}>
          ← 书库
        </button>
        <h1 className="vocab__title">生词本</h1>
        <span className="vocab__count">{words.length} 条</span>
        <input
          className="vocab__search"
          placeholder="搜索内容或释义…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          spellCheck={false}
        />
        <button className="btn btn--small" onClick={() => void exportCsv()} disabled={!words.length}>
          导出 CSV
        </button>
      </header>

      {message && <div className="vocab__message">{message}</div>}

      {loading ? (
        <div className="vocab__empty">读取中…</div>
      ) : words.length === 0 ? (
        <div className="vocab__empty">
          {query ? (
            <p>没有匹配「{query}」的条目</p>
          ) : (
            <>
              <p className="vocab__empty-title">生词本还是空的</p>
              <p>在阅读时按 Ctrl 点击一句话，AI 面板里点「收藏」就会到这里。</p>
            </>
          )}
        </div>
      ) : (
        <ul className="vocab__list">
          {words.map((word) => (
            <li key={word.id} className="vocab-item">
              <div className="vocab-item__main">
                <p className="vocab-item__term">{word.term}</p>

                {editingId === word.id ? (
                  <div className="vocab-item__edit">
                    <textarea
                      className="vocab-item__textarea"
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      rows={3}
                    />
                    <div className="vocab-item__edit-actions">
                      <button className="btn btn--small" onClick={() => setEditingId(null)}>
                        取消
                      </button>
                      <button
                        className="btn btn--small btn--primary"
                        onClick={() => void saveEdit(word.id)}
                      >
                        保存
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="vocab-item__definition">
                    {word.definition || <span className="vocab-item__muted">（还没有释义）</span>}
                  </p>
                )}

                <div className="vocab-item__meta">
                  {word.bookTitle && <span>《{word.bookTitle}》</span>}
                  <span>{formatDate(word.createdAt)} 收藏</span>
                  {word.reps > 0 && <span>已复习 {word.reps} 次</span>}
                </div>
              </div>

              <div className="vocab-item__actions">
                {word.bookId && word.cfi && (
                  <button
                    className="btn btn--small"
                    onClick={() => onOpenBook(word.bookId!, word.cfi)}
                    title="回到书里的位置"
                  >
                    去原文
                  </button>
                )}
                <button
                  className="btn btn--small"
                  onClick={() => {
                    setEditingId(word.id)
                    setDraft(word.definition ?? '')
                  }}
                >
                  改释义
                </button>
                <button className="btn btn--small" onClick={() => void remove(word)}>
                  删除
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
