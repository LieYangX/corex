/**
 * 记忆类工具（mem_*，经 MCP 协议暴露给外部 AI 工具）
 *
 * 映射 memoryService（AI 自运营记忆），双宿主共用同一份实现：
 * 核心链路：会话开始 mem_recall 注入相关记忆 → 不足则 kb_search（知识库是最终标准）
 * → 完成任务 mem_add 沉淀经验（source=task, sourceId=任务id，与任务绑定）。
 */

import { z } from 'zod/v4'
import { getSettings } from '../services/settings.service'
import type { MemoryType } from '@shared/types'
import { defineTool, type ToolDefinition } from './types'

/** 记忆类型枚举 */
const TYPES = ['fact', 'preference', 'knowledge', 'task_state', 'episode', 'reminder'] as const

/** 记忆关闭提示文案 */
const MEMORY_DISABLED_HINT = 'AI 记忆已关闭：请在 CoreX 设置 → AI 记忆 中启用后再使用记忆工具'

/** 知识库文档资源 URI（kb:// 通道，供 mem:// 关联原文定位） */
function kbDocUri(filePath: string): string {
    return `kb://doc/${encodeURIComponent(filePath.replace(/\\/g, '/'))}`
}

/**
 * 记忆工具守卫：设置页关闭 AI 记忆时抛错（宿主转为工具错误返回给 AI）
 */
function memoryGuard(): void {
    if (!getSettings().aiMemoryEnabled) {
        throw new Error(MEMORY_DISABLED_HINT)
    }
}

/**
 * 格式化记忆及其来源，便于核对范围和原文。
 *
 * @param hit 召回结果
 * @param index 结果序号
 * @returns 展示文本
 * @author xiangwei
 */
function formatMemoryHit(
    hit: {
        memory: {
            id: number
            content: string
            type: string
            source?: string
            source_id?: string | null
            link_path?: string | null
            project_key?: string | null
        }
        relevance?: number
    },
    index: number
): string {
    const memory = hit.memory
    const scope =
        memory.project_key === ''
            ? '全局'
            : memory.project_key
              ? `项目 ${memory.project_key}`
              : '范围未指定'
    const source = memory.source
        ? `${memory.source}${memory.source_id ? ` #${memory.source_id}` : ''}`
        : '未记录'
    const link = memory.link_path ? `；原文 ${memory.link_path}` : ''
    return (
        `${index + 1}. [${memory.type}] #${memory.id} ${memory.content}` +
        `（相关度 ${(hit.relevance ?? 0).toFixed(2)}；${scope}；来源 ${source}${link}）`
    )
}

/** mem_recall 工具定义 */
export const memRecall = defineTool({
    name: 'mem_recall',
    title: '记忆召回（工作前必调）',
    description:
        '核心工具：把与当前上下文相关的跨会话记忆注入工作上下文（双路召回 + 重要度/衰减/活跃加权）。' +
        '会话开始 / 接到任务时先调用；记忆只是参考，命中存疑时用 kb_search 核对知识库（最终标准）。' +
        '命中先按**相关度绝对门槛**（默认 0.5）过滤、再按断层截断：只返回真正相关的少数几条，' +
        '相关度 = 向量余弦（0~1，跨查询可比的绝对值；真实模型下 <0.5 基本无关），不再用低分候选凑满 top；' +
        '返回空 = 没有沉淀过相关内容（直接去 kb_search，而不是硬猜）。' +
        '命中附 scoreBreakdown 分数分解与 resourceUri（mem:// 记忆本体 / kb:// 关联原文）。',
    inputSchema: z.object({
        context: z.string().describe('当前上下文：任务描述 / 用户请求 / 工作内容摘要'),
        top: z.number().int().min(1).max(20).optional().describe('返回条数上限，默认 5，上限 20'),
        type: z
            .enum(TYPES)
            .optional()
            .describe(
                '按类型过滤：fact 事实 / preference 偏好 / knowledge 经验 / task_state 任务状态 / episode 交互摘要 / reminder 提醒'
            ),
        minImportance: z
            .number()
            .int()
            .min(1)
            .max(10)
            .optional()
            .describe('重要度下限（只召回 ≥ 该值的记忆）'),
        minRelevance: z
            .number()
            .min(0)
            .max(1)
            .optional()
            .describe('相关度绝对门槛（默认 0.5；查证弱匹配的旧记忆可调低到 0.35~0.45）'),
        sourceId: z
            .string()
            .optional()
            .describe('只看某来源对象（如任务 id，定向召回「我正在做的工作」）'),
        projectKey: z
            .string()
            .trim()
            .min(1)
            .max(200)
            .optional()
            .describe('项目标识；传入后仅召回该项目和明确标为全局的记忆')
    }),
    category: '记忆',
    async execute(args) {
        memoryGuard()
        const { memoryService } = await import('../memory')
        const hits = await memoryService.recall(args.context, {
            top: args.top,
            type: args.type as MemoryType | undefined,
            minImportance: args.minImportance,
            minRelevance: args.minRelevance,
            sourceId: args.sourceId,
            projectKey: args.projectKey
        })
        return hits.map((hit) => ({
            final: hit.final,
            relevance: hit.relevance,
            scoreBreakdown: hit.scoreBreakdown,
            memory: hit.memory,
            resourceUri: `mem://${hit.memory.id}`,
            linkResourceUri: hit.memory.link_path ? kbDocUri(hit.memory.link_path) : undefined
        }))
    },
    format(output) {
        const hits = (output ?? []) as {
            memory: { id: number; content: string; type: string }
            relevance?: number
        }[]
        if (!hits.length) {
            return '当前条件下没有召回记忆；可检查项目范围，或用 kb_search 查知识库。'
        }
        return hits.map(formatMemoryHit).join('\n\n')
    }
})

