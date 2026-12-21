/**
 * 流程快照测试
 *
 * 覆盖：草稿 → 快照构建、快照解析、快照恢复草稿（round-trip）。
 */

import { describe, expect, it } from 'vitest'
import './helpers/flow-test-env'
import { addNode, bindPlugin, createFlow, getFlowDetail } from '../src/main/services/flow.service'
import { buildSnapshot, parseSnapshot, restoreDraftFromSnapshot } from '../src/main/flow/snapshot'
import type { FlowSnapshot } from '../src/main/flow/snapshot'
import { db } from '../src/main/database/drizzle'
import { nodeEvents } from '../src/main/database/drizzle/schema'
import { and, eq } from 'drizzle-orm'

/** 读取节点开始事件 ID */
function startEventId(nodeId: number): number {
    const event = db
        .select()
        .from(nodeEvents)
        .where(and(eq(nodeEvents.node_id, nodeId), eq(nodeEvents.event_type, 'start')))
        .get()
    if (!event) {
        throw new Error('缺少开始事件')
    }
    return event.id
}

describe('流程快照', () => {
    it('从草稿构建快照（start/end 固定 key，中间节点顺序正确）', () => {
        const flow = createFlow({ name: '快照构建' })
        const a = addNode({ flow_id: flow.id, name: 'A' })
        const b = addNode({ flow_id: flow.id, name: 'B' })
        bindPlugin({
            event_id: startEventId(a.id),
            plugin_key: 'builtin.mkdir',
            params: { path: 'backup/a' },
            on_error: 'continue'
        })

        const snapshot = buildSnapshot(flow.id, 1)
        expect(snapshot.versionNo).toBe(1)
        expect(snapshot.nodes.map((node) => node.type)).toEqual([
            'start',
            'normal',
            'normal',
            'end'
        ])
        expect(snapshot.nodes[0].key).toBe('start')
        expect(snapshot.nodes[3].key).toBe('end')

        // A 节点的开始事件带绑定
        const aSnapshot = snapshot.nodes.find((node) => node.name === 'A')!
        expect(aSnapshot.events.start).toHaveLength(1)
        expect(aSnapshot.events.start[0].plugin).toBe('builtin.mkdir')
        expect(aSnapshot.events.start[0].onError).toBe('continue')
        expect(b.id).toBeGreaterThan(0)
    })

    it('快照 JSON 序列化后可原样解析', () => {
        const flow = createFlow({ name: '快照解析' })
        addNode({ flow_id: flow.id, name: '节点' })
        const snapshot = buildSnapshot(flow.id, 2)
        const parsed = parseSnapshot(JSON.stringify(snapshot))
        expect(parsed).toEqual(snapshot)
        expect(parsed.versionNo).toBe(2)
    })

    it('快照恢复草稿：round-trip 后结构一致', () => {
        const flow = createFlow({ name: '快照恢复' })
        const a = addNode({ flow_id: flow.id, name: 'A' })
        addNode({ flow_id: flow.id, name: 'B' })
        bindPlugin({
            event_id: startEventId(a.id),
            plugin_key: 'builtin.mkdir',
            params: { path: 'backup/a' }
        })

        const snapshot = buildSnapshot(flow.id, 1)
        // 修改草稿（模拟漂移）
        addNode({ flow_id: flow.id, name: 'C' })

        restoreDraftFromSnapshot(flow.id, snapshot)
        const detail = getFlowDetail(flow.id)
        expect(detail.nodes.map((node) => node.name)).toEqual(['启动', 'A', 'B', '结束'])
        const aDetail = detail.nodes.find((node) => node.name === 'A')!
        expect(aDetail.events.start.bindings).toHaveLength(1)
        expect(aDetail.events.start.bindings[0].params).toEqual({ path: 'backup/a' })
    })

    it('空事件节点在快照中保持空数组', () => {
        const flow = createFlow({ name: '空事件' })
        addNode({ flow_id: flow.id, name: '无绑定' })
        const snapshot = buildSnapshot(flow.id, 1)
        const node = snapshot.nodes.find(
            (item) => item.name === '无绑定'
        ) as FlowSnapshot['nodes'][number]
        expect(node.events.start).toEqual([])
        expect(node.events.end).toEqual([])
    })
})
