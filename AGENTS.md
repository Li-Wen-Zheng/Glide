# AGENTS.md

Glide（通阅溯源）：Windows 桌面英文阅读器，Electron + React。书、进度、笔记、复习、词典、发音全部本地。

**本文件只放必读信息。文件级细节按需打开下面的文档，不要一次性全读。**
**每次任务完成后必须更新本索引与对应 `docs/agent/*.md`，规则见文末「每次任务完成后的必做事项」。**

## 按需读取

| 要了解 / 要改什么 | 打开 |
|---|---|
| 架构、依赖方向、根目录配置、数据目录 | [docs/agent/architecture.md](docs/agent/architecture.md) |
| `src/core/` 纯逻辑：类型、SRS、AI 提示词、分词、导出 | [docs/agent/core.md](docs/agent/core.md) |
| `src/main/`：数据库、repositories、services、IPC | [docs/agent/main.md](docs/agent/main.md) |
| `src/renderer/`：页面、组件、lib、样式、浏览器预览 | [docs/agent/renderer.md](docs/agent/renderer.md) |
| `scripts/`、词库/词包构建、resources | [docs/agent/scripts-resources.md](docs/agent/scripts-resources.md) |
| 官网 `site/` | [docs/agent/site.md](docs/agent/site.md) |
| 宣传片 `promo/`（Remotion + genny 合成配乐） | [docs/agent/promo.md](docs/agent/promo.md) |
| 怎么跑测试、冒烟矩阵、CDP 用法 | [docs/agent/testing.md](docs/agent/testing.md) |
| 硬约束、新增 IPC/表/面板/动效的改动步骤 | [docs/agent/conventions.md](docs/agent/conventions.md) |
| `docs/` 设计文档索引（D1–D97 等） | [docs/agent/docs-map.md](docs/agent/docs-map.md) |

## 项目骨架

```
src/core/       平台无关纯逻辑（不 import electron / node:）
src/main/       主进程：SQLite、服务、IPC
src/preload/    window.api 白名单桥接
src/renderer/   React 界面
scripts/        构建与冒烟脚本
resources/      词库、词包、预置书
site/           独立产品官网工程（Vite + React）
promo/          独立产品宣传片工程（Remotion + genny 合成配乐）
vendor/         foliate-js（git 子模块，不要直接改）
```

## 最常用的命令

| 命令 | 作用 |
|---|---|
| `npm run dev` | Electron 开发 |
| `npm run dev:web` | 浏览器预览（无 SQLite，部分功能降级） |
| `npm run typecheck` | 两套 tsconfig 类型检查（改完先跑） |
| `npm run build` | typecheck + 构建到 `out/` |
| `npm run build:win` | 生成安装包到 `release/` |
| `npm run test:unit` | 运行全部纯函数与不启动 Electron 的回归单测 |
| `npm run smoke` | 主链路冒烟（需先启动应用并开 9222 调试端口） |

Windows PowerShell 受限时用 `npm.cmd`；若存在 `ELECTRON_RUN_AS_NODE=1` 先移除。
完整命令与冒烟矩阵见 [testing.md](docs/agent/testing.md)。

## 三条必须记住的规则

1. **`core/` 保持平台无关**：不引 Electron、不引 Node 内置模块。
2. **渲染层只通过 `window.api`**：新增能力要同步改 `core/types.ts`、`preload/index.ts`、`main/ipc/*`、`platform/web-api.ts`。
3. **数据库迁移只追加**：在 `schema.ts` 加新版本并 `SCHEMA_VERSION++`，不要修改已发布的 V1–V15。

其余约束（密钥、只读词库、显式路径、主题/动效、依赖版本）见
[conventions.md](docs/agent/conventions.md)。改架构前先按 `D<n>` 标题检索 `docs/11`（不要整本全文读入）。

## 每次任务完成后的必做事项

**改完代码必须同步更新本索引，否则视为任务未完成。**

1. 新增 / 删除 / 重命名文件：在对应的 `docs/agent/*.md` 里补上或删除职责说明。
2. 新增功能域：新建 `docs/agent/<领域>.md`，并在上面的「按需读取」表格里加链接。
3. 新增 IPC / 数据库表 / 命令 / 脚本 / 资源：同步更新 `main.md`、`testing.md`、`scripts-resources.md` 等对应文件。
4. 检查所有相对链接仍有效；`AGENTS.md` 保持简短，只放索引与硬规则，细节放 `docs/agent/`。

不要只改代码不改文档：文件地图与现状不一致会直接误导后续 agent。
