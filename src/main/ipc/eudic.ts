import { ipcMain } from 'electron'
import type {
  EudicAddResult,
  EudicConfig,
  EudicConfigInput,
  EudicInfo,
  EudicOpenResult,
  EudicVerifyResult
} from '@core/types'
import { detectEudic, openEudicRecite, openInEudic } from '../services/eudic'
import {
  addEudicWord,
  getEudicConfig,
  saveEudicConfig,
  verifyEudicToken
} from '../services/eudicApi'

/**
 * 欧路词典联动的 IPC。
 *
 * 渲染进程只知道「探测 / 查词 / 复习 / 配置 / 加词」，
 * 注册表细节、token、限流、错误分流全留在主进程。
 * 所有入参都在这里做一次类型清洗，不信任渲染进程传来的形状。
 */

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function sanitizeConfigInput(raw: unknown): EudicConfigInput {
  if (!raw || typeof raw !== 'object') return {}
  const record = raw as Record<string, unknown>
  const input: EudicConfigInput = {}
  // token 用 undefined 表示「不动」，所以只在真的是字符串时才带上
  if (typeof record.token === 'string') input.token = record.token
  if (typeof record.categoryId === 'string') input.categoryId = record.categoryId
  if (typeof record.star === 'number' && Number.isFinite(record.star)) input.star = record.star
  if (typeof record.sendContext === 'boolean') input.sendContext = record.sendContext
  if (record.noteMode === 'off' || record.noteMode === 'missing' || record.noteMode === 'overwrite') {
    input.noteMode = record.noteMode
  }
  return input
}

export function registerEudicIpc(): void {
  // 第二个参数是可选的 force：设置页点「重新检测」时绕过主进程缓存
  ipcMain.handle('eudic:detect', (_e, force?: unknown): Promise<EudicInfo> => {
    return detectEudic(force === true)
  })

  // 查词只收单词：上下文只给 AI，不经过这条链路
  ipcMain.handle('eudic:open', (_e, word: unknown): Promise<EudicOpenResult> => {
    return openInEudic(asString(word))
  })

  ipcMain.handle('eudic:recite', (): Promise<EudicOpenResult> => openEudicRecite())

  ipcMain.handle('eudic:get-config', (): Promise<EudicConfig> => getEudicConfig())

  ipcMain.handle(
    'eudic:save-config',
    (_e, input: unknown): Promise<EudicConfig> => saveEudicConfig(sanitizeConfigInput(input))
  )

  ipcMain.handle(
    'eudic:verify',
    (_e, token?: unknown): Promise<EudicVerifyResult> => verifyEudicToken(asOptionalString(token))
  )

  ipcMain.handle(
    'eudic:add-word',
    (_e, word: unknown, context?: unknown): Promise<EudicAddResult> => {
      return addEudicWord(asString(word), asOptionalString(context))
    }
  )
}
