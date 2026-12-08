import { useEffect, useState, type MouseEvent } from 'react'
import { BookOpen, Download, Menu, Moon, Sun, X } from 'lucide-react'
import { SECTIONS } from '../data/sections'
import { useTheme, type Theme } from '../lib/theme'
import { usePageProgress } from '../lib/usePageProgress'
import { scrollTo } from '../lib/scroll'

const THEME_BUTTONS: Array<{ id: Theme; label: string; icon: typeof Sun }> = [
  { id: 'light', label: '白纸', icon: Sun },
  { id: 'sepia', label: '米黄', icon: BookOpen },
  { id: 'dark', label: '夜间', icon: Moon },
]

export function Masthead() {
  const { theme, setTheme } = useTheme()
  const { active, scrolled } = usePageProgress()
  const night = active === 'local'
  const [menuOpen, setMenuOpen] = useState(false)

  useEffect(() => {
    if (!menuOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    const onPointer = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target?.closest('.masthead')) setMenuOpen(false)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onPointer)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onPointer)
    }
  }, [menuOpen])

  const jump = (event: MouseEvent, id: string) => {
    event.preventDefault()
    setMenuOpen(false)
    scrollTo(`#${id}`, -16)
  }

  return (
    <header className={`masthead${scrolled ? ' is-scrolled' : ''}${night ? ' is-night' : ''}`}>
      <a
        className="brand"
        href="#top"
        onClick={(event) => {
          event.preventDefault()
          scrollTo(0)
        }}
      >
        通阅溯源 <span>Glide</span>
      </a>

      <nav className="nav" aria-label="章节">
        {SECTIONS.map((section) => (
          <a
            key={section.id}
            href={`#${section.id}`}
            aria-current={active === section.id ? 'true' : undefined}
            onClick={(event) => jump(event, section.id)}
          >
            {section.label}
          </a>
        ))}
      </nav>

      <div className="masthead__tools">
        <button
          type="button"
          className="menu-toggle"
          aria-label={menuOpen ? '收起章节' : '展开章节'}
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((value) => !value)}
        >
          {menuOpen ? <X size={15} strokeWidth={1.8} /> : <Menu size={15} strokeWidth={1.8} />}
        </button>
        <div className="theme-switch" role="group" aria-label="纸色">
          {THEME_BUTTONS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              title={`${label}主题`}
              aria-label={`${label}主题`}
              aria-pressed={theme === id}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect()
                setTheme(id, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
              }}
            >
              <Icon size={14} strokeWidth={1.7} />
            </button>
          ))}
        </div>
        <a
          className="btn btn--sm masthead__cta"
          href="#download"
          onClick={(event) => jump(event, 'download')}
        >
          <Download size={13} strokeWidth={1.8} />
          下载
        </a>
      </div>

      {menuOpen && (
        <nav className="mobile-nav" aria-label="章节导航">
          {SECTIONS.map((section) => (
            <a
              key={section.id}
              href={`#${section.id}`}
              aria-current={active === section.id ? 'true' : undefined}
              onClick={(event) => jump(event, section.id)}
            >
              {section.label}
            </a>
          ))}
          <div className="mobile-nav__themes">
            <span>纸色</span>
            {THEME_BUTTONS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                aria-pressed={theme === id}
                onClick={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect()
                  setTheme(id, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
                  setMenuOpen(false)
                }}
              >
                <Icon size={12} strokeWidth={1.7} />
                {label}
              </button>
            ))}
          </div>
        </nav>
      )}
    </header>
  )
}
