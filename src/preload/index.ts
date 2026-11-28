import { contextBridge, ipcRenderer } from 'electron'
import type { AppApi } from '../core/types'

/**
 * 预加载层只做白名单转发，不写业务逻辑。
 * 渲染进程永远拿不到 ipcRenderer 本身，只能调用这里显式列出的方法。
 */
const api: AppApi = {
  app: {
    getVersion: () => ipcRenderer.invoke('app:get-version') as Promise<string>,
    getDataDir: () => ipcRenderer.invoke('app:get-data-dir') as Promise<string>
  },
  books: {
    list: () => ipcRenderer.invoke('books:list'),
    import: (name, bytes) => ipcRenderer.invoke('books:import', name, bytes),
    read: (id) => ipcRenderer.invoke('books:read', id),
    getCover: (id) => ipcRenderer.invoke('books:cover', id),
    saveMeta: (id, meta, cover) => ipcRenderer.invoke('books:save-meta', id, meta, cover),
    touch: (id) => ipcRenderer.invoke('books:touch', id),
    remove: (id) => ipcRenderer.invoke('books:remove', id)
  },
  progress: {
    get: (bookId) => ipcRenderer.invoke('progress:get', bookId),
    save: (bookId, cfi, fraction) => ipcRenderer.invoke('progress:save', bookId, cfi, fraction)
  },
  settings: {
    getReaderStyle: () => ipcRenderer.invoke('settings:get-reader-style'),
    saveReaderStyle: (style) => ipcRenderer.invoke('settings:save-reader-style', style)
  }
}

contextBridge.exposeInMainWorld('api', api)
