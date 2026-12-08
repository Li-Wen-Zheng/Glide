/**
 * 书籍章节进度标记与滑块刻度计算（纯逻辑，不依赖 DOM / Electron / Vite 资源内联）。
 */
export interface ChapterMarker {
  fraction: number
  label: string
}

/** 根据进度百分比（0..1）查找所处章节标题；无匹配返回空串 */
export function chapterAtFraction(markers: readonly ChapterMarker[], fraction: number): string {
  if (!markers.length || !Number.isFinite(fraction)) return ''
  const target = Math.max(0, Math.min(1, fraction)) + 0.002
  let matched = ''
  for (const marker of markers) {
    if (marker.fraction <= target) matched = marker.label
    else break
  }
  return matched
}

/** 从章节标记中筛出进度条上清晰可辨的刻度点（过滤首尾与过密项） */
export function visibleSliderTicks(
  markers: readonly ChapterMarker[],
  maxTicks = 36,
  minGap = 0.016
): number[] {
  if (!markers.length) return []
  const raw = markers
    .map((m) => m.fraction)
    .filter((f) => f > 0.015 && f < 0.985)
  const ticks: number[] = []
  let last = 0
  for (const f of raw) {
    if (f - last >= minGap) {
      ticks.push(f)
      last = f
    }
  }
  if (ticks.length <= maxTicks) return ticks
  const step = Math.ceil(ticks.length / maxTicks)
  return ticks.filter((_, i) => i % step === 0)
}
