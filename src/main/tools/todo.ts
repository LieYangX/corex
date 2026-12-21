/**
 * 待办类工具（todo_*，经 MCP 协议暴露给外部 AI 工具）
 *
 * 与工作台待办共享同一份数据（持久化，与用户首页待办双向可见）。
 * 会话级执行清单（plan_add / plan_update，Codex 风格）在 agent.ts 中，
 * 两者用途不同：todo_* 写用户真实待办，plan_* 维护本次运行的临时步骤。
 */

import { z } from 'zod/v4'
import { defineTool, type ToolDefinition } from './types'

/** 待办状态枚举（与共享类型一致） */
const STATUSES = ['pending', 'done'] as const
/** 待办优先级枚举 */
const PRIORITIES = ['low', 'medium', 'high'] as const
/** 截止日期格式（YYYY-MM-DD） */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** todo_list 工具定义 */
export const todoList = defineTool({
    name: 'todo_list',
    title: '待办列表',
    description:
        '列出待办（可按状态 / 关键字过滤；未完成优先 + 优先级 + 截止日期排序）。' +
        '工作开始先查未完成待办，明确要做什么；与用户首页待办同一份数据。',
    inputSchema: z.object({
        status: z.enum(STATUSES).optional().describe('按状态过滤（缺省全部）'),
        keyword: z.string().optional().describe('关键字（匹配标题）')
    }),
    category: '待办',
    async execute(args) {
        const { listTodos } = await import('../services/todo.service')
        const items = listTodos({ status: args.status, keyword: args.keyword })
        const pending = items.filter((item) => item.status === 'pending').length
        return { total: items.length, pending, done: items.length - pending, todos: items }
    },
    format(output) {
        const data = output as {
            todos: { id: number; title: string; status: string; priority?: string | null }[]
        }
        const items = data.todos ?? []
        if (!items.length) {
            return '待办为空'
        }
        return items
            .map((item) => {
                const flag = item.status === 'done' ? '✓' : ' '
                const prio =
                    item.priority && item.priority !== 'medium' ? `（${item.priority}）` : ''
                return `[${flag}] #${item.id} ${item.title}${prio}`
            })
            .join('\n')
    }
})

/** todo_stats 工具定义 */
export const todoStats = defineTool({
    name: 'todo_stats',
    title: '待办统计',
    description:
        '待办概览：总数 / 未完成 / 已完成 / 今日到期 / 已逾期（本地时区日期），' +
        '附最近待办。快速判断今天有多少要处理、有没有逾期。',
    inputSchema: z.object({}),
    category: '待办',
    async execute() {
        const { getTodoStats } = await import('../services/todo.service')
        return getTodoStats()
    }
})

/** todo_add 工具定义 */
export const todoAdd = defineTool({
    name: 'todo_add',
    title: '新建待办',
    description:
        '创建一条待办（标题必填）。用户委托的新事项、AI 自我提醒的后续步骤都可写入，' +
        '与用户首页待办实时同步。',
    inputSchema: z.object({
        title: z.string().min(1).describe('待办标题'),
        description: z.string().optional().describe('补充说明'),
        priority: z.enum(PRIORITIES).optional().describe('优先级（缺省 medium）'),
        due_date: z
            .string()
            .regex(DATE_RE)
            .optional()
            .describe('截止日期 YYYY-MM-DD（缺省无截止日期）')
    }),
    category: '待办',
    async execute(args) {
        const { createTodo } = await import('../services/todo.service')
        const todo = createTodo({
            title: args.title,
            description: args.description,
            priority: args.priority,
            due_date: args.due_date
        })
        return { ok: true, todo }
    },
    format(output) {
        const data = output as { todo: { id: number; title: string } }
        return `已创建待办 #${data.todo.id}：${data.todo.title}`
    }
})

/** todo_update 工具定义 */
export const todoUpdate = defineTool({
    name: 'todo_update',
    title: '更新待办',
    description:
        '修改待办（字段均可选）：标题 / 描述 / 优先级 / 截止日期（null 清除）/ 状态' +
        '（status=done 完成勾选、pending 重新打开）。完成任务后可把该项标记为已完成。',
    inputSchema: z.object({
        id: z.number().int().min(1).describe('待办 id'),
        title: z.string().min(1).optional().describe('新标题'),
        description: z.string().optional().describe('新描述'),
        priority: z.enum(PRIORITIES).optional().describe('新优先级'),
        due_date: z
            .string()
            .regex(DATE_RE)
            .nullable()
            .optional()
            .describe('截止日期 YYYY-MM-DD，null 清除'),
        status: z.enum(STATUSES).optional().describe('done=完成 / pending=重新打开')
    }),
    category: '待办',
    async execute(args) {
        const { updateTodo } = await import('../services/todo.service')
        const todo = updateTodo(args.id, {
            title: args.title,
            description: args.description,
            priority: args.priority,
            due_date: args.due_date,
            status: args.status
        })
        return { ok: true, todo }
    },
    format(output) {
        const data = output as { todo: { id: number; title: string } }
        return `已更新待办 #${data.todo.id}：${data.todo.title}`
    }
})

/** todo_remove 工具定义 */
export const todoRemove = defineTool({
    name: 'todo_remove',
    title: '删除待办',
    description: '删除一条待办（误建 / 不再需要的条目）。',
    inputSchema: z.object({
        id: z.number().int().min(1).describe('待办 id')
    }),
    category: '待办',
    async execute(args) {
        const { deleteTodo } = await import('../services/todo.service')
        deleteTodo(args.id)
        return { ok: true, removed: args.id }
    },
    format(output) {
        const data = output as { removed: number }
        return `已删除待办 #${data.removed}`
    }
})

/** 待办类工具清单 */
export const TODO_TOOLS: ToolDefinition[] = [todoList, todoStats, todoAdd, todoUpdate, todoRemove]
