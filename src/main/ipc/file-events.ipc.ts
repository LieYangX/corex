/**
 * 文件变化事件推送（IPC）
 *
 * 订阅文件管理根目录监听服务，把变化路径广播给全部主窗口，
 * 渲染层经 preload 的 file.onChange 订阅接收（与窗口最大化状态推送同机制）。
 */

import { BrowserWindow } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import { subscribeFileChanges } from '../services/file-watcher'

/** 取消订阅函数（防止重复注册） */
let unsubscribe: (() => void) | null = null

/**
 * 注册文件变化事件推送：监听服务产生变化时广播给全部窗口
 */
export function registerFileEventPush(): void {
    unsubscribe?.()
    unsubscribe = subscribeFileChanges((paths) => {
        for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed()) {
                win.webContents.send(IPC_CHANNELS.file.changed, { paths })
            }
        }
    })
}
