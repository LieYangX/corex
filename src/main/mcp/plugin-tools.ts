/**
 * 插件工具注入 MCP
 *
 * 内嵌插件可以通过两个页面动作把能力暴露给外部 AI 工具：
 * - `mcpTools`：返回工具目录（name / title / description / inputSchema(JSON Schema)）
 * - `mcpCall` ：执行某个工具（payload: { name, arguments }）
 *
 * 本模块负责：
 * 1. 读取「哪些插件开启了工具注入」（持久化到 data/plugin-mcp-tools.json）
 * 2. 启动 / 开关变化时把各插件的工具目录缓存为统一 ToolDefinition（zod 入参）
 * 3. 把执行转发回插件实例（pluginManager.invokePage → 'mcpCall'）
 *
 * 工具名统一加插件前缀（builtin.sql-query → sqlquery_query），避免与内置工具重名。
 * MCP 服务是「每请求一个实例」，所以只要缓存是最新的，下一次请求即可见新工具。
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { z } from 'zod/v4'
import type { ToolDefinition } from '../tools/types'
import { getAppDataPath } from '../utils/app-data-path'
import { logger } from '../utils/logger'
import type { PluginManager } from '../plugins/plugin-manager'

/** 开关持久化文件（存放于程序数据目录） */
const STATE_FILE = 'plugin-mcp-tools.json'

/** 工具名合法格式（小写字母开头，仅字母数字下划线） */
const TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]{1,40}$/

/** 插件 key → 工具名前缀（去掉 builtin. / 非字母数字，转小写） */
function toolPrefixOf(pluginKey: string): string {
    const slug = pluginKey
        .toLowerCase()
        .replace(/^builtin\./, '')
        .replace(/[^a-z0-9]+/g, '')
    return slug || 'plugin'
}

/** 插件工具目录条目（插件返回的原始结构） */
interface PluginToolEntry {
    name?: unknown
    title?: unknown
    description?: unknown
    inputSchema?: unknown
}

/** 开关状态存储（测试可替换为内存实现） */
export interface PluginToolsStateStore {
    read(): Record<string, boolean>
    write(state: Record<string, boolean>): void
}

/** 文件存储实现 */
const fileStateStore: PluginToolsStateStore = {
    read(): Record<string, boolean> {
        try {
            const raw = readFileSync(getAppDataPath(STATE_FILE), 'utf-8')
            const parsed: unknown = JSON.parse(raw)
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return {}
            }
            const state: Record<string, boolean> = {}
            for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
                state[key] = value === true
            }
            return state
        } catch {
            return {}
        }
    },
    write(state: Record<string, boolean>): void {
        writeFileSync(getAppDataPath(STATE_FILE), JSON.stringify(state, null, 2), 'utf-8')
    }
}

/** 当前状态存储 */
let stateStore: PluginToolsStateStore = fileStateStore

/** 状态内存缓存（首次访问时从存储读取） */
let stateCache: Record<string, boolean> | null = null

/** 已挂载的插件管理器（由 initPluginSystem 注入） */
let managerRef: PluginManager | null = null

/** 工具定义缓存（注册进 MCP 的最终结果） */
let cachedDefs: ToolDefinition[] = []

/**
 * 替换状态存储（测试用）
 *
 * @param store 状态存储实现
 */
export function setPluginToolsStateStore(store: PluginToolsStateStore): void {
    stateStore = store
    stateCache = null
}

/**
 * 挂载插件管理器（initPluginSystem 调用）
 *
 * @param manager 插件管理器
 */
export function attachPluginManager(manager: PluginManager): void {
    managerRef = manager
}

/**
 * 读取开关状态（内存缓存 + 存储）
 *
 * @returns 状态表
 */
function readState(): Record<string, boolean> {
    if (!stateCache) {
        stateCache = stateStore.read()
    }
    return stateCache
}

/**
 * 某插件是否开启工具注入
 *
 * @param pluginKey 插件 key
 * @returns 是否开启
 */
export function isPluginToolsEnabled(pluginKey: string): boolean {
    return readState()[pluginKey] === true
}

/**
 * 设置某插件的工具注入开关（写盘 + 刷新工具缓存）
 *
 * @param pluginKey 插件 key
 * @param enabled 是否开启
 */
export function setPluginToolsEnabled(pluginKey: string, enabled: boolean): void {
    const state = { ...readState(), [pluginKey]: enabled }
    stateCache = state
    try {
        stateStore.write(state)
    } catch (error: unknown) {
        logger.warn(
            `插件工具开关写入失败：${error instanceof Error ? error.message : String(error)}`
        )
    }
    logger.info(`插件工具注入 ${enabled ? '已开启' : '已关闭'}：${pluginKey}`)
}

// ============================================================
// JSON Schema → zod（插件用普通 JSON Schema 声明入参，宿主转 zod 供 MCP 使用）
// ============================================================

/**
 * 把插件声明的 JSON Schema 片段转为 zod schema
 *
 * 只覆盖工具入参常用子集：object / string(enum) / number / integer / boolean / array，
 * 其余类型退化为 z.unknown()，保证插件自定义 schema 不会让注册整体失败。
 *
 * @param schema 原始 schema
 * @returns zod schema
 */
