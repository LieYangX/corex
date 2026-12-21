# CoreX（核心X）

**人接上 AI 的最后一道桥梁。**

CoreX 是一个本地优先的桌面 AI 工作台。多项任务同时推进，资料、会话和 AI 产出不断增加，人很容易把时间花在找文件、对进度和重讲背景上。CoreX 把任务、知识、记忆与文件放进同一个工作台，让人和 AI 都能接着已有的工作继续。

[官网与产品预览](https://lieyangx.github.io/corex/) · [下载安装包](https://github.com/LieYangX/corex/releases/latest)

## CoreX 帮你解决什么

- **管好多项并行任务**。用流程记录进度，用待办排优先级。每项任务有独立的工作目录和执行轨迹，切换回来可以恢复文件标签和阅读位置。
- **从不断增长的信息里找回有用的知识**。把文档、笔记和交接记录收进本地知识库，用语义与关键词检索原文。把可复用的经验、偏好和结论存为 AI 记忆，跨会话找回。
- **让 AI 接上真实的工作**。通过 MCP 让 Codex、Claude Code、opencode 等工具共用知识库、AI 记忆、任务和待办。也可以复制任务上下文，把已确认的结论、下一步和文件引用交给 AI。

CoreX 将工作数据存储在本机。由你决定接入哪些 AI 工具、推进哪项任务、确认哪些结果，把时间留给判断和创造。

## 功能总览

| 模块               | 能力                                                                                                                                                                    |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **浏览器操作**     | 外部 AI 工具驱动本机 Chrome / Edge（独立自动化配置、登录态保留）：元素识别、点击输入、接口（XHR/fetch）抓包、截图；工具随 MCP 服务开关启停 |
| **本地决策模型**   | 内置 Laya 小模型（原生问答式推理），可经本地 HTTP（`/decide`）提供给外部程序；模型安装 / 测试 / API 开关在「设置 → 决策模型」 |
| **知识库检索增强** | 门控查询改写 → 双路召回（向量 + FTS）→ RRF 融合 → 模型重排 → 语义分带重排，结果缓存                                                                                     |
| **文档转换**       | doc / docx / xls / xlsx 转 Markdown 入知识库，内嵌图片自动落盘                                                                                                  |
| **AI 记忆**        | 跨会话长期记忆：双路召回 + 重要度 × 时间衰减，自动合并去重与过期清理                                                                                                    |
| **MCP 服务**       | 本机能力经 streamable HTTP + Token 暴露给外部 AI 工具（opencode / Claude Code / Codex 等）                                                                              |
| **流程引擎**       | 可视化单线流程（定义 → 发布 → 运行），节点事件绑定插件，运行绑定不可变版本快照                                                                                          |
| **任务系统**       | 流程的人工执行实例：节点推进 / 回退、独立工作目录、版本升级、轨迹留痕                                                                                                   |
| **插件体系**       | 流程插件（flow）与内嵌插件（embed）均使用声明式权限；安装包只包含内置流程插件，外部插件通过 ZIP 导入。 |
| **文件与编辑**     | 多标签编辑、VS Code 风格拆分窗格、查找替换、临时文件、内置 Git 版本控制与回退                                                                                           |
| **全局搜索**       | `Ctrl+K` 跨库检索文件，直达工作台                                                                                                                                       |

### 接续与交接任务

- **首页 → 恢复工作现场**：恢复未结束任务的文件标签、当前文件和阅读位置；未保存内容不属于快照。
- **任务详情 → 复制任务上下文**：编辑结论和下一步，勾选文件，在预览确认后复制；不读取文件正文或调用模型。
- **全局搜索 `Ctrl+K`**：输入 `>` 查找操作，可聚焦任务、切换已打开标签、新建待办或新建临时文件。
- **任务交接**：完成任务后可保存 Markdown 交接记录，并选择建立知识库索引或保存带原文链接的任务记忆。

## 官网维护

官网源码在 `site/`，直接打开 `site/index.html` 即可预览。GitHub Pages 通过独立工作流部署该目录。更新官网提供的安装包时，同步核对页面版本号与 GitHub Release 文件名；替换产品截图前，先移除内部插件、项目名称和文件内容。

## 技术栈

| 层         | 技术                                                                                                                             |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 桌面框架   | [Electron 39](https://www.electronjs.org/)                                                                                       |
| 构建工具   | [electron-vite 5](https://electron-vite.org/) + [Vite 7](https://vitejs.dev/)                                                    |
| 前端框架   | Vue 3（Composition API）+ vue-router                                                                                             |
| 本地模型   | [transformers.js 4](https://huggingface.co/docs/transformers.js)（ONNX 量化，离线推理）                                          |
| 浏览器自动化 | [Playwright](https://playwright.dev/)（playwright-core 驱动系统 Chrome / Edge，不下载浏览器；Laya 推理走 onnxruntime-node）   |
| 数据库     | [better-sqlite3 12](https://github.com/WiseLibs/better-sqlite3) + [sqlite-vec](https://github.com/asg017/sqlite-vec)（向量检索） |
| ORM / 迁移 | [Drizzle ORM](https://orm.drizzle.team/) + Drizzle Kit                                                                           |
| 打包       | electron-builder 26                                                                                                              |
| 质量工具   | ESLint + Prettier + Vitest（`npm run check` 一键闸门）                                                                           |

## 快速开始

> 需要 Node.js 20+（项目通过 `.node-version` 声明，vfox 用户会自动切换到 22.22.3）。

```bash
# 1. 安装依赖
#    postinstall 会做两件事：为 Electron ABI 准备 better-sqlite3 二进制；
#    下载知识库三个本地模型到 resources/（约 440MB，已存在则跳过，可用 HF_MIRROR 换镜像）
npm install

# 2. 启动开发模式（热更新）
npm run dev
```

首次启动会在项目根 `data/` 下创建开发数据库并自动执行迁移，随后即可使用。

> 开发时也可以用浏览器打开 `http://localhost:5173` 调试前端（数据经本地 HTTP 服务），详见「双传输架构」。
>
> Laya 本地模型需要 Python 制备（不随包分发），见「本地模型 → Laya 本地模型」。

## 本地模型

知识库检索依赖三个本地 ONNX 量化模型（完全离线，不联网推理）：

| 模型               | 用途                 | 体积   | 分发方式                                 |
| ------------------ | -------------------- | ------ | ---------------------------------------- |
| `kb-model`         | 向量嵌入（检索基础） | ~24MB  | **随安装包分发**（必需）                 |
| `kb-rewrite-model` | 门控查询改写         | ~95MB  | 不随包，用户在选择「智能检索」时安装 zip |
| `kb-rerank-model`  | 交叉编码器重排       | ~320MB | 同上                                     |

**开发环境**：`npm install`（postinstall）自动下载到 `resources/`；也可手动执行 `node scripts/download-kb-models.mjs`（多线程 + 断点续传，重跑幂等）。

**分发压缩包**：`npm run models:pack` 把改写 / 重排模型打成 `release-models/kb-*-model.zip`（打包产物已在 `.gitignore` 忽略）。

**用户侧安装**：设置 → 知识库 → 打开「智能检索」开关，缺模型时弹窗引导选择对应 zip 安装到用户数据目录 `data/models/`；两个模型都就绪才允许开启（缺失时检索自动降级为无改写 + RRF 融合排序）。

> 模型不入 git（`.gitignore` 已忽略 `resources/kb-*model`），克隆仓库后由 postinstall 自动固化。

### Laya 本地模型

本地小模型使用 [Laya](https://huggingface.co/convaiinnovations/laya) 的**官方微调版**（[cklxx/laya-browser](https://huggingface.co/cklxx/laya-browser) `v10s`，322M 多语言、Apache-2.0、int8 约 270MB），提供原生问答式推理（choice / score / noul），可在「设置 → 决策模型」测试，并经「模型 API」以本地 HTTP 提供给外部程序。模型不随包分发也不入 git，克隆后制备一次：

```bash
# 前置：Python 3.10+ 及依赖（仅制备机器需要）
python -m pip install laya onnx onnxruntime -i https://pypi.tuna.tsinghua.edu.cn/simple

# 下载微调版 → ONNX 导出 → int8 量化（含 fp32 一致性校验）→ 打包 + 安装到 data/models/
npm run laya:prepare -- --repo cklxx/laya-browser --model v10s --install

# 运行时冒烟（应用同款引擎验证可加载可推理：三种问题类型各推理一次）
npm run laya:smoke
```

分发 zip 输出到 `release-models/laya-model.zip`；用户侧安装：**设置 → 决策模型 → 导入模型**。完整流水线说明（含 checkpoint 选择 / 镜像切换 / 参数 / 常见问题）见 [`scripts/laya-export/README.md`](scripts/laya-export/README.md)。

## 运行数据路径

开发环境与打包后的运行数据分开存放，便于开发时直接查看、重置，同时不影响用户数据：

| 资源     | 开发环境（`npm run dev`）                                  | 编译打包后                                   |
| -------- | ---------------------------------------------------------- | -------------------------------------------- |
| 数据库   | 项目根目录 `data/starter-dev.db`（含 `-wal`/`-shm`）       | 用户数据目录 `data/starter.db`               |
| 日志     | 项目根目录 `data/logs/main-YYYY-MM-DD.log`（按天切分）     | 用户数据目录 `data/logs/main-YYYY-MM-DD.log` |
| 模型     | `resources/kb-*model`（随包）或 `data/models/`（用户安装：知识库 / Laya） | 同左                                         |
| 构建产物 | `out/`（electron-vite）                                    | `dist/`（electron-builder 安装包）           |

> Windows 用户数据目录：`C:\Users\<用户名>\AppData\Roaming\CoreX`。
> 开发运行数据统一存放在 `data/` 目录，已在 `.gitignore` 中忽略，且打包时会被排除。

## 双传输架构（桌面 + 浏览器）

后端接口在 **API 注册表**（`src/main/api/`）中定义一次，自动同时支持两种调用方式：

- **Electron IPC** — 应用窗口内使用，数据走进程间通信（`desktopApi` → `window.electronAPI`）
- **本地 HTTP** — 开发时用浏览器打开 `http://localhost:5173` 调试前端，数据直连本地服务 `http://127.0.0.1:43110`

渲染层通过 `desktopApi` 自动判断运行环境并切换传输方式，前端业务代码无需关心。接口入参统一经过校验层（`src/shared/validate.ts`），非法数据在进入业务层前被拦截。

> **安全约束**：本地 HTTP 服务**仅在开发环境启动**，打包后的程序只允许 Electron IPC 一种通信方式（`api-server.ts` 内有 `app.isPackaged` 守卫）。

### 自定义标题栏与主题

窗口为无系统边框设计，顶部自绘标题栏（可拖拽 + 最小化 / 最大化 / 关闭）。主题支持**亮色 / 暗色 / 跟随系统**三态（标题栏按钮快速切换，设置 → 外观 → 主题 显式选择），持久化到本地并在挂载前应用，无白屏闪烁。

### 全局异常处理

渲染层任何未处理异常（Vue 组件错误、未处理 Promise、运行时错误）会：

1. 通过专门接口 `app.reportError` 上报主进程，按级别（error/warn/info/debug）写入日志文件
2. 同时在页面右上角弹出 Toast 提示

排查渲染层问题时，检索日志文件中的 `[渲染进程:<来源>]` 前缀即可。

## 目录结构

```
├─ electron.vite.config.ts   # electron-vite 三段式构建配置（含迁移 SQL 复制、RAG worker 多入口）
├─ electron-builder.yml      # 打包配置（原生模块 asar 解包、随包资源）
├─ src/
│  ├─ main/                  # Electron 主进程
│  │  ├─ app/bootstrap.ts    # 启动编排（日志 → HTTP → 数据库 → IPC → 建窗口 → 后台维护）
│  │  ├─ api/                # 后端接口注册表（定义一次，IPC + HTTP 双端生效）
│  │  ├─ tools/              # 统一工具定义层（MCP 服务唯一工具来源）
│  │  ├─ browser/            # 浏览器操作（Playwright 服务 / 元素快照 / 抓包 / 决策执行）
│  │  ├─ laya/               # Laya 本地模型（官方 TS 引擎本地副本 + 推理子进程 + 模型安装 + 模型 API）
│  │  ├─ mcp/                # MCP 服务端（本机能力暴露给外部 AI 工具）
│  │  ├─ rag/                # 知识库检索增强（改写 / 召回 / 融合 / 重排 / 缓存 / 模型安装）
│  │  ├─ memory/             # AI 记忆（双路召回 + 加权）
│  │  ├─ flow/               # 流程引擎执行层（版本快照 + 运行上下文）
│  │  ├─ plugins/            # 插件体系（类型注册表 + 多宿主调度）
│  │  ├─ services/           # 业务服务（流程定义 / 任务 / 文件 / Git / 知识库 / 设置 / 自动维护）
│  │  ├─ database/           # SQLite 数据库层（Drizzle 连接、schema、迁移）
│  │  └─ utils/              # 运行数据路径 / 日志 / 启动计时
│  ├─ preload/               # contextBridge 安全暴露 electronAPI
│  ├─ renderer/              # Vue 渲染进程（页面 / 组件 / 统一 desktopApi 抽象）
│  └─ shared/                # 共享类型、IPC 频道、输入校验层、上下文预算（@shared）
├─ resources/                # 随包资源（嵌入模型 / logo）—— 本地模型由脚本下载，不入 git
├─ plugins/                  # 流程插件随包导入；内嵌插件另打 zip；_sdk 为页面 SDK
├─ scripts/                  # 模型下载 / 打包、插件脚手架、图标生成等脚本
└─ tests/                    # Vitest 单元测试 + 独立进程 node:test
```

## 数据库使用指南

### 新增一张表

1. 在 `src/main/database/drizzle/schema.ts` 中定义表结构（参考 `flows` 表）
2. 生成迁移：

```bash
npm run db:generate
```

3. 重启应用，迁移会在启动时自动执行

### 原生模块 ABI 切换（重要）

`better-sqlite3` 是原生模块，**系统 Node（跑测试）与 Electron 内嵌 Node 的 ABI 不同**，`node_modules` 里只有一份二进制，两者不能共存：

- 跑 `npm run test`（系统 Node）前：`npm run rebuild:node`
- 跑 `npm run dev` / `build`（Electron）前：`npm run rebuild:electron`

> 两个命令内部用 `prebuild-install` 下载预编译包（无需本机编译工具链），切换后会自动在目标运行时里加载验证 ABI，失败会非零退出并给出提示。

`.npmrc` 已配置 npmmirror 镜像（`registry` / `electron_mirror` / `electron_builder_binaries_mirror`），国内网络可稳定安装；打包时 `electron-builder.yml` 通过 `asarUnpack` 把 `.node` 文件解包到 asar 外。

## 打包

```bash
npm run build:win     # Windows NSIS 安装包
npm run build:mac     # macOS DMG
npm run build:linux   # Linux AppImage / deb
```

产物输出到 `dist/`。ASAR 只收 `out/`、应用清单与生产依赖；开发脚本、文档、插件源码、私有数据和隐藏开发目录均排除。嵌入模型、logo、流程插件与页面 SDK 通过 `extraResources` 保留；改写 / 重排 / Laya 模型及内嵌插件另行分发。

Windows 打包末尾的 `npm run verify:native` 同时检查 ASAR 内容边界与原生模块 ABI。也可单独只读校验归档：`node scripts/verify-packaged-content.mjs <app.asar 路径>`；校验失败会非零退出，不修改现有产物。

推送到 `main` 或在 **Actions → Package CoreX** 手动运行时，只生成保留 14 天的 **Artifacts**。发布时，推送与 `package.json` 版本一致的标签（例如 `v1.0.2`）；全部打包通过后，工作流会在 [GitHub Releases](https://github.com/LieYangX/corex/releases) 发布 Windows x64（NSIS）、macOS（Apple 芯片和 Intel 的 DMG）和 Linux x64（AppImage 和 DEB）安装包。Windows 包未做发行签名，macOS 包仅做临时签名，未经过 Apple 公证。

仓库与安装包都使用内置插件白名单；外部插件的源码、测试和安装包单独维护，不纳入 GitHub 分发。

## 开发命令

| 命令                   | 说明                                                 |
| ---------------------- | ---------------------------------------------------- |
| `npm run dev`          | 开发模式（HMR，Electron 窗口 + 本地 HTTP 服务）      |
| `npm run check`        | **一键质量闸门**：lint + typecheck + 单元测试        |
| `npm run lint`         | ESLint 检查（`--fix` 可自动修复格式）                |
| `npm run test`         | Vitest + 打包边界测试（需先 `rebuild:node`） |
| `npm run test:unit`    | 单独运行 Vitest 单元测试                             |
| `npm run test:node`    | 单独运行打包边界测试 |
| `npm run typecheck`    | 主进程 + 渲染进程类型检查                            |
| `npm run format`       | Prettier 格式化全部源码                              |
| `npm run build`        | 类型检查 + 构建到 `out/`                             |
| `npm run db:generate`  | 从 schema 生成迁移 SQL                               |
| `npm run models:pack`  | 打包改写 / 重排模型为分发 zip（`release-models/`）   |
| `npm run laya:prepare` | 制备 Laya 本地模型（下载 → 导出 → 量化 → 打包，需 Python） |
| `npm run laya:smoke`   | Laya 模型运行时冒烟（加载 + 三种问题类型推理）       |
| `npm run browser:smoke` | 浏览器操作冒烟（真实 Chrome / Edge：元素 / 抓包 / 截图） |
| `npm run plugin:new`   | 按类型生成插件脚手架                                 |
| `npm run icons:gen`    | 3D 彩色图标后处理（清单见 `scripts/icon-sets.json`） |
| `npm run verify:native` | 校验 Windows 打包产物的 ASAR 内容边界与原生 ABI     |

## 改名与版本

把项目改造成自己的应用，需要同步修改以下名字（克隆后一次性修改）：

| 位置                                          | 当前值          | 作用                                             |
| --------------------------------------------- | --------------- | ------------------------------------------------ |
| `package.json` → `name`                       | `CoreX`         | npm 包名，决定安装包文件名                       |
| `package.json` → `description`                | 核心X桌面应用   | 项目描述                                         |
| `package.json` → `version`                    | `1.0.2`         | **版本号唯一入口**，打包与「关于」面板自动读取   |
| `electron-builder.yml` → `appId`              | `com.corex.app` | 应用唯一标识，升级覆盖安装靠它识别               |
| `electron-builder.yml` → `productName`        | `CoreX`         | 安装后显示的应用名                               |
| `electron-builder.yml` → `win.executableName` | `corex`         | exe 可执行文件名                                 |
| `src/main/app/bootstrap.ts` → `APP_ID`        | `com.corex.app` | 需与 `appId` 保持一致（Windows 任务栏分组）      |
| `src/main/app/bootstrap.ts` → `APP_NAME`      | `CoreX`         | **决定用户数据目录名**（`%APPDATA%/<APP_NAME>`） |
| `src/main/windows/main-window.ts` → `title`   | `核心X`         | 窗口标题栏                                       |
| `src/renderer/index.html` → `<title>`         | `核心X`         | 页面标题                                         |

### 版本号

- 版本号**只需改 `package.json` 的 `version` 一处**（`artifactName` 与「关于」面板自动跟随）
- 建议遵循[语义化版本](https://semver.org/lang/zh-CN/)：`主版本.次版本.修订号`

### 改名注意事项

- `APP_NAME` 同时决定用户数据目录：开发时数据在项目根 `data/`，不受影响；但**打包发布后改名**，旧版本的用户数据不会自动迁移
- `appId` 改了会被系统视为新应用，可能导致旧版无法覆盖安装、开始菜单图标重复
- `productName` 与 `APP_NAME` 建议保持一致


让 AI 先读它再动手，即可在整个仓库内高效、低风险地修改代码；交付前跑 `npm run check`（lint + 类型检查 + 单元测试）作为机器把关。

> `.gitignore` 已排除 `node_modules/`、`out/`、`dist/`、`release-models/`、本地模型、开发数据库与日志；在任何机器上 `git clone` 后只需 `npm install` 即可运行。
