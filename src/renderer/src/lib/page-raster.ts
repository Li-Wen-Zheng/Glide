/**
 * 离屏半页光栅化：在 nav() 切页后，把底层活 DOM 的指定左/右半页即时绘制成独立 Canvas，
 * 贴到仿真翻页“另一面（纸背）”的纹理上，让翻页过程中的背面也能显示清晰可读的正向文字、插画与页码。
 *
 * 性能设计：
 *   - 长章节（百页小说）只遍历当前可见 Range 内的节点（O(visible) 而非 O(chapter)），
 *     避免全章扫描造成翻页卡顿；
 *   - 使用 `ensureParentLatinFont` 提前加载 'Literata'，确保纸背字形/字重与 iframe 一致。
 */

import type { LatinFont, ReaderTheme } from '@core/types'
import type { FoliateViewElement } from './foliate'
import { spreadGutterSpec } from './page-spread'
import { ensureParentLatinFont } from './reader-fonts'

export interface PageSurfaceRasterOptions {
  host: HTMLElement
  view: FoliateViewElement
  width: number
  height: number
  theme: ReaderTheme
  latinFont?: LatinFont
  visibleRange?: Range | null
  columns?: 1 | 2
  folioText?: { left?: string; right?: string }
  pageWidth?: number
  spreadTop?: number
  spreadHeight?: number
}

export interface HalfPageRasterOptions {
  host: HTMLElement
  view: FoliateViewElement
  side: 'left' | 'right'
  width: number
  height: number
  bookLeft?: number
  bookRight?: number
  theme: ReaderTheme
  latinFont?: LatinFont
  visibleRange?: Range | null
  folioText?: string
  spreadTop?: number
  spreadHeight?: number
}

const PAGE_BG_BY_THEME: Record<ReaderTheme, string> = {
  light: '#fbf7ef',
  sepia: '#f3e7d1',
  dark: '#14161b'
}

const FOLIO_COLOR_BY_THEME: Record<ReaderTheme, string> = {
  light: 'rgba(130, 118, 102, 0.72)',
  sepia: 'rgba(122, 104, 80, 0.72)',
  dark: 'rgba(155, 162, 174, 0.56)'
}

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TITLE'])

/** 按可独立断行绘字的单元切分文本：ASCII 连续词按整词，CJK/标点/空格单字符切片 */
function splitTextTokens(text: string): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = []
  let i = 0
  while (i < text.length) {
    const code = text.charCodeAt(i)
    if (code >= 0x21 && code <= 0x7e && code !== 0x2d) {
      let j = i + 1
      while (j < text.length) {
        const c = text.charCodeAt(j)
        if (c < 0x21 || c > 0x7e || c === 0x2d) break
        j++
      }
      out.push({ start: i, end: j })
      i = j
      continue
    }
    if (text[i] === '\n' || text[i] === '\r' || text[i] === '\t') {
      i++
      continue
    }
    const step = code >= 0xd800 && code <= 0xdbff ? 2 : 1
    out.push({ start: i, end: Math.min(text.length, i + step) })
    i += step
  }
  return out
}

interface SvgPaintState {
  fill: string
  stroke: string
  strokeWidth: number
  opacity: number
  currentColor: string
}

function resolveSvgColor(raw: string | null, fallback: string, currentColor: string): string {
  if (raw === null) return fallback
  const trimmed = raw.trim()
  if (trimmed === 'currentColor') return currentColor
  return trimmed
}

function applySvgTransform(ctx: CanvasRenderingContext2D, raw: string | null): void {
  if (!raw) return
  const opRegex = /(translate|scale|rotate|matrix)\(([^)]*)\)/g
  let m: RegExpExecArray | null
  while ((m = opRegex.exec(raw)) !== null) {
    const fn = m[1]
    const args = m[2]
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter((n) => Number.isFinite(n))
    if (fn === 'translate' && args.length >= 1) {
      ctx.translate(args[0], args[1] ?? 0)
    } else if (fn === 'scale' && args.length >= 1) {
      ctx.scale(args[0], args[1] ?? args[0])
    } else if (fn === 'rotate' && args.length >= 1) {
      const rad = (args[0] * Math.PI) / 180
      if (args.length >= 3) {
        ctx.translate(args[1], args[2])
        ctx.rotate(rad)
        ctx.translate(-args[1], -args[2])
      } else {
        ctx.rotate(rad)
      }
    } else if (fn === 'matrix' && args.length >= 6) {
      ctx.transform(args[0], args[1], args[2], args[3], args[4], args[5])
    }
  }
}

