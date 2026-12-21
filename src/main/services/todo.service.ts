/**
 * 待办业务服务
 *
 * 独立轻量个人清单（不关联流程 / 任务）：增删改、完成勾选，
 * 列表按未完成优先 + 优先级 + 截止日期排序，并提供首页待办统计。
 */

import { and, eq, isNotNull, like, lt, sql } from 'drizzle-orm'
import { db } from '../database/drizzle'
import { todos } from '../database/drizzle/schema'
import type {
    CreateTodoDTO,
    Todo,
    TodoPriority,
    TodoStats,
    TodoStatus,
    UpdateTodoDTO
} from '@shared/types'

/** 待办行类型 */
type TodoRow = (typeof todos)['$inferSelect']

/** 优先级排序权重（数值越小越靠前） */
const PRIORITY_WEIGHT: Record<TodoPriority, number> = { high: 0, medium: 1, low: 2 }

/** 最近待办条数 */
const RECENT_TODO_LIMIT = 6

/**
 * 创建待办
 *
 * @param data 创建参数
 * @returns 新建的待办
 */
export function createTodo(data: CreateTodoDTO): Todo {
    const row = db
        .insert(todos)
        .values({
            title: data.title.trim(),
            description: (data.description ?? '').trim(),
            priority: data.priority ?? 'medium',
            due_date: data.due_date ?? null
        })
        .returning()
        .get() as TodoRow
    return row as Todo
}

/**
 * 更新待办（支持改标题 / 描述 / 优先级 / 截止日期 / 状态）
 *
 * 状态切到 done 时记录完成时间，切回 pending 时清空完成时间；
 * due_date 传 null 表示清除截止日期。
 *
 * @param id 待办 ID
 * @param data 更新参数
 * @returns 更新后的待办
 * @throws 待办不存在时抛出异常
 */
export function updateTodo(id: number, data: UpdateTodoDTO): Todo {
    const existing = getTodoOrThrow(id)
    const patch: Record<string, unknown> = { updated_at: sql`(datetime('now','localtime'))` }
    if (data.title !== undefined) {
        patch.title = data.title.trim()
    }
    if (data.description !== undefined) {
        patch.description = data.description.trim()
    }
    if (data.priority !== undefined) {
        patch.priority = data.priority
    }
    if (data.due_date !== undefined) {
        patch.due_date = data.due_date
    }
    if (data.status !== undefined) {
        patch.status = data.status
        // 完成时记录完成时间，取消完成时清空
        if (data.status === 'done' && existing.status !== 'done') {
            patch.completed_at = sql`(datetime('now','localtime'))`
        } else if (data.status === 'pending') {
            patch.completed_at = null
        }
    }
    const updated = db.update(todos).set(patch).where(eq(todos.id, id)).returning().get() as TodoRow
    return updated as Todo
}

/**
 * 删除待办
 *
 * @param id 待办 ID
 * @returns 是否删除成功
 * @throws 待办不存在时抛出异常
 */
export function deleteTodo(id: number): boolean {
    getTodoOrThrow(id)
    db.delete(todos).where(eq(todos.id, id)).run()
    return true
}

/**
 * 查询待办列表（可按状态 / 关键字过滤）
 *
 * 排序规则：未完成在前、已完成在后；未完成按优先级（高→中→低）
 * 与截止日期升序（无截止日期排后）；已完成按完成时间倒序。
 *
 * @param params 过滤条件
 * @returns 待办列表
 */
export function listTodos(params: { status?: TodoStatus; keyword?: string } = {}): Todo[] {
    const conds: ReturnType<typeof eq>[] = []
    if (params.status) {
        conds.push(eq(todos.status, params.status))
    }
    const keyword = params.keyword?.trim()
    if (keyword) {
        conds.push(like(todos.title, `%${keyword}%`))
    }
    const rows = db
        .select()
        .from(todos)
        .where(conds.length ? and(...conds) : undefined)
        .all()
    // 行结构与 Todo 一致（status / priority 为字符串联合），排序后按 Todo 返回
    return rows.sort(compareTodos) as Todo[]
}

/**
 * 待办统计（首页待办概览）
 *
 * 总数 / 未完成 / 已完成 / 今日到期 / 已逾期（均以本地时区日期为准），
 * 以及按列表排序规则取出的最近待办。
 *
 * @returns 待办统计
 */
export function getTodoStats(): TodoStats {
    const statusCounts = db
        .select({ status: todos.status, count: sql<number>`count(*)` })
        .from(todos)
        .groupBy(todos.status)
        .all()
    const countOf = (status: TodoStatus): number =>
        statusCounts.find((item) => item.status === status)?.count ?? 0
    const dueToday =
        db
            .select({ count: sql<number>`count(*)` })
            .from(todos)
            .where(
                and(eq(todos.status, 'pending'), eq(todos.due_date, sql`date('now','localtime')`))
            )
            .get()?.count ?? 0
    const overdue =
        db
            .select({ count: sql<number>`count(*)` })
            .from(todos)
            .where(
                and(
                    eq(todos.status, 'pending'),
                    isNotNull(todos.due_date),
                    lt(todos.due_date, sql`date('now','localtime')`)
                )
            )
            .get()?.count ?? 0
    return {
        todo_total: countOf('pending') + countOf('done'),
        todo_pending: countOf('pending'),
        todo_done: countOf('done'),
        todo_due_today: dueToday,
        todo_overdue: overdue,
        recent_todos: listTodos().slice(0, RECENT_TODO_LIMIT)
    }
}

/**
 * 待办排序比较器
 *
 * @param a 待办行
 * @param b 待办行
 * @returns 比较结果
 */
function compareTodos(a: TodoRow, b: TodoRow): number {
    // 未完成在前，已完成在后
    if (a.status !== b.status) {
        return a.status === 'pending' ? -1 : 1
    }
    if (a.status === 'pending') {
        // 未完成：先按优先级权重，再按截止日期升序（无截止日期排后）
        if (a.priority !== b.priority) {
            const aPriority = a.priority as TodoPriority
            const bPriority = b.priority as TodoPriority
            return PRIORITY_WEIGHT[aPriority] - PRIORITY_WEIGHT[bPriority]
        }
        if (a.due_date && b.due_date) {
            return a.due_date.localeCompare(b.due_date)
        }
        if (a.due_date) {
            return -1
        }
        if (b.due_date) {
            return 1
        }
        // 均无截止日期：新建的在前
        return b.created_at.localeCompare(a.created_at)
    }
    // 已完成：按完成时间倒序
    const aTime = a.completed_at ?? a.updated_at
    const bTime = b.completed_at ?? b.updated_at
    return bTime.localeCompare(aTime)
}

/**
 * 按 ID 查询待办，不存在时抛错
 *
 * @param id 待办 ID
 * @returns 待办行
 * @throws 待办不存在时抛出异常
 */
function getTodoOrThrow(id: number): TodoRow {
    const row = db.select().from(todos).where(eq(todos.id, id)).get()
    if (!row) {
        throw new Error('待办不存在')
    }
    return row
}
