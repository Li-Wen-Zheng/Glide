import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { computePosition, flip, offset, shift } from '@floating-ui/dom'
import type { VirtualElement } from '@floating-ui/dom'
import type { DictLookupResult } from '@core/types'
import { normalizeEncounterWord } from '@core/text/encounter'

/**
 * Alt 悬停微型释义气泡（docs/可优化项 1）。
 *
 * 只负责两件事：**查词**与**把单行气泡贴在词上方**。
 * 「什么时候该出、锚在哪个词上」由 Reader 决定（它才拿得到书页 iframe 的指针位置），
 * 这里收到一个窗口坐标里的词矩形就浮出来；指针一移开，Reader 把 target 置空，气泡立即卸载。
 *
 * 竞态保护：`seqRef` 给每次查词编号，换词后旧响应直接丢弃，
 * 快速划过一串词也不会把上一个词的释义粘在新词下面。
 * 查词走本地词库（`window.api.dict.lookup`），没有网络请求、不阻塞翻页。
 */

/** 词在窗口视口坐标里的矩形（iframe 坐标已由 Reader 换算过） */
export interface HoverGlossRect {
  left: number
  top: number
  width: number
  height: number
}

/** 这次要浮出气泡的那一处词：key 用来判断"还是不是同一个词" */
export interface HoverGlossTarget {
  word: string
  key: string
  rect: HoverGlossRect
}

interface HoverGlossProps {
  target: HoverGlossTarget | null
}

interface GlossState {
  key: string
  word: string
  /** 命中的生词本词条原形与当前悬停词形不同时展示（如 drenched → drench） */
  cardLemma: string | null
  text: string
}

/** 从查词结果里挑那一行释义：个人释义优先，其次词库首义项（字段都可能缺省） */
function glossTextFrom(result: DictLookupResult): string {
  const personal = result.personalGloss?.text?.trim()
  if (personal) return personal
  const best = result.bestGloss?.trim()
  if (best) return best
  const first = result.entry?.senses?.[0]?.cn?.trim()
  return first || ''
}

export default function HoverGloss({ target }: HoverGlossProps): React.JSX.Element | null {
  const [gloss, setGloss] = useState<GlossState | null>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const bubbleRef = useRef<HTMLDivElement | null>(null)
  /** 查词序号：换词后旧响应作废 */
  const seqRef = useRef(0)

  const targetKey = target?.key ?? null
  const targetWord = target?.word ?? null

  // 换词：先清掉旧释义（避免加载空档里显示上一个词），再查本地词库
  useEffect(() => {
    if (!targetKey || !targetWord) {
      seqRef.current += 1
      setGloss(null)
      setPos(null)
      return
    }
    const seq = ++seqRef.current
    let alive = true
    setGloss(null)
    setPos(null)
    void (async () => {
      try {
        const result = await window.api.dict.lookup(targetWord)
        if (!alive || seq !== seqRef.current) return
        // 浏览器版 / 没装词库：气泡直接不出现（不是显示"查不到"）
        if (!result.available) {
          setGloss(null)
          return
        }
        const text = glossTextFrom(result)
        const rawCardLemma = result.personalGloss?.lemma?.trim() || null
        const cardLemma =
          rawCardLemma &&
          normalizeEncounterWord(rawCardLemma) !== normalizeEncounterWord(targetWord)
            ? rawCardLemma
            : null
        setGloss({
          key: targetKey,
          word: targetWord,
          cardLemma,
          text: text || (result.found ? '暂无释义' : '词库未收录')
        })
      } catch {
        // 查词失败只影响这一个气泡，阅读不被打断
        if (alive && seq === seqRef.current) setGloss(null)
      }
    })()
    return () => {
      alive = false
    }
  }, [targetKey, targetWord])

  // 贴词定位：词上方 8px；贴边时翻转/平移，始终留在窗口里
  useLayoutEffect(() => {
    const bubble = bubbleRef.current
    if (!bubble || !gloss || !target) {
      setPos(null)
      return
    }
    const { rect } = target
    const reference: VirtualElement = {
      getBoundingClientRect: () => ({
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
        top: rect.top,
        left: rect.left,
        right: rect.left + rect.width,
        bottom: rect.top + rect.height
      })
    }
    let cancelled = false
    void computePosition(reference, bubble, {
      placement: 'top',
      strategy: 'fixed',
      middleware: [offset(8), flip({ padding: 8 }), shift({ padding: 8 })]
    }).then((next) => {
      if (cancelled) return
      setPos({ left: next.x, top: next.y })
    })
    return () => {
      cancelled = true
    }
  }, [gloss, target])

  if (!gloss || !target || gloss.key !== target.key) return null

  const style: CSSProperties = {
    left: pos ? `${Math.round(pos.left)}px` : '0px',
    top: pos ? `${Math.round(pos.top)}px` : '0px',
    visibility: pos ? 'visible' : 'hidden'
  }

  return (
    <div
      className="hover-gloss"
      ref={bubbleRef}
      style={style}
      // 纯鼠标扫视的提示（读屏读不到 Alt 悬停），不必进无障碍树，也避免逐词播报
      aria-hidden="true"
    >
      <span className="hover-gloss__word">{gloss.word}</span>
      {gloss.cardLemma && (
        <span className="hover-gloss__form">→ {gloss.cardLemma}</span>
      )}
      <span className="hover-gloss__gloss" title={gloss.text}>
        {gloss.text}
      </span>
    </div>
  )
}
