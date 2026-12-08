import { ipcMain } from 'electron'
import type { SelectionUnit, TtsConfigInput } from '@core/types'
import * as tts from '../services/tts'

/** 朗读：配置、测试、预取、播放、缓存。Key 只在主进程里读写。 */
export function registerTtsIpc(): void {
  ipcMain.handle('tts:get-config', () => tts.getConfig())
  ipcMain.handle('tts:save-config', (_event, input: TtsConfigInput) => tts.saveConfig(input ?? {}))
  ipcMain.handle('tts:test', () => tts.test())
  ipcMain.handle('tts:prepare', (_event, text: string, unit: SelectionUnit) =>
    tts.prepare(text, unit ?? 'sentence')
  )
  ipcMain.handle('tts:speak', (_event, text: string, unit: SelectionUnit) =>
    tts.speak(text, unit ?? 'sentence')
  )
  ipcMain.handle('tts:cache', () => tts.cacheInfo())
  ipcMain.handle('tts:clear-cache', () => tts.clearCache())
  ipcMain.handle('tts:preview', (_event, voice?: string) => tts.preview(voice))
}
