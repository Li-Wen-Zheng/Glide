import { useLayoutEffect, useRef } from 'react'
import { gsap } from './gsap'

/**
 * 在 useLayoutEffect 里跑 GSAP，并用 gsap.context 收拢，
 * 组件卸载或依赖变化时 revert 掉全部补间与 ScrollTrigger。
 */
export function useGsap<T extends HTMLElement = HTMLDivElement>(
  setup: (el: T) => void | (() => void),
  deps: unknown[] = [],
) {
  const ref = useRef<T>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ctx = gsap.context(() => {
      setup(el)
    }, el)
    return () => ctx.revert()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)

  return ref
}