function tracePolygonPoints(ctx: CanvasRenderingContext2D, raw: string | null, close: boolean): boolean {
  if (!raw) return false
  const nums = raw
    .trim()
    .split(/[\s,]+/)
    .map(Number)
    .filter((n) => Number.isFinite(n))
  if (nums.length < 4) return false
  ctx.beginPath()
  ctx.moveTo(nums[0], nums[1])
  for (let i = 2; i + 1 < nums.length; i += 2) {
    ctx.lineTo(nums[i], nums[i + 1])
  }
  if (close) ctx.closePath()
  return true
}

function drawSvgNode(
  ctx: CanvasRenderingContext2D,
  el: Element,
  inherited: SvgPaintState
): void {
  const fill = resolveSvgColor(el.getAttribute('fill'), inherited.fill, inherited.currentColor)
  const stroke = resolveSvgColor(el.getAttribute('stroke'), inherited.stroke, inherited.currentColor)
  const swAttr = el.getAttribute('stroke-width')
  const strokeWidth = swAttr !== null ? parseFloat(swAttr) || inherited.strokeWidth : inherited.strokeWidth
  const opAttr = el.getAttribute('opacity')
  const opVal = opAttr !== null ? parseFloat(opAttr) : 1
  const opacity = inherited.opacity * (Number.isFinite(opVal) ? opVal : 1)
  const tag = el.tagName.toLowerCase()

  ctx.save()
  applySvgTransform(ctx, el.getAttribute('transform'))
  if (tag === 'g' || tag === 'svg') {
    const nextState: SvgPaintState = {
      fill,
      stroke,
      strokeWidth,
      opacity,
      currentColor: inherited.currentColor
    }
    for (let i = 0; i < el.children.length; i += 1) {
      drawSvgNode(ctx, el.children[i], nextState)
    }
    ctx.restore()
    return
  }

  ctx.globalAlpha = opacity
  if (fill && fill !== 'none') ctx.fillStyle = fill
  if (stroke && stroke !== 'none') {
    ctx.strokeStyle = stroke
    ctx.lineWidth = strokeWidth
  }

  if (tag === 'rect') {
    const sx = parseFloat(el.getAttribute('x') ?? '0') || 0
    const sy = parseFloat(el.getAttribute('y') ?? '0') || 0
    const swd = parseFloat(el.getAttribute('width') ?? '0') || 0
    const sht = parseFloat(el.getAttribute('height') ?? '0') || 0
    if (fill && fill !== 'none') ctx.fillRect(sx, sy, swd, sht)
    if (stroke && stroke !== 'none') ctx.strokeRect(sx, sy, swd, sht)
  } else if (tag === 'circle') {
    ctx.beginPath()
    ctx.arc(
      parseFloat(el.getAttribute('cx') ?? '0') || 0,
      parseFloat(el.getAttribute('cy') ?? '0') || 0,
      parseFloat(el.getAttribute('r') ?? '0') || 0,
      0,
      Math.PI * 2
    )
    if (fill && fill !== 'none') ctx.fill()
    if (stroke && stroke !== 'none') ctx.stroke()
  } else if (tag === 'ellipse') {
    ctx.beginPath()
    ctx.ellipse(
      parseFloat(el.getAttribute('cx') ?? '0') || 0,
      parseFloat(el.getAttribute('cy') ?? '0') || 0,
      Math.max(0, parseFloat(el.getAttribute('rx') ?? '0') || 0),
      Math.max(0, parseFloat(el.getAttribute('ry') ?? '0') || 0),
      0,
      0,
      Math.PI * 2
    )
    if (fill && fill !== 'none') ctx.fill()
    if (stroke && stroke !== 'none') ctx.stroke()
  } else if (tag === 'line') {
    ctx.beginPath()
    ctx.moveTo(
      parseFloat(el.getAttribute('x1') ?? '0') || 0,
      parseFloat(el.getAttribute('y1') ?? '0') || 0
    )
    ctx.lineTo(
      parseFloat(el.getAttribute('x2') ?? '0') || 0,
      parseFloat(el.getAttribute('y2') ?? '0') || 0
    )
    if (stroke && stroke !== 'none') ctx.stroke()
  } else if (tag === 'polygon' || tag === 'polyline') {
    if (tracePolygonPoints(ctx, el.getAttribute('points'), tag === 'polygon')) {
      if (tag === 'polygon' && fill && fill !== 'none') ctx.fill()
      if (stroke && stroke !== 'none') ctx.stroke()
    }
  } else if (tag === 'path') {
    const d = el.getAttribute('d')
    if (d) {
      const p2d = new Path2D(d)
      if (fill && fill !== 'none') ctx.fill(p2d)
      if (stroke && stroke !== 'none') ctx.stroke(p2d)
    }
  }

  ctx.restore()
}

