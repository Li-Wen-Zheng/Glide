import { BrowserWindow, ipcMain } from 'electron'
import type { CaptureRect } from '@core/types'

/**
 * 翻页动画的截图入口。
 *
 * 只在渲染进程请求时截当前窗口的阅读舞台（不含顶栏/底栏），
 * 返回 PNG 字节。窗口最小化、被隐藏、截图空帧或超时都返回 null，
 * 渲染端会自己退回纯 CSS 纸页动画——翻页不能因为截图失败而卡住。
 */
const CAPTURE_TIMEOUT_MS = 300

function clampRect(input: CaptureRect, width: number, height: number): CaptureRect | null {
  if (!input || ![input.x, input.y, input.width, input.height].every(Number.isFinite)) return null
  const x = Math.max(0, Math.min(width - 1, Math.round(input.x)))
  const y = Math.max(0, Math.min(height - 1, Math.round(input.y)))
  const w = Math.max(0, Math.min(width - x, Math.round(input.width)))
  const h = Math.max(0, Math.min(height - y, Math.round(input.height)))
  if (w < 8 || h < 8) return null
  return { x, y, width: w, height: h }
}

export function registerReaderIpc(): void {
  ipcMain.handle('reader:capture-page', async (event, input: CaptureRect) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed() || win.isMinimized() || !win.isVisible()) return null
    if (event.sender.isDestroyed()) return null

    const [width, height] = win.getContentSize()
    const rect = clampRect(input, width, height)
    if (!rect) return null

    try {
      const image = await Promise.race([
        win.webContents.capturePage(rect),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), CAPTURE_TIMEOUT_MS))
      ])
      if (!image || image.isEmpty()) return null
      return image.toPNG()
    } catch {
      // 窗口被遮挡、GPU 直通或驱动不给面子：交给渲染端降级
      return null
    }
  })
}
