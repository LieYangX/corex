/**
 * 传输事件推送（IPC）
 *
 * 订阅传输服务事件，把状态 / 设备 / 消息 / 文件变化广播给全部主窗口，
 * 渲染层经 preload 的 transfer.onEvent 订阅接收（与文件变化推送同机制）。
 */

import { BrowserWindow } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc/channels'
import { subscribeTransferEvents } from '../transfer'

/** 取消订阅函数（防止重复注册） */
let unsubscribe: (() => void) | null = null

/**
 * 注册传输事件推送：传输服务产生事件时广播给全部窗口
 */
export function registerTransferEventPush(): void {
    unsubscribe?.()
    unsubscribe = subscribeTransferEvents((event) => {
        for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed()) {
                win.webContents.send(IPC_CHANNELS.transfer.event, event)
            }
        }
    })
}
