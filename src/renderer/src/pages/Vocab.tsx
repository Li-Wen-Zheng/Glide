import { useCallback, useEffect, useState } from 'react'
import type { VocabWord } from '@core/types'
import { Icon } from '../components/Icon'
import { getShell } from '../platform'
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
    if (!result.path) {
      setMessage('已取消导出')
      return
    }
    // 手机上文件落在 App 的 Documents 里，从「文件」App 能看到；
    // 桌面版 path 本身就是可读的绝对路径，不用再解释
    const isPhone = getShell() === 'native'
    setMessage(
      isPhone
        ? `已导出 ${result.count} 条：在「文件」App 的 AYreader/${result.path}`
        : `已导出 ${result.count} 条到 ${result.path}`
    )
  }

  return (
    <div className="vocab">
      <header className="vocab__header">
        <button className="btn btn--ghost btn--small vocab__back" onClick={onBack} title="返回书库">
          <Icon name="arrow-left" size={15} />
          书库
        </button>

        <div className="vocab__heading">
          <span className="vocab__mark" aria-hidden="true">
            <Icon name="bookmark" size={17} />
          </span>
          <div className="vocab__heading-text">
            <div className="vocab__title-row">
              <h1 className="vocab__title">生词本</h1>
              <span className="vocab__count">{words.length} 条</span>
            </div>
            <p className="vocab__subtitle">收藏的词句，会按记忆曲线回来找你</p>
          </div>
        </div>

        <div className="vocab__search-wrap">
          <Icon name="search" size={14} className="vocab__search-icon" />
          <input
            className="vocab__search"
            placeholder="搜索内容或释义…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            spellCheck={false}
            aria-label="搜索生词"
          />
          {query && (
            <button className="vocab__search-clear" onClick={() => setQuery('')} aria-label="清空搜索">
              <Icon name="close" size={12} />
            </button>
          )}
        </div>

        <button className="btn btn--small" onClick={() => void exportCsv()} disabled={!words.length}>
          <Icon name="download" size={14} />
          导出 CSV
        </button>
      </header>

      {message && (
        <div className="vocab__message" role="status">
          <Icon name="info" size={14} />
          <span>{message}</span>
        </div>
      )}

      {loading ? (
        <div className="vocab__skeletons" aria-label="读取中">
          {[0, 1, 2, 3].map((item) => (
            <div className="vocab__skeleton" key={item} style={{ animationDelay: `${item * 80}ms` }}>
              <span className="vocab__skeleton-line vocab__skeleton-line--term shimmer" />
              <span className="vocab__skeleton-line shimmer" />
              <span className="vocab__skeleton-line vocab__skeleton-line--short shimmer" />
            </div>
          ))}
        </div>
      ) : words.length === 0 ? (
        <div className="vocab__empty">
          <div className="vocab__empty-art" aria-hidden="true">
            <span className="vocab__empty-ring" />
            <span className="vocab__empty-bookmark">
              <Icon name="bookmark" size={34} />
            </span>
            <span className="vocab__empty-leaf vocab__empty-leaf--1" />
            <span className="vocab__empty-leaf vocab__empty-leaf--2" />
          </div>
          {query ? (
            <>
              <p className="vocab__empty-title">没有匹配「{query}」的条目</p>
              <p>换一个关键词，或清空搜索看看全部收藏。</p>
              <button className="btn btn--small" onClick={() => setQuery('')}>
                清空搜索
              </button>
            </>
          ) : (
            <>
              <p className="vocab__empty-title">生词本还是空的</p>
              <p className="vocab__empty-copy">
                阅读时悬停选词，或按住 Shift 点击一句话，
                <br />
                在菜单里选「加入生词本」就会到这里。
              </p>
            </>
          )}
        </div>
      ) : (
        <ul className="vocab__list">
          {words.map((word, index) => (
            <li
              key={word.id}
              className="vocab-item"
              style={{ '--i': Math.min(index, 14) } as React.CSSProperties}
            >
              <span className="vocab-item__accent" aria-hidden="true" />
              <div className="vocab-item__main">
                <div className="vocab-item__head">
                  <p className="vocab-item__term">{word.term}</p>
                  {word.reps > 0 && (
                    <span className="vocab-item__reps">
                      <Icon name="review" size={10} />
                      复习 {word.reps} 次
                    </span>
                  )}
                </div>

                {editingId === word.id ? (
                  <div className="vocab-item__edit">
                    <textarea
                      className="vocab-item__textarea"
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      rows={3}
                      autoFocus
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
                  {word.bookTitle && (
                    <span className="vocab-item__source">
                      <Icon name="book" size={11} />《{word.bookTitle}》
                    </span>
                  )}
                  <span>
                    <Icon name="clock" size={11} />
                    {formatDate(word.createdAt)} 收藏
                  </span>
                </div>
              </div>

              <div className="vocab-item__actions">
                {word.bookId && word.cfi && (
                  <button
                    className="btn btn--small"
                    onClick={() => onOpenBook(word.bookId!, word.cfi)}
                    title="回到书里的位置"
                  >
                    <Icon name="arrow-right" size={13} />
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
                  <Icon name="pen" size={13} />
                  改释义
                </button>
                <button className="btn btn--small vocab-item__delete" onClick={() => void remove(word)}>
                  <Icon name="trash" size={13} />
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
