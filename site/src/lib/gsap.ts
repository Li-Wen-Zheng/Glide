import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { SplitText } from 'gsap/SplitText'
import { DrawSVGPlugin } from 'gsap/DrawSVGPlugin'
import { CustomEase } from 'gsap/CustomEase'
import { ScrambleTextPlugin } from 'gsap/ScrambleTextPlugin'

gsap.registerPlugin(ScrollTrigger, SplitText, DrawSVGPlugin, CustomEase, ScrambleTextPlugin)

CustomEase.create('paper', '0.16, 1, 0.3, 1')
CustomEase.create('leaf', '0.65, 0, 0.35, 1')
CustomEase.create('settle', '0.34, 1.3, 0.64, 1')

ScrollTrigger.config({ ignoreMobileResize: true })

export const reducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

export { gsap, ScrollTrigger, SplitText, CustomEase, DrawSVGPlugin, ScrambleTextPlugin }
