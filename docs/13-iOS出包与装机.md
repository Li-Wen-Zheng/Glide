# iOS 出包与装机（免 99 美元路线）

> 一句话：**GitHub Actions 编出未签名 IPA → AltStore 用你的免费 Apple ID 重签装进手机 → 每 7 天续签一次。**
> 全程不需要 Mac，也不需要付费开发者账号。

---

## 一、这条链路由哪几段组成

| 环节 | 在哪跑 | 干什么 | 对应文件 |
|---|---|---|---|
| 网页打包 | 任意系统 | React 界面打成纯静态站点 `dist-web/` | [vite.config.web.ts](../vite.config.web.ts) |
| 同步进原生工程 | macOS（CI） | 把 `dist-web/` 复制进 `ios/App/App/public`，跑 `pod install` | `capacitor.config.ts` |
| 编译 | macOS（CI） | `xcodebuild` 出 `App.app`，**不签名** | [.github/workflows/ios.yml](../.github/workflows/ios.yml) |
| 打包 | macOS（CI） | `Payload/App.app` 压成 `AYreader-unsigned.ipa` | 同上 |
| 重签 + 安装 | 你的 Windows + iPhone | AltStore 用你的 Apple ID 重新签名，装进系统 | AltStore |

为什么是"未签名 IPA"：免费 Apple ID 的证书**必须由你自己的账号签发**，别人（包括 CI）签的都不作数。所以 CI 只负责编译，签名这一步留给你手机旁边的 AltStore 做。

---

## 二、跑一次构建

1. 把仓库推到 GitHub（私有库也可以）。
2. 打开仓库页 → **Actions** → 左侧 **iOS 出包** → **Run workflow** → 分支选 `main` → 绿色按钮。
3. 等 8–12 分钟。
4. 构建页最下面 **Artifacts** → 下载 `AYreader-unsigned-ipa`，解压得到 `AYreader-unsigned.ipa`。

**关于额度**：Actions 免费额度 2000 分钟/月，但 macOS runner 按 **10 倍**计费，等于只有 200 分钟——一次构建约 10 分钟，一个月大概能跑 20 次。所以工作流只在**手动触发**和**打 `ios-*` tag** 时跑，没有挂 `on: push`。

---

## 三、Windows 上装 AltStore（只做一次）

官方文档：<https://faq.altstore.io/altstore-classic/how-to-install-altstore-windows>

1. 从 **Apple 官网**装 iTunes 和 iCloud。
   ⚠️ 必须是官网版，**不能**用 Microsoft Store 版，否则 AltServer 找不到 iCloud 的组件。
   - iTunes：<https://www.apple.com/itunes/download/win64>
   - iCloud：<https://updates.cdn-apple.com/2020/windows/001-39935-20200911-1A70AA56-F448-11EA-8CC0-99D41950005E/iCloudSetup.exe>
2. 下载 AltServer for Windows 并安装：<https://cdn.altstore.io/file/altstore/altinstaller.zip>
3. **以管理员身份**运行 AltServer（开始菜单搜 AltServer → 右键 → 以管理员身份运行），允许它访问专用网络。
4. 数据线连上 iPhone，解锁，手机上点"信任此电脑"。
5. 打开 iTunes，用你的 Apple ID 登录，在设备页勾上"**通过 Wi-Fi 同步**"。
6. 点任务栏的 AltServer 图标 → **Install AltStore** → 选你的设备 → 输入 Apple ID 和密码。
   （Apple ID 只发给 Apple 的服务器，AltServer 不保存。）
7. 手机上：设置 → 通用 → **VPN与设备管理**（旧系统叫"描述文件"）→ 点你的 Apple ID → 信任。
8. iOS 16 及以上还要开开发者模式：设置 → 隐私与安全性 → **开发者模式** → 打开 → **重启手机**。

---

## 四、把 IPA 装进手机

**第一步：先把 ipa 送到手机上。** Windows 没有 AirDrop，这步绕不开：

- 打开 <https://www.icloud.com/iclouddrive>，用手机上同一个 Apple ID 登录 → 上传 → 把 `AYreader-unsigned.ipa` 拖进去
- iPhone 打开「文件」App → **iCloud 云盘** → 下拉刷新，就能看到这个 ipa
- 用微信/QQ 发给自己再「存储到文件」也行，但 `.ipa` 有时会被拦，还是 iCloud 云盘最稳

**第二步：让 AltStore 去签它。**

