/**
 * 系统托盘
 *
 * 「关闭时最小化到后台」把主窗口收进托盘小图标，程序继续在后台运行：
 * 托盘左键单击恢复主窗口，右键菜单可直达工作台或真正退出程序。
 */

import { app, Menu, Tray, nativeImage, type BrowserWindow } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import { resolveAppIconPath } from '../utils/app-icon'
import { logger } from '../utils/logger'
import { getMainWindow } from './main-window'

/** 托盘图标边长（像素，取 32 兼顾高 DPI 缩放） */
const TRAY_ICON_SIZE = 32

/** 托盘实例（模块级持有：实例被回收会导致托盘图标消失） */
let tray: Tray | null = null

/**
 * 显示并聚焦主窗口（最小化状态先还原）
 */
export function showMainWindow(): void {
    const window = getMainWindow()
    if (!window || window.isDestroyed()) return
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
}

/**
 * 打开指定页面：先恢复主窗口，再通知渲染层做路由跳转
 *
 * @param route 目标路由（`/` 工作台）
 */
function openPage(route: string): void {
    showMainWindow()
    const window = getMainWindow()
    if (!window || window.isDestroyed()) return
    window.webContents.send(IPC_CHANNELS.window.navigate, route)
}

/**
 * 确保托盘已创建（首次收起到托盘时创建，避免常驻无用图标）
 *
 * @returns 托盘是否可用（图标加载失败时为 false）
 */
function ensureTray(): boolean {
    if (tray) return true
    const iconPath = resolveAppIconPath()
    const icon = nativeImage.createFromPath(iconPath)
    // 图标缺失：保持窗口可见（避免「窗口消失又没有托盘入口」），并留痕便于排查
    if (icon.isEmpty()) {
        logger.warn('托盘图标加载失败，已取消收起到托盘：', iconPath)
        return false
    }
    tray = new Tray(icon.resize({ width: TRAY_ICON_SIZE, height: TRAY_ICON_SIZE }))
    tray.setToolTip('CoreX')
    // 左键单击恢复主窗口（Windows 通知区域惯例）
    tray.on('click', showMainWindow)
    tray.setContextMenu(
        Menu.buildFromTemplate([
            { label: '显示主窗口', click: showMainWindow },
            { type: 'separator' },
            { label: '打开工作台', click: () => openPage('/') },
            { type: 'separator' },
            { label: '退出 CoreX', click: () => app.quit() }
        ])
    )
    return true
}

/**
 * 收起主窗口到系统托盘（窗口隐藏，程序继续后台运行）
 *
 * 先确保托盘就绪再隐藏窗口：图标加载失败时窗口保持可见，
 * 避免「窗口消失又没有托盘入口」导致无法恢复。
 *
 * @param window 待收起的主窗口
 * @returns 是否成功收起
 */
export function hideWindowToTray(window: BrowserWindow): boolean {
    if (window !== getMainWindow() || window.isDestroyed()) return false
    if (!ensureTray()) return false
    window.hide()
    return true
}

/**
 * 销毁托盘（应用退出时调用，避免图标残留）
 */
export function destroyTray(): void {
    if (!tray) return
    tray.destroy()
    tray = null
}
