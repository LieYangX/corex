/**
 * Electron 应用启动编排
 */

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, Menu } from 'electron'
import type { MenuItemConstructorOptions } from 'electron'
import { electronApp, is } from '@electron-toolkit/utils'
import { closeDatabase, getDbPath, initDatabase } from '../database'
import { registerIpcHandlers } from '../ipc'
import { createMainWindow, getMainWindow } from '../windows/main-window'
import { destroyTray, showMainWindow } from '../windows/tray'
import { initLogger, logger } from '../utils/logger'
import { startupMark } from '../utils/startup-timer'
import { getAppDataPath } from '../utils/app-data-path'
import { startHttpApiServer, stopHttpApiServer } from '../http/api-server'
import { initMcpServer, stopMcpServer } from '../mcp'
import { initLayaApiServer, stopLayaApiServer } from '../laya/api-server'
import { initPluginSystem } from '../plugins/plugin-manager'
import { getFileRoot } from '../services/settings.service'
import { startFileWatcher, stopFileWatcher, subscribeFileChanges } from '../services/file-watcher'
import { reconcileWorkdirs } from '../services/task.service'
import { initKbAutoMaintain } from '../services/kb-maintain.service'
import { initMemoryAutoMaintain } from '../services/memory-maintain.service'
import { initTransferOnStartup, stopTransfer } from '../transfer'
import { stopBrowserService } from '../browser/browser.service'
import { stopComputerService } from '../computer/computer.service'
import { stopLayaOnQuit } from '../laya/laya.service'
import { registerCorexFileScheme, registerCorexFileHandler } from '../protocols/corex-file'
import { registerPluginPageHandler, registerPluginPageScheme } from '../protocols/corex-plugin'

const APP_ID = 'com.corex.app'
const APP_NAME = 'CoreX'
const STARTUP_ERROR_TITLE = '启动失败'

/**
 * 获取异常信息
 *
 * @param error 异常
 * @returns 异常信息
 */
function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

/**
 * 展示启动错误
 *
 * @param message 用户提示
 * @param error 异常
 */
function reportStartupError(message: string, error: unknown): void {
    logger.error(`启动错误 - ${message}`, error)
    dialog.showErrorBox(STARTUP_ERROR_TITLE, `${message}：${getErrorMessage(error)}`)
}

/**
 * 按需创建主窗口
 */
async function openMainWindow(): Promise<void> {
    if (getMainWindow()) return
    await createMainWindow()
}

/**
 * 恢复主窗口，不存在时重新创建
 */
function handleActivate(): void {
    if (getMainWindow()) {
        showMainWindow()
        return
    }
    void openMainWindow().catch((error: unknown) => {
        reportStartupError('重新打开主窗口失败', error)
    })
}

/**
 * 设置应用菜单：覆盖 Electron 默认菜单，移除 Reload / Find 等系统快捷键加速器，
 * 让渲染层自定义快捷键（如文件页的 Ctrl+F 搜索文件）能正常接收按键。
 * 仅保留开发环境的开发者工具入口；macOS 追加标准应用菜单保证原生行为。
 */