function jsonSchemaToZod(schema: unknown): z.ZodTypeAny {
    if (!schema || typeof schema !== 'object') {
        return z.unknown()
    }
    const node = schema as Record<string, unknown>
    const description = typeof node.description === 'string' ? node.description : undefined
    const type = node.type

    if (type === 'array') {
        const item = jsonSchemaToZod(node.items)
        return z.array(item).describe(description ?? '')
    }

    if (type === 'object' || node.properties) {
        const properties =
            node.properties && typeof node.properties === 'object'
                ? (node.properties as Record<string, unknown>)
                : {}
        const required = Array.isArray(node.required) ? node.required.map(String) : []
        const shape: Record<string, z.ZodTypeAny> = {}
        for (const [key, value] of Object.entries(properties)) {
            let field = jsonSchemaToZod(value)
            if (!required.includes(key)) {
                field = field.optional()
            }
            shape[key] = field
        }
        return z.object(shape)
    }

    if (type === 'boolean') {
        return z.boolean().describe(description ?? '')
    }

    if (type === 'number' || type === 'integer') {
        let field = z.number()
        if (typeof node.minimum === 'number') {
            field = field.min(Number(node.minimum))
        }
        if (typeof node.maximum === 'number') {
            field = field.max(Number(node.maximum))
        }
        if (type === 'integer') {
            field = field.int()
        }
        return field.describe(description ?? '')
    }

    // 字符串（含枚举）
    if (Array.isArray(node.enum) && node.enum.length > 0) {
        const values = node.enum.map(String)
        return z.enum(values as [string, ...string[]]).describe(description ?? '')
    }
    return z.string().describe(description ?? '')
}

/**
 * 把插件目录转成统一工具定义
 *
 * @param pluginKey 插件 key
 * @param catalog 插件返回的目录（数组）
 * @returns 工具定义列表
 */
function buildToolDefs(pluginKey: string, catalog: unknown): ToolDefinition[] {
    if (!Array.isArray(catalog)) {
        return []
    }
    const prefix = toolPrefixOf(pluginKey)
    const defs: ToolDefinition[] = []
    for (const raw of catalog as PluginToolEntry[]) {
        const name = String(raw?.name ?? '').trim()
        if (!TOOL_NAME_PATTERN.test(name)) {
            logger.warn(`插件 ${pluginKey} 的工具名不合法，已跳过：${name}`)
            continue
        }
        const toolName = `${prefix}_${name}`
        if (cachedDefs.concat(defs).some((item) => item.name === toolName)) {
            logger.warn(`插件工具重名，已跳过：${toolName}`)
            continue
        }
        const description = String(raw?.description ?? '').trim()
        if (!description) {
            logger.warn(`插件 ${pluginKey} 的工具 ${name} 缺少描述，已跳过`)
            continue
        }
        defs.push({
            name: toolName,
            title: String(raw?.title ?? name),
            description,
            inputSchema: jsonSchemaToZod(raw?.inputSchema),
            category: `插件：${pluginKey}`,
            execute: async (args: Record<string, unknown>) => {
                if (!managerRef) {
                    throw new Error('插件系统未就绪')
                }
                const result = await managerRef.invokePage(pluginKey, {
                    action: 'mcpCall',
                    payload: { name, arguments: args ?? {} }
                })
                if (!result.ok) {
                    throw new Error(result.error ?? '插件工具执行失败')
                }
                return result.data
            },
            format: (output: unknown) => {
                if (
                    output &&
                    typeof output === 'object' &&
                    typeof (output as Record<string, unknown>).text === 'string'
                ) {
                    return String((output as Record<string, unknown>).text)
                }
                return JSON.stringify(output, null, 2)
            }
        })
    }
    return defs
}

/**
 * 刷新插件工具缓存（启动、开关变化、插件重载后调用）
 *
 * @returns 刷新后的工具数量
 */
export async function refreshPluginToolDefs(): Promise<number> {
    cachedDefs = []
    const manager = managerRef
    if (!manager) {
        return 0
    }
    for (const plugin of manager.allPlugins()) {
        if (plugin.type !== 'embed' || !manager.isEnabled(plugin.key)) {
            continue
        }
        if (!isPluginToolsEnabled(plugin.key)) {
            continue
        }
        try {
            const result = await manager.invokePage(plugin.key, { action: 'mcpTools', payload: {} })
            if (!result.ok) {
                logger.warn(`插件 ${plugin.key} 工具目录读取失败：${result.error ?? '未知错误'}`)
                continue
            }
            const catalog = (result.data as Record<string, unknown> | undefined)?.tools
            cachedDefs.push(...buildToolDefs(plugin.key, catalog))
        } catch (error: unknown) {
            logger.warn(
                `插件 ${plugin.key} 工具目录异常：${error instanceof Error ? error.message : String(error)}`
            )
        }
    }
    return cachedDefs.length
}

/**
 * 读取当前已启用的插件工具定义（MCP 装配时调用，同步）
 *
 * @returns 工具定义列表
 */
export function getPluginToolDefs(): ToolDefinition[] {
    return cachedDefs
}
