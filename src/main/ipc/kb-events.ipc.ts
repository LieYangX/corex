/**
 * 知识库自动维护进度事件推送（IPC）
 *
 * 订阅自动维护服务的进度事件，广播给全部主窗口，
 * 渲染层经 preload 的 kb.onProgress 订阅接收（与文件变化推送同机制）。
 */

import { BrowserWindow } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import { subscribeKbMaintenance } from '../services/kb-maintain.service'

/** 取消订阅函数（防止重复注册） */
let unsubscribe: (() => void) | null = null

/**
 * 注册知识库维护进度事件推送：维护服务产生进度时广播给全部窗口
 */
export function registerKbEventPush(): void {
    unsubscribe?.()
    unsubscribe = subscribeKbMaintenance((event) => {
        for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed()) {
                win.webContents.send(IPC_CHANNELS.kb.progress, event)
            }
        }
    })
}
