/**
 * 插件 UI 能力（ProgramUiApi）
 *
 * 低危能力恒挂载：向用户弹出全局 Toast 通知。
 * 渲染层监听主进程推送的 ui:notify 事件展示（Electron 模式）；浏览器模式无推送通道时静默。
 */

import type { ProgramUiApi } from './types'

/** Toast 类型 */
export type NotifyType = 'info' | 'success' | 'warn' | 'error'

/** UI 推送依赖 */
export interface UiApiDeps {
    /** 向渲染层推送通知（未注入时 notify 静默） */
    notifyRenderer?: (message: string, type: NotifyType) => void
}

/**
 * 创建 UI 能力
 *
 * @param deps UI 推送依赖
 * @returns UI 能力
 */
export function createUiApi(deps: UiApiDeps): ProgramUiApi {
    return {
        notify: (message, type = 'info') => {
            deps.notifyRenderer?.(message, type)
        }
    }
}
