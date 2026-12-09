import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { FoliateViewElement } from '../lib/foliate'
import { buildBookSearch, type BookSearchIndex, type SearchHit } from '../lib/book-search'
import { Icon } from './Icon'

interface SearchPanelProps {
  view: FoliateViewElement | null
  onClose: () => void
  /** 即将跳转到命中位置前回调（供阅读器记录跳转前出发位） */
  onBeforeJump?: () => void
  /** 跳转成功后由阅读器收起面板（搜索是"找一处就走"，不像目录要连着点） */
  onJumped?: () => void
}

/** 把命中词前后各截一段，命中处加 <mark>；没有命中（模糊/前缀）就显示段首 */
function excerpt(text: string, query: string): ReactNode {
  const q = query.trim()
  const at = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1
  if (at < 0) return text.length > 120 ? `${text.slice(0, 120)}…` : text
  const start = Math.max(0, at - 36)
  const end = Math.min(text.length, at + q.length + 54)
  return (
    <>
      {start > 0 && '…'}
      {text.slice(start, at)}
      <mark>{text.slice(at, at + q.length)}</mark>
      {text.slice(at + q.length, end)}
      {end < text.length && '…'}
    </>
  )
}

type Status = 'indexing' | 'ready' | 'error' | 'no-view'

/**
 * 书内全文搜索面板。
 *
 * 索引在面板第一次打开时建立（逐章解析 + 让出主线程），之后输入只查内存索引。
 * 跳转不自己算 CFI，交给 lib/book-search 的 jump()：重新打开该章、按段内偏移建 Range、
 * 再由 foliate 转 CFI——这样和书签/进度用的是同一套定位。
 */
export default function SearchPanel({
  view,
  onClose,
  onBeforeJump,
  onJumped
}: SearchPanelProps): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [activeIdx, setActiveIdx] = useState(-1)
  const [status, setStatus] = useState<Status>('indexing')
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  const [jumpError, setJumpError] = useState<string | null>(null)
  const [jumping, setJumping] = useState(false)
  const indexRef = useRef<BookSearchIndex | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLUListElement | null>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  useEffect(() => {
    let cancelled = false
    if (!view) {
      setStatus('no-view')
      return
    }
    setStatus('indexing')
    setProgress({ done: 0, total: 0 })
    buildBookSearch(view, (done, total) => {
      if (!cancelled) setProgress({ done, total })
    })
      .then((index) => {
        if (cancelled) return
        indexRef.current = index
        setStatus('ready')
      })
      .catch(() => {
        if (!cancelled) setStatus('error')
      })
    return () => {
      cancelled = true
    }
  }, [view])

  // 输入防抖：每敲一个字都全量检索没有意义，160ms 足够跟上手速
  useEffect(() => {
    if (status !== 'ready') return
    const timer = window.setTimeout(() => {
      const next = indexRef.current?.search(query) ?? []
      setHits(next)
      setActiveIdx(next.length > 0 ? 0 : -1)
    }, 160)
    return () => window.clearTimeout(timer)
  }, [query, status])

  const open = async (hit: SearchHit): Promise<void> => {
    const index = indexRef.current
    if (!index || jumping) return
    setJumping(true)
    setJumpError(null)
    try {
      onBeforeJump?.()
      await index.jump(hit, query)
      onJumped?.()
    } catch (error) {
      setJumpError(error instanceof Error ? error.message : String(error))
    } finally {
      setJumping(false)
    }
  }

  useEffect(() => {
    if (activeIdx < 0) return
    const item = listRef.current?.children[activeIdx] as HTMLElement | undefined
    item?.scrollIntoView({ block: 'nearest' })
  }, [activeIdx])

  const trimmed = query.trim()

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (query) {
        setQuery('')
      } else {
        onClose()
      }
      return
    }
    if (hits.length === 0) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIdx((i) => (i + 1) % hits.length)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIdx((i) => (i <= 0 ? hits.length - 1 : i - 1))
      return
    }
    if (event.key === 'Enter') {
      const target = hits[activeIdx >= 0 ? activeIdx : 0]
      if (target) {
        event.preventDefault()
        void open(target)
      }
    }
  }

  return (
    <aside className="panel panel--left">
      <div className="panel__header">
        <span className="panel__heading">
          <Icon name="search" size={14} />
          全文搜索
        </span>
        <button className="btn btn--ghost btn--small" onClick={onClose}>
          关闭
        </button>
      </div>
      <div className="panel__body search">
        <div className="search__input-wrap">
          <input
            ref={inputRef}
            className="search__input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onInputKeyDown}
            placeholder="搜索这本书的内容 (↑↓ 切换，Enter 跳转)"
            aria-label="搜索这本书的内容"
            spellCheck={false}
          />
          {query && (
            <button
              type="button"
              className="search__clear"
              onClick={() => {
                setQuery('')
                inputRef.current?.focus()
              }}
              aria-label="清空搜索"
            >
              <Icon name="close" size={12} />
            </button>
          )}
        </div>

        {status === 'indexing' && (
          <p className="search__status">
            正在建立索引{progress.total ? ` ${progress.done}/${progress.total}` : '…'}
          </p>
        )}
        {status === 'no-view' && <p className="search__status">书还没打开，稍后再试</p>}
        {status === 'error' && <p className="search__status">索引失败，换一本试试</p>}
        {jumpError && <p className="search__status search__status--bad">{jumpError}</p>}

        {status === 'ready' && trimmed && hits.length === 0 && (
          <p className="search__status">没有找到「{trimmed}」</p>
        )}

        {status === 'ready' && hits.length > 0 && (
          <>
            <p className="search__summary">
              {hits.length >= 80 ? '显示前 80 条相关片段' : `找到 ${hits.length} 条`}
            </p>
            <ul className="search__list" ref={listRef}>
              {hits.map((hit, idx) => (
                <li key={hit.id}>
                  <button
                    className={`search__hit${idx === activeIdx ? ' is-active' : ''}`}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => {
                      setActiveIdx(idx)
                      void open(hit)
                    }}
                    disabled={jumping}
                  >
                    <span className="search__excerpt">{excerpt(hit.text, trimmed)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}

        {status === 'ready' && !trimmed && (
          <p className="search__status">
            已索引 {indexRef.current?.size ?? 0} 段。中文按词、英文按前缀匹配。
          </p>
        )}
      </div>
    </aside>
  )
}
