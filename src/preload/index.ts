import { contextBridge, ipcRenderer } from 'electron'
import type { AiStreamEvent, AppApi, DictProgress } from '../core/types'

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
    getReaderStyle: (bookId) => ipcRenderer.invoke('settings:get-reader-style', bookId ?? null),
    saveReaderStyle: (style, bookId) =>
      ipcRenderer.invoke('settings:save-reader-style', style, bookId ?? null),
    getInteraction: () => ipcRenderer.invoke('settings:get-interaction'),
    saveInteraction: (settings) => ipcRenderer.invoke('settings:save-interaction', settings),
    getOnlineDict: () => ipcRenderer.invoke('settings:get-online-dict'),
    saveOnlineDict: (enabled) => ipcRenderer.invoke('settings:save-online-dict', enabled),
    getPageMap: (bookId) => ipcRenderer.invoke('settings:get-page-map', bookId),
    savePageMap: (bookId, map) => ipcRenderer.invoke('settings:save-page-map', bookId, map)
  },
  ai: {
    getConfig: () => ipcRenderer.invoke('ai:get-config'),
    saveConfig: (input) => ipcRenderer.invoke('ai:save-config', input),
    test: () => ipcRenderer.invoke('ai:test'),
    explain: (req) => ipcRenderer.invoke('ai:explain', req),
    cancel: (requestId) => ipcRenderer.invoke('ai:cancel', requestId),
    onEvent: (listener) => {
      // 只转发流式事件，不把 ipcRenderer 暴露给渲染进程
      const handler = (_event: unknown, requestId: string, payload: AiStreamEvent): void => {
        listener(requestId, payload)
      }
      ipcRenderer.on('ai:event', handler)
      return () => {
        ipcRenderer.removeListener('ai:event', handler)
      }
    }
  },
  vocab: {
    add: (input) => ipcRenderer.invoke('vocab:add', input),
    list: (query) => ipcRenderer.invoke('vocab:list', query),
    update: (id, patch) => ipcRenderer.invoke('vocab:update', id, patch),
    remove: (id) => ipcRenderer.invoke('vocab:remove', id),
    exportCsv: (targetPath) => ipcRenderer.invoke('vocab:export-csv', targetPath)
  },
  review: {
    due: (limit) => ipcRenderer.invoke('review:due', limit),
    grade: (wordId, rating) => ipcRenderer.invoke('review:grade', wordId, rating),
    stats: () => ipcRenderer.invoke('review:stats')
  },
  dict: {
    getInfo: () => ipcRenderer.invoke('dict:get-info'),
    install: (sourceDir) => ipcRenderer.invoke('dict:install', sourceDir),
    lookup: (word) => ipcRenderer.invoke('dict:lookup', word),
    lookupOnline: (word) => ipcRenderer.invoke('dict:lookup-online', word),
    audio: (soundKey) => ipcRenderer.invoke('dict:audio', soundKey),
    getStylesheet: () => ipcRenderer.invoke('dict:get-stylesheet'),
    onProgress: (listener) => {
      const handler = (_event: unknown, progress: DictProgress): void => listener(progress)
      ipcRenderer.on('dict:progress', handler)
      return () => {
        ipcRenderer.removeListener('dict:progress', handler)
      }
    }
  }
}

contextBridge.exposeInMainWorld('api', api)
