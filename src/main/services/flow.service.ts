/**
 * 流程定义业务服务
 *
 * 覆盖：流程 / 节点 / 事件绑定 / 版本发布与回滚。
 * 单线模型用 position 排序，start 恒为 0，end 恒为末尾，中间节点可自由增删排序。
 */

import { and, asc, desc, eq, sql } from 'drizzle-orm'
import { db, getNativeDatabase } from '../database/drizzle'
import {
    eventPlugins,
    flowNodes,
    flowRuns,
    flowVersions,
    flows,
    nodeEvents,
    tasks
} from '../database/drizzle/schema'
import { buildSnapshot, parseSnapshot, restoreDraftFromSnapshot } from '../flow/snapshot'
import { pluginManager } from '../plugins/plugin-manager'
import { validatePluginParams } from '@shared/validate'
import type {
    AddNodeDTO,
    BindPluginDTO,
    CreateFlowDTO,
    EventBinding,
    Flow,
    FlowDetail,
    FlowNode,
    FlowStatus,
    FlowSummary,
    FlowVersionDetail,
    FlowVersionSummary,
    MoveNodeDTO,
    NodeEventDetail,
    NodeType,
    PublishFlowDTO,
    RollbackDTO,
    UpdateBindingDTO,
    UpdateFlowDTO,
    UpdateNodeDTO
} from '@shared/types'

/** 草稿节点行 */
type FlowNodeRow = (typeof flowNodes)['$inferSelect']

/**
 * 查询全部流程概要（按创建时间倒序）
 *
 * @returns 流程概要列表
 */
export function listFlows(): FlowSummary[] {
    return db
        .select()
        .from(flows)
        .orderBy(desc(flows.created_at))
        .all()
        .map((flow) => flowToSummary(flow))
}

/**
 * 查询单个流程概要
 *
 * @param flowId 流程 ID
 * @returns 流程概要
 */
export function getFlowSummary(flowId: number): FlowSummary {
    return flowToSummary(getFlowOrThrow(flowId))
}

/**
 * 创建流程（自动生成启动 / 结束节点及其开始 / 结束事件）
 *
 * @param data 创建参数
 * @returns 新建的流程
 */
export function createFlow(data: CreateFlowDTO): Flow {
    const flow = db
        .insert(flows)
        .values({ name: data.name, description: data.description ?? '' })
        .returning()
        .get() as Flow
    createNodeWithEvents(flow.id, '启动', 'start')
    createNodeWithEvents(flow.id, '结束', 'end')
    reorderNodes(flow.id, [])
    return flow
}

/**
 * 更新流程信息
 *
 * @param id 流程 ID
 * @param data 更新参数（字段可选）
 * @returns 更新后的流程
 */
export function updateFlow(id: number, data: UpdateFlowDTO): Flow {
    getFlowOrThrow(id)
    const patch: Record<string, unknown> = { updated_at: sql`(datetime('now','localtime'))` }
    if (data.name !== undefined) patch.name = data.name
    if (data.description !== undefined) patch.description = data.description
    if (data.enabled !== undefined) patch.enabled = data.enabled
    const row = db.update(flows).set(patch).where(eq(flows.id, id)).returning().get() as Flow
    return row
}

/**
 * 删除流程（运行记录 / 版本 / 节点 / 事件 / 绑定全量删除）
 *
 * flow_runs 引用版本快照时无级联外键，直接删流程会被外键约束挡住，
 * 故按依赖顺序显式删除：运行记录 → 版本 → 节点（事件 / 绑定随节点级联）。
 * 任务关联流程 / 版本时同样受外键约束，先做友好拦截，避免裸外键报错。
 *
 * @param id 流程 ID
 * @returns 是否删除成功
 */
export function deleteFlow(id: number): boolean {
    getFlowOrThrow(id)
    // 任务引用流程 / 版本快照，存在任务时禁止删除，保护任务轨迹
    const taskCount = db
        .select({ id: tasks.id })
        .from(tasks)
        .where(eq(tasks.flow_id, id))
        .all().length
    if (taskCount > 0) {
        throw new Error(`该流程已被 ${taskCount} 个任务引用，无法删除`)
    }
    // 运行实例引用版本快照（节点记录 / 运行日志随运行实例级联删除）
    db.delete(flowRuns).where(eq(flowRuns.flow_id, id)).run()
    // 版本快照
    db.delete(flowVersions).where(eq(flowVersions.flow_id, id)).run()
    // 节点（节点事件与事件插件绑定随节点级联删除）
    db.delete(flowNodes).where(eq(flowNodes.flow_id, id)).run()
    // 流程本身
    db.delete(flows).where(eq(flows.id, id)).run()
    return true
}

