/**
 * 渲染进程异常上报
 *
 * 统一入口：把异常格式化后通过专门接口（app.reportError）上报主进程，
 * 保存到日志文件，并按级别区分；同时弹用户可见提示。
 */

import type { ReportErrorDTO } from '@shared/types'
import { showToast } from '../components/toast'
import { desktopApi } from './index'

/**
 * 提取异常的可读消息
 *
 * @param error 异常
 * @returns 提示文本
 */
function getErrorMessage(error: unknown): string {
    if (error instanceof Error) return error.message
    if (typeof error === 'string') return error
    return String(error)
}

/**
 * 提取异常堆栈
 *
 * @param error 异常
 * @returns 堆栈文本（无堆栈返回 undefined）
 */
function getErrorStack(error: unknown): string | undefined {
    return error instanceof Error ? error.stack : undefined
}

/**
 * 上报渲染进程异常到主进程日志文件，并按需弹出提示
 *
 * @param source 异常来源（vue / unhandledrejection / window）
 * @param error 异常
 * @param level 日志级别
 * @param showTip 是否弹出用户提示
 */
export function reportRenderError(
    source: string,
    error: unknown,
    level: ReportErrorDTO['level'] = 'error',
    showTip = true
): void {
    const message = getErrorMessage(error)
    const dto: ReportErrorDTO = { level, message, stack: getErrorStack(error), source }

    console.error(`[renderer:${source}]`, error)

    // 通过专门接口上报主进程，落盘到日志文件
    desktopApi.app.reportError(dto)

    if (showTip) {
        const prefix = level === 'warn' ? '警告' : '操作失败'
        // 只提示友好前缀，不展示异常细节（细节已随上报写入主进程日志）
        showToast(prefix, level === 'warn' ? 'info' : 'error')
    }
}
