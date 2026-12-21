/**
 * 窗口控制 IPC
 * 自定义标题栏的最小化 / 最大化 / 关闭
 */

import { app, BrowserWindow, ipcMain } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import { hideWindowToTray } from '../windows/tray'

/**
 * 注册窗口控制 IPC 处理器
 *
 */
export function registerWindowIpcHandlers(): void {
    // 全屏 / 最大化状态变化广播
    //
    // 统一在这里给每个新建窗口挂监听：主窗口与插件独立窗口都有自定义标题栏，
    // 都要按当前状态切换「最大化 / 还原」图标，不能只在主窗口里挂一遍。
    app.on('browser-window-created', (_event, window) => {
        const pushFullscreen = (fullscreen: boolean): void => {
            if (!window.isDestroyed()) {
                window.webContents.send(IPC_CHANNELS.window.fullscreenChange, fullscreen)
            }
        }
        window.on('enter-full-screen', () => pushFullscreen(true))
        window.on('leave-full-screen', () => pushFullscreen(false))
        const pushMaximized = (maximized: boolean): void => {
            if (!window.isDestroyed()) {
                window.webContents.send(IPC_CHANNELS.window.maximizeChange, maximized)
            }
        }
        window.on('maximize', () => pushMaximized(true))
        window.on('unmaximize', () => pushMaximized(false))
    })
    ipcMain.on(IPC_CHANNELS.window.minimize, (event) => {
        BrowserWindow.fromWebContents(event.sender)?.minimize()
    })

    ipcMain.on(IPC_CHANNELS.window.maximize, (event) => {
        const window = BrowserWindow.fromWebContents(event.sender)
        if (!window) return
        if (window.isMaximized()) window.unmaximize()
        else window.maximize()
    })

    ipcMain.on(IPC_CHANNELS.window.close, (event) => {
        BrowserWindow.fromWebContents(event.sender)?.close()
    })

    ipcMain.on(IPC_CHANNELS.window.hideToTray, (event) => {
        const window = BrowserWindow.fromWebContents(event.sender)
        if (window) hideWindowToTray(window)
    })

    ipcMain.handle(IPC_CHANNELS.window.isMaximized, (event): boolean => {
        return BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false
    })

    ipcMain.on(IPC_CHANNELS.window.toggleFullscreen, (event) => {
        const window = BrowserWindow.fromWebContents(event.sender)
        if (window) {
            window.setFullScreen(!window.isFullScreen())
        }
    })

    ipcMain.handle(IPC_CHANNELS.window.isFullscreen, (event): boolean => {
        return BrowserWindow.fromWebContents(event.sender)?.isFullScreen() ?? false
    })
}
