import { useEffect, useRef, useState } from 'react'

type Options = {
  value: number
  decimals?: number
  suffix?: string
  prefix?: string
  duration?: number
}

/**
 * 数字滚到视口里再开始计数。prefers-reduced-motion 下直接给终值。
 */
export function useCountUp({ value, decimals = 0, suffix = '', prefix = '', duration = 1800 }: Options) {
  const ref = useRef<HTMLElement>(null)
  const [text, setText] = useState(() => format(0, decimals, suffix, prefix))

  useEffect(() => {
    const node = ref.current
    if (!node) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setText(format(value, decimals, suffix, prefix))
      return
    }

    let raf = 0
    let start = 0
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return
        io.disconnect()
        const tick = (now: number) => {
          if (!start) start = now
          const p = Math.min(1, (now - start) / duration)
          const eased = 1 - Math.pow(1 - p, 4)
          setText(format(value * eased, decimals, suffix, prefix))
          if (p < 1) raf = requestAnimationFrame(tick)
        }
        raf = requestAnimationFrame(tick)
      },
      { threshold: 0.4 },
    )
    io.observe(node)
    return () => {
      io.disconnect()
      cancelAnimationFrame(raf)
    }
  }, [value, decimals, suffix, prefix, duration])

  return { ref, text }
}

function format(v: number, decimals: number, suffix: string, prefix: string): string {
  const num =
    decimals > 0
      ? v.toFixed(decimals)
      : Math.round(v).toLocaleString('en-US')
  return `${prefix}${num}${suffix}`
}