/**
 * 查询流程详情（草稿全树：节点 + 事件 + 绑定）
 *
 * @param id 流程 ID
 * @returns 流程详情
 */
export function getFlowDetail(id: number): FlowDetail {
    const flow = getFlowOrThrow(id)
    return {
        id: flow.id,
        name: flow.name,
        description: flow.description,
        status: flow.status as FlowStatus,
        enabled: flow.enabled,
        nodes: getOrderedNodes(id).map((node) => ({
            id: node.id,
            name: node.name,
            node_type: node.node_type as NodeType,
            position: node.position,
            events: {
                start: eventDetailOf(node.id, 'start'),
                end: eventDetailOf(node.id, 'end')
            }
        }))
    }
}

/**
 * 新增中间节点（自动生成开始 / 结束事件）
 *
 * @param data 新增参数
 * @returns 新增的节点
 */
export function addNode(data: AddNodeDTO): FlowNode {
    getFlowOrThrow(data.flow_id)
    const node = db
        .insert(flowNodes)
        .values({ flow_id: data.flow_id, name: data.name, node_type: 'normal', position: 0 })
        .returning()
        .get() as FlowNode
    createNodeEvents(node.id)
    const middleIds = getOrderedNodes(data.flow_id)
        .filter((item) => item.node_type === 'normal')
        .map((item) => item.id)
    const targetIndex =
        data.position != null
            ? Math.min(Math.max(data.position - 1, 0), middleIds.length)
            : middleIds.length
    middleIds.splice(targetIndex, 0, node.id)
    reorderNodes(data.flow_id, middleIds)
    return node
}

/**
 * 更新节点名称
 *
 * @param id 节点 ID
 * @param data 更新参数
 * @returns 更新后的节点
 */
export function updateNode(id: number, data: UpdateNodeDTO): FlowNode {
    getNodeOrThrow(id)
    const row = db
        .update(flowNodes)
        .set({ name: data.name, updated_at: sql`(datetime('now','localtime'))` })
        .where(eq(flowNodes.id, id))
        .returning()
        .get() as FlowNode
    return row
}

/**
 * 删除中间节点（事件与绑定级联删除）
 *
 * @param id 节点 ID
 * @returns 是否删除成功
 */
export function deleteNode(id: number): boolean {
    const node = getNodeOrThrow(id)
    if (node.node_type !== 'normal') {
        throw new Error('启动 / 结束节点不可删除')
    }
    db.delete(flowNodes).where(eq(flowNodes.id, id)).run()
    const middleIds = getOrderedNodes(node.flow_id)
        .filter((item) => item.node_type === 'normal')
        .map((item) => item.id)
    reorderNodes(node.flow_id, middleIds)
    return true
}

/**
 * 移动中间节点位置
 *
 * @param id 节点 ID
 * @param data 目标位置（1 起）
 * @returns 是否移动成功
 */
export function moveNode(id: number, data: MoveNodeDTO): boolean {
    const node = getNodeOrThrow(id)
    if (node.node_type !== 'normal') {
        throw new Error('启动 / 结束节点不可排序')
    }
    const middleIds = getOrderedNodes(node.flow_id)
        .filter((item) => item.node_type === 'normal')
        .map((item) => item.id)
    const fromIndex = middleIds.indexOf(id)
    const [moved] = middleIds.splice(fromIndex, 1)
    const targetIndex = Math.min(Math.max(data.to_position - 1, 0), middleIds.length)
    middleIds.splice(targetIndex, 0, moved)
    reorderNodes(node.flow_id, middleIds)
    return true
}

/**
 * 绑定插件到事件
 *
 * @param data 绑定参数
 * @returns 新建的绑定
 */
