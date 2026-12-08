import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import CompanionWindow from './pages/CompanionWindow'
import { installApi } from './platform'
import { installDebugLog } from './platform/debug-log'
import { hydrateAppearance } from './lib/appearance'
import { hydrateShortcuts } from './lib/shortcuts-store'
import './styles/global.css'
import './styles/ui.css'

// 越早越好：启动阶段抛的错最需要被看见，而打包后的应用没有控制台可看
installDebugLog()

const container = document.getElementById('root')
if (!container) {
  throw new Error('找不到挂载节点 #root')
}

const root = createRoot(container)
const isCompanionWindow = new URLSearchParams(window.location.search).get('window') === 'companion'

/**
 * 先把 window.api 备好再挂载：Library 一挂载就会调 books.list()，
 * 晚一步就会因为 window.api 是 undefined 直接白屏。
 */
async function boot(): Promise<void> {
  try {
    await installApi()
  } catch (error) {
    // 装 api 失败（插件缺失、权限被拒）是最致命的：把原因留在诊断日志里再继续，
    // 否则用户看到的只是一个空白窗口
    console.error('初始化 AppApi 失败', error)
  }
  // 外观与快捷键很小但首屏就用到：等读完再挂载，避免首帧闪回默认值
  await Promise.all([hydrateAppearance(), hydrateShortcuts()])
  root.render(
    <React.StrictMode>
      {isCompanionWindow ? <CompanionWindow /> : <App />}
    </React.StrictMode>
  )
}

void boot()
