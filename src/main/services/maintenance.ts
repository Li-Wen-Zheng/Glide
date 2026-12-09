/**
 * 系统维护服务：运行环境信息、存储占用统计、可重建缓存清理、检查更新与导出脱敏诊断日志包。
 */

import { app, dialog, screen, type BrowserWindow } from 'electron'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import type {
  AppCacheTarget,
  AppInfo,
  AppStorageStats,
  AppUpdateCheckResult,
  DiagnosticsExportResult
} from '@core/types'
import { isNewerVersion } from '@core/semver'
import { SCHEMA_VERSION } from '../db/schema'
import {
  booksDir,
  coverCacheDir,
  coversDir,
  dataDir,
  dbFile,
  ttsCacheDir
} from '../paths'
import log from '../logger'
import { errorMessage } from '../utils/errors'

const GITHUB_LATEST_RELEASE_API = 'https://api.github.com/repos/Li-Wen-Zheng/Glide/releases/latest'
const GITHUB_RELEASES_PAGE = 'https://github.com/Li-Wen-Zheng/Glide/releases'
const MAX_DIAG_LOG_BYTES = 5 * 1024 * 1024

export function logsDir(): string {
  return join(dataDir(), 'logs')
}

export function getAppInfo(): AppInfo {
  return {
    version: app.getVersion(),
    electron: process.versions.electron ?? '',
    chromium: process.versions.chrome ?? '',
    node: process.versions.node ?? '',
    platform: `${process.platform} (${process.arch})`,
    dataDir: dataDir(),
    logsDir: logsDir()
  }
}

function fileSizeSafe(filePath: string): number {
  try {
    return statSync(filePath).size
  } catch {
    return 0
  }
}

function dirSizeSafe(dirPath: string): number {
  if (!existsSync(dirPath)) return 0
  let total = 0
  try {
    for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
      const full = join(dirPath, entry.name)
      if (entry.isDirectory()) {
        total += dirSizeSafe(full)
      } else if (entry.isFile()) {
        total += fileSizeSafe(full)
      }
    }
  } catch {
    // 忽略单个无法读取的条目
  }
  return total
}

export function getStorageStats(): AppStorageStats {
  const dbPath = dbFile()
  const dbBytes =
    fileSizeSafe(dbPath) + fileSizeSafe(`${dbPath}-wal`) + fileSizeSafe(`${dbPath}-shm`)
  const booksBytes = dirSizeSafe(booksDir())
  const coversBytes = dirSizeSafe(coversDir())
  const coverCacheBytes = dirSizeSafe(coverCacheDir())
  const ttsCacheBytes = dirSizeSafe(ttsCacheDir())
  const logsBytes = dirSizeSafe(logsDir())
  return {
    dbBytes,
    booksBytes,
    coversBytes,
    coverCacheBytes,
    ttsCacheBytes,
    logsBytes,
    totalBytes: dbBytes + booksBytes + coversBytes + coverCacheBytes + ttsCacheBytes + logsBytes
  }
}

function clearDirectoryFiles(dirPath: string): void {
  if (!existsSync(dirPath)) return
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const full = join(dirPath, entry.name)
    try {
      rmSync(full, { recursive: true, force: true })
    } catch {
      // 文件正在占用时跳过
    }
  }
}

export function clearCacheTarget(target: AppCacheTarget): AppStorageStats {
  if (target === 'covers') {
    clearDirectoryFiles(coverCacheDir())
  } else if (target === 'tts') {
    clearDirectoryFiles(ttsCacheDir())
  } else if (target === 'logs') {
    const dir = logsDir()
    if (existsSync(dir)) {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile()) continue
        const full = join(dir, entry.name)
        if (entry.name === 'main.log') {
          try {
            truncateSync(full, 0)
          } catch {
            // 正在写盘时忽略
          }
        } else {
          try {
            rmSync(full, { force: true })
          } catch {
            // 忽略占用文件
          }
        }
      }
    }
  }
  return getStorageStats()
}

