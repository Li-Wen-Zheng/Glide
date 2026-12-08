import { useEffect, useState } from 'react'
import { useReducedMotion } from './useReducedMotion'

/**
 * 逐字流式效果。active 为 true 时从头打字；减少动态效果时直接给全文。
 */
export function useTypewriter(text: string, active: boolean, speed = 16, runKey: number | string = 0) {
  const reduced = useReducedMotion()
  const [typed, setTyped] = useState('')
  const [done, setDone] = useState(false)

  useEffect(() => {
    if (!active || reduced) {
      setTyped(text)
      setDone(true)
      return
    }
    setTyped('')
    setDone(false)
    let index = 0
    const timer = window.setInterval(() => {
      index = Math.min(text.length, index + 2)
      setTyped(text.slice(0, index))
      if (index >= text.length) {
        window.clearInterval(timer)
        setDone(true)
      }
    }, speed)
    return () => window.clearInterval(timer)
    // runKey 只用于让同一段文字重新流式
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, active, speed, reduced, runKey])

  return { typed, done }
}
