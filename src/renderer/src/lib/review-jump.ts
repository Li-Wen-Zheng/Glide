import type { CardKind } from '@core/types'

/**
 * 复习卡片「回书中原位」跳转描述（可优化项 #9）。
 *
 * 从复习队列或「全部卡片」详情点开后，直接定位到书内 CFI 并用原生语境精准高亮命中词/句。
 */
export interface ReviewJumpTarget {
  bookId: string
  cfi: string
  surface: string
  kind: CardKind
  context: string
  hitStart?: number
  hitEnd?: number
  chapterLabel?: string
  returnToReview?: boolean
}
