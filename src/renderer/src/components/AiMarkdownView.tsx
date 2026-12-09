/**
 * AI 解释 Markdown 渲染视图（AiPanel 首轮/追问与 DictInlineAiSection 共用）。
 *
 * 相比裸 <ReactMarkdown> 增加两项学习联动能力：
 * 1. 解释流式完成后，自动识别列表里的英文词 / 固定搭配条目，在行尾挂载轻量的「+ 复习」按钮，
 *    点击即可把该词条与提取出的简明释义加入复习，并自动联动匹配原文中对应的那一句；
 * 2. 在解释正文中拖选任意英文单词或词组时，在选区旁浮出「加入复习 / 查词」小条，
 *    同样自动定位文章原句（主窗口与独立伴读窗均可直接使用）。
 */
import {
  Children,
  isValidElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode
} from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  cleanAiTerm,
  isAddableEnglishTerm,
  parseAiListTerm,
  resolveSourceSentenceForTerm
} from '@core/ai/terms'
import { markdownForDisplay } from '../lib/use-ai-explain'
import { Icon } from './Icon'

export interface AiReviewTermRequest {
  term: string
  gloss: string
  sentence: string
  hitStart: number
  hitEnd: number
  cfi: string | null
  contextBefore?: string
  contextAfter?: string
}

export interface AiLookupAnchor {
  x: number
  y: number
}

interface AiMarkdownViewProps {
  content: string
  streaming: boolean
  /** 本次 AI 查询对应的文章原文（单句或多句段落），用于自动定位词条出自哪一句 */
  sourceText: string
  cfi?: string | null
  contextBefore?: string
  contextAfter?: string
  onAddTermToReview?: (req: AiReviewTermRequest) => void
  onLookupTerm?: (word: string, sentence: string, anchor?: AiLookupAnchor) => void
}

interface SelectionPillState {
  term: string
  left: number
  top: number
  below: boolean
  clientX: number
  clientY: number
}

/** 提取 <li> 自身直接文本（跳过嵌套的 <ul> / <ol> 子列表，避免把子项拼到父项上） */
function extractOwnLiText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractOwnLiText).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) {
    if (node.type === 'ul' || node.type === 'ol') return ''
    return extractOwnLiText(node.props.children)
  }
  return ''
}

