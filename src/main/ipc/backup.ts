import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import type { OpenDialogOptions, SaveDialogOptions } from 'electron'
import type { BackupCreateResult, BackupInspectResult } from '@core/types'
import { join } from 'node:path'
import {
  createBackup,
  defaultBackupFileName,
  inspectBackup,
  lastBackupDir,
  rememberBackupDir,
  restoreBackup
} from '../services/backup'
import log from '../logger'

/**
 * 备份 / 恢复的 IPC。
 *
 * 正常入口（saveTarget / openPath 都不传）会先弹 Windows 原生保存 / 打开对话框；
 * 显式传路径只给 `scripts/backup-smoke.mjs` 用——原生对话框没法被 CDP 驱动，
 * 而冒烟测试要跑真实的打包、校验、恢复流程。渲染层的主入口永远不传路径。
 */

function parentWindow(event: Electron.IpcMainInvokeEvent): BrowserWindow | null {
  return BrowserWindow.fromWebContents(event.sender)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function registerBackupIpc(): void {
  ipcMain.handle('backup:create', async (event, explicitPath?: unknown): Promise<BackupCreateResult> => {
    let target: string | null = typeof explicitPath === 'string' && explicitPath.trim() ? explicitPath : null
    if (!target) {
      const win = parentWindow(event)
      const lastDir = lastBackupDir()
      const options: SaveDialogOptions = {
        title: '保存 AYreader 备份',
        buttonLabel: '备份',
        defaultPath: join(lastDir ?? app.getPath('documents'), defaultBackupFileName()),
        filters: [{ name: 'AYreader 备份', extensions: ['zip'] }],
        properties: ['createDirectory', 'showOverwriteConfirmation']
      }
      const picked = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
      if (picked.canceled || !picked.filePath) return { canceled: true }
      target = picked.filePath
    }

    try {
      const summary = await createBackup(target)
      rememberBackupDir(summary.path)
      return { canceled: false, ...summary }
    } catch (error) {
      const message = errorMessage(error)
      log.warn('backup create failed', { target, message })
      return { canceled: false, error: message }
    }
  })

  ipcMain.handle('backup:inspect', async (event, explicitPath?: unknown): Promise<BackupInspectResult> => {
    let target: string | null = typeof explicitPath === 'string' && explicitPath.trim() ? explicitPath : null
    if (!target) {
      const win = parentWindow(event)
      const lastDir = lastBackupDir()
      const options: OpenDialogOptions = {
        title: '选择要恢复的 AYreader 备份',
        buttonLabel: '打开备份',
        defaultPath: lastDir ?? undefined,
        filters: [{ name: 'AYreader 备份', extensions: ['zip'] }],
        properties: ['openFile']
      }
      const picked = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options)
      if (picked.canceled || !picked.filePaths[0]) return { canceled: true }
      target = picked.filePaths[0]
    }

    try {
      const preview = await inspectBackup(target)
      rememberBackupDir(preview.path)
      return { canceled: false, preview }
    } catch (error) {
      const message = errorMessage(error)
      log.warn('backup inspect failed', { target, message })
      return { canceled: false, error: message }
    }
  })

  ipcMain.handle('backup:restore', async (_event, path: unknown) => {
    if (typeof path !== 'string' || !path.trim()) {
      return { ok: false, error: '没有指定备份文件' }
    }
    return restoreBackup(path)
  })
}
