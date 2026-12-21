/**
 * 应用日志
 *
 * 开发环境日志输出到项目根目录 data/logs，打包后输出到用户数据目录 data/logs，
 * 与数据库路径（app-data-path）采用同一套「开发 / 打包」切换机制。
 * 日志文件按天切分，形如 main-2026-08-20.log。
 */

import { mkdirSync } from 'fs'
import { join } from 'path'
import log from 'electron-log/main'
import { getAppDataDir } from './app-data-path'

// 单个日志文件上限 10MB，超出后自动滚动备份
const MAX_LOG_SIZE = 10 * 1024 * 1024

// 主进程日志对象，供各模块复用
export { log as logger }

/**
 * 格式化日期为日志文件名片段
 *
 * @param date 日期
 * @returns 形如 2026-08-20 的字符串
 */
function formatDateKey(date: Date): string {
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
}

/**
 * 初始化日志系统
 *
 * 必须在应用启动最早阶段调用，保证后续所有日志都能落盘，
 * 同时捕获未处理的异常与 Promise 拒绝。
 * resolvePathFn 在每条日志写入时都会被调用，返回带日期的文件名，
 * 跨天时文件名变化，electron-log 会自动切换到新一天的日志文件。
 *
 */
export function initLogger(): void {
    // 日志目录：开发环境在项目根目录 data/logs，打包后在用户数据目录 data/logs
    const logDir = join(getAppDataDir(), 'logs')
    mkdirSync(logDir, { recursive: true })

    log.transports.file.resolvePathFn = (_variables, message) => {
        const date = message?.date ?? new Date()
        return join(logDir, `main-${formatDateKey(date)}.log`)
    }
    log.transports.file.maxSize = MAX_LOG_SIZE
    log.errorHandler.startCatching()
    log.info('日志系统初始化完成，目录：', logDir)
}
