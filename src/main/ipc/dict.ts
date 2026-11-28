import { dialog, ipcMain } from 'electron'
import type { DictProgress } from '@core/types'
import {
  defaultDictSource,
  getDictInfo,
  installDict,
  lookupDict,
  readAudio,
  readStylesheet
} from '../services/dict'

export function registerDictIpc(): void {
  ipcMain.handle('dict:get-info', () => getDictInfo())

  ipcMain.handle('dict:install', async (event, sourceDir?: string) => {
    let source = sourceDir?.trim() || defaultDictSource()

    // 默认路径不存在时让用户自己选目录，而不是抛一个看不懂的错
    if (!source) {
      const picked = await dialog.showOpenDialog({
        title: '选择牛津高阶词典所在目录',
        properties: ['openDirectory']
      })
      if (picked.canceled || !picked.filePaths[0]) throw new Error('已取消导入')
      source = picked.filePaths[0]
    }

    const sender = event.sender
    return installDict(source, (progress: DictProgress) => {
      if (!sender.isDestroyed()) sender.send('dict:progress', progress)
    })
  })

  ipcMain.handle('dict:lookup', (_e, word: string) => lookupDict(word))
  ipcMain.handle('dict:audio', (_e, soundKey: string) => readAudio(soundKey))
  ipcMain.handle('dict:get-stylesheet', () => readStylesheet())
}
