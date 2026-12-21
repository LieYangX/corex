/**
 * IPC 处理器汇总注册
 *
 * 数据接口统一由 API 注册表生成（见 ../api），这里只登记特殊处理器。
 */

import { registerApiIpc } from '../api'
import { registerFileEventPush } from './file-events.ipc'
import { registerKbEventPush } from './kb-events.ipc'
import { registerTransferEventPush } from './transfer-events.ipc'
import { registerWindowIpcHandlers } from './window.ipc'

/**
 * 注册全部 IPC 处理器
 */
export function registerIpcHandlers(): void {
    registerApiIpc()
    registerWindowIpcHandlers()
    registerFileEventPush()
    registerKbEventPush()
    registerTransferEventPush()
}
