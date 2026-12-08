import { useEffect, useState } from 'react'
import { SECTIONS } from '../data/sections'

type PageProgress = {
  active: string
  progress: number
  scrolled: boolean
}

/**
 * 一条滚动监听同时喂顶栏高亮、右侧进度条和顶栏玻璃态。
 * 用 rAF 合并事件，避免 Lenis 平滑滚动期间每帧都重排。
 */
export function usePageProgress(): PageProgress {
  const [state, setState] = useState<PageProgress>({ active: 'top', progress: 0, scrolled: false })

  useEffect(() => {
    let raf = 0
    const measure = () => {
      raf = 0
      const doc = document.documentElement
      const max = doc.scrollHeight - window.innerHeight
      const y = window.scrollY
      const mid = window.innerHeight * 0.36
      let active = 'top'
      for (const section of SECTIONS) {
        const node = document.getElementById(section.id)
        if (!node) continue
        if (node.getBoundingClientRect().top <= mid) active = section.id
      }
      setState({
        active,
        progress: max > 0 ? Math.min(1, Math.max(0, y / max)) : 0,
        scrolled: y > 64,
      })
    }
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(measure)
    }
    measure()
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    return () => {
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [])

  return state
}
