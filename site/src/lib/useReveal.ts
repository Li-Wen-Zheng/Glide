import { useEffect } from 'react'

/**
 * 全站滚动揭示：元素只要带 data-reveal 就会在进入视口时浮起。
 * 用 IntersectionObserver 而不是 ScrollTrigger，省掉几十条补间的开销。
 * data-reveal="left" / "right" / "scale" 控制方向，--d 控制错峰。
 */
export function useRevealOnScroll() {
  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const nodes = Array.from(document.querySelectorAll<HTMLElement>('[data-reveal]'))
    if (reduced) {
      nodes.forEach((node) => node.classList.add('is-in'))
      return
    }

    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          entry.target.classList.add('is-in')
          io.unobserve(entry.target)
        }
      },
      { rootMargin: '-6% 0px -10% 0px', threshold: 0.08 },
    )
    nodes.forEach((node) => io.observe(node))

    // 锚点跳转 / 快速滑动时，元素可能已经越过视口却没被 observer 命中。
    // 每次滚动把「已经在上方」的元素也补成已揭示，避免标题永久隐身。
    let raf = 0
    const sweep = () => {
      raf = 0
      const limit = window.innerHeight * 0.92
      for (const node of nodes) {
        if (node.classList.contains('is-in')) continue
        if (node.getBoundingClientRect().top < limit) node.classList.add('is-in')
      }
    }
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(sweep)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    sweep()

    return () => {
      io.disconnect()
      window.removeEventListener('scroll', onScroll)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [])
}
