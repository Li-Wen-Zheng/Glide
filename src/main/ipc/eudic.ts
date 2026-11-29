import { ipcMain } from 'electron'
import type { EudicInfo, EudicOpenResult } from '@core/types'
import { detectEudic, openInEudic } from '../services/eudic'

/**
 * 欧路词典联动的 IPC。
 * 渲染进程只知道「探测」和「查这个词」两件事，路径/注册表细节全留在主进程。
 */
export function registerEudicIpc(): void {
  // 第二个参数是可选的 force：设置页点「重新检测」时绕过主进程缓存
  ipcMain.handle('eudic:detect', (_e, force?: unknown): Promise<EudicInfo> => {
    return detectEudic(force === true)
  })

  ipcMain.handle('eudic:open', (_e, word: string): Promise<EudicOpenResult> => {
    return openInEudic(typeof word === 'string' ? word : '')
  })
}
