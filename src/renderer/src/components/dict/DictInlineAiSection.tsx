/**
 * 查词弹窗内嵌的「问 AI（此处意思）」流式输出块，单独成组件使流式字块刷新只重绘该区块。
 */
import type { RefObject } from 'react'
import { Icon } from '../Icon'
import AiMarkdownView, { type AiLookupAnchor, type AiReviewTermRequest } from '../AiMarkdownView'
import type { useAiExplain } from '../../lib/use-ai-explain'

interface DictInlineAiSectionProps {
  sectionRef: RefObject<HTMLElement | null>
  ai: ReturnType<typeof useAiExplain>
  copied: boolean
  sourceText: string
  cfi?: string | null
  contextBefore?: string
  contextAfter?: string
  onAddTermToReview?: (req: AiReviewTermRequest) => void
  onLookupTerm?: (word: string, sentence: string, anchor?: AiLookupAnchor) => void
  onStop: () => void
  onRetry: () => void
  onCopy: () => void
  onOpenSettings?: () => void
}

export default function DictInlineAiSection({
  sectionRef,
  ai,
  copied,
  sourceText,
  cfi,
  contextBefore,
  contextAfter,
  onAddTermToReview,
  onLookupTerm,
  onStop,
  onRetry,
  onCopy,
  onOpenSettings
}: DictInlineAiSectionProps): React.JSX.Element {
  return (
    <section
      ref={sectionRef}
      className="dict-panel__ai modal__panel-enter"
      aria-label="AI 此处意思"
      aria-live="polite"
    >
      <div className="dict-panel__ai-head">
        <span className="dict-panel__ai-title">
          <Icon name="sparkles" size={12} />
          AI 此处意思
        </span>
        {ai.meta.model && <span className="dict-panel__ai-model">{ai.meta.model}</span>}
        <div className="dict-panel__ai-tools">
          {ai.busy ? (
            <button className="dict-panel__ai-tool" onClick={onStop}>
              停止
            </button>
          ) : (
            <>
              <button className="dict-panel__ai-tool" onClick={onRetry}>
                重新生成
              </button>
              <button className="dict-panel__ai-tool" onClick={onCopy} disabled={!ai.content}>
                {copied ? '已复制' : '复制'}
              </button>
            </>
          )}
        </div>
      </div>

      {ai.phase === 'error' ? (
        <div className="ai-error">
          <p className="ai-error__title">解释失败</p>
          <p className="ai-error__message">{ai.error}</p>
          <div className="ai-error__actions">
            {(ai.error?.includes('API Key') ||
              /HTTP (400|401|402|403|404)/.test(ai.error ?? '')) &&
              onOpenSettings && (
                <button className="btn btn--small" onClick={onOpenSettings}>
                  {ai.error?.includes('API Key') ? '去设置 Key' : '去模型设置'}
                </button>
              )}
            <button className="btn btn--small" onClick={onRetry}>
              重试
            </button>
          </div>
        </div>
      ) : (
        <>
          {(ai.phase === 'preparing' || ai.phase === 'reasoning') && !ai.content && (
            <div className="ai-thinking">
              <span className="ai-thinking__orb" aria-hidden="true">
                <Icon name="sparkles" size={13} />
              </span>
              <span className="ai-thinking__label">
                {ai.phase === 'reasoning'
                  ? `模型正在分析${ai.reasoningChars ? `（已生成 ${ai.reasoningChars} 字思考）` : ''}…`
                  : '正在发送…'}
              </span>
              <span className="ai-thinking__dots" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
            </div>
          )}

          {ai.content && (
            <AiMarkdownView
              content={ai.content}
              streaming={ai.phase === 'streaming'}
              sourceText={sourceText}
              cfi={cfi}
              contextBefore={contextBefore}
              contextAfter={contextAfter}
              onAddTermToReview={onAddTermToReview}
              onLookupTerm={onLookupTerm}
            />
          )}

          {(ai.meta.fromCache ||
            typeof ai.meta.latencyMs === 'number' ||
            ai.meta.outputTokens ||
            ai.meta.aborted) && (
            <p className="dict-panel__ai-meta">
              {ai.meta.fromCache && '来自缓存 · '}
              {typeof ai.meta.latencyMs === 'number' &&
                !ai.meta.fromCache &&
                `${(ai.meta.latencyMs / 1000).toFixed(1)}s · `}
              {ai.meta.outputTokens ? `${ai.meta.outputTokens} tokens` : ''}
              {ai.meta.aborted ? ' · 已取消' : ''}
            </p>
          )}
        </>
      )}
    </section>
  )
}
