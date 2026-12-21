/**
 * 待办展示元信息
 * 把待办状态 / 优先级枚举映射为中文标签，供待办页与首页统一使用
 */

import type { TodoPriority, TodoStatus } from '@shared/types'

/** 待办状态 → 中文标签 */
export const TODO_STATUS_LABELS: Record<TodoStatus, string> = {
    pending: '未完成',
    done: '已完成'
}

/** 待办优先级 → 中文标签 */
export const TODO_PRIORITY_LABELS: Record<TodoPriority, string> = {
    high: '高',
    medium: '中',
    low: '低'
}

/** 待办优先级排序权重（数值越小越靠前） */
export const TODO_PRIORITY_WEIGHT: Record<TodoPriority, number> = {
    high: 0,
    medium: 1,
    low: 2
}

/**
 * 计算待办是否已逾期（未完成且截止日期早于今天）
 *
 * @param todo 待办
 * @returns 是否已逾期
 */
export function isTodoOverdue(todo: { status: TodoStatus; due_date: string | null }): boolean {
    if (todo.status !== 'pending' || !todo.due_date) {
        return false
    }
    return todo.due_date < today()
}

/**
 * 获取本地今天日期（YYYY-MM-DD，与服务端 date('now','localtime') 一致）
 *
 * @returns 今天日期字符串
 */
export function today(): string {
    const now = new Date()
    const year = now.getFullYear()
    const month = String(now.getMonth() + 1).padStart(2, '0')
    const day = String(now.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
}
