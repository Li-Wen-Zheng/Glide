import { ipcMain } from 'electron'
import type { FreeTranslateConfig, TranslateSentenceRequest } from '@core/types'
import {
  getFreeTranslateConfig,
  saveFreeTranslateConfig,
  testFreeTranslation,
  translateSentence
} from '../services/translate'

export function registerTranslateIpc(): void {
  ipcMain.handle('translate:get-config', () => getFreeTranslateConfig())
  ipcMain.handle('translate:save-config', (_e, input: Partial<FreeTranslateConfig>) =>
    saveFreeTranslateConfig(input)
  )
  ipcMain.handle('translate:test', () => testFreeTranslation())
  ipcMain.handle('translate:sentence', (_e, req: TranslateSentenceRequest) =>
    translateSentence(req)
  )
}
