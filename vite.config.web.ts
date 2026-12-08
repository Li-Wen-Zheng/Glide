import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { foliatePdfPath } from './vite.plugin.foliate-pdf'
import { foliatePaginatorPatch } from './vite.plugin.foliate-paginator'

/**
 * 浏览器构建配置：把渲染层当成一个普通网页打出来。
 *
 * 存在的理由：改 UI/动效时不必每次起 Electron，直接在 Chrome 里看；
 * 也方便把某一版界面当静态站点发给别人过目。
 *
 * 与 electron.vite.config.ts 的 renderer 段保持同一套别名，
 * 但完全不引用 Electron —— 这里没有 main/preload，只有网页。
 */
export default defineConfig({
  // 入口是 src/renderer/index.html，所以 root 指到那一层，路径可以少写两级
  root: resolve('src/renderer'),
  // 用 file:// 或子目录托管时绝对路径会 404，统一走相对路径
  base: './',
  plugins: [foliatePdfPath(), foliatePaginatorPatch(), react()],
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
    // 浏览器里调试时想看真实行号：Chromium 系浏览器的远程调试直接能对上源码
    sourcemap: true
  }
})
