/**
 * 判断键盘事件落点是否处于可编辑或交互控件上，避免全局快捷键误触。
 */
export function isInteractiveInputFocused(
  target: EventTarget | null,
  options: { includeButtons?: boolean } = {}
): boolean {
  const el = target as HTMLElement | null
  if (!el) return false
  const tag = el.tagName
  if (el.isContentEditable || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true
  }
  return Boolean(options.includeButtons && (tag === 'BUTTON' || tag === 'A'))
}
