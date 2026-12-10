# 测试与验证

返回总索引：[AGENTS.md](../../AGENTS.md) · 命令与环境坑见 [docs/10](../10-开发环境与命令手册.md)

> 改完相关代码后，按 [AGENTS.md](../../AGENTS.md) 的「每次任务完成后的必做事项」同步更新本文件。

## 基础命令

| 命令 | 作用 |
|---|---|
| `npm run typecheck` | 两套 tsconfig 全量类型检查（改完先跑） |
| `npm run build` | typecheck + 构建到 `out/` |
| `npm run build:win` | 构建并生成安装包到 `release/` |
| `npm run dev:web` | 浏览器预览（无 SQLite，部分能力降级） |

## 冒烟（真实 Electron + CDP）

脚本不会自己启动应用：先启动应用并打开远程调试端口（默认 9222），再跑脚本。

```powershell
npm run dev -- -- --remote-debugging-port=9222
npm run smoke                     # 导入→阅读→翻页→目录→排版→进度
$env:CDP_PORT=9223; npm run smoke # 连打包版
```

| 命令 | 覆盖 |
|---|---|
| `npm run smoke` | 主链路：导入、阅读、翻页、目录、排版、进度、主题 |
| `smoke:selection` / `smoke:review` / `smoke:tts` | 划词 / 复习 / 朗读逐词高亮 |
| `smoke:ai` | AI 链路（需要 `GLIDE_TEST_KEY` 真实 Key，会产生少量费用） |
| `smoke:dict` / `smoke:dict:panel` / `smoke:dict:audio` | 词库数据 / 查词面板 / 词包发音 |
| `smoke:opt` / `opt-v2` 脚本 | 可优化项专项（Alt 悬停、静默收词、语境轮换、导出等） |
| `npm run test:unit` | 一次性跑完所有不启动 Electron 的纯函数与回归单测（推荐改完先跑） |
| `test:srs` | FSRS 调度纯函数单测 |
| `smoke:sentence` / `smoke:rects` | 选句边界 / 行矩形合并纯函数回归（不启动 Electron） |

全部纯函数与回归单测已收敛到 `npm run test:unit`，也可按单项运行：

```powershell
node --experimental-strip-types scripts/reading-time-export-test.mjs
node --experimental-strip-types scripts/opt-v2-test.mjs
node --experimental-strip-types scripts/layout-spread-test.mjs
node --experimental-strip-types scripts/scroll-boundary-test.mjs
node --experimental-strip-types scripts/translate-lookup-test.mjs
node --experimental-strip-types scripts/companion-window-test.mjs
node --experimental-strip-types scripts/window-state-test.mjs
node --experimental-strip-types scripts/desktop-conventions-test.mjs
node --experimental-strip-types scripts/encounter-test.mjs
node --experimental-strip-types scripts/ai-terms-history-test.mjs
node --experimental-strip-types scripts/bookmark-sentence-test.mjs
```

## 注意

- Windows PowerShell 执行策略为 Restricted 时用 `npm.cmd`。
- 若存在 `ELECTRON_RUN_AS_NODE=1` 先移除，否则 Electron 会退化成纯 Node。
- CDP 冒烟建议带 `--user-data-dir=.tmp\...` 用隔离 profile，避免污染日常书库。
- `features-smoke.mjs` 需要被测进程带 `GLIDE_ALLOW_EXPLICIT_PATHS=1`，否则会卡在系统保存对话框。
- 改阅读器、导入、进度、主题后至少跑 `smoke`；改划词/复习/朗读/词典跑对应专项。