export function bindPlugin(data: BindPluginDTO): EventBinding {
    const event = db.select().from(nodeEvents).where(eq(nodeEvents.id, data.event_id)).get()
    if (!event) {
        throw new Error('事件不存在')
    }
    if (!pluginManager.isRegistered(data.plugin_key)) {
        throw new Error(`插件不存在：${data.plugin_key}`)
    }
    const params = isPlainObject(data.params) ? data.params : {}
    assertParamsValid(data.plugin_key, params)
    const maxOrder = db
        .select({ order: eventPlugins.sort_order })
        .from(eventPlugins)
        .where(eq(eventPlugins.event_id, data.event_id))
        .orderBy(desc(eventPlugins.sort_order))
        .limit(1)
        .get()
    const row = db
        .insert(eventPlugins)
        .values({
            event_id: data.event_id,
            plugin_key: data.plugin_key,
            params: JSON.stringify(params),
            sort_order: data.sort_order ?? (maxOrder ? maxOrder.order + 1 : 0),
            on_error: data.on_error ?? 'abort'
        })
        .returning()
        .get()
    return toBinding(row)
}

/**
 * 解除事件上的插件绑定
 *
 * @param id 绑定 ID
 * @returns 是否解除成功
 */
export function unbindPlugin(id: number): boolean {
    db.delete(eventPlugins).where(eq(eventPlugins.id, id)).run()
    return true
}

/**
 * 更新事件绑定（参数 / 顺序 / 失败策略 / 启停）
 *
 * @param id 绑定 ID
 * @param data 更新参数（字段可选）
 * @returns 更新后的绑定
 */
export function updateBinding(id: number, data: UpdateBindingDTO): EventBinding {
    const binding = db.select().from(eventPlugins).where(eq(eventPlugins.id, id)).get()
    if (!binding) {
        throw new Error('绑定不存在')
    }
    const patch: Record<string, unknown> = { updated_at: sql`(datetime('now','localtime'))` }
    if (data.params !== undefined) {
        const params = isPlainObject(data.params) ? data.params : {}
        assertParamsValid(binding.plugin_key, params)
        patch.params = JSON.stringify(params)
    }
    if (data.sort_order !== undefined) patch.sort_order = data.sort_order
    if (data.on_error !== undefined) patch.on_error = data.on_error
    if (data.enabled !== undefined) patch.enabled = data.enabled
    const row = db.update(eventPlugins).set(patch).where(eq(eventPlugins.id, id)).returning().get()
    return toBinding(row)
}

/**
 * 发布流程草稿为不可变版本快照
 *
 * @param id 流程 ID
 * @param data 发布参数
 * @returns 新版本概要
 */
export function publishFlow(id: number, data: PublishFlowDTO): FlowVersionSummary {
    const flow = getFlowOrThrow(id)
    validateDraft(id)
    const versionNo = (getLatestVersion(id)?.version_no ?? 0) + 1
    const snapshot = buildSnapshot(id, versionNo)
    snapshot.name = flow.name
    const publish = getNativeDatabase().transaction(() => {
        const version = db
            .insert(flowVersions)
            .values({
                flow_id: id,
                version_no: versionNo,
                name: flow.name,
                description: flow.description,
                definition_json: JSON.stringify(snapshot),
                publish_note: data.note ?? ''
            })
            .returning()
            .get()
        db.update(flows)
            .set({
                status: 'published',
                current_version_id: version.id,
                updated_at: sql`(datetime('now','localtime'))`
            })
            .where(eq(flows.id, id))
            .run()
        return version
    })
    return toVersionSummary(publish())
}

/**
 * 列出流程版本（按版本号倒序）
 *
 * @param flowId 流程 ID
 * @returns 版本概要列表
 */
export function listVersions(flowId: number): FlowVersionSummary[] {
    return db
        .select()
        .from(flowVersions)
        .where(eq(flowVersions.flow_id, flowId))
        .orderBy(desc(flowVersions.version_no))
        .all()
        .map((version) => toVersionSummary(version))
}

/**
 * 查询版本详情（含快照 JSON）
 *
 * @param id 版本 ID
 * @returns 版本详情
 */
export function getVersion(id: number): FlowVersionDetail {
    const version = db.select().from(flowVersions).where(eq(flowVersions.id, id)).get()
    if (!version) {
        throw new Error('版本不存在')
    }
    return { ...toVersionSummary(version), definition_json: version.definition_json }
}

