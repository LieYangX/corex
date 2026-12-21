/**
 * 全局消息（Toast）状态仓库
 */

import { reactive } from 'vue'

/** 消息类型 */
export type ToastType = 'success' | 'error' | 'info'

/** 全局消息条目 */
export interface ToastItem {
    id: number
    type: ToastType
    message: string
}

/** 错误消息默认展示时长（毫秒） */
const ERROR_DURATION = 5000

/** 普通消息默认展示时长（毫秒） */
const DEFAULT_DURATION = 3000

let nextId = 1

/** 全局消息列表（响应式，ToastHost 据此渲染） */
export const toasts = reactive<ToastItem[]>([])

/**
 * 弹出全局消息
 *
 * @param message 消息内容
 * @param type 消息类型
 * @param duration 自动关闭毫秒数，0 表示不自动关闭
 */
export function showToast(message: string, type: ToastType = 'info', duration?: number): void {
    const id = nextId++
    toasts.push({ id, type, message })
    const delay = duration ?? (type === 'error' ? ERROR_DURATION : DEFAULT_DURATION)
    if (delay > 0) {
        setTimeout(() => removeToast(id), delay)
    }
}

/**
 * 移除指定消息
 *
 * @param id 消息 ID
 */
export function removeToast(id: number): void {
    const index = toasts.findIndex((toast) => toast.id === id)
    if (index >= 0) toasts.splice(index, 1)
}
