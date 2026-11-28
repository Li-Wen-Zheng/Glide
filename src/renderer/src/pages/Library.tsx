import { useCallback, useEffect, useRef, useState } from 'react'
import type { Book } from '@core/types'
import { bytesToBlob, makeBook, textOf } from '../lib/foliate'
import { normalizeMeta } from '@core/epub/metadata'
import SettingsDialog from '../components/SettingsDialog'
import '../styles/library.css'

interface LibraryProps {
  onOpen: (book: Book) => void
  onOpenVocab: () => void
  onOpenReview: () => void
}

function BookCover({ book }: { book: Book }): React.JSX.Element {
  const [url, setUrl] = useState<string | null>(null)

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
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [book.id, book.hasCover])

  if (url) return <img className="book-cover" src={url} alt={book.title} />
  return (
    <div className="book-cover book-cover--empty" aria-hidden="true">
      {book.title.slice(0, 1)}
    </div>
  )
}

export default function Library({ onOpen, onOpenVocab, onOpenReview }: LibraryProps): React.JSX.Element {
  const [books, setBooks] = useState<Book[]>([])
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [version, setVersion] = useState('')
  const [showSettings, setShowSettings] = useState(false)
  const [reviewStats, setReviewStats] = useState<{ total: number; dueToday: number } | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const refresh = useCallback(async () => {
    const list = await window.api.books.list()
    setBooks(list)
  }, [])

  useEffect(() => {
    refresh().catch((e: unknown) => setMessage(`读取书库失败：${String(e)}`))
    window.api.app.getVersion().then(setVersion).catch(() => setVersion(''))
    // 入口上带个待复习数字，用户才知道该去复习了
    window.api.review
      .stats()
      .then((s) => setReviewStats({ total: s.total, dueToday: s.dueToday }))
      .catch(() => setReviewStats(null))
  }, [refresh])

  /**
   * 导入流程：主进程只管存字节，元数据由渲染层用 foliate-js 解析后回填。
   * 这样不必在主进程里重写一个 OPF 解析器，也不会和阅读时的解析结果不一致。
   */
  const importFiles = useCallback(
    async (files: File[]) => {
      if (!files.length) return
      setBusy(true)
      setMessage(null)
      let imported = 0
      let duplicates = 0
      const failures: string[] = []

      for (const file of files) {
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
      setBusy(false)

      const parts: string[] = []
      if (imported) parts.push(`导入 ${imported} 本`)
      if (duplicates) parts.push(`跳过重复 ${duplicates} 本`)
      if (failures.length) parts.push(`失败：${failures.join('、')}`)
      setMessage(parts.join(' · ') || '没有可导入的文件')
    },
    [refresh]
  )

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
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
    },
    [refresh]
  )

  return (
    <div
      className={`library${dragging ? ' library--dragging' : ''}`}
      onDragOver={(e) => {
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <header className="library__header">
        <div>
          <h1 className="library__title">AYreader</h1>
          <p className="library__subtitle">本地图书 · 划词 AI 解释 · 生词复习</p>
        </div>
        <div className="library__header-actions">
          <button className="btn" onClick={onOpenVocab}>
            生词本{reviewStats?.total ? ` ${reviewStats.total}` : ''}
          </button>
          <button className="btn" onClick={onOpenReview}>
            复习{reviewStats?.dueToday ? ` ${reviewStats.dueToday}` : ''}
          </button>
          <button className="btn" onClick={() => setShowSettings(true)}>
            设置
          </button>
          <button
            className="btn btn--primary"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
          >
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

      {message && <div className="library__message">{message}</div>}

      {books.length === 0 ? (
        <div className="library__empty">
          <p className="library__empty-title">书库还是空的</p>
          <p>把 EPUB 文件拖进这个窗口，或者点右上角「导入图书」。</p>
          <p className="library__empty-hint">支持 EPUB / PDF / MOBI / AZW3 / FB2 / CBZ / TXT（仅限无 DRM 文件）</p>
        </div>
      ) : (
        <ul className="library__grid">
          {books.map((book) => (
            <li key={book.id} className="book-card">
              <button className="book-card__open" onClick={() => onOpen(book)}>
                <BookCover book={book} />
                <span className="book-card__title">{book.title}</span>
                <span className="book-card__author">{book.author ?? '未知作者'}</span>
                {book.percent > 0 && (
                  <span className="book-card__progress">
                    <span className="book-card__progress-bar" style={{ width: `${book.percent * 100}%` }} />
                  </span>
                )}
              </button>
              <button
                className="book-card__remove"
                title="从书库删除"
                onClick={() => void removeBook(book)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      <footer className="library__footer">
        <span>{books.length} 本</span>
        <span>v{version}</span>
      </footer>

      {showSettings && <SettingsDialog onClose={() => setShowSettings(false)} />}
    </div>
  )
}