export default function AiMarkdownView({
  content,
  streaming,
  sourceText,
  cfi = null,
  contextBefore,
  contextAfter,
  onAddTermToReview,
  onLookupTerm
}: AiMarkdownViewProps): React.JSX.Element {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const [addedKeys, setAddedKeys] = useState<Set<string>>(() => new Set())
  const [selectionPill, setSelectionPill] = useState<SelectionPillState | null>(null)

  // 换了原文或内容重置时，清空本张卡片的临时「已加」标记与选区浮条
  useEffect(() => {
    setAddedKeys(new Set())
    setSelectionPill(null)
  }, [sourceText])

  useEffect(() => {
    if (streaming) setSelectionPill(null)
  }, [streaming])

  const triggerAddTerm = useCallback(
    (rawTerm: string, gloss: string): void => {
      if (!onAddTermToReview) return
      const term = cleanAiTerm(rawTerm)
      if (!term) return
      const resolved = resolveSourceSentenceForTerm(term, sourceText, {
        contextBefore,
        contextAfter
      })
      onAddTermToReview({
        term,
        gloss,
        sentence: resolved.sentence,
        hitStart: resolved.hitStart,
        hitEnd: resolved.hitEnd,
        cfi,
        contextBefore,
        contextAfter
      })
      const key = term.toLowerCase()
      setAddedKeys((prev) => {
        if (prev.has(key)) return prev
        const next = new Set(prev)
        next.add(key)
        return next
      })
    },
    [onAddTermToReview, sourceText, contextBefore, contextAfter, cfi]
  )

  const triggerLookupTerm = useCallback(
    (rawTerm: string, anchor?: AiLookupAnchor): void => {
      if (!onLookupTerm) return
      const term = cleanAiTerm(rawTerm)
      if (!term) return
      const resolved = resolveSourceSentenceForTerm(term, sourceText, {
        contextBefore,
        contextAfter
      })
      onLookupTerm(term, resolved.sentence, anchor)
    },
    [onLookupTerm, sourceText, contextBefore, contextAfter]
  )

  // 监听解释区内拖选英文单词/词组：抬起鼠标时浮出极简「加入复习 / 查词」操作条
  const handleMouseUp = useCallback(() => {
    if (streaming || (!onAddTermToReview && !onLookupTerm)) {
      setSelectionPill(null)
      return
    }
    const wrap = wrapRef.current
    const sel = window.getSelection()
    if (!wrap || !sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelectionPill(null)
      return
    }
    const range = sel.getRangeAt(0)
    if (!wrap.contains(range.commonAncestorContainer)) {
      setSelectionPill(null)
      return
    }
    const rawText = sel.toString()
    if (!isAddableEnglishTerm(rawText)) {
      setSelectionPill(null)
      return
    }
    const term = cleanAiTerm(rawText)
    const rect = range.getBoundingClientRect()
    const wrapRect = wrap.getBoundingClientRect()
    if (!rect.width && !rect.height) {
      setSelectionPill(null)
      return
    }
    const centerX = rect.left - wrapRect.left + rect.width / 2
    const topY = rect.top - wrapRect.top
    const below = topY < 32
    const clampedLeft = Math.max(72, Math.min(Math.max(72, wrapRect.width - 72), centerX))
    setSelectionPill({
      term,
      left: Math.round(clampedLeft),
      top: Math.round(below ? rect.bottom - wrapRect.top : topY),
      below,
      clientX: Math.round(rect.left + rect.width / 2),
      clientY: Math.round(rect.bottom)
    })
  }, [streaming, onAddTermToReview, onLookupTerm])

  useEffect(() => {
    if (!selectionPill) return
    const dismiss = (): void => setSelectionPill(null)
    const onSelectionChange = (): void => {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed) setSelectionPill(null)
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        window.getSelection()?.removeAllRanges()
        setSelectionPill(null)
      }
    }
    document.addEventListener('selectionchange', onSelectionChange)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('scroll', dismiss, true)
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('scroll', dismiss, true)
    }
  }, [selectionPill])

  const components = useMemo(() => {
    if (streaming || !onAddTermToReview) return undefined

    const ListItem = ({
      children,
      ...rest
    }: ComponentPropsWithoutRef<'li'>): React.JSX.Element => {
      const ownText = extractOwnLiText(children)
      const parsed = parseAiListTerm(ownText)
      if (!parsed) {
        return <li {...rest}>{children}</li>
      }

      const added = addedKeys.has(parsed.term.toLowerCase())
      const actionBtn = (
        <button
          type="button"
          className={`ai-term-add${added ? ' is-added' : ''}`}
          data-ai-term={parsed.term}
          onMouseDown={(e) => {
            e.preventDefault()
            e.stopPropagation()
          }}
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            triggerAddTerm(parsed.term, parsed.gloss)
          }}
          title={
            added
              ? `已触发加入复习：${parsed.term}（再次点击可重新加入或编辑）`
              : `将「${parsed.term}」加入复习（自动联动文章原句）`
          }
          aria-label={`将 ${parsed.term} 加入复习`}
        >
          <Icon name={added ? 'check' : 'plus'} size={10} />
          <span>{added ? '已加' : '复习'}</span>
        </button>
      )

      // 若 <li> 内带有嵌套 <ul> / <ol>，把按钮插在子列表之前，贴着当前词条行尾
      const childList = Children.toArray(children)
      const nestedIndex = childList.findIndex(
        (child) => isValidElement(child) && (child.type === 'ul' || child.type === 'ol')
      )

      if (nestedIndex >= 0) {
        return (
          <li {...rest} className="ai-markdown__term-li">
            {childList.slice(0, nestedIndex)}
            {actionBtn}
            {childList.slice(nestedIndex)}
          </li>
        )
      }

      return (
        <li {...rest} className="ai-markdown__term-li">
          {children}
          {actionBtn}
        </li>
      )
    }

    return { li: ListItem }
  }, [streaming, onAddTermToReview, addedKeys, triggerAddTerm])

  return (
    <div
      ref={wrapRef}
      className="ai-markdown"
      onMouseUp={handleMouseUp}
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {markdownForDisplay(content, streaming)}
      </ReactMarkdown>
      {streaming && <span className="ai-caret" />}

      {selectionPill && !streaming && (
        <div
          className={`ai-selection-bar${selectionPill.below ? ' ai-selection-bar--below' : ''}`}
          role="toolbar"
          aria-label="选中词条操作"
          style={{
            left: `${selectionPill.left}px`,
            top: `${selectionPill.top}px`
          }}
          onMouseDown={(e) => {
            e.preventDefault()
            e.stopPropagation()
          }}
        >
          {onAddTermToReview && (
            <button
              type="button"
              className="ai-selection-bar__btn ai-selection-bar__btn--primary"
              onClick={() => {
                triggerAddTerm(selectionPill.term, '')
                window.getSelection()?.removeAllRanges()
                setSelectionPill(null)
              }}
              title={`将「${selectionPill.term}」加入复习（自动联动文章原句）`}
            >
              <Icon name="plus" size={11} />
              加入复习
            </button>
          )}
          {onLookupTerm && (
            <button
              type="button"
              className="ai-selection-bar__btn"
              onClick={() => {
                triggerLookupTerm(selectionPill.term, {
                  x: selectionPill.clientX,
                  y: selectionPill.clientY
                })
                window.getSelection()?.removeAllRanges()
                setSelectionPill(null)
              }}
              title={`查词：${selectionPill.term}`}
            >
              <Icon name="dict" size={11} />
              查词
            </button>
          )}
        </div>
      )}
    </div>
  )
}
