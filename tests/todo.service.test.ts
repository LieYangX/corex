/**
 * 待办业务服务测试
 *
 * 覆盖：增删改（含 due_date 置 null 清空）、完成 / 取消完成状态流转（completed_at 写入与清空）、
 * 列表排序（未完成优先 / 优先级权重 / 截止日期升序 / 无截止排后）、状态与关键字筛选、首页统计。
 */

import { describe, expect, it } from 'vitest'
import './helpers/flow-test-env'
import {
    createTodo,
    deleteTodo,
    getTodoStats,
    listTodos,
    updateTodo
} from '../src/main/services/todo.service'

/** 本地今天日期（YYYY-MM-DD，与服务端 date('now','localtime') 一致） */
function today(): string {
    return formatDate(new Date())
}

/** 相对今天的日期偏移（负数表示昨天） */
function dateOffset(offset: number): string {
    const d = new Date()
    d.setDate(d.getDate() + offset)
    return formatDate(d)
}

/**
 * 格式化日期为 YYYY-MM-DD
 *
 * @param date 日期
 * @returns 格式化字符串
 */
function formatDate(date: Date): string {
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
}

describe('待办业务服务', () => {
    it('创建：默认中优先级、无截止日期，可指定优先级与截止日期', () => {
        const a = createTodo({ title: '买菜' })
        expect(a.title).toBe('买菜')
        expect(a.status).toBe('pending')
        expect(a.priority).toBe('medium')
        expect(a.due_date).toBeNull()
        expect(a.completed_at).toBeNull()

        const b = createTodo({ title: '写周报', priority: 'high', due_date: dateOffset(1) })
        expect(b.priority).toBe('high')
        expect(b.due_date).toBe(dateOffset(1))
    })

    it('更新：改标题 / 描述 / 优先级 / 截止日期，due_date 传 null 清空', () => {
        const todo = createTodo({ title: '待更新', due_date: dateOffset(2) })
        const updated = updateTodo(todo.id, {
            title: '已更新',
            description: '补充描述',
            priority: 'low',
            due_date: null
        })
        expect(updated.title).toBe('已更新')
        expect(updated.description).toBe('补充描述')
        expect(updated.priority).toBe('low')
        expect(updated.due_date).toBeNull()
        // updated_at 被刷新（同一秒内可能相等，因此 >= 断言）
        expect(updated.updated_at >= todo.updated_at).toBe(true)
    })

    it('更新 / 删除不存在的待办抛错', () => {
        expect(() => updateTodo(999, { title: 'x' })).toThrow('待办不存在')
        expect(() => deleteTodo(999)).toThrow('待办不存在')
    })

    it('完成写 completed_at，取消完成清空', () => {
        const todo = createTodo({ title: '状态流转' })
        const done = updateTodo(todo.id, { status: 'done' })
        expect(done.status).toBe('done')
        expect(done.completed_at).not.toBeNull()
        const reopened = updateTodo(todo.id, { status: 'pending' })
        expect(reopened.status).toBe('pending')
        expect(reopened.completed_at).toBeNull()
    })

    it('删除待办后列表不再包含', () => {
        const todo = createTodo({ title: '待删除' })
        expect(deleteTodo(todo.id)).toBe(true)
        expect(listTodos().some((t) => t.id === todo.id)).toBe(false)
    })

    it('排序：未完成在前，未完成按优先级高→中→低，再按截止日期升序，无截止排后', () => {
        createTodo({ title: '低无日期', priority: 'low' })
        createTodo({ title: '高后天', priority: 'high', due_date: dateOffset(2) })
        createTodo({ title: '高今天', priority: 'high', due_date: today() })
        createTodo({ title: '中昨天', priority: 'medium', due_date: dateOffset(-1) })
        const done = createTodo({ title: '已完成' })
        updateTodo(done.id, { status: 'done' })

        expect(listTodos().map((t) => t.title)).toEqual([
            '高今天',
            '高后天',
            '中昨天',
            '低无日期',
            '已完成'
        ])
    })

    it('筛选：按状态与关键字（可组合）', () => {
        createTodo({ title: '写文档' })
        createTodo({ title: '开会' })
        const done = createTodo({ title: '写文档（已完）' })
        updateTodo(done.id, { status: 'done' })

        expect(listTodos({ status: 'pending' })).toHaveLength(2)
        expect(listTodos({ status: 'done' })).toHaveLength(1)
        expect(listTodos({ keyword: '文档' })).toHaveLength(2)
        expect(listTodos({ keyword: '开会' })).toHaveLength(1)
        expect(listTodos({ status: 'done', keyword: '文档' })).toHaveLength(1)
        expect(listTodos({ keyword: '不存在' })).toHaveLength(0)
    })

    it('统计：总数 / 未完成 / 已完成 / 今日到期 / 已逾期 / 最近待办', () => {
        createTodo({ title: '今日到期', due_date: today() })
        createTodo({ title: '已逾期', due_date: dateOffset(-1) })
        createTodo({ title: '明日到期', due_date: dateOffset(1) })
        createTodo({ title: '无日期' })
        const done = createTodo({ title: '已完成', due_date: dateOffset(-3) })
        updateTodo(done.id, { status: 'done' })

        const stats = getTodoStats()
        expect(stats.todo_total).toBe(5)
        expect(stats.todo_pending).toBe(4)
        expect(stats.todo_done).toBe(1)
        expect(stats.todo_due_today).toBe(1)
        expect(stats.todo_overdue).toBe(1)
        // 最近待办：未完成在前（按截止日期升序，最早到期最靠前），已完成在后
        expect(stats.recent_todos[0].title).toBe('已逾期')
        expect(stats.recent_todos[stats.recent_todos.length - 1].status).toBe('done')
        expect(stats.recent_todos).toHaveLength(5)
    })
})