function drawInlineSvg(
  ctx: CanvasRenderingContext2D,
  svg: SVGSVGElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number
): void {
  const vb = svg.viewBox?.baseVal
  const vbW = vb && vb.width > 0 ? vb.width : dw
  const vbH = vb && vb.height > 0 ? vb.height : dh
  const vbX = vb ? vb.x : 0
  const vbY = vb ? vb.y : 0

  ctx.save()
  ctx.beginPath()
  ctx.rect(dx, dy, dw, dh)
  ctx.clip()
  ctx.translate(dx, dy)
  ctx.scale(dw / vbW, dh / vbH)
  ctx.translate(-vbX, -vbY)
  const docView = svg.ownerDocument?.defaultView
  const currentColor = docView?.getComputedStyle(svg).color || '#000000'
  drawSvgNode(ctx, svg, {
    fill: 'none',
    stroke: 'none',
    strokeWidth: 1,
    opacity: 1,
    currentColor
  })
  ctx.restore()
}

export interface ClipRasterOptions {
  host: HTMLElement
  view: FoliateViewElement
  rect: { x: number; y: number; width: number; height: number }
  theme: ReaderTheme
  latinFont?: LatinFont
  visibleRange?: Range | null
}

function paintDomIntoCanvas(
  ctx: CanvasRenderingContext2D,
  options: {
    host: HTMLElement
    view: FoliateViewElement
    xMin: number
    xMax: number
    yMin: number
    yMax: number
    translateX: number
    theme: ReaderTheme
    latinFont: LatinFont
    visibleRange?: Range | null
  }
): void {
  const { host, view, xMin, xMax, yMin, yMax, translateX, theme, latinFont, visibleRange } = options
  const contents = view.renderer?.getContents?.() ?? []
  const doc = contents[0]?.doc ?? view.renderer?.document
  const win = doc?.defaultView
  const frameEl = win?.frameElement as HTMLElement | null
  if (!doc?.body || !win || !frameEl) return

  ensureParentLatinFont(latinFont)
  const hostRect = host.getBoundingClientRect()
  const frameRect = frameEl.getBoundingClientRect()
  const offsetX = frameRect.left - hostRect.left
  const offsetY = frameRect.top - hostRect.top

  const activeRange =
    visibleRange && visibleRange.startContainer.ownerDocument === doc ? visibleRange : null

  const rangeIntersects = (el: Element): boolean => {
    if (!activeRange) return true
    try {
      return activeRange.intersectsNode(el)
    } catch {
      return true
    }
  }

  const ancestor = activeRange?.commonAncestorContainer
  const rootEl =
    ancestor?.nodeType === Node.ELEMENT_NODE
      ? ((ancestor as Element).parentElement ?? (ancestor as Element))
      : (ancestor?.parentElement ?? doc.body)

  // 块级背景/装饰线
  for (const el of rootEl.querySelectorAll('blockquote, pre, hr, table')) {
    if (!rangeIntersects(el)) continue
    const r = el.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) continue
    const hx0 = r.left + offsetX
    const hx1 = r.right + offsetX
    const hy0 = r.top + offsetY
    const hy1 = r.bottom + offsetY
    if (hx1 <= xMin || hx0 >= xMax || hy1 <= yMin || hy0 >= yMax) continue

    const cs = win.getComputedStyle(el)
    if (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent') {
      ctx.fillStyle = cs.backgroundColor
      ctx.fillRect(hx0 - translateX, hy0, r.width, r.height)
    }
    const blw = parseFloat(cs.borderLeftWidth) || 0
    if (blw > 0 && cs.borderLeftStyle !== 'none') {
      ctx.fillStyle = cs.borderLeftColor
      ctx.fillRect(hx0 - translateX, hy0, blw, r.height)
    }
    const bbw = parseFloat(cs.borderBottomWidth) || 0
    if (bbw > 0 && cs.borderBottomStyle !== 'none') {
      ctx.fillStyle = cs.borderBottomColor
      ctx.fillRect(hx0 - translateX, hy1 - bbw, r.width, bbw)
    }
  }

  // 可见 <img> 与内联 <svg>
  for (const img of rootEl.querySelectorAll('img')) {
    if (!img.complete || img.naturalWidth <= 0 || !rangeIntersects(img)) continue
    const r = img.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) continue
    const hx0 = r.left + offsetX
    const hx1 = r.right + offsetX
    const hy0 = r.top + offsetY
    const hy1 = r.bottom + offsetY
    if (hx1 <= xMin || hx0 >= xMax || hy1 <= yMin || hy0 >= yMax) continue
    try {
      ctx.drawImage(img, hx0 - translateX, hy0, r.width, r.height)
    } catch {
      // ignore
    }
  }

  for (const svg of rootEl.querySelectorAll('svg')) {
    if (!rangeIntersects(svg)) continue
    const r = svg.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) continue
    const hx0 = r.left + offsetX
    const hx1 = r.right + offsetX
    const hy0 = r.top + offsetY
    const hy1 = r.bottom + offsetY
    if (hx1 <= xMin || hx0 >= xMax || hy1 <= yMin || hy0 >= yMax) continue
    drawInlineSvg(ctx, svg, hx0 - translateX, hy0, r.width, r.height)
  }

  // 高亮下划线
  const cssHighlights = (doc as Document & { CSS?: typeof CSS }).defaultView?.CSS?.highlights
  if (cssHighlights && typeof cssHighlights.forEach === 'function') {
    cssHighlights.forEach((hl, key) => {
      if (!String(key).startsWith('glide-hl-')) return
      const hlColor = String(key).includes('green')
        ? theme === 'dark'
          ? 'rgba(108, 178, 140, 0.32)'
          : 'rgba(63, 122, 95, 0.24)'
        : theme === 'dark'
          ? 'rgba(217, 164, 65, 0.28)'
          : 'rgba(217, 164, 65, 0.34)'
      hl.forEach((entry) => {
        if (!('getClientRects' in entry)) return
        const range = entry as Range
        for (const rect of range.getClientRects()) {
          if (rect.width <= 0 || rect.height <= 0) continue
          const hx0 = rect.left + offsetX
          const hx1 = rect.right + offsetX
          const hy0 = rect.top + offsetY
          if (hx1 <= xMin || hx0 >= xMax || hy0 + rect.height <= yMin || hy0 >= yMax) continue
          ctx.fillStyle = hlColor
          ctx.fillRect(hx0 - translateX, hy0 + rect.height - 2, rect.width, 2)
        }
      })
    })
  }

  // 仅遍历可见 Range 内的文本节点
  const probeRange = doc.createRange()
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
  const endContainer = activeRange?.endContainer ?? null
  if (activeRange) {
    walker.currentNode = activeRange.startContainer
  }

  let lastFont = ''
  let lastAscent = 0
  let lastDescent = 0
  const styleCache = new Map<Element, CSSStyleDeclaration>()

  const isPastEnd = (node: Node): boolean => {
    if (!endContainer || node === endContainer || endContainer.contains(node)) return false
    return Boolean(endContainer.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)
  }

  const drawJustifiedLine = (
    text: string,
    x: number,
    y: number,
    targetWidth: number
  ): void => {
    const words = text.split(' ')
    if (words.length <= 1) {
      ctx.fillText(text, x, y)
      return
    }
    let wordsW = 0
    for (const w of words) wordsW += ctx.measureText(w).width
    const gap = (targetWidth - wordsW) / (words.length - 1)
    if (!Number.isFinite(gap) || gap < 0 || gap > targetWidth * 0.4) {
      ctx.fillText(text, x, y)
      return
    }
    let cursorX = x
    for (let i = 0; i < words.length; i += 1) {
      const w = words[i]
      if (w) {
        ctx.fillText(w, cursorX, y)
        cursorX += ctx.measureText(w).width
      }
      cursorX += gap
    }
  }

  const drawTextNode = (node: Text): void => {
    const parent = node.parentElement
    if (!parent || SKIP_TAGS.has(parent.tagName)) return
    const raw = node.nodeValue
    if (!raw) return
    const firstNonWs = raw.search(/\S/)
    if (firstNonWs < 0) return
    const lastNonWs = raw.trimEnd().length

    probeRange.setStart(node, firstNonWs)
    probeRange.setEnd(node, lastNonWs)
    const nodeBox = probeRange.getBoundingClientRect()
    if (nodeBox.width <= 0 || nodeBox.height <= 0) return
    const nx0 = nodeBox.left + offsetX
    const nx1 = nodeBox.right + offsetX
    const ny0 = nodeBox.top + offsetY
    const ny1 = nodeBox.bottom + offsetY
    if (nx1 <= xMin - 4 || nx0 >= xMax + 4 || ny1 <= yMin || ny0 >= yMax) return

    let cs = styleCache.get(parent)
    if (!cs) {
      cs = win.getComputedStyle(parent)
      styleCache.set(parent, cs)
    }
    if (cs.visibility === 'hidden' || cs.display === 'none') return
    const fontStr = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
    if (fontStr !== lastFont) {
      ctx.font = fontStr
      const fs = parseFloat(cs.fontSize) || 17
      const m = ctx.measureText('Hg中')
      lastAscent = m.fontBoundingBoxAscent > 0 ? m.fontBoundingBoxAscent : fs * 0.85
      lastDescent = m.fontBoundingBoxDescent > 0 ? m.fontBoundingBoxDescent : fs * 0.22
      lastFont = fontStr
    }
    ctx.fillStyle = cs.color
    ctx.textBaseline = 'alphabetic'

    const collapseWs =
      cs.whiteSpace !== 'pre' && cs.whiteSpace !== 'pre-wrap' && cs.whiteSpace !== 'break-spaces'
    const lineRects = probeRange.getClientRects()

    // 优先按行绘制（用二分法求换行偏移，将 Range.getClientRects 从 O(字数) 降到 O(行数 * log 字数)）
    if (lineRects.length > 0 && cs.direction !== 'rtl') {
      const renderLine = (sliceStart: number, sliceEnd: number, rect: DOMRect): void => {
        if (rect.width <= 0 || rect.height <= 0) return
        const hx0 = rect.left + offsetX
        const hx1 = rect.right + offsetX
        const hy0 = rect.top + offsetY
        if (hx1 <= xMin - 2 || hx0 >= xMax + 2 || hy0 + rect.height <= yMin || hy0 >= yMax) return
        let lineText = raw.slice(sliceStart, sliceEnd)
        if (collapseWs) lineText = lineText.replace(/\s+/g, ' ').trim()
        if (!lineText) return
        const baseline = hy0 + (rect.height - (lastAscent + lastDescent)) * 0.5 + lastAscent
        if (
          cs.textAlign === 'justify' &&
          lineText.includes(' ') &&
          rect.width - ctx.measureText(lineText).width > 2.5
        ) {
          drawJustifiedLine(lineText, hx0 - translateX, baseline, rect.width)
        } else {
          ctx.fillText(lineText, hx0 - translateX, baseline)
        }
      }

      if (lineRects.length === 1) {
        renderLine(firstNonWs, lastNonWs, lineRects[0])
        return
      }

      // 确认每个 rect 都是独立行（换行下移或跨 CSS 分栏右移），避免混排同高分片走错切分
      let strictlyOrderedLines = true
      for (let i = 1; i < lineRects.length; i += 1) {
        const prev = lineRects[i - 1]
        const curRect = lineRects[i]
        const nextLine = curRect.top > prev.top + 1
        const nextColumn = curRect.left > prev.right + 12
        if (!nextLine && !nextColumn) {
          strictlyOrderedLines = false
          break
        }
      }

      if (strictlyOrderedLines) {
        let cur = firstNonWs
        for (let lineIdx = 0; lineIdx < lineRects.length; lineIdx += 1) {
          while (cur < lastNonWs && /\s/.test(raw[cur])) cur += 1
          if (cur >= lastNonWs) break
          if (lineIdx === lineRects.length - 1) {
            probeRange.setStart(node, cur)
            probeRange.setEnd(node, lastNonWs)
            const r = probeRange.getClientRects()[0] ?? lineRects[lineIdx]
            renderLine(cur, lastNonWs, r)
            break
          }
          let lo = cur + 1
          let hi = lastNonWs
          let split = cur + 1
          // 先用按剩余行数均匀分配的字距估测落点收窄 [lo, hi]，减少长段二分前的布局查询次数
          const remLines = Math.max(1, lineRects.length - lineIdx)
          const estSpan = Math.max(1, Math.round((lastNonWs - cur) / remLines))
          const guess = Math.min(lastNonWs, cur + estSpan)
          probeRange.setStart(node, cur)
          probeRange.setEnd(node, guess)
          const step = Math.max(8, Math.round(estSpan * 0.35))
          if (probeRange.getClientRects().length <= 1) {
            split = guess
            lo = guess + 1
            const upperGuess = Math.min(lastNonWs, guess + step)
            if (upperGuess > guess) {
              probeRange.setEnd(node, upperGuess)
              if (probeRange.getClientRects().length <= 1) {
                split = upperGuess
                lo = upperGuess + 1
              } else {
                hi = upperGuess - 1
              }
            }
          } else {
            hi = guess - 1
            const lowerGuess = Math.max(cur + 1, guess - step)
            if (lowerGuess < guess) {
              probeRange.setEnd(node, lowerGuess)
              if (probeRange.getClientRects().length <= 1) {
                split = lowerGuess
                lo = lowerGuess + 1
              } else {
                hi = lowerGuess - 1
              }
            }
          }
          while (lo <= hi) {
            const mid = (lo + hi) >> 1
            probeRange.setStart(node, cur)
            probeRange.setEnd(node, mid)
            if (probeRange.getClientRects().length <= 1) {
              split = mid
              lo = mid + 1
            } else {
              hi = mid - 1
            }
          }
          probeRange.setStart(node, cur)
          probeRange.setEnd(node, split)
          const r = probeRange.getClientRects()[0] ?? lineRects[lineIdx]
          renderLine(cur, split, r)
          cur = split
        }
        return
      }
    }

    // 复杂双向文本/异常分片回退逐词路径
    const tokens = splitTextTokens(raw)
    for (const tok of tokens) {
      probeRange.setStart(node, tok.start)
      probeRange.setEnd(node, tok.end)
      const rects = probeRange.getClientRects()
      if (!rects.length) continue
      const rect = rects[0]
      if (rect.width <= 0 || rect.height <= 0) continue
      const hx0 = rect.left + offsetX
      const hx1 = rect.right + offsetX
      const hy0 = rect.top + offsetY
      if (hx1 <= xMin - 2 || hx0 >= xMax + 2 || hy0 + rect.height <= yMin || hy0 >= yMax) continue

      const baseline = hy0 + (rect.height - (lastAscent + lastDescent)) * 0.5 + lastAscent
      ctx.fillText(raw.slice(tok.start, tok.end), hx0 - translateX, baseline)
    }
  }

  if (walker.currentNode.nodeType === Node.TEXT_NODE && !isPastEnd(walker.currentNode)) {
    drawTextNode(walker.currentNode as Text)
  }
  while (walker.nextNode()) {
    const cur = walker.currentNode
    if (isPastEnd(cur)) break
    if (cur.nodeType === Node.TEXT_NODE) {
      drawTextNode(cur as Text)
    }
  }
}

