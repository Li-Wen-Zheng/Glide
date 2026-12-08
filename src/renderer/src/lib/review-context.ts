/**
 * 把原句切成「前 / 目标词 / 后」三段。
 *
 * 复习卡与「全部卡片」总览共用这一份：
 *   - 偏移优先用建卡时存下的 hitStart/hitEnd（建卡时算的，最准）；
 *   - 旧卡、导入卡没有偏移（0/0）时，在句子里找 surface。
 * 找不到就整句照常显示、不加粗，绝不因为定位失败少显示字。
 *
 * 入参只要这五个字段：复习卡（ReviewCard）与总览行（CardCatalogCard）都满足。
 */
export interface SplitContextInput {
  context: string
  surface: string
  hitStart: number
  hitEnd: number
}

export interface ContextParts {
  before: string
  /** null = 原句里没定位到目标词，整句照常显示但不加粗 */
  hit: string | null
  after: string
}

export function splitContext(card: SplitContextInput): ContextParts {
  const context = card.context ?? ''
  const start = card.hitStart
  const end = card.hitEnd
  const validRange =
    Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end > start && end <= context.length
  if (validRange) {
    return {
      before: context.slice(0, start),
      hit: context.slice(start, end),
      after: context.slice(end)
    }
  }
  const surface = (card.surface ?? '').trim()
  if (surface) {
    const index = context.toLowerCase().indexOf(surface.toLowerCase())
    if (index >= 0) {
      return {
        before: context.slice(0, index),
        hit: context.slice(index, index + surface.length),
        after: context.slice(index + surface.length)
      }
    }
  }
  return { before: context, hit: null, after: '' }
}