/**
 * 回滚指定版本到草稿（可再编辑后发布新版本）
 *
 * @param flowId 流程 ID
 * @param data 回滚参数
 * @returns 恢复后的流程详情
 */
export function rollbackVersion(flowId: number, data: RollbackDTO): FlowDetail {
    getFlowOrThrow(flowId)
    const version = db
        .select()
        .from(flowVersions)
        .where(and(eq(flowVersions.id, data.version_id), eq(flowVersions.flow_id, flowId)))
        .get()
    if (!version) {
        throw new Error('版本不存在')
    }
    restoreDraftFromSnapshot(flowId, parseSnapshot(version.definition_json))
    return getFlowDetail(flowId)
}

// ============================================================
// 版本查询（供引擎取运行快照）
// ============================================================

/**
 * 按 ID 查询版本记录（含快照 JSON）
 *
 * @param id 版本 ID
 * @returns 版本记录
 */
export function getVersionById(id: number): (typeof flowVersions)['$inferSelect'] | undefined {
    return db.select().from(flowVersions).where(eq(flowVersions.id, id)).get()
}

/**
 * 查询流程最新版本记录
 *
 * @param flowId 流程 ID
 * @returns 最新版本记录
 */
export function getLatestVersion(
    flowId: number
): (typeof flowVersions)['$inferSelect'] | undefined {
    return db
        .select()
        .from(flowVersions)
        .where(eq(flowVersions.flow_id, flowId))
        .orderBy(desc(flowVersions.version_no))
        .limit(1)
        .get()
}

// ============================================================
// 内部辅助
// ============================================================

/**
 * 流程行转概要
 *
 * @param flow 流程行
 * @returns 流程概要
 */
function flowToSummary(flow: (typeof flows)['$inferSelect']): FlowSummary {
    const latest = getLatestVersion(flow.id)
    const nodeCount = db
        .select({ id: flowNodes.id })
        .from(flowNodes)
        .where(and(eq(flowNodes.flow_id, flow.id), eq(flowNodes.node_type, 'normal')))
        .all().length
    return {
        id: flow.id,
        name: flow.name,
        description: flow.description,
        status: flow.status as FlowStatus,
        enabled: flow.enabled,
        latest_version_no: latest?.version_no ?? 0,
        node_count: nodeCount,
        created_at: flow.created_at,
        updated_at: flow.updated_at
    }
}

/**
 * 查询流程，不存在时抛错
 *
 * @param id 流程 ID
 * @returns 流程记录
 */
export function getFlowOrThrow(id: number): (typeof flows)['$inferSelect'] {
    const flow = db.select().from(flows).where(eq(flows.id, id)).get()
    if (!flow) {
        throw new Error('流程不存在')
    }
    return flow
}

/**
 * 查询节点，不存在时抛错
 *
 * @param id 节点 ID
 * @returns 节点记录
 */
function getNodeOrThrow(id: number): FlowNodeRow {
    const node = db.select().from(flowNodes).where(eq(flowNodes.id, id)).get()
    if (!node) {
        throw new Error('节点不存在')
    }
    return node
}

/**
 * 创建节点并生成开始 / 结束事件
 *
 * @param flowId 流程 ID
 * @param name 节点名
 * @param nodeType 节点类型
 */
function createNodeWithEvents(flowId: number, name: string, nodeType: string): void {
    const node = db
        .insert(flowNodes)
        .values({ flow_id: flowId, name, node_type: nodeType, position: 0 })
        .returning()
        .get()
    createNodeEvents(node.id)
}

/**
 * 为节点生成开始 / 结束事件
 *
 * @param nodeId 节点 ID
 */
function createNodeEvents(nodeId: number): void {
    db.insert(nodeEvents)
        .values([
            { node_id: nodeId, event_type: 'start' },
            { node_id: nodeId, event_type: 'end' }
        ])
        .run()
}

/**
 * 按顺序读取草稿节点
 *
 * @param flowId 流程 ID
 * @returns 节点列表
 */
function getOrderedNodes(flowId: number): FlowNodeRow[] {
    return db
        .select()
        .from(flowNodes)
        .where(eq(flowNodes.flow_id, flowId))
        .orderBy(asc(flowNodes.position))
        .all()
}