/** mem_search 工具定义 */
export const memSearch = defineTool({
    name: 'mem_search',
    title: '记忆定向检索',
    description:
        '显式搜索记忆（不衰减）。与 mem_recall 同算法（同样按相关度门槛 + 断层截断），' +
        '用于主动查证某条记忆是否存在；查旧记忆时把 minRelevance 调到 0.35~0.45 可放宽门槛。',
    inputSchema: z.object({
        query: z.string().describe('查询文本'),
        top: z.number().int().min(1).max(20).optional().describe('返回条数，默认 5'),
        type: z.enum(TYPES).optional().describe('按类型过滤'),
        projectKey: z
            .string()
            .trim()
            .min(1)
            .max(200)
            .optional()
            .describe('项目标识；传入后仅搜索该项目和明确标为全局的记忆'),
        minRelevance: z
            .number()
            .min(0)
            .max(1)
            .optional()
            .describe('相关度绝对门槛（默认 0.5；查证弱匹配可调低）')
    }),
    category: '记忆',
    async execute(args) {
        memoryGuard()
        const { memoryService } = await import('../memory')
        const hits = await memoryService.search(args.query, {
            top: args.top,
            type: args.type as MemoryType | undefined,
            minRelevance: args.minRelevance,
            projectKey: args.projectKey
        })
        return hits.map((hit) => ({
            final: hit.final,
            relevance: hit.relevance,
            memory: hit.memory,
            resourceUri: `mem://${hit.memory.id}`,
            linkResourceUri: hit.memory.link_path ? kbDocUri(hit.memory.link_path) : undefined
        }))
    },
    format(output) {
        const hits = (output ?? []) as {
            memory: { id: number; content: string; type: string }
            relevance?: number
        }[]
        if (!hits.length) {
            return '当前条件下没有匹配的记忆；可检查项目范围或调整相关度门槛。'
        }
        return hits.map(formatMemoryHit).join('\n\n')
    }
})

