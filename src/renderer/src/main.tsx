import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { installApi } from './platform'
import { installDebugLog } from './platform/debug-log'
import { hydrateAppearance } from './lib/appearance'
import './styles/global.css'
import './styles/ui.css'

// 越早越好：启动阶段抛的错最需要被看见，而 iOS 上没有 Mac 就看不到 console
installDebugLog()

const container = document.getElementById('root')
if (!container) {
  throw new Error('找不到挂载节点 #root')
}

const root = createRoot(container)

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
  // 外观很小但"第一次开书"就用到：等它读完再挂载，避免先播默认纸页再换样式
  await hydrateAppearance()
  root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  )
}

void boot()
