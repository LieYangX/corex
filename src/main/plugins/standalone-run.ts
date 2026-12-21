/**
 * 独立执行运行数据袋
 *
 * 操作插件 / 定时插件 / 任务钩子 / 事件触发均无流程实例与上下文存储，
 * 日志写入主进程日志文件留痕。独立成文件供 plugin-manager 与各宿主共用，
 * 避免宿主与管理器循环依赖。
 */

import { logger } from '../utils/logger'
import type { RunAccess } from './types'

/**
 * 构建独立执行时的运行数据袋
 *
 * @param pluginKey 插件 key
 * @param params 执行入参（input 透出）
 * @returns 运行数据袋
 */
export function createStandaloneRunAccess(
    pluginKey: string,
    params: Record<string, unknown>
): RunAccess {
    return {
        get: () => undefined,
        set: () => undefined,
        remove: () => undefined,
        input: params,
        instanceId: 0,
        aborted: false,
        log: (level, message) => {
            const prefix = `[插件:${pluginKey}] ${message}`
            if (level === 'error') {
                logger.error(prefix)
            } else if (level === 'warn') {
                logger.warn(prefix)
            } else {
                logger.info(prefix)
            }
        }
    }
}
