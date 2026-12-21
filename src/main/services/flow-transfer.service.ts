/**
 * 流程导入导出服务
 *
 * 导出：把流程完整定义（头信息 + 草稿全树 + 全部版本快照）序列化为
 * JSON 文件（.flow 后缀，内容即 FlowExportFile 结构）。
 * 导入：解析同类文件并在当前库中完整重建。
 *
 * 文件内不保存本地数据库 ID：节点顺序以数组顺序为准，导入时重建
 * 生成新 ID；草稿绑定按数组序号重建 sort_order。
 */

import { and, asc, eq } from 'drizzle-orm'
import { db, getNativeDatabase } from '../database/drizzle'
import {
    eventPlugins,
    flowNodes,
    flowVersions,
    flows,
    nodeEvents
} from '../database/drizzle/schema'
import { getFlowOrThrow, getFlowSummary } from './flow.service'
import type { EventType, FlowStatus, FlowSummary, NodeType, OnErrorPolicy } from '@shared/types'

/** export 文件格式标识 */
export const FLOW_EXPORT_FORMAT = 'corex-flow'
/** export 文件格式版本 */
export const FLOW_EXPORT_FORMAT_VERSION = 1

/** 导出文件中的事件绑定（草稿绑定，不含本地 ID） */
export interface ExportBinding {
    /** 插件 key */
    plugin_key: string
    /** 插件参数 */
    params: Record<string, unknown>
    /** 执行顺序（导出保留，导入时按数组序号重建） */
    sort_order: number
    /** 失败策略 */
    on_error: OnErrorPolicy
    /** 是否启用（0/1） */
    enabled: number
}

/** 导出文件中的节点（按执行顺序排列） */
export interface ExportNode {
    name: string
    node_type: NodeType
    events: {
        start: ExportBinding[]
        end: ExportBinding[]
    }
}

/** 导出文件中的版本快照（含完整 definition_json） */
export interface ExportVersion {
    version_no: number
    name: string
    description: string
    publish_note: string
    published_at: string
    definition_json: string
}

/** 流程导出文件结构（.flow 文件即此 JSON） */
export interface FlowExportFile {
    format: typeof FLOW_EXPORT_FORMAT
    format_version: typeof FLOW_EXPORT_FORMAT_VERSION
    /** 导出时间（本地时间，YYYY-MM-DD HH:mm:ss） */
    exported_at: string
    flow: {
        name: string
        description: string
        status: FlowStatus
        enabled: number
        nodes: ExportNode[]
    }
    versions: ExportVersion[]
}

/** 合法节点类型集合 */
const NODE_TYPES: NodeType[] = ['start', 'end', 'normal']

/**
 * 编译流程完整导出数据
 *
 * @param flowId 流程 ID
 * @returns 流程导出文件结构
 */
export function buildFlowExport(flowId: number): FlowExportFile {
    const flow = getFlowOrThrow(flowId)
    const nodes = db
        .select()
        .from(flowNodes)
        .where(eq(flowNodes.flow_id, flowId))
        .orderBy(asc(flowNodes.position))
        .all()
    const versions = db
        .select()
        .from(flowVersions)
        .where(eq(flowVersions.flow_id, flowId))
        .orderBy(asc(flowVersions.version_no))
        .all()
    return {
        format: FLOW_EXPORT_FORMAT,
        format_version: FLOW_EXPORT_FORMAT_VERSION,
        exported_at: localTimeNow(),
        flow: {
            name: flow.name,
            description: flow.description,
            status: flow.status as FlowStatus,
            enabled: flow.enabled,
            nodes: nodes.map((node) => ({
                name: node.name,
                node_type: node.node_type as NodeType,
                events: {
                    start: bindingsOf(node.id, 'start'),
                    end: bindingsOf(node.id, 'end')
                }
            }))
        },
        versions: versions.map((version) => ({
            version_no: version.version_no,
            name: version.name,
            description: version.description,
            publish_note: version.publish_note,
            published_at: version.published_at,
            definition_json: version.definition_json
        }))
    }
}

/**
 * 解析并校验导出文件内容
 *
 * @param input 文件解析后的未知值
 * @returns 校验通过的导出数据
 * @throws 结构非法时抛出带中文提示的异常
 */
