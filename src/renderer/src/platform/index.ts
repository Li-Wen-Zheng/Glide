import { createWebApi, isNativeShell } from './web-api'

export type Shell = 'electron' | 'native' | 'web'

let currentShell: Shell = 'web'

/**
 * 当前跑在哪种壳里。界面需要按平台改文案/隐藏选项时读它。
 *
 * 为什么不让界面去问 AppApi：那会为了"我现在在哪"这种界面问题
 * 去给 40 个业务方法加一个环境字段。启动时已经决定过一次，记下来就行。
 */
export function getShell(): Shell {
  return currentShell
}

/**
 * 启动时决定 window.api 由谁来提供。
 *
 *   electron → preload 已经注入了，什么都不做
 *   native   → Capacitor 的 WKWebView，用原生选择器 + 本地存储
 *   web      → 浏览器预览，全假数据
 *
 * 原生那一支用动态 import：插件只会在手机上真正加载，
 * 免得把一堆原生桥接代码塞进桌面端和浏览器预览的包里。
 */
export async function installApi(): Promise<Shell> {
  if (window.api) {
    currentShell = 'electron'
    return currentShell
  }

  if (isNativeShell()) {
    const { installNativeApi } = await import('./native-api')
    installNativeApi()
    currentShell = 'native'
    return currentShell
  }

  window.api = createWebApi()
  currentShell = 'web'
  return currentShell
}
