import type { CapacitorConfig } from '@capacitor/cli'

/**
 * Capacitor 配置：把 dist-web 这个纯静态站点装进 iOS 的 WKWebView 壳里。
 *
 * 几个非默认值的理由：
 *   - contentInset: 'never'：阅读页要自己贴满全屏，系统再插一层内边距会让
 *     分栏高度算错，翻页时底部会多出一条空白。
 *   - zoomEnabled: false：整页缩放会把分栏排版顶乱；正文大小由阅读器自己的
 *     字号设置控制（A− / A+），不是靠浏览器缩放。
 *   - webContentsDebuggingEnabled: true：真机出问题时可以用 Mac 的 Safari
 *     「开发」菜单直接连上 WebView 看报错。自用 App 不需要关。
 *
 * appId 与 Electron 侧的 AppUserModelId 保持一致（com.ayreader.app）。
 */
const config: CapacitorConfig = {
  appId: 'com.ayreader.app',
  appName: 'AYreader',
  webDir: 'dist-web',
  ios: {
    contentInset: 'never',
    backgroundColor: '#f7f1e6',
    zoomEnabled: false,
    scrollEnabled: true,
    // 自签自用，不限制只能导航到备案过的域名（AI 接口、在线词典都是外部域名）
    limitsNavigationsToAppBoundDomains: false,
    scheme: 'ayreader',
    webContentsDebuggingEnabled: true
  }
}

export default config
