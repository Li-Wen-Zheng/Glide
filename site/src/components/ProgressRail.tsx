import type { CSSProperties } from 'react'
import { SECTIONS } from '../data/sections'
import { usePageProgress } from '../lib/usePageProgress'

export function ProgressRail() {
  const { active, progress } = usePageProgress()
  const label = SECTIONS.find((section) => section.id === active)?.label ?? '封面'

  return (
    <div
      className={`rail${active === 'local' ? ' is-night' : ''}`}
      aria-hidden
      style={{ '--progress': progress.toFixed(4) } as CSSProperties}
    >
      <div className="rail__track">
        <div className="rail__fill" />
        <div className="rail__mark" />
      </div>
      <div className="rail__label">{label}</div>
    </div>
  )
}
