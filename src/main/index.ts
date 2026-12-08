import { app, BrowserWindow, Menu, shell } from 'electron'
import { join } from 'node:path'
import { closeDb, getDb } from './db/connection'
import { ensureDataDirs } from './paths'
import { registerIpc } from './ipc'
import { closeDict } from './services/dict'
import { closeDictAudio } from './services/dictAudio'
import { attachCompanionToMainWindow, destroyCompanionWindow } from './services/companion'
import { seedBundledBooksAsync } from './services/seedBooks'
import { titleBarOverlay, usesCustomChrome } from './window-chrome'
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
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 760,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    ...(PROFILE_OFFSCREEN ? { x: -32000, y: -32000, skipTaskbar: true } : {}),
    // 首次渲染前露出的窗口底色：和开屏、书库同一张纸，避免一闪而过的深色/白色
    backgroundColor: '#f7f1e6',
    title: '通阅溯源 · Glide',
    // Windows：藏掉系统标题栏，纸色一路铺到窗口顶端，右上角只留三个原生按钮。
    // 不这么做的话，系统会按深色模式画一条纯黑标题栏，和纸面完全打架。
    ...(usesCustomChrome
      ? { titleBarStyle: 'hidden' as const, titleBarOverlay: titleBarOverlay('light') }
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

  if (process.platform !== 'darwin') {
    mainWindow.setMenuBarVisibility(false)
    mainWindow.removeMenu()
  }
  lockWindowZoom(mainWindow)
  attachCompanionToMainWindow(mainWindow)

  // 先渲染再显示，避免白屏闪烁
  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
  })

  // 站外链接交给系统浏览器，不在应用内开新窗口
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  mainWindow.on('closed', () => {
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

// 第二实例被唤起时，激活已有窗口
app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// 渲染进程崩了（OOM、GPU 进程掉线）在界面上只剩白屏，这里留一条记录
app.on('render-process-gone', (_event, _contents, details) => {
  log.error('render-process-gone', details)
})

app.on('child-process-gone', (_event, details) => {
  log.error('child-process-gone', details)
})

app.on('will-quit', () => {
  log.info('app quitting')
  destroyCompanionWindow()
  closeDict()
  closeDictAudio()
  closeDb()
})
