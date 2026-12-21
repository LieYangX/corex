/**
 * MCP 资源（Resources）：可被引用的上下文内容，URI 定位
 *
 *   kb://doc/{path}         知识库文档全文
 *   kb://chunk/{path}/{idx} 单个文本块（检索命中的精确定位）
 *   mem://{id}              单条记忆（内容 + 类型/重要度/来源元数据；current 特判）
 *   task://{id}             任务上下文（描述 + 工作目录 + 进度）
 *   file://{path}           锚定文件（文件管理根 / data/AI 内，受路径锚定约束）
 *   corex://prompt          AI 工作协议（工具 + 记忆契约 + 文件规范）
 *
 * 原则：可枚举的静态内容走 Resources，动态查询 / 写入走 Tools。
 */

import { readFile, readdir, stat } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { and, eq } from 'drizzle-orm'
import type { ReadResourceResult } from '@modelcontextprotocol/sdk/types.js'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js'
import { db } from '../database/drizzle'
import { kbFiles, kbChunks } from '../database/drizzle/schema'
import { getTaskDetail, listTasks } from '../services/task.service'
import { getFileRoot } from '../services/settings.service'
import { getImagesDir } from '../utils/app-data-path'
import { memoryService } from '../memory'
import { getAiStagingDir, isAllowedPath } from './anchors'
import { CORE_X_AI_PROTOCOL } from './prompt'
import { kbDocUri } from './util'

/** 资源内容最大字符数 */
const MAX_RESOURCE_CHARS = 50_000

/** 图片资源大小上限（防止超大图塞爆客户端） */
const MAX_IMAGE_RESOURCE_BYTES = 8 * 1024 * 1024

/** 光栅图片扩展名（按 base64 blob 返回；svg 为文本载体保持 text 读取） */
const IMAGE_RASTER_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tiff']

/**
 * 按扩展名推断 mimeType
 *
 * @param path 文件路径
 * @returns mime 类型
 */
function mimeOf(path: string): string {
    const ext = extname(path).toLowerCase()
    if (ext === '.md' || ext === '.markdown') {
        return 'text/markdown'
    }
    if (ext === '.json') {
        return 'application/json'
    }
    if (ext === '.png') {
        return 'image/png'
    }
    if (ext === '.jpg' || ext === '.jpeg') {
        return 'image/jpeg'
    }
    if (ext === '.gif') {
        return 'image/gif'
    }
    if (ext === '.webp') {
        return 'image/webp'
    }
    if (ext === '.bmp') {
        return 'image/bmp'
    }
    if (ext === '.tiff') {
        return 'image/tiff'
    }
    if (ext === '.svg') {
        return 'image/svg+xml'
    }
    return 'text/plain'
}

/**
 * 判断是否为光栅图片文件（blob 资源通道）
 *
 * @param path 文件路径
 * @returns 是否光栅图片
 */
function isRasterImage(path: string): boolean {
    return IMAGE_RASTER_EXTS.includes(extname(path).slice(1).toLowerCase())
}

/**
 * 读取图片资源（base64 blob，受大小上限保护）
 *
 * @param href 资源 URI
 * @param filePath 文件绝对路径
 * @returns 图片资源内容（blob 类型；超限返回文本说明）
 */
async function readImageResource(href: string, filePath: string): Promise<ReadResourceResult> {
    const info = await stat(filePath)
    if (info.size > MAX_IMAGE_RESOURCE_BYTES) {
        return {
            contents: [
                {
                    uri: href,
                    mimeType: 'text/plain',
                    text: `图片超过 8MB 上限（${info.size} 字节），已跳过`
                }
            ]
        }
    }
    const buffer = await readFile(filePath)
    return {
        contents: [
            {
                uri: href,
                mimeType: mimeOf(filePath),
                blob: buffer.toString('base64')
            }
        ]
    }
}

/**
 * 读取文本文件（超限截断，避免塞爆上下文）
 *
 * @param path 文件绝对路径
 * @returns 文件内容
 */
async function readTextLimited(path: string): Promise<string> {
    const text = await readFile(path, 'utf-8')
    return text.length > MAX_RESOURCE_CHARS
        ? `${text.slice(0, MAX_RESOURCE_CHARS)}\n…（内容截断）`
        : text
}

/**
 * 提取 URI 模板变量（可能为数组，取首个）
 *
 * @param value 模板变量
 * @returns 字符串值
 */
function templateVar(value: string | string[] | undefined): string {
    if (Array.isArray(value)) {
        return value[0] ?? ''
    }
    return value ?? ''
}