/** 仅补绘被悬浮翻页键遮挡的极小矩形区域内的书页内容（窄屏有正文侵入外边距时补齐文字） */
export function paintClippedSpreadRect(
  ctx: CanvasRenderingContext2D,
  options: ClipRasterOptions
): void {
  const { host, view, rect, theme, latinFont = 'literata', visibleRange } = options
  if (rect.width <= 0 || rect.height <= 0) return
  ctx.save()
  ctx.beginPath()
  ctx.rect(rect.x, rect.y, rect.width, rect.height)
  ctx.clip()
  paintDomIntoCanvas(ctx, {
    host,
    view,
    xMin: rect.x,
    xMax: rect.x + rect.width,
    yMin: rect.y,
    yMax: rect.y + rect.height,
    translateX: 0,
    theme,
    latinFont,
    visibleRange
  })
  ctx.restore()
}

/**
 * 按 `.reader__spread-gutter` 的几何、色标与两端 9% 渐隐遮罩绘制中缝阴影，
 * 确保仿真翻页结束淡出至活 DOM 时中缝阴影像素级衔接、不闪烁。
 */
function paintSpreadGutter(
  ctx: CanvasRenderingContext2D,
  options: {
    theme: ReaderTheme
    stageWidth: number
    stageHeight: number
    spreadTop?: number
    spreadHeight?: number
    mode: 'full' | 'left' | 'right'
    halfWidth?: number
    dpr: number
  }
): void {
  const { theme, stageWidth, stageHeight, spreadTop, spreadHeight, mode, halfWidth, dpr } = options
  const spec = spreadGutterSpec(theme, stageWidth, stageHeight, spreadTop, spreadHeight)
  if (spec.height <= 0 || spec.width <= 0) return

  const halfGutter = spec.width * 0.5
  let drawX = 0
  let drawW = spec.width
  let stops: Array<[number, number]>
  if (mode === 'full') {
    drawX = stageWidth * 0.5 - halfGutter
    drawW = spec.width
    stops = [
      [0, 0],
      [0.32, spec.midAlpha],
      [0.5, spec.peakAlpha],
      [0.68, spec.midAlpha],
      [1, 0]
    ]
  } else if (mode === 'left') {
    drawX = (halfWidth ?? stageWidth * 0.5) - halfGutter
    drawW = halfGutter
    stops = [
      [0, 0],
      [0.64, spec.midAlpha],
      [1, spec.peakAlpha]
    ]
  } else {
    drawX = 0
    drawW = halfGutter
    stops = [
      [0, spec.peakAlpha],
      [0.36, spec.midAlpha],
      [1, 0]
    ]
  }

  const gutterCanvas = document.createElement('canvas')
  gutterCanvas.width = Math.max(1, Math.ceil(drawW * dpr))
  gutterCanvas.height = Math.max(1, Math.ceil(spec.height * dpr))
  const gCtx = gutterCanvas.getContext('2d')
  if (!gCtx) return

  gCtx.save()
  gCtx.scale(gutterCanvas.width / drawW, gutterCanvas.height / spec.height)
  const horiz = gCtx.createLinearGradient(0, 0, drawW, 0)
  for (const [offset, alpha] of stops) {
    horiz.addColorStop(offset, `rgba(${spec.rgb}, ${alpha})`)
  }
  gCtx.fillStyle = horiz
  gCtx.fillRect(0, 0, drawW, spec.height)

  gCtx.globalCompositeOperation = 'destination-in'
  const vert = gCtx.createLinearGradient(0, 0, 0, spec.height)
  vert.addColorStop(0, 'rgba(0, 0, 0, 0)')
  vert.addColorStop(0.09, 'rgba(0, 0, 0, 1)')
  vert.addColorStop(0.91, 'rgba(0, 0, 0, 1)')
  vert.addColorStop(1, 'rgba(0, 0, 0, 0)')
  gCtx.fillStyle = vert
  gCtx.fillRect(0, 0, drawW, spec.height)
  gCtx.restore()

  ctx.drawImage(gutterCanvas, drawX, spec.top, drawW, spec.height)
}

