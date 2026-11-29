import type { Plugin } from 'vite'

/**
 * 修 foliate-js 的 PDF 资源路径。
 *
 * 背景（2026-11 实测）：vendor/foliate-js/pdf.js 第一行是
 *   const pdfjsPath = path => new URL(`vendor/pdfjs/${path}`, import.meta.url).toString()
 * 新版 Vite/Rolldown 在分析 `new URL(动态字符串, import.meta.url)` 时会生成
 * `import.meta.glob('vendor/pdfjs/*')`，而 glob 模式必须以斜杠开头、或以 ./ ../ 开头、
 * 或用递归通配——裸写的 vendor/pdfjs 不合法，于是构建报 Invalid glob pattern、
 * 退出码 1，npm run build 直接断掉。
 *
 * 修法只加一个 './'：`./vendor/pdfjs/` 相对 pdf.js 自身位置解析，
 * 语义与原来完全一致，但 glob 模式合法了，PDF 的 worker、cmaps、标准字体
 * 也能被正确收进产物。
 *
 * 为什么不直接改 vendor：它是 git submodule，项目约定"锁 commit、可整体升级"，
 * 本地改动会在下次 git submodule update 时消失。插件是外挂的，升级后若上游
 * 自己修好了，这个 replace 匹配不到、等于空操作，不会坏事。
 */
export function foliatePdfPath(): Plugin {
  return {
    name: 'ayreader:foliate-pdf-path',
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('foliate-js') || !id.endsWith('pdf.js')) return null
      if (!code.includes('new URL(`vendor/pdfjs/')) return null
      return {
        code: code.replaceAll('new URL(`vendor/pdfjs/', 'new URL(`./vendor/pdfjs/'),
        map: null
      }
    }
  }
}
