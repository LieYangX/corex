/**
 * 主窗口创建
 */

import { BrowserWindow, shell } from 'electron'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import { resolveAppIconPath } from '../utils/app-icon'
import { startupMark } from '../utils/startup-timer'
import { loadWindowState, trackWindowState } from './window-state'
import { closeAllPluginWindows } from './plugin-window'

/** 无历史记录时的默认窗口尺寸 */
const DEFAULT_WIDTH = 1100
const DEFAULT_HEIGHT = 750

/** 主窗口实例，避免把插件窗口或辅助窗口误认成主窗口 */
let mainWindowRef: BrowserWindow | null = null

/**
 * 获取仍然存活的主窗口
 *
 * @returns 主窗口实例；尚未创建或已销毁时返回 null
 */
export function getMainWindow(): BrowserWindow | null {
    if (mainWindowRef?.isDestroyed()) {
        mainWindowRef = null
    }
    return mainWindowRef
}

/**
 * 创建主窗口
 *
 * 恢复上次的窗口状态：有历史记录时沿用其位置与尺寸，上次最大化则启动即最大化。
 *
 * @returns 主窗口实例
 */
export async function createMainWindow(): Promise<BrowserWindow> {
    const saved = loadWindowState()
    const mainWindow = new BrowserWindow({
        // 有历史记录时恢复上次位置与尺寸，否则使用默认尺寸
        ...(saved
            ? { x: saved.x, y: saved.y, width: saved.width, height: saved.height }
            : { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT }),
        minWidth: 800,
        minHeight: 600,
        show: false,
        frame: false,
        autoHideMenuBar: true,
        // 首帧背景用浅色画布色（渲染层 index.html 启动遮罩会立即覆盖），避免窗口露出纯白底色
        backgroundColor: '#f2f1f0',
        title: '核心X',
        icon: resolveAppIconPath(),
        webPreferences: {
            preload: join(__dirname, '../preload/index.js'),
            sandbox: false,
            contextIsolation: true,
            nodeIntegration: false
        }
    })

    mainWindowRef = mainWindow
    mainWindow.once('closed', () => {
        if (mainWindowRef === mainWindow) {
            mainWindowRef = null
        }
        // 主窗口真正关闭时一并关闭插件独立窗口：避免程序只剩插件窗口、找不到主空间
        closeAllPluginWindows()
    })

    startupMark('窗口已创建')

    // 挂接窗口状态跟踪：移动 / 缩放 / 最大化变化防抖保存，关闭时保存最终状态
    trackWindowState(mainWindow)

    // 最大化状态变化由 window.ipc.ts 统一广播（所有自定义标题栏窗口都需要，不在这里单独挂）

    // 上次最大化：在加载页面前先最大化（窗口隐藏态即可生效），
    // 保证渲染进程首帧就在最大化尺寸下布局，避免「先按还原尺寸布局、再放大」
    // 触发首页响应式卡片网格重排动画（窗口显示前调用，无闪普通尺寸的副作用）
    if (saved?.isMaximized) {
        mainWindow.maximize()
    }

    mainWindow.webContents.once('dom-ready', () => {
        startupMark('渲染进程 DOM 就绪')
    })

    mainWindow.on('ready-to-show', () => {
        mainWindow.show()
        startupMark('窗口已显示（启动遮罩可见）')
    })

    // 外部链接交给系统浏览器打开
    mainWindow.webContents.setWindowOpenHandler((details) => {
        void shell.openExternal(details.url)
        return { action: 'deny' }
    })

    // 开发环境加载 vite dev server，生产加载构建产物
    try {
        if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
            await mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
        } else {
            await mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
        }
    } catch (error) {
        if (!mainWindow.isDestroyed()) mainWindow.destroy()
        throw error
    }

    return mainWindow
}
