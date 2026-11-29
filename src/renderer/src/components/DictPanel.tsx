import { useCallback, useEffect, useRef, useState } from 'react'
import type { DictInfo, DictLookupResult, OnlineDictResult } from '@core/types'
import { Icon } from './Icon'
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
 * 两段内容：
 *   1. 本地牛津高阶（词条 HTML 来自 MDX，已经清洗、图片内联）；
 *      渲染放在 sandbox iframe 里，因为词典自带样式表会重排整个文档，隔离出去才不会污染应用。
 *   2. 在线补查（Free Dictionary API / Wiktionary）——本地查不到时自动查，
 *      本地查到了也留一个手动按钮，方便看英英释义和更多例句。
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

  const [onlineEnabled, setOnlineEnabled] = useState(true)
  const [online, setOnline] = useState<OnlineDictResult | null>(null)
  const [onlineLoading, setOnlineLoading] = useState(false)
  /** 防止快速换词时旧请求把新词的结果盖掉 */
  const tokenRef = useRef(0)

  const runOnline = useCallback(async (term: string): Promise<void> => {
    const token = ++tokenRef.current
    setOnlineLoading(true)
    setOnline(null)
    try {
      const found = await window.api.dict.lookupOnline(term)
      if (token === tokenRef.current) setOnline(found)
    } catch (e) {
      if (token === tokenRef.current) {
        setOnline({
          word: term,
          entries: [],
          source: 'Free Dictionary API · Wiktionary',
          sourceUrl: 'https://dictionaryapi.dev/',
          error: e instanceof Error ? e.message : String(e)
        })
      }
    } finally {
      if (token === tokenRef.current) setOnlineLoading(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    const token = ++tokenRef.current
    setLoading(true)
    setError(null)
    setOnline(null)
    setOnlineLoading(false)

    void (async () => {
      try {
        const [dictInfo, css, enabled] = await Promise.all([
          window.api.dict.getInfo(),
          window.api.dict.getStylesheet(),
          window.api.settings.getOnlineDict()
        ])
        if (cancelled) return
        setInfo(dictInfo)
        setStylesheet(css)
        setOnlineEnabled(enabled)

        let lookup: DictLookupResult | null = null
        if (dictInfo.installed) {
          lookup = await window.api.dict.lookup(word)
          if (cancelled) return
          setResult(lookup)
        } else {
          setResult(null)
        }

        // 本地没命中 → 自动补一次在线查询；本地命中就等用户点按钮
        const missed = !lookup || lookup.entries.length === 0
        if (enabled && missed && !cancelled && token === tokenRef.current) {
          void runOnline(word)
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [word, runOnline])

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

  const localEntries = result?.entries ?? []
  const localMissed = Boolean(info?.installed) && result !== null && localEntries.length === 0

  return (
    <aside className="dict-panel">
      <header className="dict-panel__header">
        <span className="dict-panel__glyph" aria-hidden="true">
          <Icon name="dict" size={14} />
        </span>
        <span className="dict-panel__word" title={word}>
          {word}
        </span>
        {result?.lemmatized && <span className="dict-panel__lemma">按 {result.lemmatized} 查</span>}
        <button className="btn btn--ghost btn--small" onClick={onClose}>
          关闭
        </button>
      </header>

      <div className="dict-panel__body">
        {loading && (
          <div className="dict-panel__loading" aria-label="查询中">
            <div className="dict-panel__skeleton">
              <span className="dict-panel__skeleton-line dict-panel__skeleton-line--head shimmer" />
              <span className="dict-panel__skeleton-line shimmer" />
              <span className="dict-panel__skeleton-line shimmer" />
              <span className="dict-panel__skeleton-line dict-panel__skeleton-line--short shimmer" />
            </div>
            <div className="dict-panel__hint">查询中…</div>
          </div>
        )}
        {error && <div className="dict-panel__hint dict-panel__hint--error">{error}</div>}

        {!loading && info && !info.installed && (
          <div className="dict-panel__empty">
            <p className="dict-panel__empty-title">还没有安装本地词典</p>
            <p>本地牛津高阶（第 8 版双解）需要先从你的词典目录复制一份到应用数据目录。</p>
            <button className="btn btn--primary btn--small" onClick={onOpenSettings}>
              去设置里安装
            </button>
          </div>
        )}

        {!loading && localMissed && (
          <div className="dict-panel__empty">
            <p className="dict-panel__empty-title">本地词典没查到「{result?.word}」</p>
            {result && result.suggestions.length > 0 && (
              <>
                <p>你是不是想查：</p>
                <div className="dict-panel__suggestions">
                  {result.suggestions.map((item) => (
                    <button key={item} className="btn btn--small" onClick={() => onPickWord(item)}>
                      {item}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {!loading &&
          localEntries.length > 0 &&
          localEntries.map((entry, index) => (
            <iframe
              key={`${entry.headword}-${index}`}
              className="dict-panel__entry"
              sandbox="allow-same-origin"
              title={entry.headword}
              srcDoc={entryDoc(entry.html)}
              onLoad={bindSoundClicks}
            />
          ))}

        {/* ---- 在线补查 ---- */}
        {!onlineEnabled && !loading && (
          <div className="dict-panel__online-off">
            联网查词已关闭。需要时可以
            <button className="dict-panel__link" onClick={onOpenSettings}>
              去设置里打开
            </button>
            。
          </div>
        )}

        {onlineEnabled && onlineLoading && (
          <div className="dict-panel__hint">正在联网查询…</div>
        )}

        {onlineEnabled && !onlineLoading && !online && !loading && (
          <div className="dict-panel__online-actions">
            <button className="btn btn--small" onClick={() => void runOnline(word)}>
              在线再查一次
            </button>
            <span className="dict-panel__hint dict-panel__hint--inline">
              只把这个词发到 Wiktionary，不发书里的内容。
            </span>
          </div>
        )}

        {online && online.entries.length > 0 && (
          <section className="dict-online">
            <header className="dict-online__head">
              <span className="dict-online__badge">在线</span>
              <span className="dict-online__word">{online.entries[0]?.word ?? online.word}</span>
              {online.entries[0]?.phonetic && (
                <span className="dict-online__phonetic">{online.entries[0].phonetic}</span>
              )}
              {online.entries[0]?.audio && (
                <button
                  className="btn btn--ghost btn--small"
                  onClick={() => {
                    const url = online.entries[0]?.audio
                    if (url) void new Audio(url).play().catch(() => undefined)
                  }}
                >
                  发音
                </button>
              )}
            </header>

            {online.entries.map((entry, entryIndex) =>
              entry.senses.map((sense, senseIndex) => (
                <div className="dict-online__sense" key={`${entryIndex}-${senseIndex}`}>
                  <div className="dict-online__pos">{sense.partOfSpeech}</div>
                  <ol className="dict-online__defs">
                    {sense.definitions.map((definition, index) => (
                      <li key={index}>
                        <span>{definition.definition}</span>
                        {definition.example && (
                          <em className="dict-online__example">{definition.example}</em>
                        )}
                      </li>
                    ))}
                  </ol>
                </div>
              ))
            )}

            <footer className="dict-online__source">
              来源：
              <a href={online.sourceUrl} target="_blank" rel="noreferrer">
                {online.source}
              </a>
              （CC BY-SA 3.0）
            </footer>
          </section>
        )}

        {online && online.entries.length === 0 && !online.error && (
          <div className="dict-panel__hint">在线词典也没有更多结果。</div>
        )}

        {online?.error && <div className="dict-panel__hint dict-panel__hint--error">{online.error}</div>}
      </div>
    </aside>
  )
}
