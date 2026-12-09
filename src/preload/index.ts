import { contextBridge, ipcRenderer } from 'electron'
import type {
  AiStreamEvent,
  AppApi,
  CaptureRect,
  CompanionAction,
  CompanionCommand,
  CompanionPayload,
  CompanionWindowState,
  LaunchIntent,
  SystemTheme
} from '../core/types'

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
    logError: (message) => ipcRenderer.send('app:log-error', message),
    getInfo: () => ipcRenderer.invoke('app:get-info'),
    openDataDir: () => ipcRenderer.invoke('app:open-data-dir'),
    openLogsDir: () => ipcRenderer.invoke('app:open-logs-dir'),
    openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
    getSystemTheme: () => ipcRenderer.invoke('app:get-system-theme'),
    onSystemThemeChange: (listener) => {
      const handler = (_event: unknown, theme: SystemTheme): void => {
        listener(theme)
      }
      ipcRenderer.on('app:system-theme-changed', handler)
      return () => {
        ipcRenderer.removeListener('app:system-theme-changed', handler)
      }
    },
    isFullScreen: () => ipcRenderer.invoke('app:is-fullscreen'),
    setFullScreen: (flag) => ipcRenderer.invoke('app:set-fullscreen', flag),
    toggleFullScreen: () => ipcRenderer.invoke('app:toggle-fullscreen'),
    onFullScreenChange: (listener) => {
      const handler = (_event: unknown, fullScreen: boolean): void => {
        listener(fullScreen)
      }
      ipcRenderer.on('app:fullscreen-changed', handler)
      return () => {
        ipcRenderer.removeListener('app:fullscreen-changed', handler)
      }
    },
    setKeepAwake: (active) => ipcRenderer.send('app:set-keep-awake', active),
    setCloseGuard: (reason) => ipcRenderer.send('app:set-close-guard', reason),
    onNavCommand: (listener) => {
      const handler = (_event: unknown, dir: 'back' | 'forward'): void => {
        listener(dir)
      }
      ipcRenderer.on('app:nav-command', handler)
      return () => {
        ipcRenderer.removeListener('app:nav-command', handler)
      }
    },
    consumeLaunchIntents: () => ipcRenderer.invoke('app:consume-launch-intents'),
    onLaunchIntent: (listener) => {
      const handler = (_event: unknown, intent: LaunchIntent): void => {
        listener(intent)
      }
      ipcRenderer.on('app:launch-intent', handler)
      return () => {
        ipcRenderer.removeListener('app:launch-intent', handler)
      }
    },
    getStorageStats: () => ipcRenderer.invoke('app:get-storage-stats'),
    clearCache: (target) => ipcRenderer.invoke('app:clear-cache', target),
    checkUpdate: () => ipcRenderer.invoke('app:check-update'),
    exportDiagnostics: () => ipcRenderer.invoke('app:export-diagnostics')
  },
  books: {
    list: () => ipcRenderer.invoke('books:list'),
    import: (name, bytes) => ipcRenderer.invoke('books:import', name, bytes),
    read: (id) => ipcRenderer.invoke('books:read', id),
    getCover: (id) => ipcRenderer.invoke('books:cover', id),
    saveMeta: (id, meta, cover) => ipcRenderer.invoke('books:save-meta', id, meta, cover),
    touch: (id) => ipcRenderer.invoke('books:touch', id),
    reorder: (orderedIds) => ipcRenderer.invoke('books:reorder', orderedIds),
    remove: (id) => ipcRenderer.invoke('books:remove', id),
    detail: (id) => ipcRenderer.invoke('books:detail', id),
    exportMarkdown: (bookId, options, targetPath) =>
      ipcRenderer.invoke('books:export-markdown', bookId, options, targetPath),
    exportBatchMarkdown: (bookIds, options, targetDir) =>
      ipcRenderer.invoke('books:export-batch-markdown', bookIds, options, targetDir),
    groups: () => ipcRenderer.invoke('books:groups'),
    createGroup: (name, bookIds) => ipcRenderer.invoke('books:create-group', name, bookIds),
    renameGroup: (groupId, name) => ipcRenderer.invoke('books:rename-group', groupId, name),
    deleteGroup: (groupId) => ipcRenderer.invoke('books:delete-group', groupId),
    setGroup: (bookIds, groupId) => ipcRenderer.invoke('books:set-group', bookIds, groupId),
    onSeeded: (listener) => {
      const handler = (): void => {
        listener()
      }
      ipcRenderer.on('books:seeded', handler)
      return () => {
        ipcRenderer.removeListener('books:seeded', handler)
      }
    }
  },
  readingTime: {
    record: (input) => ipcRenderer.invoke('reading-time:record', input),
    flush: (input) => ipcRenderer.send('reading-time:flush', input),
    getBookStats: (bookId) => ipcRenderer.invoke('reading-time:book-stats', bookId),
    getDayHours: (bookId, day) =>
      ipcRenderer.invoke('reading-time:book-day-hours', bookId, day) as Promise<number[]>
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
  dict: {
    lookup: (word) => ipcRenderer.invoke('dict:lookup', word),
    stats: () => ipcRenderer.invoke('dict:stats'),
    audio: (word) => ipcRenderer.invoke('dict:audio', word),
    audioStats: () => ipcRenderer.invoke('dict:audio-stats'),
    audioLicense: () => ipcRenderer.invoke('dict:audio-license'),
    getAudioPref: () => ipcRenderer.invoke('dict:audio-pref-get'),
    setAudioPref: (mode) => ipcRenderer.invoke('dict:audio-pref-set', mode)
  },
  review: {
    create: (input) => ipcRenderer.invoke('review:create', input),
    updateContext: (cardId, patch) => ipcRenderer.invoke('review:update-context', cardId, patch),
    queue: (budgetMinutes) => ipcRenderer.invoke('review:queue', budgetMinutes),
    setOrder: (order) => ipcRenderer.invoke('review:set-order', order),
    grade: (input) => ipcRenderer.invoke('review:grade', input),
    undo: (cardId) => ipcRenderer.invoke('review:undo', cardId),
    master: (cardId, mastered) => ipcRenderer.invoke('review:master', cardId, mastered),
    masterBatch: (cardIds, mastered) => ipcRenderer.invoke('review:master-batch', cardIds, mastered),
    updateCard: (cardId, patch) => ipcRenderer.invoke('review:update-card', cardId, patch),
    generateTranslation: (cardId, context) =>
      ipcRenderer.invoke('review:generate-translation', cardId, context),
    removeCards: (cardIds) => ipcRenderer.invoke('review:remove-cards', cardIds),
    removeGroup: (query) => ipcRenderer.invoke('review:remove-group', query),
    resetProgress: (cardIds) => ipcRenderer.invoke('review:reset-progress', cardIds),
    stats: () => ipcRenderer.invoke('review:stats'),
    encounter: (lemmas, pageText) => ipcRenderer.invoke('review:encounter', lemmas, pageText),
    catalog: (query) => ipcRenderer.invoke('review:catalog', query),
    groupQueue: (query) => ipcRenderer.invoke('review:group-queue', query),
    exportCards: (input, targetPath) =>
      ipcRenderer.invoke('review:export', input, targetPath)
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
  translate: {
    getConfig: () => ipcRenderer.invoke('translate:get-config'),
    saveConfig: (input) => ipcRenderer.invoke('translate:save-config', input),
    test: () => ipcRenderer.invoke('translate:test'),
    sentence: (req) => ipcRenderer.invoke('translate:sentence', req)
  },
  tts: {
    getConfig: () => ipcRenderer.invoke('tts:get-config'),
    saveConfig: (input) => ipcRenderer.invoke('tts:save-config', input),
    test: () => ipcRenderer.invoke('tts:test'),
    prepare: (text, unit) => ipcRenderer.invoke('tts:prepare', text, unit),
    speak: (text, unit) => ipcRenderer.invoke('tts:speak', text, unit),
    preview: (voice) => ipcRenderer.invoke('tts:preview', voice),
    cache: () => ipcRenderer.invoke('tts:cache'),
    clearCache: () => ipcRenderer.invoke('tts:clear-cache')
  },
  backup: {
    // 显式路径只给冒烟测试；正常调用不传，由主进程弹系统保存 / 打开对话框
    create: (targetPath) => ipcRenderer.invoke('backup:create', targetPath),
    inspect: (path) => ipcRenderer.invoke('backup:inspect', path),
    restore: (path) => ipcRenderer.invoke('backup:restore', path),
    getAutoConfig: () => ipcRenderer.invoke('backup:get-auto-config'),
    saveAutoConfig: (patch) => ipcRenderer.invoke('backup:save-auto-config', patch),
    pickAutoDir: () => ipcRenderer.invoke('backup:pick-auto-dir'),
    openAutoDir: () => ipcRenderer.invoke('backup:open-auto-dir'),
    runAutoNow: () => ipcRenderer.invoke('backup:run-auto-now')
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
  },
  companion: {
    isSupported: () => true,
    open: (payload, options) => ipcRenderer.invoke('companion:open', payload, options),
    sync: (payload) => ipcRenderer.invoke('companion:sync', payload),
    close: () => ipcRenderer.invoke('companion:close'),
    setDockSide: (side) => ipcRenderer.invoke('companion:set-dock-side', side),
    setPinnedToScreen: (pinned) => ipcRenderer.invoke('companion:set-pinned-to-screen', pinned),
    startDragOut: (payload, anchor) =>
      ipcRenderer.invoke('companion:drag-out-start', payload, anchor),
    stepDragOut: () => ipcRenderer.send('companion:drag-out-step'),
    endDragOut: (commit) => ipcRenderer.invoke('companion:drag-out-end', commit),
    startWindowDrag: () => ipcRenderer.invoke('companion:window-drag-start'),
    stepWindowDrag: () => ipcRenderer.send('companion:window-drag-step'),
    endWindowDrag: () => ipcRenderer.invoke('companion:window-drag-end'),
    startWindowResize: (dir) => ipcRenderer.invoke('companion:window-resize-start', dir),
    stepWindowResize: () => ipcRenderer.send('companion:window-resize-step'),
    endWindowResize: () => ipcRenderer.invoke('companion:window-resize-end'),
    dispatchAction: (action) => ipcRenderer.send('companion:action', action),
    sendCommand: (command) => ipcRenderer.send('companion:command', command),
    getSnapshot: () => ipcRenderer.invoke('companion:get-snapshot'),
    onStateChange: (listener) => {
      const handler = (_event: unknown, next: CompanionWindowState): void => {
        listener(next)
      }
      ipcRenderer.on('companion:state', handler)
      return () => {
        ipcRenderer.removeListener('companion:state', handler)
      }
    },
    onPayloadChange: (listener) => {
      const handler = (_event: unknown, next: CompanionPayload | null): void => {
        listener(next)
      }
      ipcRenderer.on('companion:payload', handler)
      return () => {
        ipcRenderer.removeListener('companion:payload', handler)
      }
    },
    onCommand: (listener) => {
      const handler = (_event: unknown, command: CompanionCommand): void => {
        listener(command)
      }
      ipcRenderer.on('companion:command', handler)
      return () => {
        ipcRenderer.removeListener('companion:command', handler)
      }
    },
    onAction: (listener) => {
      const handler = (_event: unknown, action: CompanionAction): void => {
        listener(action)
      }
      ipcRenderer.on('companion:action', handler)
      return () => {
        ipcRenderer.removeListener('companion:action', handler)
      }
    }
  }
}

contextBridge.exposeInMainWorld('api', api)
