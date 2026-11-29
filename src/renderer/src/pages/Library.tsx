import { useCallback, useEffect, useRef, useState } from 'react'
import type { Book } from '@core/types'
import { bytesToBlob, makeBook } from '../lib/foliate'
import { normalizeMeta } from '@core/epub/metadata'
import SettingsDialog from '../components/SettingsDialog'
import { BrandMark, Wordmark } from '../components/Brand'
import { Icon } from '../components/Icon'
import type { BookOpenOrigin } from '../components/BookOpening'
import '../styles/library.css'

interface LibraryProps {
  onOpen: (book: Book, origin: BookOpenOrigin) => void
  onOpenVocab: () => void
  onOpenReview: () => void
}

interface ImportMessage {
  text: string
  kind: 'ok' | 'info' | 'bad'
}

const SUPPORTED = 'EPUB / PDF / MOBI / AZW3 / FB2 / CBZ / TXT'

/** 封面延迟回收：开书过场会在书库卸载之后继续用同一个 blob URL */
const COVER_REVOKE_DELAY = 30_000

/**
 * Uint8Array → 独立 ArrayBuffer。
 * 不直接传 Uint8Array 给 File 构造函数：TS 严格模式下对 SharedArrayBuffer 视图不友好，
 * 复制一份还能避免 Blob 引用到别处会改的内存。
 */
function toBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

interface BookCardProps {
  book: Book
  index: number
  onOpen: (book: Book, origin: BookOpenOrigin) => void
  onRemove: (book: Book) => void
}

function BookCard({ book, index, onOpen, onRemove }: BookCardProps): React.JSX.Element {
  const [url, setUrl] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const coverRef = useRef<HTMLElement | null>(null)
  const cardRef = useRef<HTMLLIElement | null>(null)

  useEffect(() => {
    if (!book.hasCover) {
      setUrl(null)
      return
    }
    let cancelled = false
    let objectUrl: string | null = null
    window.api.books
      .getCover(book.id)
      .then((cover) => {
        if (cancelled || !cover) return
        objectUrl = URL.createObjectURL(bytesToBlob(cover.bytes, cover.mime))
        setUrl(objectUrl)
      })
      .catch(() => setUrl(null))
    return () => {
      cancelled = true
      if (objectUrl) {
        const stale = objectUrl
        // 立刻 revoke 会让正在飞起的封面变成裂图，等过场结束再回收
        window.setTimeout(() => URL.revokeObjectURL(stale), COVER_REVOKE_DELAY)
      }
    }
  }, [book.id, book.hasCover])

  const openBook = (): void => {
    const rect = coverRef.current?.getBoundingClientRect()
    const coverSrc =
      url ??
      (coverRef.current instanceof HTMLImageElement ? coverRef.current.currentSrc : null)
    if (!rect || rect.width < 4) {
      onOpen(book, {
        left: window.innerWidth / 2 - 85,
        top: window.innerHeight / 2 - 128,
        width: 170,
        height: 255,
        coverSrc
      })
      return
    }
    onOpen(book, {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      coverSrc
    })
  }

  const onPointerMove = (event: React.MouseEvent<HTMLLIElement>): void => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const card = cardRef.current
    if (!card) return
    const rect = card.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const px = (event.clientX - rect.left) / rect.width
    const py = (event.clientY - rect.top) / rect.height
    card.style.setProperty('--ry', `${(px - 0.5) * 9}deg`)
    card.style.setProperty('--rx', `${(0.5 - py) * 7}deg`)
    card.style.setProperty('--mx', `${px * 100}%`)
    card.style.setProperty('--my', `${py * 100}%`)
  }

  const resetTilt = (): void => {
    const card = cardRef.current
    if (!card) return
    card.style.setProperty('--ry', '0deg')
    card.style.setProperty('--rx', '0deg')
    card.style.setProperty('--mx', '50%')
    card.style.setProperty('--my', '40%')
  }

  const percent = Math.round(book.percent * 100)
  const finished = book.percent >= 0.995
  const started = book.percent > 0
  const shownPercent = Math.max(1, percent)

  return (
    <li
      ref={cardRef}
      className="book-card"
      style={{ '--i': index } as React.CSSProperties}
      onMouseMove={onPointerMove}
      onMouseLeave={resetTilt}
    >
      <button
        className="book-card__open"
        onClick={openBook}
        title={`打开《${book.title}》`}
        aria-label={`打开《${book.title}》`}
      >
        <span className="book-card__frame">
          <span className="book-card__pages" aria-hidden="true" />
          {url ? (
            <>
              {!loaded && <span className="book-card__cover-skeleton shimmer" aria-hidden="true" />}
              <img
                ref={coverRef as React.RefObject<HTMLImageElement>}
                className={`book-cover${loaded ? ' is-loaded' : ''}`}
                src={url}
                alt=""
                loading="lazy"
                decoding="async"
                draggable={false}
                onLoad={() => setLoaded(true)}
              />
            </>
          ) : (
            <div
              ref={coverRef as React.RefObject<HTMLDivElement>}
              className="book-cover book-cover--empty"
              aria-hidden="true"
            >
              <span className="book-cover__initial">{book.title.slice(0, 1)}</span>
              <span className="book-cover__lines" />
            </div>
          )}
          <span className="book-card__glare" aria-hidden="true" />
          {started && (
            <span className={`book-card__badge${finished ? ' book-card__badge--done' : ''}`}>
              {finished ? '已读完' : `读至 ${shownPercent}%`}
            </span>
          )}
        </span>

        <span className="book-card__meta">
          <span className="book-card__title">{book.title}</span>
          <span className="book-card__author">{book.author ?? '未知作者'}</span>
          <span className="book-card__progress">
            <span
              className={`book-card__progress-bar${finished ? ' is-done' : ''}`}
              style={{ width: `${finished ? 100 : Math.max(percent, started ? 2 : 0)}%` }}
            />
          </span>
        </span>
      </button>

      <button
        className="book-card__remove"
        title="从书库删除"
        aria-label={`从书库删除《${book.title}》`}
        onClick={() => onRemove(book)}
      >
        <Icon name="trash" size={13} />
      </button>
    </li>
  )
}

