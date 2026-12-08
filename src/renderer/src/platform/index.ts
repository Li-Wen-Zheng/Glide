import { createWebApi } from './web-api'

export type Shell = 'electron' | 'web'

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
 *   web      → 浏览器预览（`npm run dev:web`），数据落 localStorage + IndexedDB
 */
export async function installApi(): Promise<Shell> {
  if (window.api) {
    currentShell = 'electron'
    return currentShell
  }

  window.api = createWebApi()
  currentShell = 'web'
  return currentShell
}
