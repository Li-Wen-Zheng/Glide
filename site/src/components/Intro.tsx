import { useEffect, useState } from 'react'

/**
 * 开场幕布：品牌与一条金线，随后整块掀起。
 * 只在首屏出现一次，刻意做得短——它不是加载页，只是一个「翻开」的动作。
 */
export function Intro() {
  const [done, setDone] = useState(false)
  const [gone, setGone] = useState(false)

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setDone(true)
      setGone(true)
      return
    }
    const lift = window.setTimeout(() => setDone(true), 1050)
    const remove = window.setTimeout(() => setGone(true), 2100)
    return () => {
      window.clearTimeout(lift)
      window.clearTimeout(remove)
    }
  }, [])

  if (gone) return null

  return (
    <div className={`intro${done ? ' is-done' : ''}`} aria-hidden>
      <div className="intro__inner">
        <p className="intro__brand">
          通阅溯源
          <small>Glide · A reader for English books</small>
        </p>
        <span className="intro__line">
          <i />
        </span>
      </div>
    </div>
  )
}
