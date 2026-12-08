import type { MouseEvent as ReactMouseEvent } from 'react'
import { resolveEntry } from '../data/chapter'

type AltTip = { text: string; x: number; y: number }

type Props = {
  text: string
  className?: string
  highlight?: string | null
  interactive?: boolean
  dropcap?: boolean
  onWordClick?: (word: string, event: ReactMouseEvent<HTMLElement>) => void
  onAltHover?: (tip: AltTip | null) => void
}

const TOKEN_RE = /^([^A-Za-z’']*)([A-Za-z][A-Za-z’'-]*)(.*)$/u

/**
 * 把一段英文渲染成「可点的词」。
 * 只有本地词库里有词条（或能还原到词条）的词才会变成按钮，其余保持普通文本。
 */
export function Prose({
  text,
  className = '',
  highlight,
  interactive = true,
  dropcap = false,
  onWordClick,
  onAltHover,
}: Props) {
  return (
    <p className={`prose ${className}`.trim()}>
      {dropcap && <span className="prose__dropcap">{text.charAt(0)}</span>}
      {(dropcap ? text.slice(1) : text).split(/(\s+)/).map((token, index) => {
        if (!token || /^\s+$/u.test(token)) return <span key={index}>{token}</span>
        const match = token.match(TOKEN_RE)
        if (!match) return <span key={index}>{token}</span>
        const [, prefix, raw, suffix] = match
        const entry = resolveEntry(raw)
        if (!entry) {
          return (
            <span key={index}>
              {prefix}
              {raw}
              {suffix}
            </span>
          )
        }

        const lit = highlight ? entry.lemma === highlight.toLowerCase() : false

        if (!interactive) {
          return (
            <span key={index} className={lit ? 'prose__lit' : undefined}>
              {prefix}
              {raw}
              {suffix}
            </span>
          )
        }

        return (
          <span key={index}>
            {prefix}
            <button
              type="button"
              className={`prose__w${lit ? ' is-lit' : ''}`}
              data-word={entry.lemma}
              onClick={(event) => onWordClick?.(raw, event)}
              onMouseMove={(event) => {
                if (!onAltHover || !event.altKey) return
                onAltHover({
                  text: `${entry.lemma} · ${entry.senses[0].pos} ${entry.senses[0].cn}`,
                  x: event.clientX,
                  y: event.clientY,
                })
              }}
              onMouseLeave={() => onAltHover?.(null)}
            >
              {raw}
            </button>
            {suffix}
          </span>
        )
      })}
    </p>
  )
}
