import { contextBridge, ipcRenderer } from 'electron'
import type { AppApi } from '../core/types'

/**
 * 预加载层只做白名单转发，不写业务逻辑。
 * 渲染进程永远拿不到 ipcRenderer 本身，只能调用这里显式列出的方法。
 */
const api: AppApi = {
  app: {
    getVersion: () => ipcRenderer.invoke('app:get-version') as Promise<string>
  }
}

contextBridge.exposeInMainWorld('api', api)
