/**
 * 设置页公共常量、枚举标签与格式化函数（无 JSX 状态副作用）。
 */
import type {
  HighlightColor,
  HighlightStyle,
  HoverBoldColor,
  HoverEffect,
  ReaderTheme,
  SelectionModifier,
  WordHitMode
} from '@core/types'

export const MODIFIERS: Array<{ key: SelectionModifier; label: string }> = [
  { key: 'Shift', label: 'Shift' },
  { key: 'Alt', label: 'Alt' },
  { key: 'Control', label: 'Ctrl' }
]

/** 全局主题三档；书库、设置页、阅读器共用 appearance store 里的同一个值 */
export const THEMES: Array<{ key: ReaderTheme; label: string }> = [
  { key: 'light', label: '白纸' },
  { key: 'sepia', label: '米黄' },
  { key: 'dark', label: '夜间' }
]

export const NOTE_STYLE_LABEL: Record<HighlightStyle, string> = {
  underline: '下划线',
  background: '背景色',
  wavy: '波浪线',
  dashed: '虚线下划线'
}

export const NOTE_COLOR_LABEL: Record<HighlightColor, string> = {
  amber: '琥珀',
  green: '绿',
  blue: '蓝',
  pink: '粉',
  purple: '紫',
  gray: '灰'
}

export const HOVER_EFFECT_LABEL: Record<HoverEffect, string> = {
  ink: '荧光底色',
  bold: '字体加粗变色',
  spotlight: '柔光聚光灯'
}

export const HOVER_BOLD_COLOR_LABEL: Record<HoverBoldColor, string> = {
  amber: '暖琥珀',
  contrast: '高对比',
  vermilion: '朱红批注'
}

export const WORD_HIT_MODE_LABEL: Record<WordHitMode, string> = {
  relaxed: '宽松（默认）',
  strict: '精准（仅放到单词上）'
}

/** 主进程没热更新时 IPC 可能永不返回；给个上限，别让设置页卡死 */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      window.setTimeout(() => reject(new Error('朗读接口超时：请完全退出应用再打开')), ms)
    })
  ])
}

/** 字节数给普通人看：一律按 1024 进，最多一位小数 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${unit === 0 || value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

export function formatBackupTime(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('zh-CN', { hour12: false })
}

export function formatCacheLimit(mb: number): string {
  return mb >= 1024 ? `${mb / 1024} GB` : `${mb} MB`
}

export function SettingsLoadingHint({ text }: { text: string }): React.JSX.Element {
  return <p className="settings-hint settings-hint--center">{text}</p>
}