function setupApplicationMenu(): void {
    const template: MenuItemConstructorOptions[] = []
    if (is.dev) {
        template.push({
            label: '开发',
            submenu: [
                {
                    label: '开发者工具',
                    accelerator: 'CmdOrCtrl+Shift+I',
                    click: (_item, window) => {
                        // 菜单回调的窗口参数类型为 BaseWindow，此处限定为 BrowserWindow
                        ;(window as BrowserWindow | undefined)?.webContents.toggleDevTools()
                    }
                }
            ]
        })
    }
    if (process.platform === 'darwin') {
        template.unshift({ role: 'appMenu' })
    }
    Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/**
 * 初始化应用运行环境
 *
 */
async function initializeApplication(): Promise<void> {
    await app.whenReady()

    logger.info('应用启动，打包模式：', app.isPackaged)
    startupMark('app ready')
    // 开发环境启动本地 HTTP API（浏览器打开前端时使用），打包后自动跳过
    startHttpApiServer()
    electronApp.setAppUserModelId(APP_ID)
    // 覆盖默认菜单（移除 Reload / Find 等加速器）后再注册窗口快捷键，
    // 避免 Ctrl+R / Ctrl+Shift+I 等被系统默认行为抢占
    setupApplicationMenu()
    app.on('browser-window-created', (_event, window) => {
        // browser-window-created 回调参数类型为 BaseWindow，此处限定为 BrowserWindow
        const browserWindow = window as BrowserWindow
        // 自定义窗口快捷键：开发模式 F12 开关开发者工具；禁用 Ctrl +/- 页面缩放。
        // 不拦截 Ctrl+R / Ctrl+Shift+I，让渲染层自定义快捷键可以正常接收
        browserWindow.webContents.on('before-input-event', (event, input) => {
            if (input.type !== 'keyDown') return
            if (is.dev && input.code === 'F12') {
                if (browserWindow.webContents.isDevToolsOpened()) {
                    browserWindow.webContents.closeDevTools()
                } else {
                    browserWindow.webContents.openDevTools({ mode: 'undocked' })
                }
            }
            if (input.code === 'Minus' && (input.control || input.meta)) {
                event.preventDefault()
            }
            if (input.code === 'Equal' && input.shift && (input.control || input.meta)) {
                event.preventDefault()
            }
        })
    })

    // 初始化数据库（自动迁移）
    try {
        await initDatabase()
        logger.info('数据库初始化完成，路径：', getDbPath())
        startupMark('数据库就绪')
    } catch (error: unknown) {
        reportStartupError('数据库初始化失败', error)
        app.quit()
        return
    }

    // 初始化应用设置：确保文件管理根目录（默认 data/corex）存在
    try {
        logger.info('应用设置初始化完成，文件根目录：', getFileRoot())
    } catch (error: unknown) {
        reportStartupError('应用设置初始化失败', error)
        app.quit()
        return
    }

    // 初始化 MCP 服务（按设置开关启动，开关在「设置 → MCP 服务」；
    // 外部 AI 工具接入：opencode / Claude Code / Codex 共享记忆与知识库）
    try {
        await initMcpServer()
        startupMark('MCP 就绪')
    } catch (error: unknown) {
        // MCP 启动失败不阻塞应用（AI 接入降级为不可用，日志留痕）
        logger.error('MCP 服务启动失败', error)
    }

    // 初始化 Laya 模型 API 服务（按设置开关启动；本地推理服务，供外部程序经 HTTP 调用）
    try {
        await initLayaApiServer()
    } catch (error: unknown) {
        // 启动失败不阻塞应用（开关保持开启时可在模型管理页看到未运行状态）
        logger.error('Laya 模型 API 服务启动失败', error)
    }

    // 启动文件管理根目录监听（文件页签自动刷新目录树 / 自动重载已打开标签的数据源）
    startFileWatcher(getFileRoot())
    // 任务工作目录标记（.corex-task）是唯一事实源：文件变化时归一化校正 tasks.workdir 缓存
    // （应用内 / 外部移动、重命名、撤销重做、插件搬目录均走此统一链路）
    subscribeFileChanges(() => {
        try {
            reconcileWorkdirs()
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error)
            logger.error(`任务工作目录校正失败：${message}`)
        }
    })

    // 接口注册必须早于窗口：渲染进程一加载就会调用接口
    registerIpcHandlers()
    startupMark('IPC 就绪')

    // corex-file 协议 handler 需在 ready 后注册（markdown 预览本地图片通道）
    registerCorexFileHandler()
    // 内嵌插件页面协议 handler（corex-plugin://，插件二级页面静态资源）
    registerPluginPageHandler()

    // 尽早创建主窗口、启动渲染进程加载：页面加载（启动耗时的大头）与下方初始化并行，
    // 不再让插件 / 工作目录校正等初始化串行挡在窗口前面
    const windowLoaded = openMainWindow()
    windowLoaded
        .then(() => {
            logger.info('主窗口创建成功')
            startupMark('页面加载完成')
        })
        .catch((error: unknown) => {
            reportStartupError('主窗口加载失败', error)
            app.quit()
        })

    // 以下初始化与页面加载并行（渲染进程在窗口创建后即开始加载，此处不再阻塞窗口出现）

    // 启动即校正一轮（回填存量标记 + 重建缓存）;并执行存量迁移:
    // 为标记功能上线前被外部搬动 / 改名的历史任务按名称唯一匹配找回
    try {
        reconcileWorkdirs({ legacySearch: true })
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error)
        logger.error(`任务工作目录启动校正失败：${message}`)
    }

    // 初始化流程引擎：自动导入分发包内置插件 + 扫描外部插件目录 + 同步插件状态 + 启动宿主
    try {
        await initPluginSystem(getAppDataPath('plugins'))
        logger.info('流程引擎初始化完成')
        startupMark('插件系统就绪')
    } catch (error: unknown) {
        reportStartupError('流程引擎初始化失败', error)
        app.quit()
        return
    }

    // 初始化知识库自动维护（开关开启时立即执行一轮，处理遗留的未转换 / 未索引文件）
    initKbAutoMaintain()
    // 初始化记忆自动维护（定时清理过期 / LRU / 合并，开关开启时立即执行一轮）
    initMemoryAutoMaintain()

    // 局域网传输：默认不随启动开启（安全默认），仅在设置里打开「随应用启动」时才监听
    initTransferOnStartup()

    // 知识库三个本地模型（嵌入 / 改写 / 重排）一律「使用时才加载」：
    // 首次检索 / 向量化时懒加载，空闲超过 kbIdleUnloadMin 分钟自动卸载释放内存
    // （与 Laya 推理进程同策略，不再在启动后预热，避免闲置也常驻数百 MB）

    app.on('activate', handleActivate)
}

