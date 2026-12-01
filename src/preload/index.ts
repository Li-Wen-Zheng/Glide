import { contextBridge, ipcRenderer } from 'electron'
import type { AiStreamEvent, AppApi, CaptureRect } from '../core/types'

/**
 * 预加载层只做白名单转发，不写业务逻辑。
 * 渲染进程永远拿不到 ipcRenderer 本身，只能调用这里显式列出的方法。
 */
const api: AppApi = {
  app: {
    getVersion: () => ipcRenderer.invoke('app:get-version') as Promise<string>,
    getDataDir: () => ipcRenderer.invoke('app:get-data-dir') as Promise<string>,
    setTitleBarTone: (tone) => ipcRenderer.invoke('app:set-titlebar-tone', tone),
    // 单向发送：排障日志不需要回执，也不该让界面等主进程写盘
    logError: (message) => ipcRenderer.send('app:log-error', message)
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
    getAppearance: () => ipcRenderer.invoke('settings:get-appearance'),
    saveAppearance: (settings) => ipcRenderer.invoke('settings:save-appearance', settings),
    getPageMap: (bookId) => ipcRenderer.invoke('settings:get-page-map', bookId),
    savePageMap: (bookId, map) => ipcRenderer.invoke('settings:save-page-map', bookId, map),
    getShortcuts: () => ipcRenderer.invoke('settings:get-shortcuts'),
    saveShortcuts: (map) => ipcRenderer.invoke('settings:save-shortcuts', map)
  },
  eudic: {
    // force 用于设置页「重新检测」：绕过主进程缓存
    detect: (force?: boolean) => ipcRenderer.invoke('eudic:detect', force ?? false),
    open: (word) => ipcRenderer.invoke('eudic:open', word),
    recite: () => ipcRenderer.invoke('eudic:recite'),
    getConfig: () => ipcRenderer.invoke('eudic:get-config'),
    saveConfig: (input) => ipcRenderer.invoke('eudic:save-config', input),
    verify: (token) => ipcRenderer.invoke('eudic:verify', token ?? null),
    addWord: (word, context) => ipcRenderer.invoke('eudic:add-word', word, context ?? null)
  },
  reader: {
    capturePage: (rect: CaptureRect) => ipcRenderer.invoke('reader:capture-page', rect)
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
  tts: {
    getConfig: () => ipcRenderer.invoke('tts:get-config'),
    saveConfig: (input) => ipcRenderer.invoke('tts:save-config', input),
    test: () => ipcRenderer.invoke('tts:test'),
    prepare: (text, unit) => ipcRenderer.invoke('tts:prepare', text, unit),
    speak: (text, unit) => ipcRenderer.invoke('tts:speak', text, unit),
    cache: () => ipcRenderer.invoke('tts:cache'),
    clearCache: () => ipcRenderer.invoke('tts:clear-cache')
  },
  backup: {
    // 显式路径只给冒烟测试；正常调用不传，由主进程弹系统保存 / 打开对话框
    create: (targetPath) => ipcRenderer.invoke('backup:create', targetPath),
    inspect: (path) => ipcRenderer.invoke('backup:inspect', path),
    restore: (path) => ipcRenderer.invoke('backup:restore', path)
  },
  highlights: {
    list: (bookId) => ipcRenderer.invoke('highlights:list', bookId),
    create: (input) => ipcRenderer.invoke('highlights:create', input),
    update: (id, patch) => ipcRenderer.invoke('highlights:update', id, patch),
    remove: (id) => ipcRenderer.invoke('highlights:remove', id),
    exportFile: (bookId, bookTitle, format, targetPath) =>
      ipcRenderer.invoke('highlights:export', bookId, bookTitle, format, targetPath)
  },
  bookmarks: {
    list: (bookId) => ipcRenderer.invoke('bookmarks:list', bookId),
    create: (input) => ipcRenderer.invoke('bookmarks:create', input),
    update: (id, patch) => ipcRenderer.invoke('bookmarks:update', id, patch),
    remove: (id) => ipcRenderer.invoke('bookmarks:remove', id)
  }
}

contextBridge.exposeInMainWorld('api', api)
