import { ipcMain } from 'electron'
import type { DictAudioMode } from '@core/types'
import * as dict from '../services/dict'
import * as dictAudio from '../services/dictAudio'

/**
 * 本地词库 / 词包的 IPC。
 *
 * 查词与词库元信息只读；词包发音同样只读，参数一律在服务层再做一次清理：
 *   dict:lookup          查词（结果里同时带个人释义 / bestGloss 与同源词，见 services/dict.ts）
 *   dict:stats           词库元信息
 *   dict:audio           词包发音（Opus base64）
 *   dict:audio-stats     词包元信息
 *   dict:audio-license   词包许可全文
 *   dict:audio-pref-*    发音模式（包优先 / 仅包 / 仅 TTS）
 *
 * 个人释义与同源词都在主进程读主库，渲染层只拿已经挑好的字段；
 * 浏览器版（platform/web-api.ts）仍只回 available:false，字段保持缺省。
 */
export function registerDictIpc(): void {
  ipcMain.handle('dict:lookup', (_event, word: string) => dict.lookup(word))
  ipcMain.handle('dict:stats', () => dict.stats())
  ipcMain.handle('dict:audio', (_event, word: string) => dictAudio.audio(word))
  ipcMain.handle('dict:audio-stats', () => dictAudio.stats())
  ipcMain.handle('dict:audio-license', () => dictAudio.licenseText())
  ipcMain.handle('dict:audio-pref-get', () => dictAudio.getAudioPref())
  ipcMain.handle('dict:audio-pref-set', (_event, mode: DictAudioMode) => dictAudio.setAudioPref(mode))
}
