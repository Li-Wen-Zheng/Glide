import type { CSSProperties, ReactNode } from 'react'

type Props = {
  no: string
  label: string
  title: ReactNode
  lede?: ReactNode
  aside?: ReactNode
}

export function SectionHead({ no, label, title, lede, aside }: Props) {
  return (
    <header className="chapter-head">
      <div>
        <div className="chapter-head__folio" data-reveal>
          <b>{no}</b>
          <span>{label}</span>
          <i />
        </div>
        <h2 className="h2 chapter-head__title" data-reveal style={{ '--d': 1 } as CSSProperties}>
          {title}
        </h2>
      </div>
      <div className="chapter-head__aside">
        {lede && (
          <p className="lede chapter-head__lede" data-reveal style={{ '--d': 2 } as CSSProperties}>
            {lede}
          </p>
        )}
        {aside}
      </div>
    </header>
  )
}