/** 将当前活章节 DOM 中的指定半页光栅化到半宽 Canvas（正向文字、图片、高亮、暖底与页码） */
export function rasterizeSpreadHalf(options: HalfPageRasterOptions): HTMLCanvasElement | null {
  const {
    host,
    view,
    side,
    width,
    height,
    bookLeft,
    bookRight,
    theme,
    latinFont = 'literata',
    visibleRange,
    folioText,
    spreadTop,
    spreadHeight
  } = options
  const contents = view.renderer?.getContents?.() ?? []
  const doc = contents[0]?.doc ?? view.renderer?.document
  const win = doc?.defaultView
  const frameEl = win?.frameElement as HTMLElement | null
  if (!doc?.body || !win || !frameEl || width < 40 || height < 40) return null

  const left = Number.isFinite(bookLeft) ? Math.max(0, bookLeft as number) : 0
  const right = Number.isFinite(bookRight) ? Math.min(width, bookRight as number) : width
  const spreadW = right - left >= 40 ? right - left : width
  const baseLeft = right - left >= 40 ? left : 0
  const halfW = spreadW * 0.5
  const center = baseLeft + halfW
  const xMin = side === 'left' ? baseLeft : center
  const xMax = side === 'left' ? center : baseLeft + spreadW

  const dpr = Math.min(window.devicePixelRatio || 1, 2.5)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(halfW * dpr))
  canvas.height = Math.max(1, Math.round(height * dpr))
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  ctx.save()
  ctx.scale(dpr, dpr)

  // 1. 纸底色 + 舞台顶部暖黄微光
  ctx.fillStyle = PAGE_BG_BY_THEME[theme] ?? PAGE_BG_BY_THEME.light
  ctx.fillRect(0, 0, halfW, height)

  const warmGlow = ctx.createRadialGradient(
    side === 'left' ? halfW : 0,
    -height * 0.1,
    0,
    side === 'left' ? halfW : 0,
    -height * 0.1,
    Math.max(width, height) * 0.65
  )
  warmGlow.addColorStop(0, 'rgba(217, 164, 65, 0.05)')
  warmGlow.addColorStop(1, 'rgba(217, 164, 65, 0)')
  ctx.fillStyle = warmGlow
  ctx.fillRect(0, 0, halfW, height)

  // 2. 块级/插画/高亮/可见文本统一绘制
  paintDomIntoCanvas(ctx, {
    host,
    view,
    xMin,
    xMax,
    yMin: 0,
    yMax: height,
    translateX: xMin,
    theme,
    latinFont,
    visibleRange
  })

  // 6. 中缝折痕渐变与页码
  paintSpreadGutter(ctx, {
    theme,
    stageWidth: width,
    stageHeight: height,
    spreadTop,
    spreadHeight,
    mode: side,
    halfWidth: halfW,
    dpr
  })

  if (folioText) {
    const folioY =
      typeof spreadTop === 'number' && typeof spreadHeight === 'number' && spreadHeight > 0
        ? spreadTop + spreadHeight + 17
        : height - 16
    ctx.font = "600 10px 'Source Han Serif SC', Georgia, serif"
    ctx.fillStyle = FOLIO_COLOR_BY_THEME[theme] ?? FOLIO_COLOR_BY_THEME.light
    ctx.textAlign = 'center'
    ctx.textBaseline = 'alphabetic'
    ctx.fillText(folioText, halfW * 0.5, Math.min(height - 6, folioY))
  }

  ctx.restore()
  return canvas
}