/** mem_add 工具定义 */
export const memAdd = defineTool({
    name: 'mem_add',
    title: '写入记忆（完成任务后必调）',
    description:
        '沉淀一条原子记忆。规则：**一次只记一条事实**（一条事实 / 一个结论 / 一个踩坑），' +
        '内容不超过 300 字；超过会自动按语义边界拆成多条原子记忆（返回拆分明细），' +
        '需要主动控制拆分粒度时用 mem_split。' +
        '完成任务后必调（type=episode 记录怎么完成的 / knowledge 记录可复用结论与避坑；' +
        '任务流水、进度、本轮做了什么 → episode，不要塞进 knowledge）；' +
        'source=task 且 sourceId=任务id 与任务绑定；重要度按关键程度 1-10（踩坑 / 强约束给 8-10）；' +
        '涉及具体文档时 linkPath 指向知识库对应文件。写入时与相似记忆自动合并去重。',
    inputSchema: z.object({
        content: z
            .string()
            .min(1)
            .max(8000)
            .describe('记忆内容（中文，一条原子事实，≤300 字；超长会被自动拆分）'),
        type: z.enum(TYPES).optional().describe('记忆类型，默认 fact'),
        importance: z.number().int().min(1).max(10).optional().describe('重要度 1-10，默认 5'),
        ttlHours: z.number().int().min(1).optional().describe('临时记忆过期时长（小时），缺省永久'),
        source: z
            .enum(['manual', 'ai', 'task', 'flow', 'kb'])
            .optional()
            .describe('来源，默认 manual；AI 沉淀经验用 task'),
        sourceId: z.string().optional().describe('来源对象 id（任务 / 流程 id，与任务绑定）'),
        linkPath: z.string().optional().describe('关联知识库文件绝对路径（记忆 ↔ 文档双向链接）'),
        projectKey: z
            .string()
            .max(200)
            .nullable()
            .optional()
            .describe('适用项目标识；空字符串表示全局，null 或缺省表示未指定')
    }),
    category: '记忆',
    async execute(args) {
        memoryGuard()
        const { memoryService } = await import('../memory')
        const { splitAtomicContent } = await import('../memory/memory.atoms')
        const maxChars = memoryService.getAtomicMaxChars()
        const atoms = splitAtomicContent(args.content, maxChars)
        const memories = []
        for (const atom of atoms) {
            memories.push(
                await memoryService.add({
                    content: atom,
                    type: args.type as MemoryType | undefined,
                    importance: args.importance,
                    ttlHours: args.ttlHours,
                    source: args.source,
                    sourceId: args.sourceId,
                    linkPath: args.linkPath,
                    projectKey: args.projectKey
                })
            )
        }
        const first = memories[0]
        return {
            memory: first,
            resourceUri: `mem://${first.id}`,
            memories,
            resourceUris: memories.map((memory) => `mem://${memory.id}`),
            ...(atoms.length > 1 ? { split: { count: atoms.length, maxChars } } : {})
        }
    },
    format(output) {
        const data = output as {
            memories?: { id: number; content: string }[]
            split?: { count: number; maxChars: number }
        }
        const memories = data.memories ?? []
        if (data.split) {
            return (
                `内容超过原子上限 ${data.split.maxChars} 字，已自动拆为 ${data.split.count} 条原子记忆：` +
                memories
                    .map(
                        (memory, index) =>
                            `${index + 1}. #${memory.id} ${memory.content.slice(0, 60)}`
                    )
                    .join('；')
            )
        }
        return `已写入记忆 #${memories[0]?.id ?? '?'}`
    }
})

/** mem_split 工具定义 */
export const memSplit = defineTool({
    name: 'mem_split',
    title: '拆分超长记忆',
    description:
        '把一条超长记忆按语义边界拆成多条原子记忆（每条 ≤ maxChars，默认 300），原件默认软删（可恢复）。' +
        '用于纠正「一条塞一整篇」的历史记忆；type 可顺带统一类型（任务流水 → episode，可复用结论 → knowledge）。' +
        '内容本就不超上限时不拆分（created 为空）。',
    inputSchema: z.object({
        id: z.number().int().min(1).describe('待拆分的记忆 id'),
        maxChars: z
            .number()
            .int()
            .min(40)
            .max(2000)
            .optional()
            .describe('单条上限（字符），默认跟配置（300）'),
        type: z.enum(TYPES).optional().describe('拆分后统一使用的类型（不传沿用原类型）'),
        forgetOriginal: z.boolean().optional().describe('是否软删原记忆（默认 true）')
    }),
    category: '记忆',
    async execute(args) {
        memoryGuard()
        const { memoryService } = await import('../memory')
        return memoryService.split(args.id, {
            maxChars: args.maxChars,
            type: args.type as MemoryType | undefined,
            forgetOriginal: args.forgetOriginal
        })
    },
    format(output) {
        const data = output as {
            source?: { id: number; type: string; content: string }
            created?: { id: number; type: string; content: string }[]
        }
        const source = data.source
        const created = data.created ?? []
        if (!source) {
            return '记忆不存在'
        }
        if (!created.length) {
            return `记忆 #${source.id} 内容未超过原子上限，无需拆分`
        }
        return [
            `已把记忆 #${source.id}（${source.type}，${source.content.length} 字）拆为 ${created.length} 条原子记忆：`,
            ...created.map(
                (memory, index) => `${index + 1}. #${memory.id} [${memory.type}] ${memory.content}`
            )
        ].join('\n')
    }
})

