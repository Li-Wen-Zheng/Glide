import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { foliatePdfPath } from './vite.plugin.foliate-pdf'

/**
 * 浏览器构建配置：把渲染层当成一个普通网页打出来。
 *
 * 存在的理由有两个：
 *   1. 移植 iOS 前先在 Windows 的 Chrome 里用手机尺寸看界面，改 UI 不用等 Mac；
 *   2. 将来套 Capacitor 时，它要的就是这份纯静态产物（www 目录）。
 *
 * 与 electron.vite.config.ts 的 renderer 段保持同一套别名，
 * 但完全不引用 Electron —— 这里没有 main/preload，只有网页。
 */
export default defineConfig({
  // 入口是 src/renderer/index.html，所以 root 指到那一层，路径可以少写两级
  root: resolve('src/renderer'),
  // Capacitor 用 capacitor://localhost 加载，绝对路径会 404，必须相对
  base: './',
  plugins: [foliatePdfPath(), react()],
  resolve: {
    alias: [
      // 与 electron.vite.config.ts 完全一致：升级渲染内核只改这两处之一
      { find: /^foliate-js$/, replacement: resolve('vendor/foliate-js/view.js') },
      { find: '@core', replacement: resolve('src/core') },
      { find: '@renderer', replacement: resolve('src/renderer/src') }
    ]
  },
  server: {
    host: '127.0.0.1',
    port: 5273,
    strictPort: false
  },
  build: {
    outDir: resolve('dist-web'),
    emptyOutDir: true,
    target: 'es2022',
    // 手机端调试时想看真实行号：Chromium 系浏览器的远程调试直接能对上源码
    sourcemap: true
  }
})
