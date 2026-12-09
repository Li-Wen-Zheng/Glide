import { app, BrowserWindow, dialog, Menu, nativeTheme, shell } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  MAIN_WINDOW_DEFAULT_HEIGHT,
  MAIN_WINDOW_DEFAULT_WIDTH,
  MAIN_WINDOW_MIN_HEIGHT,
  MAIN_WINDOW_MIN_WIDTH
} from '@core/windowState'
import { closeDb, getDb } from './db/connection'
import { ensureDataDirs } from './paths'
import { registerIpc } from './ipc'
import { closeDict } from './services/dict'
import { closeDictAudio } from './services/dictAudio'
import { attachCompanionToMainWindow, destroyCompanionWindow } from './services/companion'
import { isBackupBusy, runAutoBackup } from './services/backup'
import { logsDir } from './services/maintenance'
import { seedBundledBooksAsync } from './services/seedBooks'
import { installContextMenu } from './context-menu'
import { refreshWindowsJumpList } from './jump-list'
import {
  bindMainWindowForRuntime,
  getCloseGuardReason,
  handleLaunchArgv,
  processExternalBookFiles,
  releaseKeepAwake,
  resolveStartupTheme,
  setCloseGuard
} from './app-runtime'
import { titleBarOverlay, usesCustomChrome } from './window-chrome'
import { loadMainWindowBounds, trackMainWindowState } from './window-state'
import log, { initLogger } from './logger'

// 越早越好：连"窗口还没建就崩"也要有记录
initLogger()

// 单实例锁：避免用户双击两次出现两个窗口、两份数据库连接。
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
}

let mainWindow: BrowserWindow | null = null

/**
 * 性能压测开关：把窗口摆到屏幕外，桌面不闪、也不抢焦点，但 Chromium 仍按
 * 正常可见窗口渲染（隐藏窗口会被节流，测不出真实帧）。
 * 只有环境变量显式打开时生效，正常启动完全不受影响。
 */
const PROFILE_OFFSCREEN = process.env['GLIDE_PROFILE_OFFSCREEN'] === '1'

/**
 * 去掉 Electron 默认应用菜单里的隐形加速键（尤其是 View -> Zoom Out 的 Ctrl+-，
 * 会把整窗缩放持久化到 Chromium Preferences，重启也恢复不了；还有 Ctrl+M / Ctrl+W / Ctrl+R）。
 * Windows/Linux 置空菜单并移除窗口菜单栏；macOS 保留最小 App/Edit 菜单保证 Cmd+C/V/A/Z 可用。
 */
function installAppMenu(): void {
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]))
    return
  }
  Menu.setApplicationMenu(null)
}

/**
 * 将主窗口页面缩放锁死为 100%（zoomLevel=0 / zoomFactor=1）：
 * - 建窗即切为 disabled，阻止加载前套用 Preferences 里的历史 per_host_zoom_levels；
 * - 首次 dom-ready 经 default 写回一次 zoomLevel=0，清掉旧版 Ctrl+- 留下的持久化缩放记录；
 * - 后续 dom-ready / did-finish-load / zoom-changed 与视觉缩放上下限兜底守住，保证界面与 WCO 标题区不变形。
 */
function lockWindowZoom(win: BrowserWindow): void {
  const contents = win.webContents
  const enforce = (clearPersisted = false): void => {
    if (contents.isDestroyed()) return
    if (clearPersisted || contents.getZoomLevel() !== 0 || contents.getZoomFactor() !== 1) {
      contents.setZoomMode('default')
      contents.setZoomLevel(0)
      contents.setZoomFactor(1)
    }
    if (contents.getZoomMode() !== 'disabled') {
      contents.setZoomMode('disabled')
    }
    void contents.setVisualZoomLevelLimits(1, 1).catch(() => {})
  }

  enforce(false)
  contents.once('dom-ready', () => enforce(true))
  contents.on('dom-ready', () => enforce(false))
  contents.on('did-finish-load', () => enforce(false))
  contents.on('zoom-changed', (event) => {
    event.preventDefault()
    enforce(false)
  })
}