/**
 * 注册全部资源
 *
 * @param server MCP 服务器
 */
export function registerResources(server: McpServer): void {
    // 知识库文档全文：kb://doc/{path}
    server.registerResource(
        'kb-doc',
        new ResourceTemplate('kb://doc/{path}', {
            list: async () => {
                const rows = db.select().from(kbFiles).all()
                return {
                    resources: rows.map((row) => ({
                        uri: kbDocUri(row.file_path),
                        name: row.file_name,
                        description: `知识库文档：${row.file_name}`,
                        mimeType: mimeOf(row.file_path)
                    }))
                }
            }
        }),
        { description: '知识库文档全文（人工维护的最终标准）', mimeType: 'text/markdown' },
        async (uri, variables) => {
            const filePath = resolve(decodeURIComponent(templateVar(variables.path)))
            // 文档必须位于文件管理根目录内（知识库扫描范围），读盘前校验
            const root = resolve(getFileRoot())
            const insideRoot =
                filePath === root ||
                filePath.startsWith(`${root}\\`) ||
                filePath.startsWith(`${root}/`)
            if (!insideRoot) {
                return {
                    contents: [
                        { uri: uri.href, mimeType: 'text/plain', text: `路径越界：${filePath}` }
                    ]
                }
            }
            try {
                const text = await readTextLimited(filePath)
                return { contents: [{ uri: uri.href, mimeType: mimeOf(filePath), text }] }
            } catch (error: unknown) {
                const message = error instanceof Error ? error.message : String(error)
                return {
                    contents: [
                        { uri: uri.href, mimeType: 'text/plain', text: `读取失败：${message}` }
                    ]
                }
            }
        }
    )

    // 知识库文本块：kb://chunk/{path}/{index}
    server.registerResource(
        'kb-chunk',
        new ResourceTemplate('kb://chunk/{path}/{index}', { list: undefined }),
        { description: '知识库单个文本块（检索命中精确定位）', mimeType: 'text/plain' },
        async (uri, variables) => {
            const filePath = resolve(decodeURIComponent(templateVar(variables.path)))
            const index = Number(templateVar(variables.index) ?? '0')
            const row = db
                .select({ chunk_text: kbChunks.chunk_text })
                .from(kbChunks)
                .where(and(eq(kbChunks.file_path, filePath), eq(kbChunks.chunk_index, index)))
                .get()
            return {
                contents: [
                    {
                        uri: uri.href,
                        mimeType: 'text/plain',
                        text: row?.chunk_text ?? `未找到块：${filePath}#${index}`
                    }
                ]
            }
        }
    )

    // 单条记忆：mem://{id}（id=current 时返回最新生效记忆）
    server.registerResource(
        'memory',
        new ResourceTemplate('mem://{id}', {
            list: async () => ({
                resources: memoryService
                    .list({ status: 'active' })
                    .slice(0, 100)
                    .map((memory) => ({
                        uri: `mem://${memory.id}`,
                        name: `记忆 ${memory.id}`,
                        description: `记忆：${memory.content.slice(0, 60)}`,
                        mimeType: 'application/json'
                    }))
            })
        }),
        { description: '单条记忆（内容 + 类型/重要度/来源/过期）', mimeType: 'application/json' },
        async (uri, variables) => {
            const id = templateVar(variables.id)
            if (id === 'current') {
                const latest = memoryService.list({ status: 'active' })[0]
                if (!latest) {
                    return {
                        contents: [
                            { uri: uri.href, mimeType: 'application/json', text: '暂无记忆' }
                        ]
                    }
                }
                return {
                    contents: [
                        {
                            uri: uri.href,
                            mimeType: 'application/json',
                            text: JSON.stringify(latest, null, 2)
                        }
                    ]
                }
            }
            const idNumber = Number(id)
            const memory =
                Number.isInteger(idNumber) && idNumber > 0 ? memoryService.get(idNumber) : null
            return {
                contents: [
                    {
                        uri: uri.href,
                        mimeType: 'application/json',
                        text: memory ? JSON.stringify(memory, null, 2) : `记忆不存在：${id}`
                    }
                ]
            }
        }
    )

    // 任务上下文：task://{id}（id=current 时返回当前激活任务）
    server.registerResource(
        'task',
        new ResourceTemplate('task://{id}', {
            list: async () => ({
                resources: listTasks().map((task) => ({
                    uri: `task://${task.id}`,
                    name: `任务 ${task.id}`,
                    description: `任务：${task.title}（${task.status}）`,
                    mimeType: 'application/json'
                }))
            })
        }),
        { description: '任务上下文（描述 + 工作目录 + 进度）', mimeType: 'application/json' },
        async (uri, variables) => {
            const id = templateVar(variables.id)
            if (id === 'current') {
                const tasks = listTasks()
                const current =
                    tasks.find((task) => task.status === 'pending' || task.status === 'running') ??
                    tasks[0]
                if (!current) {
                    return {
                        contents: [
                            { uri: uri.href, mimeType: 'application/json', text: '暂无任务' }
                        ]
                    }
                }
                return {
                    contents: [
                        {
                            uri: uri.href,
                            mimeType: 'application/json',
                            text: JSON.stringify(taskToJson(current), null, 2)
                        }
                    ]
                }
            }
            const idNumber = Number(id)
            if (!Number.isInteger(idNumber) || idNumber <= 0) {
                return {
                    contents: [
                        { uri: uri.href, mimeType: 'application/json', text: `任务 id 非法：${id}` }
                    ]
                }
            }
            try {
                const detail = getTaskDetail(idNumber)
                return {
                    contents: [
                        {
                            uri: uri.href,
                            mimeType: 'application/json',
                            text: JSON.stringify(taskToJson(detail.task), null, 2)
                        }
                    ]
                }
            } catch (error: unknown) {
                const message = error instanceof Error ? error.message : String(error)
                return {
                    contents: [
                        {
                            uri: uri.href,
                            mimeType: 'application/json',
                            text: `任务不存在：${message}`
                        }
                    ]
                }
            }
        }
    )

    // 锚定文件：file://{path}
    server.registerResource(
        'file',
        new ResourceTemplate('file://{path}', {
            list: async () => {
                const roots = [getFileRoot(), getAiStagingDir(), getImagesDir()]
                const items: Array<{
                    uri: string
                    name: string
                    description: string
                    mimeType: string
                }> = []
                for (const root of roots) {
                    try {
                        const entries = await readdir(root, { withFileTypes: true })
                        for (const entry of entries.slice(0, 50)) {
                            const full = resolve(root, entry.name)
                            items.push({
                                uri: `file://${encodeURIComponent(full.replace(/\\/g, '/'))}`,
                                name: entry.name,
                                description: entry.isDirectory()
                                    ? `目录：${entry.name}`
                                    : `文件：${entry.name}`,
                                mimeType: entry.isDirectory() ? 'text/plain' : mimeOf(full)
                            })
                        }
                    } catch {
                        // 个别根不可读跳过
                    }
                }
                return { resources: items }
            }
        }),
        {
            description: '锚定文件（文件管理根 / AI 暂存区 / 图片资源目录内）',
            mimeType: 'text/plain'
        },
        async (uri, variables) => {
            const filePath = resolve(decodeURIComponent(templateVar(variables.path)))
            if (!isAllowedPath(filePath)) {
                return {
                    contents: [
                        {
                            uri: uri.href,
                            mimeType: 'text/plain',
                            text: '路径越界：仅允许文件管理根目录、AI 暂存区或图片资源目录内的文件'
                        }
                    ]
                }
            }
            try {
                // 光栅图片走 blob（base64），客户端可直接渲染看图；文本件（含 svg）保持 text
                if (isRasterImage(filePath)) {
                    return await readImageResource(uri.href, filePath)
                }
                const text = await readTextLimited(filePath)
                return { contents: [{ uri: uri.href, mimeType: mimeOf(filePath), text }] }
            } catch (error: unknown) {
                const message = error instanceof Error ? error.message : String(error)
                return {
                    contents: [
                        {
                            uri: uri.href,
                            mimeType: 'text/plain',
                            text: `读取失败：${message}`
                        }
                    ]
                }
            }
        }
    )

    // AI 工作协议：corex://prompt
    server.registerResource(
        'corex-prompt',
        'corex://prompt',
        {
            description: 'AI 工作协议：记忆/知识库/任务/文件规范（会话开始先读）',
            mimeType: 'text/markdown'
        },
        async (uri) => ({
            contents: [{ uri: uri.href, mimeType: 'text/markdown', text: CORE_X_AI_PROTOCOL }]
        })
    )
}

/**
 * 任务对象 → 资源 JSON（补工作目录绝对路径）
 *
 * @param task 任务对象
 * @returns 任务信息
 */
function taskToJson(task: {
    id: number
    title: string
    status: string
    workdir: string | null
}): Record<string, unknown> {
    return {
        ...task,
        resourceUri: `task://${task.id}`,
        workdir_abs: task.workdir ? resolve(getFileRoot(), task.workdir) : null,
        ai_staging_dir: getAiStagingDir()
    }
}
