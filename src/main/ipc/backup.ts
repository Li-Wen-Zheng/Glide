import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import type { OpenDialogOptions, SaveDialogOptions } from 'electron'
import type { AutoBackupConfig, BackupCreateResult, BackupInspectResult } from '@core/types'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  createBackup,
  defaultBackupFileName,
  getAutoBackupConfig,
  inspectBackup,
  lastBackupDir,
  rememberBackupDir,
  restoreBackup,
  runAutoBackup,
  saveAutoBackupConfig
} from '../services/backup'
import { allowsExplicitPaths } from '../paths'
import log from '../logger'
import { errorMessage } from '../utils/errors'

/**
 * 备份 / 恢复的 IPC。
 *
 * 正常入口（saveTarget / openPath 都不传）会先弹 Windows 原生保存 / 打开对话框；
 * 显式传路径只给 `scripts/backup-smoke.mjs` 用——原生对话框没法被 CDP 驱动，
 * 而冒烟测试要跑真实的打包、校验、恢复流程。渲染层的主入口永远不传路径。
 *
 * 显式路径默认一律忽略（见 paths.ts 的 allowsExplicitPaths）：渲染层能写任意文件、
 * 或拿任意 zip 覆盖整个书库，是 XSS 之后最省事的一条提权路径。
 */

/** 已经由对话框选出来、给用户看过预览、因而允许恢复的备份文件 */
const approvedRestorePaths = new Set<string>()

function parentWindow(event: Electron.IpcMainInvokeEvent): BrowserWindow | null {
  return BrowserWindow.fromWebContents(event.sender)
}

export function registerBackupIpc(): void {
  ipcMain.handle('backup:create', async (event, explicitPath?: unknown): Promise<BackupCreateResult> => {
    let target: string | null =
      allowsExplicitPaths() && typeof explicitPath === 'string' && explicitPath.trim()
        ? explicitPath
        : null
    if (!target) {
      const win = parentWindow(event)
      const lastDir = lastBackupDir()
      const options: SaveDialogOptions = {
        title: '保存 Glide 备份',
        buttonLabel: '备份',
        defaultPath: join(lastDir ?? app.getPath('documents'), defaultBackupFileName()),
        filters: [{ name: 'Glide 备份', extensions: ['zip'] }],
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
    let target: string | null =
      allowsExplicitPaths() && typeof explicitPath === 'string' && explicitPath.trim()
        ? explicitPath
        : null
    if (!target) {
      const win = parentWindow(event)
      const lastDir = lastBackupDir()
      const options: OpenDialogOptions = {
        title: '选择要恢复的 Glide 备份',
        buttonLabel: '打开备份',
        defaultPath: lastDir ?? undefined,
        filters: [{ name: 'Glide 备份', extensions: ['zip'] }],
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
      approvedRestorePaths.add(preview.path)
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
    // 只认刚刚由对话框选出来、用户看过预览的那一个：恢复会把整个书库换掉，
    // 路径不能由渲染层说了算。
    if (!approvedRestorePaths.has(path) && !allowsExplicitPaths()) {
      return { ok: false, error: '这个备份文件没有经过选择对话框确认' }
    }
    return restoreBackup(path)
  })

  ipcMain.handle('backup:get-auto-config', () => getAutoBackupConfig())

  ipcMain.handle('backup:save-auto-config', (_event, patch: Partial<AutoBackupConfig>) =>
    saveAutoBackupConfig(patch ?? {})
  )

  ipcMain.handle('backup:pick-auto-dir', async (event) => {
    const win = parentWindow(event)
    const current = getAutoBackupConfig()
    const options: OpenDialogOptions = {
      title: '选择自动备份目录',
      buttonLabel: '选择此目录',
      defaultPath: current.dir || lastBackupDir() || app.getPath('documents'),
      properties: ['openDirectory', 'createDirectory']
    }
    const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (picked.canceled || !picked.filePaths[0]) {
      return { canceled: true }
    }
    const dir = picked.filePaths[0]
    saveAutoBackupConfig({ dir })
    return { canceled: false, dir }
  })

  ipcMain.handle('backup:open-auto-dir', async () => {
    const cfg = getAutoBackupConfig()
    if (!cfg.dir) return
    try {
      mkdirSync(cfg.dir, { recursive: true })
    } catch {
      // 目录已存在或无权限时交由系统处理
    }
    await shell.openPath(cfg.dir)
  })

  ipcMain.handle('backup:run-auto-now', () => runAutoBackup(true))
}
