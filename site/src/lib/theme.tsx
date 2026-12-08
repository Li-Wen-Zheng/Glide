import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'

export type Theme = 'light' | 'sepia' | 'dark'

const STORAGE_KEY = 'glide-site-theme'
const THEME_COLOR: Record<Theme, string> = {
  light: '#f7f1e6',
  sepia: '#f3e7d1',
  dark: '#14161b',
}

type ThemeValue = {
  theme: Theme
  setTheme: (next: Theme, origin?: { x: number; y: number }) => void
  cycle: () => void
}

const ThemeContext = createContext<ThemeValue | null>(null)

function readInitial(): Theme {
  if (typeof document === 'undefined') return 'light'
  const fromDom = document.documentElement.dataset.theme
  if (fromDom === 'light' || fromDom === 'sepia' || fromDom === 'dark') return fromDom
  return 'light'
}

function applyTheme(next: Theme) {
  document.documentElement.dataset.theme = next
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', THEME_COLOR[next])
  try {
    localStorage.setItem(STORAGE_KEY, next)
  } catch {
    // 隐私模式下写不进去，不影响本次切换
  }
}

type ViewTransitionDocument = Document & {
  startViewTransition?: (callback: () => void) => { finished: Promise<void> }
}

/**
 * 三档主题与 App 完全同源。支持 View Transitions 的浏览器从点击位置圆形揭开，
 * 不支持的浏览器直接换色；prefers-reduced-motion 下不播圆形动画。
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(readInitial)

  const setTheme = useCallback((next: Theme, origin?: { x: number; y: number }) => {
    if (next === readInitial()) return
    const root = document.documentElement
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (origin) {
      root.style.setProperty('--tx', `${origin.x}px`)
      root.style.setProperty('--ty', `${origin.y}px`)
    }
    const commit = () => {
      applyTheme(next)
      setThemeState(next)
    }
    const doc = document as ViewTransitionDocument
    if (!reduced && typeof doc.startViewTransition === 'function') {
      doc.startViewTransition(commit)
    } else {
      commit()
    }
  }, [])

  const cycle = useCallback(() => {
    const order: Theme[] = ['light', 'sepia', 'dark']
    const idx = order.indexOf(theme)
    setTheme(order[(idx + 1) % order.length])
  }, [theme, setTheme])

  useEffect(() => {
    applyTheme(theme)
  }, [theme])

  const value = useMemo(() => ({ theme, setTheme, cycle }), [theme, setTheme, cycle])

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme(): ThemeValue {
  const value = useContext(ThemeContext)
  if (!value) throw new Error('useTheme 必须在 ThemeProvider 内使用')
  return value
}
