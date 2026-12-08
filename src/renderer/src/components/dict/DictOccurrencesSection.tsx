/**
 * 查词浮窗内的「本书出现 N 次」与出现位置列表。
 * 索引订阅与展开状态局部收敛在本组件内部，索引逐章增量就绪时不再连带重渲染整张 DictPanel。
 */
import { useEffect, useState } from 'react'
import { Icon } from '../Icon'
import { MAX_OCCURRENCES } from '../../lib/dict-occurrences'
import type { BookOccurrences, DictOccurrence, OccurrencePosition } from '../../lib/dict-occurrences'

interface DictOccurrencesSectionProps {
  occurrences: BookOccurrences
  occQuery: string
  position?: OccurrencePosition | null
  jumped: boolean
  onJump?: (occurrence: DictOccurrence) => void
  onReturn?: () => void
}

export default function DictOccurrencesSection({
  occurrences,
  occQuery,
  position,
  jumped,
  onJump,
  onReturn
}: DictOccurrencesSectionProps): React.JSX.Element {
  const [occOpen, setOccOpen] = useState(false)
  const [, setOccTick] = useState(0)

  useEffect(() => {
    return occurrences.subscribe(() => setOccTick((tick) => tick + 1))
  }, [occurrences])

  const occReady = occurrences.ready
  const occProgress = occurrences.progress
  const occCount = occReady && occQuery ? occurrences.count(occQuery) : 0
  const occAfterCount =
    occReady && occQuery && position ? occurrences.countAfter(occQuery, position) : null
  const occTier: 'hub' | 'transient' | null =
    occAfterCount === null || occCount === 0
      ? null
      : occAfterCount >= 3 || (occAfterCount >= 2 && occCount >= 4)
        ? 'hub'
        : occAfterCount === 0
          ? 'transient'
          : null
  const occList = occReady && occOpen && occQuery ? occurrences.list(occQuery) : []

  return (
    <section className="dict-panel__occ" aria-label="本书出现位置">
      <button
        className={`dict-panel__occ-toggle${occOpen ? ' is-open' : ''}`}
        onClick={() => {
          if (occReady && occCount > 0) setOccOpen((open) => !open)
        }}
        disabled={!occReady || occCount === 0}
        title={
          !occReady
            ? '正在统计这本书'
            : occCount > 0
              ? occOpen
                ? '收起出现位置'
                : '展开全部出现位置'
              : '这本书里没有出现这个词'
        }
      >
        <span className="dict-panel__occ-icon">
          <Icon name="search" size={12} />
        </span>
        <span className="dict-panel__occ-main">
          <span className="dict-panel__occ-label">
            {occReady ? `本书出现 ${occCount} 次` : '统计中…'}
          </span>
          {occReady && occCount > 0 && occAfterCount !== null && (
            <span className="dict-panel__occ-after">
              {occAfterCount > 0 ? `· 后续还会出现 ${occAfterCount} 次` : '· 本书后续不再出现'}
            </span>
          )}
        </span>
        {occReady && occTier && (
          <span
            className={`dict-panel__occ-tier is-${occTier}`}
            data-occ-tier={occTier}
            title={
              occTier === 'hub'
                ? '本书后文还将高频复现，值得重点收入复习'
                : '后续不再出现，可按需轻量了解'
            }
          >
            {occTier === 'hub' ? '枢纽词' : '过客词'}
          </span>
        )}
        {!occReady && occProgress && occProgress.total > 0 && (
          <span className="dict-panel__occ-progress">
            {occProgress.done}/{occProgress.total} 章
          </span>
        )}
        {occReady && occCount > 0 && (
          <span className="dict-panel__occ-caret" aria-hidden="true">
            ▸
          </span>
        )}
      </button>

      {occReady && occCount > 0 && (
        <div
          className={`dict-panel__collapse${occOpen ? ' is-open' : ''}`}
          aria-hidden={!occOpen}
          inert={!occOpen}
        >
          <div className="dict-panel__collapse-inner">
            {occCount > MAX_OCCURRENCES && (
              <p className="dict-panel__hint">
                共 {occCount} 处，只列出前 {MAX_OCCURRENCES} 处
              </p>
            )}
            <div className="dict-panel__occ-list">
              {occList.map((occ, index) => (
                <button
                  key={`${occ.section}:${occ.block}:${occ.start}:${index}`}
                  className="dict-panel__occ-item"
                  onClick={() => onJump?.(occ)}
                  disabled={!onJump}
                  title={`跳到${occ.chapterLabel}`}
                >
                  <span className="dict-panel__occ-chapter">{occ.chapterLabel}</span>
                  <span className="dict-panel__occ-text">
                    {occ.excerpt.slice(0, occ.excerptStart)}
                    <mark className="dict-panel__occ-hit">
                      {occ.excerpt.slice(occ.excerptStart, occ.excerptEnd)}
                    </mark>
                    {occ.excerpt.slice(occ.excerptEnd)}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {jumped && onReturn && (
        <button className="dict-panel__occ-return" onClick={onReturn}>
          回到原处（Esc）
        </button>
      )}
    </section>
  )
}
