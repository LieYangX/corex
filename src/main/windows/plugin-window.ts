/**
 * 内嵌插件独立窗口：窗口内只显示插件内容，每个插件至多保留一个独立窗口。
 * @author xiangwei
 */
import { BrowserWindow, shell } from 'electron'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import { pluginManager } from '../plugins/plugin-manager'
import { logger } from '../utils/logger'
import { resolveAppIconPath } from '../utils/app-icon'

/** 插件 key → 已打开的独立窗口 */
const pluginWindows = new Map<string, BrowserWindow>()

/** 插件 key → 正在打开中的任务（连点防重，避免同一插件开出两个窗口） */
const pendingOpens = new Map<string, Promise<void>>()

/** 页面持有者标识：与页签工作区区分，页面生命周期按持有者分别计数 */
const PAGE_OWNER = 'plugin-window'

/** 无历史记录时的默认窗口尺寸 */
const DEFAULT_WIDTH = 1100
const DEFAULT_HEIGHT = 750

/** 窗口最小尺寸（插件页面多为表格 / 表单，过小无法使用） */
const MIN_WIDTH = 720
const MIN_HEIGHT = 520

/**
 * 加载插件独立窗口页面
 *
 * 加载的不是 corex-plugin:// 页面本身，而是应用里的插件窗口路由：
 * 插件页面仍需在宿主内以 iframe 运行，才能使用页面 SDK 的宿主桥接。
 *
 * @param window 窗口实例
 * @param key 插件 key
 * @param pluginName 插件名（页面加载完成后页面标题会被 document.title 覆盖，这里补回插件名）
 */
async function loadPluginWindow(
    window: BrowserWindow,
    key: string,
    pluginName: string
): Promise<void> {
    const hash = `/plugin-window?key=${encodeURIComponent(key)}`
    if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
        const base = process.env['ELECTRON_RENDERER_URL'].replace(/#.*$/, '')
        await window.loadURL(`${base}#${hash}`)
    } else {
        await window.loadFile(join(__dirname, '../renderer/index.html'), { hash })
    }
    // 页面加载后 document.title（index.html 里的 CoreX）会盖掉构造参数里的标题，
    // 这里补一次插件名，任务栏 / 任务视图里才能按插件区分
    if (!window.isDestroyed()) {
        window.setTitle(pluginName)
    }
}

/**
 * 关闭全部插件独立窗口（主窗口关闭时调用，避免程序只剩插件窗口）
 */
export function closeAllPluginWindows(): void {
    for (const window of Array.from(pluginWindows.values())) {
        if (!window.isDestroyed()) window.close()
    }
    pluginWindows.clear()
}

/**
 * 关闭指定插件的独立窗口（插件被禁用 / 卸载时需要，避免窗口继续跑旧代码）
 *
 * @param key 插件 key
 */
export function closePluginWindow(key: string): void {
    const window = pluginWindows.get(key)
    if (!window) {
        return
    }
    pluginWindows.delete(key)
    if (!window.isDestroyed()) window.close()
}

/**
 * 创建并展示插件独立窗口
 *
 * @param key 插件 key
 * @param pluginName 插件名（窗口标题）
 * @param pageReady 打开前的插件页面准备任务
 */
async function createPluginWindow(
    key: string,
    pluginName: string,
    pageReady: Promise<{ ok: boolean; error?: string }>
): Promise<void> {
    const window = new BrowserWindow({
        width: DEFAULT_WIDTH,
        height: DEFAULT_HEIGHT,
        minWidth: MIN_WIDTH,
        minHeight: MIN_HEIGHT,
        show: false,
        frame: false,
        autoHideMenuBar: true,
        // 首帧背景与主窗口一致，避免启动瞬间露白
        backgroundColor: '#f2f1f0',
        title: pluginName,
        icon: resolveAppIconPath(),
        webPreferences: {
            preload: join(__dirname, '../preload/index.js'),
            sandbox: false,
            contextIsolation: true,
            nodeIntegration: false
        }
    })
    pluginWindows.set(key, window)
    // 窗口销毁（关闭 / 渲染进程崩溃）时注销登记并释放页面：
    // 渲染进程随窗口消失，不能依赖页面卸载钩子，因此由主进程兜底释放
    window.once('closed', () => {
        if (pluginWindows.get(key) === window) {
            pluginWindows.delete(key)
        }
        void pluginManager.releasePage(key, PAGE_OWNER).catch((error: unknown) => {
            logger.error(`[插件:${key}] 独立窗口关闭后释放页面失败`, error)
        })
    })
    window.once('ready-to-show', () => window.show())
    // 插件页面里的外链交给系统浏览器
    window.webContents.setWindowOpenHandler(({ url }) => {
        void shell.openExternal(url)
        return { action: 'deny' }
    })
    try {
        const result = await pageReady
        if (!result.ok) {
            throw new Error(result.error ?? '插件页面初始化失败')
        }
        await loadPluginWindow(window, key, pluginName)
    } catch (error) {
        if (!window.isDestroyed()) window.destroy()
        throw error
    }
}

/**
 * 在独立窗口中打开插件页面
 *
 * 同一插件重复打开时恢复并聚焦已有窗口；插件不可用或页面初始化失败时抛错。
 *
 * @param key 插件 key
 * @throws 插件不存在、已禁用、未提供页面或页面初始化失败
 */
export async function openPluginWindow(key: string): Promise<void> {
    const plugin = pluginManager.list().find((item) => item.plugin_key === key)
    if (!plugin) {
        throw new Error(`插件不存在：${key}`)
    }
    if (plugin.type !== 'embed' || !plugin.page_url) {
        throw new Error(`插件「${plugin.name}」不是内嵌插件或未提供页面`)
    }
    if (!plugin.enabled) {
        throw new Error(`插件「${plugin.name}」已禁用，请先启用后再打开`)
    }
    const existing = pluginWindows.get(key)
    if (existing && !existing.isDestroyed()) {
        if (existing.isMinimized()) existing.restore()
        existing.show()
        existing.focus()
        return
    }
    // 同一插件连点：复用进行中的打开任务
    const pending = pendingOpens.get(key)
    if (pending) {
        return pending
    }
    const task = createPluginWindow(key, plugin.name, pluginManager.preparePage(key, PAGE_OWNER))
    pendingOpens.set(key, task)
    try {
        await task
    } finally {
        if (pendingOpens.get(key) === task) {
            pendingOpens.delete(key)
        }
    }
}