/**
 * 重新编排节点顺序：start(0) + middles(1..n) + end(last)
 *
 * @param flowId 流程 ID
 * @param middleIds 中间节点顺序
 */
function reorderNodes(flowId: number, middleIds: number[]): void {
    const nodes = getOrderedNodes(flowId)
    const start = nodes.find((node) => node.node_type === 'start')
    const end = nodes.find((node) => node.node_type === 'end')
    const ids: number[] = []
    if (start) ids.push(start.id)
    ids.push(...middleIds)
    if (end) ids.push(end.id)
    ids.forEach((nodeId, index) => {
        db.update(flowNodes)
            .set({ position: index, updated_at: sql`(datetime('now','localtime'))` })
            .where(eq(flowNodes.id, nodeId))
            .run()
    })
}

/**
 * 读取节点事件的详情（事件 ID + 绑定列表）
 *
 * 事件 ID 供渲染层调用 bindPlugin 绑定插件使用。
 *
 * @param nodeId 节点 ID
 * @param eventType 事件类型
 * @returns 事件详情
 */
function eventDetailOf(nodeId: number, eventType: string): NodeEventDetail {
    const event = db
        .select()
        .from(nodeEvents)
        .where(and(eq(nodeEvents.node_id, nodeId), eq(nodeEvents.event_type, eventType)))
        .get()
    return {
        event_id: event?.id ?? 0,
        bindings: event ? bindingsOf(event.id) : []
    }
}

/**
 * 读取事件 ID 的绑定列表
 *
 * @param eventId 事件 ID
 * @returns 绑定列表
 */
function bindingsOf(eventId: number): EventBinding[] {
    return db
        .select()
        .from(eventPlugins)
        .where(eq(eventPlugins.event_id, eventId))
        .orderBy(asc(eventPlugins.sort_order))
        .all()
        .map((row) => toBinding(row))
}

/**
 * 绑定行转 DTO
 *
 * @param row 绑定行
 * @returns 绑定 DTO
 */
function toBinding(row: (typeof eventPlugins)['$inferSelect']): EventBinding {
    return {
        id: row.id,
        event_id: row.event_id,
        plugin_key: row.plugin_key,
        params: JSON.parse(row.params) as Record<string, unknown>,
        sort_order: row.sort_order,
        on_error: row.on_error === 'continue' ? 'continue' : 'abort',
        enabled: row.enabled
    }
}

/**
 * 版本行转概要
 *
 * @param version 版本行
 * @returns 版本概要
 */
function toVersionSummary(version: (typeof flowVersions)['$inferSelect']): FlowVersionSummary {
    return {
        id: version.id,
        flow_id: version.flow_id,
        version_no: version.version_no,
        name: version.name,
        description: version.description,
        publish_note: version.publish_note,
        published_at: version.published_at
    }
}

/**
 * 校验草稿可发布（节点事件齐全、绑定插件均存在）
 *
 * @param flowId 流程 ID
 */
function validateDraft(flowId: number): void {
    const nodes = getOrderedNodes(flowId)
    const eventIds: number[] = []
    for (const node of nodes) {
        const events = db.select().from(nodeEvents).where(eq(nodeEvents.node_id, node.id)).all()
        eventIds.push(...events.map((event) => event.id))
    }
    if (eventIds.length === 0) {
        throw new Error('流程缺少节点事件')
    }
    for (const eventId of eventIds) {
        const bindings = db
            .select()
            .from(eventPlugins)
            .where(eq(eventPlugins.event_id, eventId))
            .all()
        for (const binding of bindings) {
            if (!pluginManager.isRegistered(binding.plugin_key)) {
                throw new Error(`绑定的插件不存在：${binding.plugin_key}`)
            }
        }
    }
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
 * 校验绑定参数是否符合插件参数定义，不合法时抛错
 *
 * @param pluginKey 插件 key
 * @param params 绑定参数
 */
function assertParamsValid(pluginKey: string, params: Record<string, unknown>): void {
    const errors = validatePluginParams(params, pluginManager.getParamsSchema(pluginKey))
    if (errors.length > 0) {
        throw new Error(`参数校验失败：${errors.map((error) => error.message).join('；')}`)
    }
}
