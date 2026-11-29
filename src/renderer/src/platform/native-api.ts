import { Capacitor } from '@capacitor/core'
import { FilePicker } from '@capawesome/capacitor-file-picker'
import type { AppApi, PickedFile } from '@core/types'
import { createWebApi } from './web-api'

/**
 * 原生壳（iOS）版的 AppApi。
 *
 * 策略：**能复用的全部复用**。数据仍然存在 WKWebView 的 IndexedDB / localStorage，
 * 因为那套代码已经在浏览器里跑通了，行为可预期；只有"WebView 干不了的事"才走原生。
 * 目前只有一件事：从系统「文件」App 里挑书。
 *
 * 为什么必须用原生选择器
 *   iOS 的 <input type="file"> 只会弹相册/受限的文档选择，给的 accept 又是扩展名
 *   （.epub/.mobi），WebKit 未必能映射成 UTType，结果就是"点了没反应"或者
 *   EPUB 全部变灰选不中。插件走的是 UIDocumentPicker，能正常选任意文件。
 *
 * 为什么不读 base64
 *   插件的 readData 会把整个文件读成 base64 字符串，官方自己标了"大文件可能崩溃"。
 *   这里改成拿 webPath（一个 WebView 能访问的地址）再 fetch 成二进制，
 *   内存占用只有文件大小本身，几十 MB 的书也不会炸。
 */

/** 把选中的文件读成二进制。优先 webPath，老版本插件只有 path 时退回 convertFileSrc */
async function readFileBytes(file: { webPath?: string; path?: string }): Promise<Uint8Array> {
  const url = file.webPath ?? (file.path ? Capacitor.convertFileSrc(file.path) : null)
  if (!url) throw new Error('系统没有给出可读的文件地址')

  const response = await fetch(url)
  if (!response.ok) throw new Error(`读取文件失败（HTTP ${response.status}）`)
  return new Uint8Array(await response.arrayBuffer())
}

async function pickFiles(): Promise<PickedFile[]> {
  // 不传 types：iOS 上未知或通配的 MIME 会让选择器直接不弹（插件 #493），
  // 支持的格式在导入阶段按扩展名校验，比在这里赌 MIME 映射可靠。
  const result = await FilePicker.pickFiles({ limit: 0 })

  const picked: PickedFile[] = []
  for (const file of result.files) {
    picked.push({
      name: file.name || '未命名',
      bytes: await readFileBytes(file)
    })
  }
  return picked
}

/** 返回 true 表示这次真的装上了原生实现 */
export function installNativeApi(): boolean {
  if (window.api) return false

  const base = createWebApi({ shell: 'native' })
  window.api = {
    ...base,
    books: {
      ...base.books,
      pick: pickFiles
    }
  }
  return true
}
