/**
 * 流程快照（定义态 → 不可变版本）
 *
 * 发布时把草稿整棵树序列化为 definition_json；运行绑定快照，
 * 回滚时反序列化重建草稿。单线顺序即 nodes 数组顺序。
 */

import { and, asc, eq } from 'drizzle-orm'
import { db, getNativeDatabase } from '../database/drizzle'
import { eventPlugins, flowNodes, nodeEvents } from '../database/drizzle/schema'
import type { EventType, NodeType, OnErrorPolicy } from '@shared/types'

/** 快照绑定 */
export interface SnapshotBinding {
    plugin: string
    params: Record<string, unknown>
    onError: OnErrorPolicy
    enabled: boolean
}

/** 快照节点 */
export interface SnapshotNode {
    key: string
    name: string
    type: NodeType
    events: {
        start: SnapshotBinding[]
        end: SnapshotBinding[]
    }
}

/** 流程快照 */
export interface FlowSnapshot {
    versionNo: number
    name: string
    nodes: SnapshotNode[]
}

/**
 * 从草稿构建流程快照
 *
 * @param flowId 流程 ID
 * @param versionNo 版本号
 * @returns 流程快照
 */
export function buildSnapshot(flowId: number, versionNo: number): FlowSnapshot {
    const nodes = db
        .select()
        .from(flowNodes)
        .where(eq(flowNodes.flow_id, flowId))
        .orderBy(asc(flowNodes.position))
        .all()
    return {
        versionNo,
        name: '',
        nodes: nodes.map((node) => ({
            key: snapshotKey(node.id, node.node_type as NodeType),
            name: node.name,
            type: node.node_type as NodeType,
            events: {
                start: eventBindings(node.id, 'start'),
                end: eventBindings(node.id, 'end')
            }
        }))
    }
}

/**
 * 生成快照节点逻辑 key
 *
 * @param id 草稿节点 ID
 * @param type 节点类型
 * @returns 快照 key
 */
function snapshotKey(id: number, type: NodeType): string {
    if (type === 'start') return 'start'
    if (type === 'end') return 'end'
    return `n${id}`
}

/**
 * 读取节点某事件的绑定列表
 *
 * @param nodeId 节点 ID
 * @param eventType 事件类型
 * @returns 绑定列表
 */
function eventBindings(nodeId: number, eventType: EventType): SnapshotBinding[] {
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
            plugin: row.plugin_key,
            params: JSON.parse(row.params) as Record<string, unknown>,
            onError: (row.on_error === 'continue' ? 'continue' : 'abort') as OnErrorPolicy,
            enabled: Boolean(row.enabled)
        }))
}

/**
 * 解析快照 JSON
 *
 * @param json 快照 JSON 字符串
 * @returns 流程快照
 */
export function parseSnapshot(json: string): FlowSnapshot {
    return JSON.parse(json) as FlowSnapshot
}

/**
 * 用快照重建草稿（回滚 / 恢复）
 *
 * 清空现有草稿节点（事件与绑定级联删除），按快照顺序重建。
 *
 * @param flowId 流程 ID
 * @param snapshot 流程快照
 */
export function restoreDraftFromSnapshot(flowId: number, snapshot: FlowSnapshot): void {
    const restore = getNativeDatabase().transaction(() => {
        db.delete(flowNodes).where(eq(flowNodes.flow_id, flowId)).run()
        snapshot.nodes.forEach((node, index) => {
            const inserted = db
                .insert(flowNodes)
                .values({ flow_id: flowId, name: node.name, node_type: node.type, position: index })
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
                            plugin_key: binding.plugin,
                            params: JSON.stringify(binding.params),
                            sort_order: bindingIndex,
                            on_error: binding.onError,
                            enabled: binding.enabled ? 1 : 0
                        })
                        .run()
                })
            }
        })
    })
    restore()
}
