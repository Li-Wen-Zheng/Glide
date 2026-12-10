# 硬约束与改动配方

返回总索引：[AGENTS.md](../../AGENTS.md) · 架构见 [architecture.md](architecture.md)

> 改完相关代码后，按 [AGENTS.md](../../AGENTS.md) 的「每次任务完成后的必做事项」同步更新本文件。

## 必须遵守

1. **`core/` 保持平台无关**：不引 Electron、不引 Node 内置模块。
2. **渲染层只通过 `window.api`**：新增能力要同时改 `core/types.ts`（`AppApi`）、`preload/index.ts`、
   `main/ipc/*` 与 `renderer/src/platform/web-api.ts`（浏览器兜底）。
3. **数据库迁移只追加不改旧版**：新增表/列 → 在 `schema.ts` 追加 `V17` + `SCHEMA_VERSION++`，
   再写 repository；不要修改 V1–V16，否则老用户库不会升级。
4. **数据库只存相对路径**，绝对路径一律经 `paths.ts` 派生。
5. **密钥只走 `safeStorage`**：不写数据库、不写日志、不进备份；界面只暴露「有没有配」。
6. **`resources/dict*` 只读**：词库/词包是随包静态文件，查词服务以 `readOnly` 打开，永不写入。
7. **显式导出路径默认忽略**：只有 `GLIDE_ALLOW_EXPLICIT_PATHS=1` 的测试进程放行，防止 XSS 任意写盘。
8. **主题/动效规范**：颜色只引用 `global.css` token；动效尊重 `prefers-reduced-motion`；新增样式用
   BEM 块名，覆盖全局类必须双类选择器。
9. **依赖版本**：`ts-fsrs` 锁 5.x（6.x 要求 Node >=24）；`foliate-js` 是子模块，不直接改，
   需要补丁时加 Vite 插件并同时注册到 `electron.vite.config.ts` 与 `vite.config.web.ts`
   （现有 `vite.plugin.foliate-pdf.ts`、`vite.plugin.foliate-paginator.ts`）。
10. **性能敏感区**：书页测量、封面、搜索索引都在后台/按需做；不要重新引入同步全章扫描、
    每页 `getBoundingClientRect` 轮询或重型 UI 依赖。

## 新增一个 IPC 能力

1. `src/core/types.ts`：补类型并在 `AppApi` 里声明方法。
2. `src/preload/index.ts`：加一行 `ipcRenderer.invoke('域:动作', ...)`。
3. `src/main/ipc/` 对应文件注册 handler（若是新域，新建文件并在 `ipc/index.ts` 调 `register*Ipc()`）。
4. `src/renderer/src/platform/web-api.ts`：给浏览器版实现或降级。
5. UI 调用 `window.api.xxx`。

## 新增表 / 字段

1. `src/main/db/schema.ts` 追加迁移 + `SCHEMA_VERSION++`。
2. 在 `src/main/db/repositories/` 写读写函数（上层不要直接拼 SQL）。
3. 需要 IPC 时按上面的配方暴露。

## 新增面板 / 页面

1. 组件放 `src/renderer/src/components/`（页面放 `pages/`），样式放 `styles/` 并引用 token。
2. 页面级路由改 `App.tsx`；弹窗复用 `ui.css` / `ConfirmModal` / `use-modal-close`。
3. 若需要新数据，走 `AppApi` 而不是直接访问文件/数据库。

## 新增开合书样式

1. 在 `lib/book-motion.ts` 注册 Stage / Poster / `open` / `close` 时序；合书默认是开书倒放。
2. 舞台组件（参照 `BookStageInk.tsx`）+ `lib/book-motion-*-runtime.ts`
   （所有动画统一 duration、delay=0，创建后先 pause，便于整条倒放）+ 样式文件。
3. 设置页试看、`BookOpening` / `BookClosing` 会自动按注册表工作。

## 更新词库 / 词包

1. 用 `scripts/build-dict-v2.mjs` / `build-dict-audio.mjs`（或 GPU 版）生成新 db 到 `resources/`。
2. 改 `electron-builder.yml` 的 `extraResources.filter` 版本号；同步 README 与 `resources/dict*/ATTRIBUTIONS.md`。
3. db 不进 git；许可/署名文件必须一起更新。