/** mem_update 工具定义 */
export const memUpdate = defineTool({
    name: 'mem_update',
    title: '修正记忆',
    description:
        '修正记忆内容 / 升级重要度 / 改类型 / 续期或转永久 / 恢复遗忘。纠正错误记忆时使用。',
    inputSchema: z.object({
        id: z.number().int().min(1).describe('记忆 id'),
        content: z.string().max(4000).optional().describe('新内容（变化时自动重新嵌入）'),
        type: z.enum(TYPES).optional().describe('新类型'),
        importance: z.number().int().min(1).max(10).optional().describe('新重要度'),
        ttlHours: z
            .number()
            .int()
            .min(1)
            .nullable()
            .optional()
            .describe('新过期时长（null 转永久）'),
        linkPath: z.string().nullable().optional().describe('新关联文件（null 清除）'),
        projectKey: z
            .string()
            .max(200)
            .nullable()
            .optional()
            .describe('适用项目标识；空字符串表示全局，null 表示未指定'),
        status: z
            .enum(['active', 'forgotten'])
            .optional()
            .describe('状态（forgotten 遗忘 / active 恢复）')
    }),
    category: '记忆',
    async execute(args) {
        memoryGuard()
        const { memoryService } = await import('../memory')
        const memory = await memoryService.update(args.id, {
            content: args.content,
            type: args.type as MemoryType | undefined,
            importance: args.importance,
            ttlHours: args.ttlHours,
            linkPath: args.linkPath,
            projectKey: args.projectKey,
            status: args.status
        })
        return { memory, resourceUri: `mem://${memory.id}` }
    },
    format(output) {
        const data = output as { memory: { id: number } }
        return `已更新记忆 #${data.memory.id}`
    }
})

/** mem_remove 工具定义 */
export const memRemove = defineTool({
    name: 'mem_remove',
    title: '删除记忆',
    description:
        '默认软删（遗忘，可恢复、不再参与召回）；permanent=true 物理删除不可恢复。AI 一般不主动删记忆，遗忘交给用户或维护任务。',
    inputSchema: z.object({
        id: z.number().int().min(1).describe('记忆 id'),
        permanent: z.boolean().optional().describe('是否物理删除（默认 false 软删）')
    }),
    category: '记忆',
    async execute(args) {
        memoryGuard()
        const { memoryService } = await import('../memory')
        memoryService.remove(args.id, { permanent: args.permanent })
        return { ok: true, message: args.permanent ? '已永久删除' : '已遗忘（可恢复）' }
    },
    format(output) {
        const data = output as { message: string }
        return data.message
    }
})

/** mem_resolve 工具定义 */
export const memResolve = defineTool({
    name: 'mem_resolve',
    title: '读取关联原文',
    description:
        '记忆 → 知识库原文核对：返回记忆 link_path 对应文件的文本片段。记忆只是参考，原文是最终标准。',
    inputSchema: z.object({
        id: z.number().int().min(1).describe('记忆 id')
    }),
    category: '记忆',
    async execute(args) {
        memoryGuard()
        const { memoryService } = await import('../memory')
        const result = await memoryService.resolveLink(args.id)
        return result ?? { error: '该记忆无关联文件或文件不可读' }
    },
    format(output) {
        const data = output as { path?: string; content?: string; error?: string }
        if (data.error) {
            return data.error
        }
        return `关联原文（${data.path}）：\n${(data.content ?? '').slice(0, 2000)}`
    }
})

/** mem_stats 工具定义 */
export const memStats = defineTool({
    name: 'mem_stats',
    title: '记忆健康度',
    description: '记忆统计：总数 / 生效 / 已过期 / 已遗忘 / 类型分布 / 关联文件数。',
    inputSchema: z.object({}),
    category: '记忆',
    async execute() {
        memoryGuard()
        const { memoryService } = await import('../memory')
        return memoryService.stats()
    }
})

/** 记忆类工具清单 */
export const MEMORY_TOOLS: ToolDefinition[] = [
    memRecall,
    memSearch,
    memAdd,
    memSplit,
    memUpdate,
    memRemove,
    memResolve,
    memStats
]
