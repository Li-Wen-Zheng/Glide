# 架构、根目录与数据目录

返回总索引：[AGENTS.md](../../AGENTS.md)

> 改完相关代码后，按 [AGENTS.md](../../AGENTS.md) 的「每次任务完成后的必做事项」同步更新本文件。

## 依赖方向

```
renderer (sandbox, React)
   │  只能调用 window.api（preload 白名单）
preload/index.ts
   │  ipcRenderer.invoke / on
main (Node)：IPC → services → repositories → SQLite / 文件 / 网络
   │
core/：纯逻辑，三层共用，不 import electron、不 import node: 内置模块
```

- 类型契约与默认值集中在 `src/core/types.ts`（含 `AppApi`）。
- 渲染层拿不到 `ipcRenderer` / Node；新增能力必须走 preload。
- 浏览器预览由 `src/renderer/src/platform/web-api.ts` 实现同一份 `AppApi`：
  书字节/封面存 IndexedDB，AI 直接 `fetch`，词典/复习能力降级。
- 别名：`@core` → `src/core`，`@renderer` → `src/renderer/src`，
  `foliate-js` → `vendor/foliate-js/view.js`。
  桌面与网页两套构建配置都要同步改：`electron.vite.config.ts`、`vite.config.web.ts`。

## 启动链路

1. `src/main/index.ts`：单实例锁 → 日志 → 建库 → `registerIpc()` → 创建窗口（立即起屏），后台异步执行预置书导入并在完成后经 `books:seeded` 通知渲染层（`books:list`/`books:groups` 仍会在未就绪时 await）。
2. `src/preload/index.ts`：把白名单方法挂到 `window.api`，不写业务逻辑。
3. `src/renderer/src/main.tsx`：装诊断日志、hydrate 外观设置、挂载 React。
4. `src/renderer/src/App.tsx`：路由 `library / reader / review`，负责开书、合书、进复习、回复习四套过场。

## 根目录文件

| 路径 | 作用 |
|---|---|
| `package.json` | 依赖、脚本、`main: ./out/main/index.js`；Electron 45 / React 19 / TS 7 / Vite 8 |
| `electron.vite.config.ts` | 三份构建配置：main / preload / renderer；别名与两个 foliate 补丁插件（PDF、paginator） |
| `vite.config.web.ts` | 浏览器预览构建：root 为 `src/renderer`，产物 `dist-web/` |
| `vite.plugin.foliate-pdf.ts` | 构建期修补 `vendor/foliate-js/pdf.js` 的动态 URL；不要直接改子模块 |
| `vite.plugin.foliate-paginator.ts` | 构建期修补 `vendor/foliate-js/paginator.js`（离屏计数器跳过、Range 复用、容器尺寸缓存、viewSize 复用、列宽精度与边缘 1px 渗字裁剪、滚动模式 Shadow DOM 滚动条视觉定制、顺滑 relocate 节流、用户滚离锚点防回弹、跨章跳过多余等待与章节边界/百分比精确判定）；按补丁组整组命中才应用，锚点缺失就告警跳过 |
| `tsconfig.json` | 渲染层 + core 的类型检查 |
| `tsconfig.node.json` | 主进程 / preload / core + 构建配置的类型检查 |
| `electron-builder.yml` | 只打包 `out/**` 与 `package.json`；`extraResources` 带词库、词包、预置书；NSIS |
| `.gitmodules` | `vendor/foliate-js` 子模块（MIT） |
| `.gitignore` | 构建产物、`.tmp`、日志、词库/词包 db、`site/dist`、本机工具产物 |
| `LICENSE` | MIT 开源协议 |
| `README.md` | 开源产品说明、官网入口、命令与文档地图 |
| `AGENTS.md` | 给 agent 的总索引 |
| `build/` | electron-builder buildResources：图标（png / ico / 源图） |
| `test-books/glide-sample.epub` | 冒烟测试样书 |
| `out/` `dist-web/` `release/` | 构建产物，不入库 |

## 运行时数据

全部在 `%APPDATA%\Glide\`，路径统一由 `src/main/paths.ts` 派生：

- `glide.db`：书、进度、书签、高亮/笔记、卡片与复习记录、设置、阅读分段
- `library/books`、`library/covers`：导入的原始文件与封面
- `cache/tts`：朗读缓存（LRU）
- `cache/covers`：书架封面缩略图（可重建）
- `logs/main.log`：主进程日志

数据库只存**相对路径**。换机器、改安装目录不影响数据。

## 构建产物

- 安装包：`release\Glide-<版本>-setup.exe`
- 免安装目录：`release\win-unpacked\Glide.exe`
- 中间产物：`out\`
- 浏览器预览静态产物：`dist-web\`
