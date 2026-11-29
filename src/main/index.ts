import { app, BrowserWindow, shell } from 'electron'
import { join } from 'node:path'
import { closeDb, getDb } from './db/connection'
import { ensureDataDirs } from './paths'
import { registerIpc } from './ipc'

// 单实例锁：避免用户双击两次出现两个窗口、两份数据库连接。
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
}

let mainWindow: BrowserWindow | null = null

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    // 首次渲染前露出的窗口底色：和开屏、书库同一张纸，避免一闪而过的深色/白色
    backgroundColor: '#f7f1e6',
    title: 'AYreader',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true, // 必须 true
      nodeIntegration: false, // 必须 false
      sandbox: true,
      webSecurity: true
    }
  })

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
  app.setAppUserModelId('com.ayreader.app')

  ensureDataDirs()
  getDb() // 提前建库，避免第一本书导入时才暴露路径问题
  registerIpc()

  createWindow()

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

app.on('will-quit', () => {
  closeDb()
})