export function parseFlowExport(input: unknown): FlowExportFile {
    const data = asRecord(input, '文件内容必须是对象')
    if (data.format !== FLOW_EXPORT_FORMAT) {
        throw new Error('不是 CoreX 流程文件（format 标识不匹配）')
    }
    if (data.format_version !== FLOW_EXPORT_FORMAT_VERSION) {
        throw new Error(`不支持的导出文件版本：${String(data.format_version)}`)
    }

    const flow = asRecord(data.flow, '缺少流程定义数据')
    const name = flow.name
    if (typeof name !== 'string' || name.trim() === '') {
        throw new Error('流程名称缺失')
    }
    if (name.length > 100) {
        throw new Error('流程名称不能超过 100 个字符')
    }
    const description = typeof flow.description === 'string' ? flow.description : ''
    const status: FlowStatus = flow.status === 'published' ? 'published' : 'draft'
    const enabled = flow.enabled === 1 ? 1 : 0

    if (!Array.isArray(flow.nodes)) {
        throw new Error('流程节点数据非法')
    }
    const nodes = flow.nodes.map((item) => parseExportNode(item as unknown))
    // 启动 / 结束节点必须各有一个且仅有一个
    const startCount = nodes.filter((node) => node.node_type === 'start').length
    const endCount = nodes.filter((node) => node.node_type === 'end').length
    if (startCount !== 1 || endCount !== 1) {
        throw new Error('流程必须包含且仅包含一个启动节点与一个结束节点')
    }

    const versions = Array.isArray(data.versions)
        ? data.versions.map((item) => parseExportVersion(item as unknown))
        : []
    // 版本号在同一个流程内必须唯一（写入时受唯一索引约束）
    const versionNos = versions.map((version) => version.version_no)
    if (new Set(versionNos).size !== versionNos.length) {
        throw new Error('版本号存在重复')
    }

    return {
        format: FLOW_EXPORT_FORMAT,
        format_version: FLOW_EXPORT_FORMAT_VERSION,
        exported_at: typeof data.exported_at === 'string' ? data.exported_at : '',
        flow: { name: name.trim(), description, status, enabled, nodes },
        versions
    }
}

/**
 * 导入流程完整定义（重建流程 / 节点 / 事件 / 绑定 / 版本）
 *
 * 原流程为已发布且有版本时，导入后保留 published 状态并指向最高版本；
 * 否则导入后为草稿状态。
 *
 * @param data 校验通过的导出数据
 * @returns 新建流程的概要
 */
export function importFlowFromExport(data: FlowExportFile): FlowSummary {
    const versions = [...data.versions].sort((a, b) => a.version_no - b.version_no)
    const restorePublished = data.flow.status === 'published' && versions.length > 0
    const importTransaction = getNativeDatabase().transaction(() => {
        const flow = db
            .insert(flows)
            .values({
                name: data.flow.name,
                description: data.flow.description,
                status: restorePublished ? 'published' : 'draft',
                enabled: data.flow.enabled
            })
            .returning()
            .get()
        // 重建节点全树：事件 + 绑定随节点逐一落库
        data.flow.nodes.forEach((node, index) => {
            const inserted = db
                .insert(flowNodes)
                .values({
                    flow_id: flow.id,
                    name: node.name,
                    node_type: node.node_type,
                    position: index
                })
                .returning()
                .get()
            for (const eventType of ['start', 'end'] as const) {
                const event = db
                    .insert(nodeEvents)
                    .values({ node_id: inserted.id, event_type: eventType })
                    .returning()
                    .get()
                node.events[eventType].forEach((binding, bindingIndex) => {
                    db.insert(eventPlugins)
                        .values({
                            event_id: event.id,
                            plugin_key: binding.plugin_key,
                            params: JSON.stringify(binding.params),
                            sort_order: bindingIndex,
                            on_error: binding.on_error,
                            enabled: binding.enabled
                        })
                        .run()
                })
            }
        })
        // 恢复版本历史
        let currentVersionId: number | null = null
        for (const version of versions) {
            const inserted = db
                .insert(flowVersions)
                .values({
                    flow_id: flow.id,
                    version_no: version.version_no,
                    name: version.name,
                    description: version.description,
                    definition_json: version.definition_json,
                    publish_note: version.publish_note,
                    published_at: version.published_at
                })
                .returning()
                .get()
            currentVersionId = inserted.id
        }
        if (restorePublished && currentVersionId) {
            db.update(flows)
                .set({ current_version_id: currentVersionId })
                .where(eq(flows.id, flow.id))
                .run()
        }
        return flow.id
    })

    return getFlowSummary(importTransaction())
}

/**
 * 读取节点某事件的绑定列表（导出用）
 *
 * @param nodeId 节点 ID
 * @param eventType 事件类型
 * @returns 绑定列表
 */
