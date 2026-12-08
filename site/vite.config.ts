import { readFileSync } from 'node:fs'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * GSAP 的免费许可要求保留版权声明，而生产构建的压缩器会把源码里的 `/*!` 注释删掉。
 * 这里从安装的包里原样取出声明，重新贴到入口 chunk 头部。
 */
function preserveNotices(): Plugin {
  return {
    name: 'preserve-notices',
    apply: 'build',
    generateBundle(_options, bundle) {
      const gsapBanner = readFileSync('node_modules/gsap/gsap-core.js', 'utf8').match(/\/\*![\s\S]*?\*\//)?.[0]
      const notice = [
        gsapBanner,
        '/*! lenis 1.3.30 — https://github.com/darkroomengineering/lenis — MIT License */',
        '/*! lucide-react 1.87.0 — https://lucide.dev — ISC License */',
      ]
        .filter(Boolean)
        .join('\n')

      for (const chunk of Object.values(bundle)) {
        if (chunk.type === 'chunk' && chunk.isEntry) chunk.code = `${notice}\n${chunk.code}`
      }
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [react(), preserveNotices()],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
  },
  server: { host: '127.0.0.1', port: 5173 },
  preview: { host: '127.0.0.1', port: 4173 },
})