function createWindow(): void {
  const initialBounds = PROFILE_OFFSCREEN ? null : loadMainWindowBounds()
  const startupTheme = resolveStartupTheme()
  const hasSavedPosition =
    initialBounds !== null &&
    typeof initialBounds.x === 'number' &&
    typeof initialBounds.y === 'number'

  mainWindow = new BrowserWindow({
    width: initialBounds?.width ?? MAIN_WINDOW_DEFAULT_WIDTH,
    height: initialBounds?.height ?? MAIN_WINDOW_DEFAULT_HEIGHT,
    minWidth: MAIN_WINDOW_MIN_WIDTH,
    minHeight: MAIN_WINDOW_MIN_HEIGHT,
    show: false,
    autoHideMenuBar: true,
    ...(PROFILE_OFFSCREEN
      ? { x: -32000, y: -32000, skipTaskbar: true }
      : hasSavedPosition
        ? { x: initialBounds.x, y: initialBounds.y }
        : {}),
    // 首次渲染前露出的窗口底色与标题栏按钮色按已保存主题（含跟随系统）同步，避免夜间模式闪白
    backgroundColor: startupTheme.backgroundColor,
    title: '通阅溯源 · Glide',
    // Windows：藏掉系统标题栏，纸色一路铺到窗口顶端，右上角只留三个原生按钮。
    // 不这么做的话，系统会按深色模式画一条纯黑标题栏，和纸面完全打架。
    ...(usesCustomChrome
      ? {
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: titleBarOverlay(startupTheme.titleBarTone)
        }
      : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true, // 必须 true
      nodeIntegration: false, // 必须 false
      sandbox: true,
      webSecurity: true,
      zoomFactor: 1.0
    }
  })

  // Windows 混合 DPI 多屏下，new BrowserWindow 在副屏建窗时可能按主屏缩放算了一次宽高；
  // 建窗后若实际矩形与目标不一致，在显示前纠正一次。
  if (hasSavedPosition && initialBounds) {
    const target = {
      x: initialBounds.x as number,
      y: initialBounds.y as number,
      width: initialBounds.width,
      height: initialBounds.height
    }
    const actual = mainWindow.getBounds()
    if (
      actual.x !== target.x ||
      actual.y !== target.y ||
      actual.width !== target.width ||
      actual.height !== target.height
    ) {
      mainWindow.setBounds(target)
    }
  }

  if (process.platform !== 'darwin') {
    mainWindow.setMenuBarVisibility(false)
    mainWindow.removeMenu()
  }
  lockWindowZoom(mainWindow)
  installContextMenu(mainWindow)
  attachCompanionToMainWindow(mainWindow)
  bindMainWindowForRuntime(mainWindow)

  // F11 全屏沉浸切换（挂在 webContents 层，书页 iframe 获得焦点时同样生效）
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (
      input.type === 'keyDown' &&
      input.key === 'F11' &&
      !input.control &&
      !input.alt &&
      !input.meta &&
      mainWindow &&
      !mainWindow.isDestroyed()
    ) {
      event.preventDefault()
      mainWindow.setFullScreen(!mainWindow.isFullScreen())
    }
  })

  mainWindow.on('enter-full-screen', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('app:fullscreen-changed', true)
    }
  })
  mainWindow.on('leave-full-screen', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('app:fullscreen-changed', false)
    }
  })

  // Windows 鼠标前进/后退侧键：转发给渲染层用于阅读位置跳转历史
  mainWindow.on('app-command', (_event, cmd) => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    if (cmd === 'browser-backward') {
      mainWindow.webContents.send('app:nav-command', 'back')
    } else if (cmd === 'browser-forward') {
      mainWindow.webContents.send('app:nav-command', 'forward')
    }
  })

  // 页面卡死恢复提示
  let unresponsiveDialogOpen = false
  mainWindow.on('unresponsive', () => {
    if (unresponsiveDialogOpen || !mainWindow || mainWindow.isDestroyed()) return
    unresponsiveDialogOpen = true
    log.warn('mainWindow unresponsive')
    void dialog
      .showMessageBox(mainWindow, {
        type: 'warning',
        title: '页面暂时失去响应',
        message: 'Glide 界面暂时没有响应，你可以继续等待或重新加载窗口。',
        buttons: ['继续等待', '重新加载'],
        defaultId: 0,
        cancelId: 0,
        noLink: true
      })
      .then(({ response }) => {
        if (response === 1 && mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.reload()
        }
      })
      .finally(() => {
        unresponsiveDialogOpen = false
      })
  })

  // 关闭前保护：存在进行中的备份/恢复或渲染层未保存编辑时先弹窗确认
  mainWindow.on('close', (event) => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    const busy = isBackupBusy()
    const guardReason = getCloseGuardReason()
    if (!busy && !guardReason) return

    const message = busy
      ? '当前正在进行备份或恢复操作，此时关闭可能导致数据不完整。确定仍要关闭吗？'
      : `${guardReason}，确定要关闭窗口吗？`

    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      title: '确认关闭 Glide',
      message,
      buttons: ['留在本页', '仍要关闭'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    })
    if (choice === 0) {
      event.preventDefault()
    } else {
      setCloseGuard(null)
    }
  })

  const stateTracker = initialBounds ? trackMainWindowState(mainWindow, initialBounds) : null

  // 先渲染再显示，避免白屏闪烁；若上次关闭前处于最大化，先最大化再显示避免肉眼跳变
  mainWindow.once('ready-to-show', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    if (initialBounds?.isMaximized) {
      mainWindow.maximize()
    }
    mainWindow.show()
    stateTracker?.markReady()
  })

  // 站外链接交给系统浏览器，不在应用内开新窗口
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  mainWindow.on('closed', () => {
    releaseKeepAwake()
    bindMainWindowForRuntime(null)
    mainWindow = null
  })

  // 开发态由 electron-vite 注入 dev server 地址；生产态读打包后的 html
  const devServerUrl = process.env['ELECTRON_RENDERER_URL']
  if (devServerUrl) {
    void mainWindow.loadURL(devServerUrl)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  // Windows 通知/任务栏分组需要一个稳定的 AppUserModelId
  app.setAppUserModelId('com.glide.app')

  ensureDataDirs()
  getDb() // 提前建库，避免第一本书导入时才暴露路径问题
  installAppMenu()
  registerIpc()
  createWindow()
  refreshWindowsJumpList()
  handleLaunchArgv(process.argv)

  // 操作系统深浅色变化时推送给渲染层（「跟随系统深浅色」主题）
  nativeTheme.on('updated', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(
        'app:system-theme-changed',
        nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
      )
    }
  })

  // 延迟静默检查自动备份，不抢占首屏启动资源
  if (!PROFILE_OFFSCREEN) {
    const autoBackupTimer = setTimeout(() => {
      void runAutoBackup(false)
    }, 8000)
    autoBackupTimer.unref?.()
  }

  // 与首屏窗口加载 / 开屏动画并行补种预置书，不阻塞 createWindow()
  void seedBundledBooksAsync(() => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('books:seeded')
    }
  }).catch((error) => {
    log.error('seed bundled books failed', error)
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// macOS 文件关联打开事件
app.on('open-file', (event, filePath) => {
  event.preventDefault()
  void processExternalBookFiles([filePath])
})

// 第二实例被唤起时，激活已有窗口并转发命令行传入的电子书/快捷任务
app.on('second-instance', (_event, commandLine) => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }
  handleLaunchArgv(commandLine)
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// 渲染进程崩了（OOM、GPU 进程掉线）在界面上只剩白屏，记录日志并给用户恢复入口
app.on('render-process-gone', (_event, contents, details) => {
  log.error('render-process-gone', details)
  if (details.reason === 'clean-exit') return
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents !== contents) return

  void dialog
    .showMessageBox(mainWindow, {
      type: 'error',
      title: '页面意外退出',
      message: `渲染进程异常中止（${details.reason}）。\n你的阅读进度与笔记已保存在本地，可以立即重新加载窗口。`,
      buttons: ['重新加载', '打开日志目录', '关闭应用'],
      defaultId: 0,
      cancelId: 2,
      noLink: true
    })
    .then(({ response }) => {
      if (response === 0 && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.reload()
      } else if (response === 1) {
        const dir = logsDir()
        mkdirSync(dir, { recursive: true })
        void shell.openPath(dir)
      } else if (response === 2) {
        app.quit()
      }
    })
})

app.on('child-process-gone', (_event, details) => {
  log.error('child-process-gone', details)
})

app.on('will-quit', () => {
  log.info('app quitting')
  releaseKeepAwake()
  destroyCompanionWindow()
  closeDict()
  closeDictAudio()
  closeDb()
})