function bindingsOf(nodeId: number, eventType: EventType): ExportBinding[] {
    const event = db
        .select()
        .from(nodeEvents)
        .where(and(eq(nodeEvents.node_id, nodeId), eq(nodeEvents.event_type, eventType)))
        .get()
    if (!event) {
        return []
    }
    return db
        .select()
        .from(eventPlugins)
        .where(eq(eventPlugins.event_id, event.id))
        .orderBy(asc(eventPlugins.sort_order))
        .all()
        .map((row) => ({
            plugin_key: row.plugin_key,
            params: parseJsonObject(row.params),
            sort_order: row.sort_order,
            on_error: row.on_error === 'continue' ? 'continue' : 'abort',
            enabled: row.enabled
        }))
}

/**
 * 解析并校验单个导出节点
 *
 * @param input 未知值
 * @returns 校验通过的导出节点
 */
function parseExportNode(input: unknown): ExportNode {
    const node = asRecord(input, '节点数据非法')
    if (typeof node.name !== 'string' || node.name.trim() === '') {
        throw new Error('节点名称缺失')
    }
    if (node.name.length > 100) {
        throw new Error('节点名称不能超过 100 个字符')
    }
    if (!NODE_TYPES.includes(node.node_type as NodeType)) {
        throw new Error(`节点类型非法：${String(node.node_type)}`)
    }
    const events = asRecord(node.events, `节点「${node.name}」缺少事件数据`)
    return {
        name: node.name.trim(),
        node_type: node.node_type as NodeType,
        events: {
            start: parseExportBindings(events.start as unknown, node.name, 'start'),
            end: parseExportBindings(events.end as unknown, node.name, 'end')
        }
    }
}

/**
 * 解析并校验导出节点的事件绑定列表
 *
 * @param input 未知值
 * @param nodeName 节点名（错误提示用）
 * @param eventType 事件类型
 * @returns 绑定列表
 */
function parseExportBindings(
    input: unknown,
    nodeName: string,
    eventType: EventType
): ExportBinding[] {
    if (!Array.isArray(input)) {
        throw new Error(`节点「${nodeName}」的事件 ${eventType} 数据非法`)
    }
    return input.map((item) => {
        const binding = asRecord(item, '插件绑定数据非法')
        if (typeof binding.plugin_key !== 'string' || binding.plugin_key.trim() === '') {
            throw new Error('插件绑定缺少 plugin_key')
        }
        return {
            plugin_key: binding.plugin_key,
            params: isPlainObject(binding.params) ? binding.params : {},
            sort_order: typeof binding.sort_order === 'number' ? binding.sort_order : 0,
            on_error: binding.on_error === 'continue' ? 'continue' : 'abort',
            enabled: binding.enabled === 1 ? 1 : 0
        }
    })
}

/**
 * 解析并校验单个导出版本
 *
 * @param input 未知值
 * @returns 校验通过的导出版本
 */
function parseExportVersion(input: unknown): ExportVersion {
    const version = asRecord(input, '版本数据非法')
    if (
        typeof version.version_no !== 'number' ||
        !Number.isInteger(version.version_no) ||
        version.version_no <= 0
    ) {
        throw new Error('版本号必须是正整数')
    }
    if (typeof version.definition_json !== 'string' || version.definition_json === '') {
        throw new Error('版本缺少 definition_json')
    }
    return {
        version_no: version.version_no,
        name: typeof version.name === 'string' ? version.name : '',
        description: typeof version.description === 'string' ? version.description : '',
        publish_note: typeof version.publish_note === 'string' ? version.publish_note : '',
        published_at:
            typeof version.published_at === 'string' ? version.published_at : localTimeNow(),
        definition_json: version.definition_json
    }
}

/**
 * 把未知值断言为对象
 *
 * @param value 未知值
 * @param message 失败提示
 * @returns 对象
 */
function asRecord(value: unknown, message: string): Record<string, unknown> {
    if (!isPlainObject(value)) {
        throw new Error(message)
    }
    return value
}

/**
 * 判断是否为普通对象
 *
 * @param value 待判断值
 * @returns 是否为普通对象
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 解析 JSON 参数为对象
 *
 * @param raw JSON 字符串
 * @returns 参数对象
 */
function parseJsonObject(raw: string): Record<string, unknown> {
    try {
        const value = JSON.parse(raw) as unknown
        return isPlainObject(value) ? value : {}
    } catch {
        return {}
    }
}

/**
 * 生成本地时间字符串（YYYY-MM-DD HH:mm:ss）
 *
 * @returns 本地时间字符串
 */
function localTimeNow(): string {
    const now = new Date()
    const pad = (value: number): string => String(value).padStart(2, '0')
    return (
        `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
        `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
    )
}