1. iPhone 连着和 AltServer 同一个 Wi-Fi。
2. 打开 AltStore → **My Apps** → 左上角 **+** → 在文件选择器里选那个 `AYreader-unsigned.ipa`。
3. 输入 Apple ID，等它签好并安装（约 1–2 分钟，中途别锁屏）。
4. 回到桌面，点开 AYreader。

> 装不上时先排查这三个：iPhone 和电脑不在同一个 Wi-Fi、AltServer 没以管理员身份运行、iOS 没开开发者模式。

---

## 五、7 天怎么续

| 问题 | 答案 |
|---|---|
| 到期是什么表现 | 图标还在，点开闪一下退回桌面，提示"无法验证 App" |
| 怎么续 | 打开 AltStore → My Apps → 下拉刷新（或长按 App → Refresh） |
| 会丢书和生词吗 | **不会**。续签是覆盖安装，容器里的数据保留 |
| 什么情况会丢 | 卸载重装、改 Bundle ID、换一个 Apple ID 签 |
| 必须开电脑吗 | 不一定。AltStore 2.3 起支持 Remote AltServer（设置里开启），手机自己就能续；否则要求电脑开着 AltServer 且在同一 Wi-Fi |
| 能装几个 App | 免费账号同时最多 3 个自签 App；每 7 天最多注册 10 个 App ID（[官方说明](https://faq.altstore.io/altstore-classic/app-ids)） |

---

## 六、这版 iOS App 的能力边界

| 能力 | 现在的状态 |
|---|---|
| 打开 EPUB、分页、翻页、进度记忆 | 能用（foliate-js 在 WKWebView 里跑） |
| 字号 / 行距 / 主题 | 能用（和桌面版同一套设置） |
| 数据存哪 | **书的字节与封面 → 沙盒 `Documents/` 真实文件**；书单、进度、生词 → localStorage |
| 本地牛津高阶词典（336MB） | **不能用**——那套 MDX 依赖 Node 文件系统，手机上得换方案 |
| AI 解释 | **已接真接口**，流式；Key 存在 localStorage（见下） |
| 从「文件」App 导入 EPUB | 已接原生选择器（`FilePickerPlugin`），待真机验证 |
| 首次启动 | 会自动装一本示例书（`The Quiet Harbor`），删掉后不会再出现 |

**为什么这次敢用文件而不是 IndexedDB**：`@capacitor/filesystem` 有两个身份——
在 iOS 上写进 App 沙盒的真实文件（能被 iCloud 备份、不随 WebView 网站数据被清理），
在浏览器预览里它自己退化成 IndexedDB。所以**同一份代码在预览里验证过的路径，就是手机上跑的路径**。
代价是原生端二进制要走 base64（插件只接受 base64 写文件），一本书 10MB 多花一两百毫秒；
实测示例书（39.7KB）读回来字节数与文件头完全一致。

**跨域这件事查过了，结论和直觉相反**：DeepSeek 的接口会把 `capacitor://localhost` 原样回写成
`access-control-allow-origin`，并允许 `authorization` 请求头；`api.dictionaryapi.dev` 更是直接 `*`。
所以 **WKWebView 里直接 `fetch` 就能用，而且能流式**，不需要 `CapacitorHttp` 绕。
（`capacitor://localhost` 在 Capacitor 里被当作安全上下文，`crypto.subtle` 也可用。）

**API Key 存在哪**：桌面版走 Electron 的 `safeStorage`（系统级加密）；
手机和浏览器版没有等价物，Key 明存在 `localStorage` 的 `ayreader.web.ai-key` 里。
这是本地自用 App、Key 不出本机，先接受；真要更严就得上 iOS Keychain 插件。
流式请求本身走 `core/ai/stream.ts`，和桌面版是同一份代码——两端的回答结构不会分叉。

---

## 七、构建失败了看哪里

| 症状 | 多半是 |
|---|---|
| `npm ci` 失败 | `package-lock.json` 没跟着 `package.json` 更新，本地跑一遍 `npm install` 再提交 |
| 报 `vendor/foliate-js` 目录为空 | checkout 没带 `submodules: recursive` |
| `pod install` 失败 | runner 上没有 CocoaPods（工作流里有兜底 `brew install cocoapods`），或网络拉不到 pod |
| `xcodebuild` 报签名错误 | `CODE_SIGNING_ALLOWED=NO` 没生效；检查工作流里的四个 `CODE_SIGN*` 参数是否被改过 |
| 装上去白屏 | 先看 `dist-web/index.html` 里资源是不是 `./assets/...`（相对路径）；再用 Mac 的 Safari「开发」菜单连 WebView 看 console |
| AltStore 装到一半失败 | 看 [错误码表](https://faq.altstore.io/altstore-classic/error-codes) |

---

## 八、触屏交互（和桌面不是同一套）

鼠标那套（悬停高亮、拖选 `mouseup`、Ctrl/Shift 扩句）在 iPhone 上全部失效：
没有 hover，长按选词由**系统**处理、不会派发 `mouseup`，修饰键也不存在。
所以触屏走另一条路：

| 动作 | 行为 | 实现位置 |
|---|---|---|
| 长按选词 / 拖手柄 | 选区稳定 260ms 后弹自己的菜单 | `selectionchange` + 防抖 |
| 点左侧 30% | 上一页 | `click`，`clientX / 宽度 < 0.3` |
| 点其余区域 | 下一页 | 同上 |
| 菜单开着时点正文 | 关菜单（不会再弹一次） | 读 `menuOpenRef` |
| 系统"拷贝/查询"气泡 | 已压掉 | 书页 CSS `-webkit-touch-callout: none` |

判断"是不是触屏"用 `matchMedia('(hover: none) and (pointer: coarse)')`，不看 UA——
iPadOS 的 UA 会伪装成 Mac，而这个媒体查询是浏览器对输入能力的真实回答。
菜单在触屏下加高到 44px（iOS 人机界面指南的下限），夜间主题也跟着走。

**真机上要重点看四件事**：长按选词后菜单是否准时出现、系统气泡是否真的没了、
点击翻页会不会误触、选择手柄和菜单会不会抢位置。

---

## 九、图标、启动图与文件共享

图标和启动图是**用现有品牌标识渲染出来的**，不是另外画一张：
`.tmp/make-icons.mjs` 起一个 Chrome，把 `Brand.tsx` 里那段 SVG 按 1024 和 2732
两个尺寸原样截屏，写进 `ios/App/App/Assets.xcassets/`。好处是颜色、字形、圆角和界面上
一模一样，改品牌只需要改一处。

| 资产 | 尺寸 | 注意 |
|---|---|---|
| `AppIcon-512@2x.png` | 1024×1024 | 必须满出血正方形，圆角由 iOS 自己切 |
| `splash-2732x2732*.png` | 2732×2732 | LaunchScreen 用 `scaleAspectFill`，方图在竖屏会被左右裁，内容要收在中央约 46% |

`Info.plist` 里加了两个键：

- `UIFileSharingEnabled` — 让「文件」App 能看到 AYreader 的 Documents
- `LSSupportsOpeningDocumentsInPlace` — 允许就地打开，而不是每次拷贝副本

配合它，书的文件存在 `Documents/books/`（不是 `Library/`），所以你能在「文件」App 里
把书拷出来备份，也能直接把 EPUB 拖进那个文件夹。**代价**：用户也能手动删改，
所以读取失败时给的是"这本书的文件不在了"这种明确提示，而不是静默崩溃。

> ⚠️ **`ios/` 目录必须提交进 git**。图标、启动图、Info.plist 都在里面；
> 工作流只在 `ios/` 不存在时才重新生成，一旦重新生成，这些定制就退回 Capacitor 默认。

**生词本导出**走同一条路：CSV 写到 `Documents/exports/生词本-日期.csv`，
「文件」App 里能在 AYreader 文件夹下看到；浏览器预览额外触发一次下载（否则看不到产物）。
CSV 列是：词条 / 释义 / 原句 / 书名 / 笔记 / 加入时间——加“笔记”是为了让它同时能当备份用。

**设置页按平台裁剪**（`getShell()`）：手机上不显示「修饰键」（没有 Ctrl/Shift 可用）
和「本地词典」（336MB 的 MDX 依赖 Node 文件系统，装不了），`API Key 存在哪` 的说明
也按桌面/手机/浏览器分别写——原先那句“Windows DPAPI”在手机上是错的。

---

## 十、真机验收清单

装好后按顺序走一遍，大约 10 分钟。每一步都写了「看到别的说明什么」。
**遇到任何不对，先去 设置 → 诊断日志 → 复制日志**——iOS 上没 Mac 就连不了 Safari 调试器，
那是唯一的现场记录。

> 这份清单里 **A、B、C、D、E 共 12 步已经自动化了**：`npm run e2e:mobile`
> 会自己起预览服务、起假 AI 接口、开无头 Chrome（390×844 + 触屏模拟）跑一遍，
> 输出 14 项通过/失败。所以真机上如果某一步不对，跑一次这个脚本就能判断
> 是"代码坏了"还是"iOS 行为不同"。
> 只有 F（七天续签）和几条系统行为（系统气泡、安全区留白）必须真机确认。

### A. 启动

| # | 操作 | 应该看到 | 如果不对 |
|---|---|---|---|
| 1 | 点图标 | 米白启动图（品牌书标）→ 深墨开屏 → 书库 | 一直白屏：看诊断日志，再查第七节 |
| 2 | 看书架 | 1 本 `The Quiet Harbor`（示例书自动入架） | 空书架：示例书没种进去，日志里会有 fetch 失败 |

### B. 阅读

| # | 操作 | 应该看到 | 如果不对 |
|---|---|---|---|
| 3 | 点书 | 过场后停在第 1 页，底部「第 1 / N 页」 | 提示"打不开"：书文件没写进 `Documents/books` |
| 4 | 点屏幕右侧 / 左侧 | 页码 +1 / −1 | 不翻页：`click` 没进 iframe，日志查 |
| 5 | 排版里调字号、切夜间 | 立刻生效 | 不生效：样式注入失败 |
| 6 | 杀掉 App 重开 | 回到上次读到的位置 | 回到第 1 页：进度没写进 localStorage |

### C. 划词（最需要真机确认的一环）

| # | 操作 | 应该看到 | 如果不对 |
|---|---|---|---|
| 7 | 长按一段文字，松手 | 系统选择手柄 + 约 0.3 秒后弹出自己的菜单 | 弹的是系统「拷贝/查询」气泡：`-webkit-touch-callout` 没生效；什么都不弹：日志里看 selectionchange |
| 8 | 菜单开着时点正文 | 菜单收起，不会又弹一次 | 又弹一次：`menuOpenRef` 判断失效 |
| 9 | 拖选择手柄扩大范围 | 菜单跟着移到选区下方 | 位置错：iframe 坐标换算偏了 |

### D. AI

| # | 操作 | 应该看到 | 如果不对 |
|---|---|---|---|
| 10 | 设置 → 填 Key → 保存并测试连接 | 「连接正常（…）」 | 键盘挡住输入框：告诉我，我加 `@capacitor/keyboard` |
| 11 | 长按选一句 → 问 AI | 文字逐字出现 | 一次性出现：流式被缓冲，记下现象 |

### E. 数据

| # | 操作 | 应该看到 | 如果不对 |
|---|---|---|---|
| 12 | 选词 → 加入生词本 | 书库生词角标 +1 | 没加：AI 面板/菜单里 add 失败，看日志 |
| 13 | 生词本 → 导出 CSV | 「文件」App → AYreader → exports 里有那个 CSV，Numbers 能打开 | 没有这个文件夹：`UIFileSharingEnabled` 没生效 |
| 14 | 卸载重装 | 书和生词会清空（预期） | — 备份靠 exports 里的 CSV |

### F. 七天

| # | 操作 | 应该看到 |
|---|---|---|
| 15 | 证书过期后点开 | 闪退（正常现象） |
| 16 | AltStore → My Apps → 下拉刷新 | 恢复可用，**书和生词都在** |

---

## 十一、下一步（按顺序）

1. 真机跑上面的清单，把不对的地方发我（附诊断日志）
2. 键盘遮挡如果真发生，加 `@capacitor/keyboard` 并把 resize 设成 native
3. 词典：本地 336MB 的 MDX 用不了，要么按需下载进沙盒，要么只留在线的（已经能用）

---

## 十二、日常开发命令

| 命令 | 干什么 |
|---|---|
| `npm run dev:web` | 浏览器预览（390 手机尺寸下改 UI 最快） |
| `npm run e2e:mobile` | 手机尺寸端到端验收（14 项，需要本机有 Chrome） |
| `npm run typecheck` | 双端类型检查（renderer + main） |
| `npm run build:web` | 打 `dist-web`（Capacitor 的输入） |
| `npm run build` | 打桌面版（三个进程） |
| `npx cap sync ios` | 把 `dist-web` 同步进 `ios/`（装插件后也要跑） |