export async function checkForAppUpdate(): Promise<AppUpdateCheckResult> {
  const currentVersion = app.getVersion()
  try {
    const response = await fetch(GITHUB_LATEST_RELEASE_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `Glide/${currentVersion}`
      },
      signal: AbortSignal.timeout(10_000)
    })

    if (response.status === 404) {
      return {
        ok: true,
        currentVersion,
        latestVersion: currentVersion,
        hasUpdate: false,
        releaseUrl: GITHUB_RELEASES_PAGE
      }
    }
    if (!response.ok) {
      return {
        ok: false,
        currentVersion,
        error: `检查更新失败（HTTP ${response.status}）`
      }
    }

    const payload = (await response.json()) as {
      tag_name?: unknown
      html_url?: unknown
      body?: unknown
      published_at?: unknown
    }
    const rawTag = typeof payload.tag_name === 'string' ? payload.tag_name.trim() : ''
    const latestVersion = rawTag.replace(/^v/i, '') || currentVersion
    const hasUpdate = isNewerVersion(latestVersion, currentVersion)
    const releaseUrl =
      typeof payload.html_url === 'string' && payload.html_url.startsWith('https://')
        ? payload.html_url
        : GITHUB_RELEASES_PAGE
    const releaseNotes =
      typeof payload.body === 'string' ? payload.body.trim().slice(0, 1200) : undefined
    const publishedAt =
      typeof payload.published_at === 'string' ? payload.published_at : undefined

    return {
      ok: true,
      currentVersion,
      latestVersion,
      hasUpdate,
      releaseUrl,
      releaseNotes,
      publishedAt
    }
  } catch (error) {
    const message = errorMessage(error)
    log.warn('checkForAppUpdate failed', message)
    return {
      ok: false,
      currentVersion,
      error: message.includes('abort') || message.includes('timeout')
        ? '连接 GitHub 超时，请检查网络后重试'
        : `无法连接更新服务器：${message}`
    }
  }
}

function readTailBytes(filePath: string, maxBytes: number): Uint8Array | null {
  try {
    const buf = readFileSync(filePath)
    if (buf.length <= maxBytes) return new Uint8Array(buf)
    return new Uint8Array(buf.subarray(buf.length - maxBytes))
  } catch {
    return null
  }
}

export async function exportDiagnosticsBundle(
  parentWin: BrowserWindow | null
): Promise<DiagnosticsExportResult> {
  const now = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  const fileName = `Glide-diagnostics-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.zip`

  const options: Electron.SaveDialogOptions = {
    title: '导出 Glide 诊断日志包',
    buttonLabel: '导出',
    defaultPath: join(app.getPath('desktop'), fileName),
    filters: [{ name: '诊断压缩包', extensions: ['zip'] }],
    properties: ['createDirectory', 'showOverwriteConfirmation']
  }

  const picked = parentWin
    ? await dialog.showSaveDialog(parentWin, options)
    : await dialog.showSaveDialog(options)
  if (picked.canceled || !picked.filePath) {
    return { canceled: true }
  }

  try {
    const displays = screen.getAllDisplays().map((d) => ({
      bounds: d.bounds,
      workArea: d.workArea,
      scaleFactor: d.scaleFactor
    }))
    // 严格脱敏：绝不包含 API Key、书籍文件名、书库内容或笔记文本
    const environment = {
      exportedAt: now.toISOString(),
      appVersion: app.getVersion(),
      schemaVersion: SCHEMA_VERSION,
      platform: process.platform,
      arch: process.arch,
      electron: process.versions.electron,
      chromium: process.versions.chrome,
      node: process.versions.node,
      locale: app.getLocale(),
      displays,
      storageStats: getStorageStats()
    }

    const files: Record<string, Uint8Array> = {
      'environment.json': strToU8(JSON.stringify(environment, null, 2))
    }

    const dir = logsDir()
    mkdirSync(dir, { recursive: true })
    for (const logName of ['main.log', 'main.old.log']) {
      const data = readTailBytes(join(dir, logName), MAX_DIAG_LOG_BYTES)
      if (data && data.length > 0) {
        files[`logs/${logName}`] = data
      }
    }

    const zipped = zipSync(files, { level: 6 })
    writeFileSync(picked.filePath, zipped)
    return {
      canceled: false,
      path: picked.filePath,
      bytes: zipped.byteLength
    }
  } catch (error) {
    const message = errorMessage(error)
    log.warn('exportDiagnosticsBundle failed', message)
    return { canceled: false, error: message }
  }
}