/**
 * 把当前活 DOM 的整块正文区光栅化成与舞台同尺寸的 Canvas（一次覆盖全宽）。
 *
 * 与 rasterizeSpreadHalf 的区别：不只画半页，而是完整复刻 `.reader__stage` 上看到的一切——
 * 纸底色、顶部暖光、正文/插画/高亮、双页中缝、左右页码。用途：连点连翻时第二张及之后的
 * 纸页取纹理。覆盖层在场时 capturePage 会把动画帧截进去，而读取活 DOM 不受覆盖层影响，
 * 所以连翻只能走这条路。
 */
export function rasterizePageSurface(options: PageSurfaceRasterOptions): HTMLCanvasElement | null {
  const {
    host,
    view,
    width,
    height,
    theme,
    latinFont = 'literata',
    visibleRange,
    columns = 2,
    folioText,
    pageWidth,
    spreadTop,
    spreadHeight
  } = options
  const contents = view.renderer?.getContents?.() ?? []
  const doc = contents[0]?.doc ?? view.renderer?.document
  const win = doc?.defaultView
  const frameEl = win?.frameElement as HTMLElement | null
  if (!doc?.body || !win || !frameEl || width < 40 || height < 40) return null

  const dpr = Math.min(window.devicePixelRatio || 1, 2.5)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * dpr))
  canvas.height = Math.max(1, Math.round(height * dpr))
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  ctx.save()
  ctx.scale(dpr, dpr)

  // 1. 纸底色 + 舞台顶部暖黄微光（与 .reader__stage 的背景一致）
  ctx.fillStyle = PAGE_BG_BY_THEME[theme] ?? PAGE_BG_BY_THEME.light
  ctx.fillRect(0, 0, width, height)
  const warmGlow = ctx.createRadialGradient(
    width * 0.5,
    -height * 0.1,
    0,
    width * 0.5,
    -height * 0.1,
    Math.max(width, height) * 0.65
  )
  warmGlow.addColorStop(0, 'rgba(217, 164, 65, 0.05)')
  warmGlow.addColorStop(1, 'rgba(217, 164, 65, 0)')
  ctx.fillStyle = warmGlow
  ctx.fillRect(0, 0, width, height)

  // 2. 正文/插画/高亮：一次覆盖全宽
  paintDomIntoCanvas(ctx, {
    host,
    view,
    xMin: 0,
    xMax: width,
    yMin: 0,
    yMax: height,
    translateX: 0,
    theme,
    latinFont,
    visibleRange
  })

  // 3. 双页摊开时的中缝折痕（与 .reader__spread-gutter 完全一致）
  if (columns === 2) {
    paintSpreadGutter(ctx, {
      theme,
      stageWidth: width,
      stageHeight: height,
      spreadTop,
      spreadHeight,
      mode: 'full',
      dpr
    })
  }

  // 4. 页码：与 .reader__folio 的定位一致（双页贴各自页心，单页居中）
  const folioY =
    typeof spreadTop === 'number' && typeof spreadHeight === 'number' && spreadHeight > 0
      ? spreadTop + spreadHeight + 17
      : height - 16
  ctx.font = "600 10px 'Source Han Serif SC', Georgia, serif"
  ctx.fillStyle = FOLIO_COLOR_BY_THEME[theme] ?? FOLIO_COLOR_BY_THEME.light
  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  const y = Math.min(height - 6, folioY)
  if (columns === 2) {
    const halfPage = pageWidth && pageWidth > 0 ? pageWidth : width * 0.5
    if (folioText?.left) ctx.fillText(folioText.left, width * 0.5 - halfPage * 0.5, y)
    if (folioText?.right) ctx.fillText(folioText.right, width * 0.5 + halfPage * 0.5, y)
  } else if (folioText?.left) {
    ctx.fillText(folioText.left, width * 0.5, y)
  }

  ctx.restore()
  return canvas
}
