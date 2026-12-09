/**
 * 把原句切分为普通文本与目标词/固定搭配高亮片段序列（支持间隔搭配多段标亮，如 `keep ... from doing ...` 只标 `keep` 与 `from`）。
 *
 * 纯逻辑收敛在 `@core/ai/terms` 的 `splitContextSegments`，复习卡、「全部卡片」总览、分组专练与「加入复习」预览弹窗共用同一份。
 */
export {
  splitContextSegments,
  type ContextSegment,
  type SplitContextInput,
  type SplitContextResult
} from '@core/ai/terms'
