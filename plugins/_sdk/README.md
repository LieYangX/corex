# 插件页面 SDK（corex-plugin://\_\_sdk\_\_/）

宿主随包提供的唯一样式与通信入口，插件页面**不要复制这两份文件**，直接按下面的地址引用即可；
升级宿主时所有插件自动跟着升级。

```html
<link rel="stylesheet" href="corex-plugin://__sdk__/tokens.css" />
<link rel="stylesheet" href="corex-plugin://__sdk__/kit.css" />
<script src="corex-plugin://__sdk__/kit.js"></script>
```

- `tokens.css`：COREX FLAT 双主题设计令牌（`src/renderer/src/assets/main.css` 的副本），
  含 `.btn` / `.field` / `.switch` / `.badge` 等基础控件样式。
- `kit.css`：插件页面常见布局（`.plugin-panel` / `.form-grid` / `.result-table` / `.log-list` / `.code-block` 等）。
- `kit.js`：页面与宿主通信的全部能力。

## kit API

| 方法 | 说明 | 需要 manifest 权限 |
| --- | --- | --- |
| `kit.ready(timeout?)` | 等待宿主初始化，resolve 插件信息（key/name/version/config/permissions/pages/ui） | — |
| `kit.call(action, payload?, timeout?)` | 调插件自己的业务动作（主进程 `invoke(request, ctx)`） | — |
| `kit.storage.get/set/remove/keys/clear` | 插件私有键值存储（存较大或需要跨设备复用的状态；**页面设置更推荐直接存 localStorage**，无需任何权限） | `storage` |
| `kit.files.read/write/list/exists/mkdir/remove/open` | 插件私有目录 `data/plugin-data/<key>/` 内的文件操作 | `fs:read` / `fs:write` / `fs:delete` / `system` |
| `kit.dialog.pickFile/pickDirectory/saveFile` | 系统文件 / 目录选择与保存对话框，返回绝对路径 | `dialog` |
| `kit.clipboard.readText/writeText` | 系统剪贴板 | `clipboard` |
| `kit.shell.openPath/reveal` | 打开路径 / 在资源管理器定位 | `system` |
| `kit.service.status/start/stop` | 插件后台服务控制（`activate` 未实现时为 no-op） | — |
| `kit.mcp.status/setEnabled` | AI 工具（MCP）注入开关 | — |
| `kit.notify(message, type)` | 宿主 Toast 提示 | — |
| `kit.log(message, level)` | 写主进程日志（`[插件:<key>]` 前缀） | — |
| `kit.reportError(error)` | 上报页面异常（自动挂到 window error / unhandledrejection） | — |
| `kit.onThemeChange(fn)` | 订阅宿主主题变化（`light` / `dark`） | — |
| `kit.theme` | 当前主题 | — |

所有方法失败时抛 `Error`（`message` 为宿主返回的原因，未授权时形如「未获得权限：clipboard」），
直接 `try/catch` 即可。

## 约定

- **主题**：不要自己跟随 `prefers-color-scheme`，kit 会把宿主主题写到 `html[data-theme]`，
  页面 CSS 只写 `var(--xxx)`。
- **禁止原生控件外观**：下拉用「按钮 + 自绘弹层（`role="listbox"`）」，开关用 `.switch`，输入用 `.field`。
- **参数校验**：插件的 `run` 动作入参由宿主按 manifest `paramsSchema` 在主进程统一校验，
  页面只需做基础非空提示。
