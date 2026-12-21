/**
 * 任务类工具（task_*，经 MCP 协议暴露给外部 AI 工具）
 *
 * task_current / task_list / task_get 感知用户正在做的工作：任务描述 + 工作目录 + 进度，
 * AI 据此读取任务目录文件、在任务目录内完成任务（文件规范锚定）。
 */

import { resolve, join } from 'node:path'
import { z } from 'zod/v4'
import { getFileRoot } from '../services/settings.service'
import { getAiStagingDir } from '../utils/path-anchor'
import { defineTool, type ToolDefinition } from './types'

/** 任务状态枚举 */
const STATUSES = ['pending', 'running', 'completed', 'cancelled'] as const

/**
 * 任务对象 → 返回结构（补工作目录绝对路径与 AI 暂存区提示）
 *
 * @param task 任务对象
 * @returns 任务信息
 */
function taskInfo(task: {
    id: number
    title: string
    status: string
    workdir: string | null
}): Record<string, unknown> {
    return {
        ...task,
        resourceUri: `task://${task.id}`,
        // 工作目录绝对路径（AI 在此目录内工作；最终产物落这里）
        workdir_abs: task.workdir ? resolve(join(getFileRoot(), task.workdir)) : null,
        // AI 中间产物暂存区（非最终文件一律写这里，禁止散落）
        ai_staging_dir: getAiStagingDir()
    }
}

/** task_current 工具定义 */
export const taskCurrent = defineTool({
    name: 'task_current',
    title: '当前任务上下文（工作前必调）',
    description:
        '返回当前激活任务（最新待处理 / 进行中的任务，无则最新任务）：任务描述、工作目录、进度。' +
        '会话开始调用，配合 fs_list / fs_read 读取任务目录文件，分析后完成任务；' +
        '最终产物写到任务工作目录，中间产物写 ai_staging_dir。',
    inputSchema: z.object({}),
    category: '任务',
    async execute() {
        const { listTasks } = await import('../services/task.service')
        const tasks = listTasks()
        const current =
            tasks.find((task) => task.status === 'pending' || task.status === 'running') ?? tasks[0]
        if (!current) {
            return { current: null, message: '暂无任务：请先在 CoreX 工作台创建任务' }
        }
        return { current: taskInfo(current) }
    },
    format(output) {
        const data = output as { current?: Record<string, unknown>; message?: string }
        if (data.message) {
            return data.message
        }
        const task = data.current as {
            id: number
            title: string
            status: string
            workdir_abs?: string | null
        }
        return `当前任务：#${task.id} ${task.title}（${task.status}）${task.workdir_abs ? `，工作目录：${task.workdir_abs}` : ''}`
    }
})

/** task_list 工具定义 */
export const taskList = defineTool({
    name: 'task_list',
    title: '任务列表',
    description: '按状态 / 关键字列出任务（状态优先排序：待处理 → 进行中 → 已完成 → 已取消）。',
    inputSchema: z.object({
        keyword: z.string().optional().describe('关键字（匹配标题 / 描述 / 工作目录）'),
        status: z.enum(STATUSES).optional().describe('按状态过滤')
    }),
    category: '任务',
    async execute(args) {
        const { listTasks } = await import('../services/task.service')
        const tasks = listTasks({ keyword: args.keyword, status: args.status })
        return { tasks: tasks.map(taskInfo) }
    },
    format(output) {
        const data = output as { tasks: Record<string, unknown>[] }
        const tasks = data.tasks ?? []
        if (!tasks.length) {
            return '暂无任务'
        }
        return tasks
            .map((task) => {
                const item = task as {
                    id: number
                    title: string
                    status: string
                    workdir_abs?: string | null
                }
                return `#${item.id} ${item.title}（${item.status}）${item.workdir_abs ? `，工作目录：${item.workdir_abs}` : ''}`
            })
            .join('\n')
    }
})

/** task_get 工具定义 */
export const taskGet = defineTool({
    name: 'task_get',
    title: '任务详情',
    description:
        '任务详情：描述 + 工作目录 + 版本与进度 + 运行上下文。完成任务前读取，理解任务要求；' +
        '完成后把经验写为记忆（mem_add, source=task, sourceId=任务id）。',
    inputSchema: z.object({
        id: z.number().int().min(1).describe('任务 id')
    }),
    category: '任务',
    async execute(args) {
        const { getTaskDetail } = await import('../services/task.service')
        const detail = getTaskDetail(args.id)
        return {
            ...taskInfo(detail.task),
            current_node: detail.task.current_node_name,
            progress: `${detail.task.current_node_index} 步 / 共 ${detail.nodes.length} 步`,
            // 运行上下文（插件参数 / 模板数据）供 AI 理解任务细节
            context: detail.context
        }
    },
    format(output) {
        const data = output as {
            id: number
            title: string
            status: string
            workdir_abs?: string | null
            current_node?: string | null
            context?: unknown
        }
        const lines = [
            `#${data.id} ${data.title}（${data.status}）${data.workdir_abs ? `，工作目录：${data.workdir_abs}` : ''}`
        ]
        if (data.current_node) {
            lines.push(`当前节点：${data.current_node}`)
        }
        if (data.context) {
            lines.push(`运行上下文：${JSON.stringify(data.context).slice(0, 1000)}`)
        }
        return lines.join('\n')
    }
})

/** 任务类工具清单 */
export const TASK_TOOLS: ToolDefinition[] = [taskCurrent, taskList, taskGet]