/**
 * 启动 Electron 应用
 *
 */
export function bootstrapApplication(): void {
    // 应用名需在读取 userData 路径之前设置，保证开发与打包环境目录一致
    app.name = APP_NAME
    // 开发环境改用独立 userData：单实例锁以 userData 路径为准，与已安装的打包版共用同一个目录
    // 会让二者互相排斥（后启动的一方直接退出）；开发态业务数据在项目根 data/ 下（见 app-data-path），
    // 不依赖 userData 内容，因此分离后互不影响，两边可同时运行
    if (!app.isPackaged) {
        const devUserData = join(app.getPath('appData'), `${APP_NAME} Dev`)
        mkdirSync(devUserData, { recursive: true })
        app.setPath('userData', devUserData)
    }
    if (!app.requestSingleInstanceLock()) {
        app.quit()
        return
    }

    initLogger()
    // corex-file 协议特权必须注册于 app ready 之前（markdown 预览本地图片用）
    registerCorexFileScheme()
    // 内嵌插件页面协议特权（corex-plugin://，标准安全上下文，支持 localStorage / fetch）
    registerPluginPageScheme()

    app.on('second-instance', handleActivate)
    app.on('before-quit', () => {
        logger.info('应用退出')
        // 销毁托盘：避免退出过程中图标残留（收起到托盘时创建的实例）
        destroyTray()
        stopHttpApiServer()
        void stopMcpServer().catch((error: unknown) => {
            logger.error('MCP 服务停止失败', error)
        })
        void stopLayaApiServer().catch((error: unknown) => {
            logger.error('Laya 模型 API 服务停止失败', error)
        })
        // 关闭局域网传输：释放监听端口，避免下次启动端口占用
        void stopTransfer().catch((error: unknown) => {
            logger.error('传输服务停止失败', error)
        })
        // 关闭受控浏览器与 Laya 推理进程（程序托管启动的资源）
        void stopBrowserService().catch((error: unknown) => {
            logger.error('浏览器关闭失败', error)
        })
        // 结束桌面操作助手进程，避免残留常驻 PowerShell
        stopComputerService()
        stopLayaOnQuit()
        stopFileWatcher()
        closeDatabase()
    })
    app.on('window-all-closed', () => {
        if (process.platform !== 'darwin') app.quit()
    })

    void initializeApplication().catch((error: unknown) => {
        reportStartupError('应用初始化失败', error)
        app.quit()
    })
}
