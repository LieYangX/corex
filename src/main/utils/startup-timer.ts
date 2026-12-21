/**
 * 启动耗时计时
 *
 * 主进程模块加载即开始计时（最接近进程启动的时刻），供启动链路各阶段输出耗时日志，
 * 便于定位「启动慢」的瓶颈；日志统一以 `[启动]` 前缀 + `+Nms` 累计耗时呈现。
 */

import { logger } from './logger'

/** 计时起点（主进程入口模块加载时刻） */
const bootAt = Date.now()

/**
 * 距进程启动的累计耗时
 *
 * @returns 毫秒数
 */
export function sinceBoot(): number {
    return Date.now() - bootAt
}

/**
 * 记录一个启动阶段（写入日志文件）
 *
 * @param label 阶段名称
 */
export function startupMark(label: string): void {
    logger.info(`[启动] ${label} +${sinceBoot()}ms`)
}