export default function Library({ onOpen, onOpenVocab, onOpenReview }: LibraryProps): React.JSX.Element {
  const [books, setBooks] = useState<Book[]>([])
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<ImportMessage | null>(null)
  const [version, setVersion] = useState('')
  const [showSettings, setShowSettings] = useState(false)
  const [reviewStats, setReviewStats] = useState<{ total: number; dueToday: number } | null>(null)
  const [vocabCount, setVocabCount] = useState(0)
  const [query, setQuery] = useState('')
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const dragDepthRef = useRef(0)

  const refresh = useCallback(async () => {
    const list = await window.api.books.list()
    setBooks(list)
  }, [])

  const refreshStats = useCallback(async () => {
    const [stats, vocab] = await Promise.all([
      window.api.review.stats().catch(() => null),
      window.api.vocab.list().catch(() => [])
    ])
    if (stats) setReviewStats({ total: stats.total, dueToday: stats.dueToday })
    else setReviewStats(null)
    setVocabCount(vocab.length)
  }, [])

  useEffect(() => {
    refresh().catch((e: unknown) =>
      setMessage({ text: `读取书库失败：${String(e)}`, kind: 'bad' })
    )
    window.api.app.getVersion().then(setVersion).catch(() => setVersion(''))
    void refreshStats()
  }, [refresh, refreshStats])

  /**
   * 导入流程：主进程只管存字节，元数据由渲染层用 foliate-js 解析后回填。
   * 这样不必在主进程里重写一个 OPF 解析器，也不会和阅读时的解析结果不一致。
   */
  const importFiles = useCallback(
    async (files: File[]) => {
      if (!files.length) return
      setBusy(true)
      setMessage({ text: files.length > 1 ? `准备导入 ${files.length} 个文件…` : '正在导入…', kind: 'info' })
      let imported = 0
      let duplicates = 0
      const failures: string[] = []

      for (let index = 0; index < files.length; index += 1) {
        const file = files[index]
        if (files.length > 1) {
          setMessage({
            text: `正在导入 ${index + 1}/${files.length}：${file.name}`,
            kind: 'info'
          })
        }
        try {
          const bytes = new Uint8Array(await file.arrayBuffer())
          const result = await window.api.books.import(file.name, bytes)
          if (result.duplicate) {
            duplicates += 1
            continue
          }
          imported += 1

          try {
            const parsed = await makeBook(file)
            const meta = normalizeMeta(parsed)
            const coverBlob = await parsed.getCover?.()
            const cover = coverBlob
              ? {
                  bytes: new Uint8Array(await coverBlob.arrayBuffer()),
                  mime: coverBlob.type || 'image/jpeg'
                }
              : null
            await window.api.books.saveMeta(result.bookId, meta, cover)
            parsed.destroy?.()
          } catch (e) {
            // 解析失败不阻断导入：书还在，只是先显示文件名占位
            console.warn('元数据解析失败', file.name, e)
          }
        } catch (e) {
          failures.push(`${file.name}（${e instanceof Error ? e.message : String(e)}）`)
        }
      }

      await refresh()
      await refreshStats()
      setBusy(false)

      const parts: string[] = []
      if (imported) parts.push(`导入 ${imported} 本`)
      if (duplicates) parts.push(`跳过重复 ${duplicates} 本`)
      if (failures.length) parts.push(`失败：${failures.join('、')}`)
      setMessage({
        text: parts.join(' · ') || '没有可导入的文件',
        kind: failures.length ? 'bad' : imported ? 'ok' : 'info'
      })
    },
    [refresh, refreshStats]
  )

  /**
   * 导入入口：原生壳走系统文件选择器，浏览器/桌面走隐藏的 <input type="file">。
   * 原生返回的是一堆字节，包成 File 之后复用同一条导入流水线——
   * 解析元数据、封面、去重都不用写第二遍。
   */
  const pickBooks = useCallback(async () => {
    const pick = window.api.books.pick
    if (!pick) {
      fileInputRef.current?.click()
      return
    }
    try {
      const picked = await pick()
      if (!picked.length) return
      await importFiles(picked.map((file) => new File([toBuffer(file.bytes)], file.name)))
    } catch (e) {
      setMessage({ text: `选择文件失败：${e instanceof Error ? e.message : String(e)}`, kind: 'bad' })
    }
  }, [importFiles])

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      dragDepthRef.current = 0
      setDragging(false)
      const files = Array.from(e.dataTransfer.files)
      void importFiles(files)
    },
    [importFiles]
  )

  const removeBook = useCallback(
    async (book: Book) => {
      if (!window.confirm(`从书库删除《${book.title}》？\n文件会一并删除，生词与笔记也一起清除。`)) {
        return
      }
      await window.api.books.remove(book.id)
      await refresh()
      await refreshStats()
    },
    [refresh, refreshStats]
  )

  const normalizedQuery = query.trim().toLowerCase()
  const visibleBooks = normalizedQuery
    ? books.filter((book) =>
        `${book.title} ${book.author ?? ''}`.toLowerCase().includes(normalizedQuery)
      )
    : books
  const readingCount = books.filter((book) => book.percent > 0 && book.percent < 0.995).length

  return (
    <div
      className={`library${dragging ? ' library--dragging' : ''}`}
      onDragOver={(e) => {
        e.preventDefault()
        setDragging(true)
      }}
      onDragEnter={(e) => {
        e.preventDefault()
        dragDepthRef.current += 1
        setDragging(true)
      }}
      onDragLeave={(e) => {
        const target = e.relatedTarget as Node | null
        if (target && e.currentTarget.contains(target)) return
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
        if (dragDepthRef.current === 0) setDragging(false)
      }}
      onDrop={onDrop}
    >
      <header className="library__hero">
        <div className="library__brand">
          <BrandMark size={46} />
          <div className="library__brand-text">
            <h1 className="library__title">
              <Wordmark size="md" />
            </h1>
            <p className="library__subtitle">本地图书 · 划词 AI 解释 · 生词复习</p>
          </div>
        </div>

        <div className="library__stats" aria-label="书库统计">
          <div className="library-stat">
            <span className="library-stat__label">藏书</span>
            <span className="library-stat__value">
              {books.length}
              <em>本</em>
            </span>
          </div>
          <span className="library__stats-sep" aria-hidden="true" />
          <div className="library-stat">
            <span className="library-stat__label">在读</span>
            <span className="library-stat__value">
              {readingCount}
              <em>本</em>
            </span>
          </div>
          <span className="library__stats-sep" aria-hidden="true" />
          <div className="library-stat">
            <span className="library-stat__label">生词</span>
            <span className="library-stat__value">
              {vocabCount}
              <em>条</em>
            </span>
          </div>
          <span className="library__stats-sep" aria-hidden="true" />
          <div className={`library-stat${reviewStats?.dueToday ? ' is-due' : ''}`}>
            <span className="library-stat__label">待复习</span>
            <span className="library-stat__value">
              {reviewStats?.dueToday ?? 0}
              <em>条</em>
            </span>
          </div>
        </div>

        <div className="library__header-actions">
          <button className="btn btn--ghost" onClick={onOpenVocab}>
            <Icon name="bookmark" size={15} />
            生词本
            {vocabCount > 0 && <span className="btn__badge">{vocabCount}</span>}
          </button>
          <button className="btn btn--ghost" onClick={onOpenReview}>
            <Icon name="review" size={15} />
            复习
            {reviewStats?.dueToday ? <span className="btn__badge">{reviewStats.dueToday}</span> : null}
          </button>
          <button className="btn btn--ghost" onClick={() => setShowSettings(true)}>
            <Icon name="settings" size={15} />
            设置
          </button>
          <button
            className="btn btn--primary library__import"
            disabled={busy}
            onClick={() => void pickBooks()}
          >
            {busy ? <span className="spinner" /> : <Icon name="upload" size={15} />}
            {busy ? '导入中…' : '导入图书'}
          </button>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".epub,.pdf,.mobi,.azw3,.fb2,.cbz,.txt"
          multiple
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? [])
            e.target.value = ''
            void importFiles(files)
          }}
        />
      </header>

      <div className="library__toolbar">
        <div className="library__toolbar-title">
          <span className="library__section-title">我的书架</span>
          <span className="library__count">
            {normalizedQuery ? `${visibleBooks.length} / ${books.length} 本` : `共 ${books.length} 本`}
          </span>
        </div>
        <div className="library__search">
          <Icon name="search" size={14} className="library__search-icon" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索书名或作者"
            aria-label="搜索书名或作者"
            spellCheck={false}
          />
          {query && (
            <button className="library__search-clear" onClick={() => setQuery('')} aria-label="清空搜索">
              <Icon name="close" size={12} />
            </button>
          )}
        </div>
      </div>

      {message && (
        <div className={`library__message library__message--${message.kind}`} role="status">
          <Icon
            name={message.kind === 'bad' ? 'alert' : message.kind === 'ok' ? 'check' : 'info'}
            size={14}
          />
          <span>{message.text}</span>
        </div>
      )}

      {books.length === 0 ? (
        <div className="library__empty">
          <div className="library__empty-art" aria-hidden="true">
            <span className="library__empty-sun" />
            <span className="library__empty-orbit" />
            <span className="library__empty-book library__empty-book--1" />
            <span className="library__empty-book library__empty-book--2" />
            <span className="library__empty-book library__empty-book--3" />
            <span className="library__empty-ground" />
          </div>
          <p className="library__empty-title">书架还空着</p>
          <p className="library__empty-copy">
            把 EPUB 拖进这个窗口，或点右上角「导入图书」。
            <br />
            书只留在这台电脑上，划词解释才会上网。
          </p>
          <button
            className="btn btn--primary library__empty-action"
            onClick={() => fileInputRef.current?.click()}
          >
            <Icon name="plus" size={15} />
            导入第一本书
          </button>
          <p className="library__empty-hint">支持 {SUPPORTED}（仅限无 DRM 文件）</p>
        </div>
      ) : visibleBooks.length === 0 ? (
        <div className="library__empty library__empty--search">
          <p className="library__empty-title">没有找到「{query.trim()}」</p>
          <p className="library__empty-copy">换个书名或作者名试试。</p>
          <button className="btn" onClick={() => setQuery('')}>
            清空搜索
          </button>
        </div>
      ) : (
        <ul className="library__grid">
          {visibleBooks.map((book, index) => (
            <BookCard
              key={book.id}
              book={book}
              index={index}
              onOpen={onOpen}
              onRemove={removeBook}
            />
          ))}
          <li className="library__add-card" style={{ '--i': visibleBooks.length } as React.CSSProperties}>
            <button
              className="library__add-button"
              onClick={() => fileInputRef.current?.click()}
              disabled={busy}
            >
              <span className="library__add-frame">
                <span className="library__add-plus">
                  <Icon name="plus" size={24} />
                </span>
                <span className="library__add-label">导入图书</span>
                <span className="library__add-hint">或直接拖进来</span>
              </span>
              <span className="library__add-meta">EPUB · PDF · MOBI · TXT</span>
            </button>
          </li>
        </ul>
      )}

      <footer className="library__footer">
        <span className="library__footer-note">
          <Icon name="book" size={12} />
          本地存储 · 书籍不上传
        </span>
        <span>
          {books.length} 本 · v{version}
        </span>
      </footer>

      {dragging && (
        <div className="library__drop" aria-hidden="true">
          <div className="library__drop-card">
            <span className="library__drop-icon">
              <Icon name="upload" size={30} />
            </span>
            <p className="library__drop-title">松开，把书放上书架</p>
            <p className="library__drop-hint">支持 {SUPPORTED}</p>
          </div>
        </div>
      )}

      {showSettings && <SettingsDialog onClose={() => setShowSettings(false)} />}
    </div>
  )
}
