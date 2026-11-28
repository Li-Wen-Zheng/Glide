import { useEffect, useRef, useState } from 'react'
import type { DictInfo, DictLookupResult } from '@core/types'
import '../styles/dict.css'

interface DictPanelProps {
  word: string
  onClose: () => void
  onOpenSettings: () => void
  onPickWord: (word: string) => void
}

/**
 * 词典面板：右侧滑出，与 AI 面板同位置、互斥。
 *
 * 词条 HTML 来自本地 MDX，已经过清洗（脚本被剥掉、图片内联成 data URL）。
 * 渲染放在 sandbox iframe 里：词典的样式表会重排整个文档，
 * 隔离出来才不会被应用的全局样式污染，也防止词条里的样式逃逸。
 */
export default function DictPanel({
  word,
  onClose,
  onOpenSettings,
  onPickWord
}: DictPanelProps): React.JSX.Element {
  const [result, setResult] = useState<DictLookupResult | null>(null)
  const [info, setInfo] = useState<DictInfo | null>(null)
  const [stylesheet, setStylesheet] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const frameRef = useRef<HTMLIFrameElement | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)

    void (async () => {
      try {
        const [dictInfo, css] = await Promise.all([
          window.api.dict.getInfo(),
          window.api.dict.getStylesheet()
        ])
        if (cancelled) return
        setInfo(dictInfo)
        setStylesheet(css)
        if (!dictInfo.installed) {
          setResult(null)
          return
        }
        const lookup = await window.api.dict.lookup(word)
        if (!cancelled) setResult(lookup)
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [word])

  /** 词条里的发音按钮带 data-sound，点击时由我们播放 */
  const bindSoundClicks = (event: React.SyntheticEvent<HTMLIFrameElement>): void => {
    const doc = event.currentTarget.contentDocument
    if (!doc) return
    doc.addEventListener('click', (clickEvent) => {
      const anchor = (clickEvent.target as Element | null)?.closest('a[data-sound]') as
        | HTMLElement
        | null
      if (!anchor) return
      clickEvent.preventDefault()
      const key = anchor.dataset.sound
      if (!key) return
      void (async () => {
        try {
          const dataUrl = await window.api.dict.audio(key)
          if (dataUrl) await new Audio(dataUrl).play()
        } catch {
          // 音频缺失时静默失败，不打断阅读
        }
      })()
    })
  }

  const entryDoc = (html: string): string =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<style>${stylesheet}\nhtml,body{margin:0;padding:8px 12px 14px;background:#fff;color:#000}` +
    `a[data-sound]{cursor:pointer}</style></head><body>${html}</body></html>`

  return (
    <aside className="dict-panel">
      <header className="dict-panel__header">
        <span className="dict-panel__word" title={word}>
          {word}
        </span>
        {result?.lemmatized && <span className="dict-panel__lemma">按 {result.lemmatized} 查</span>}
        <button className="btn btn--ghost btn--small" onClick={onClose}>
          关闭
        </button>
      </header>

      <div className="dict-panel__body">
        {loading && <div className="dict-panel__hint">查询中…</div>}
        {error && <div className="dict-panel__hint dict-panel__hint--error">{error}</div>}

        {!loading && info && !info.installed && (
          <div className="dict-panel__empty">
            <p className="dict-panel__empty-title">还没有安装词典</p>
            <p>本地牛津高阶（第 8 版双解）需要先从你的词典目录复制一份到应用数据目录。</p>
            <button className="btn btn--primary btn--small" onClick={onOpenSettings}>
              去设置里安装
            </button>
          </div>
        )}

        {!loading && info?.installed && result && result.entries.length === 0 && (
          <div className="dict-panel__empty">
            <p className="dict-panel__empty-title">没查到「{result.word}」</p>
            {result.suggestions.length > 0 ? (
              <>
                <p>你是不是想查：</p>
                <div className="dict-panel__suggestions">
                  {result.suggestions.map((item) => (
                    <button
                      key={item}
                      className="btn btn--small"
                      onClick={() => onPickWord(item)}
                    >
                      {item}
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <p>换一个词形试试，或检查拼写。</p>
            )}
          </div>
        )}

        {!loading &&
          result?.entries.map((entry, index) => (
            <iframe
              key={`${entry.headword}-${index}`}
              ref={index === 0 ? frameRef : undefined}
              className="dict-panel__entry"
              sandbox="allow-same-origin"
              title={entry.headword}
              srcDoc={entryDoc(entry.html)}
              onLoad={bindSoundClicks}
            />
          ))}
      </div>
    </aside>
  )
}
