/**
 * 后端调用封装
 * 统一 try/catch，失败时弹出全局 Toast，避免每个页面重复处理异常
 */

import { reportRenderError } from '../api/report-error'
import { showToast } from '../components/toast'

/**
 * 调用后端接口并统一处理失败
 *
 * 失败时弹出全局 Toast：只显示友好标题，不展示技术性错误详情
 * （原始异常同时上报主进程日志文件并落 console，便于排查与留存）。
 *
 * @param action 接口调用
 * @param errorTitle 失败提示
 * @returns 接口结果（失败返回 undefined）
 */
export async function callApi<T>(
    action: () => Promise<T>,
    errorTitle = '操作失败'
): Promise<T | undefined> {
    try {
        return await action()
    } catch (error) {
        console.error(`[api:${errorTitle}]`, error)
        // 统一把渲染层接口调用失败上报主进程日志文件（不仅是控制台，弹提示由下方 toast 负责）
        reportRenderError(`api:${errorTitle}`, error, 'error', false)
        showToast(errorTitle, 'error')
        return undefined
    }
}
