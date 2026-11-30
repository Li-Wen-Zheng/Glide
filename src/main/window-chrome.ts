/**
 * Windows 上的窗口 chrome：隐藏系统标题栏，只留右上角三个原生按钮。
 *
 * 为什么不直接把系统标题栏染色：Windows 按系统的「应用模式」给标题栏上色，
 * 深色模式下就是一条纯黑条，压在米白纸面上非常跳。这里改用透明的
 * Window Controls Overlay（WCO）：纸色背景一直铺到窗口最顶端，
 * 只剩 − □ × 三个符号漂在纸面上，等于「标题栏消失」。
 *
 * 符号颜色必须跟着底下那层纸走：夜间阅读时纸是深色，深墨符号会看不见，
 * 所以渲染层切到夜间主题时会通过 IPC 把 tone 换成 light。
 */

/** 顶部预留高度（px）。CSS 那边用 env(titlebar-area-height) 取同一个值。 */
export const TITLEBAR_HEIGHT = 36

/** 透明：原生按钮底下不留底色，背景由页面自己画 */
const OVERLAY_BACKGROUND = 'rgba(0, 0, 0, 0)'

import type { TitleBarOverlay } from 'electron'

/** 和 global.css 的 --ink / 夜间 --reader-ink 对齐 */
const SYMBOL_COLOR = {
  light: '#20242e',
  dark: '#d9d2c4'
} as const

export type TitleBarTone = keyof typeof SYMBOL_COLOR

export const titleBarOverlay = (tone: TitleBarTone): TitleBarOverlay => ({
  color: OVERLAY_BACKGROUND,
  symbolColor: SYMBOL_COLOR[tone],
  height: TITLEBAR_HEIGHT
})

/** 只有 Windows 走隐藏标题栏；macOS/Linux 保持系统默认，别顺手改掉 */
export const usesCustomChrome = process.platform === 'win32'
