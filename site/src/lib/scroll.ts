import Lenis from 'lenis'
import { gsap, ScrollTrigger } from './gsap'

let lenis: Lenis | null = null

export function initScroll() {
  if (lenis) return lenis
  lenis = new Lenis({
    lerp: 0.09,
    smoothWheel: true,
    wheelMultiplier: 0.9,
    touchMultiplier: 1.4,
  })
  lenis.on('scroll', ScrollTrigger.update)
  gsap.ticker.add((time) => lenis?.raf(time * 1000))
  gsap.ticker.lagSmoothing(0)
  if (import.meta.env.DEV) {
    ;(window as unknown as { __lenis?: Lenis }).__lenis = lenis
  }
  return lenis
}

export function scrollTo(target: string | number | HTMLElement, offset = 0) {
  lenis?.scrollTo(target, { duration: 1.5, offset })
}
