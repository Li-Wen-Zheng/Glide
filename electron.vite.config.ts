import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { foliatePdfPath } from './vite.plugin.foliate-pdf'
import { foliatePaginatorPatch } from './vite.plugin.foliate-paginator'

// 三份构建配置：主进程 / 预加载 / 渲染进程。
// core/ 是平台无关层，三层都可以引用（用 @core 别名）。
export default defineConfig({
  main: {
    // 主进程依赖都从 node_modules 外部化；词典解析库移除后不再需要例外
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@core': resolve('src/core')
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@core': resolve('src/core')
      }
    }
  },
  renderer: {
    resolve: {
      // foliate-js 用别名指向 vendor 里的入口，这样代码里是 import 'foliate-js'，
      // 而不是一串 ../../ 相对路径；升级/替换渲染内核只改这一行。
      alias: [
        { find: /^foliate-js$/, replacement: resolve('vendor/foliate-js/view.js') },
        { find: '@core', replacement: resolve('src/core') },
        { find: '@renderer', replacement: resolve('src/renderer/src') }
      ]
    },
    plugins: [foliatePdfPath(), foliatePaginatorPatch(), react()]
  }
})
