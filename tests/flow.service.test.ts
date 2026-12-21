/**
 * 流程定义服务单元测试
 *
 * 覆盖：流程 CRUD、自动生成启动/结束节点、节点增删排序、
 * 事件绑定、版本发布与回滚、草稿合法性校验。
 */

import { and, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import './helpers/flow-test-env'
import { db } from '../src/main/database/drizzle'
import { eventPlugins, flowNodes, nodeEvents } from '../src/main/database/drizzle/schema'
import {
    addNode,
    bindPlugin,
    createFlow,
    deleteFlow,
    deleteNode,
    getFlowDetail,
    listFlows,
    listVersions,
    moveNode,
    publishFlow,
    rollbackVersion,
    unbindPlugin,
    updateBinding,
    updateFlow,
    updateNode
} from '../src/main/services/flow.service'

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

describe('流程与节点', () => {
    it('创建流程自动生成启动/结束节点及其开始/结束事件', () => {
        const flow = createFlow({ name: '测试流程', description: '描述' })
        const detail = getFlowDetail(flow.id)
        expect(detail.nodes.map((node) => node.node_type)).toEqual(['start', 'end'])
        const eventRows = db.select().from(nodeEvents).all()
        // start / end 各 2 个事件
        expect(eventRows).toHaveLength(4)
    })

    it('列表返回概要（含中间节点数与最新版本号）', () => {
        const flow = createFlow({ name: '列表流程' })
        const summary = listFlows().find((item) => item.id === flow.id)
        expect(summary?.node_count).toBe(0)
        expect(summary?.latest_version_no).toBe(0)
    })

    it('更新流程名称与启停', () => {
        const flow = createFlow({ name: '原名' })
        const updated = updateFlow(flow.id, { name: '新名', enabled: 0 })
        expect(updated.name).toBe('新名')
        expect(updated.enabled).toBe(0)
    })

    it('删除流程级联清理节点', () => {
        const flow = createFlow({ name: '待删除' })
        deleteFlow(flow.id)
        const nodes = db.select().from(flowNodes).where(eq(flowNodes.flow_id, flow.id)).all()
        expect(nodes).toHaveLength(0)
    })

    it('新增中间节点默认追加末尾，指定 position 插入指定位置', () => {
        const flow = createFlow({ name: '节点顺序' })
        addNode({ flow_id: flow.id, name: 'A' })
        addNode({ flow_id: flow.id, name: 'B' })
        addNode({ flow_id: flow.id, name: 'C', position: 1 })

        const detail = getFlowDetail(flow.id)
        expect(detail.nodes.map((node) => node.name)).toEqual(['启动', 'C', 'A', 'B', '结束'])
    })

    it('移动中间节点重排顺序', () => {
        const flow = createFlow({ name: '移动节点' })
        addNode({ flow_id: flow.id, name: 'A' })
        const b = addNode({ flow_id: flow.id, name: 'B' })
        const c = addNode({ flow_id: flow.id, name: 'C' })

        moveNode(c.id, { to_position: 1 })
        let detail = getFlowDetail(flow.id)
        expect(detail.nodes.map((node) => node.name)).toEqual(['启动', 'C', 'A', 'B', '结束'])

        moveNode(b.id, { to_position: 2 })
        detail = getFlowDetail(flow.id)
        expect(detail.nodes.map((node) => node.name)).toEqual(['启动', 'C', 'B', 'A', '结束'])
    })

    it('删除中间节点后自动补位', () => {
        const flow = createFlow({ name: '删除节点' })
        const a = addNode({ flow_id: flow.id, name: 'A' })
        addNode({ flow_id: flow.id, name: 'B' })
        addNode({ flow_id: flow.id, name: 'C' })

        deleteNode(a.id)
        const detail = getFlowDetail(flow.id)
        expect(detail.nodes.map((node) => node.name)).toEqual(['启动', 'B', 'C', '结束'])
        expect(detail.nodes.map((node) => node.position)).toEqual([0, 1, 2, 3])
    })

    it('启动/结束节点不可删除、不可排序', () => {
        const flow = createFlow({ name: '保护节点' })
        const detail = getFlowDetail(flow.id)
        const startNode = detail.nodes.find((node) => node.node_type === 'start')!
        const endNode = detail.nodes.find((node) => node.node_type === 'end')!
        expect(() => deleteNode(startNode.id)).toThrow('不可删除')
        expect(() => deleteNode(endNode.id)).toThrow('不可删除')
        expect(() => moveNode(startNode.id, { to_position: 2 })).toThrow('不可排序')
    })

    it('更新节点名称', () => {
        const flow = createFlow({ name: '改名' })
        const node = addNode({ flow_id: flow.id, name: '旧名' })
        const updated = updateNode(node.id, { name: '新名' })
        expect(updated.name).toBe('新名')
    })
})

describe('事件绑定', () => {
    it('绑定插件到事件并正确返回参数', () => {
        const flow = createFlow({ name: '绑定' })
        const node = addNode({ flow_id: flow.id, name: '节点' })
        const eventId = startEventId(node.id)

        const binding = bindPlugin({
            event_id: eventId,
            plugin_key: 'builtin.mkdir',
            params: { path: 'backup/a' },
            on_error: 'continue'
        })
        expect(binding.plugin_key).toBe('builtin.mkdir')
        expect(binding.params).toEqual({ path: 'backup/a' })
        expect(binding.on_error).toBe('continue')

        const after = getFlowDetail(flow.id)
        const bound = after.nodes.find((item) => item.id === node.id)!.events.start.bindings
        expect(bound).toHaveLength(1)
        expect(bound[0].plugin_key).toBe('builtin.mkdir')
    })

    it('绑定不存在的插件时抛错', () => {
        const flow = createFlow({ name: '非法插件' })
        const node = addNode({ flow_id: flow.id, name: '节点' })
        const eventId = startEventId(node.id)
        expect(() => bindPlugin({ event_id: eventId, plugin_key: 'no.such.plugin' })).toThrow(
            '插件不存在'
        )
    })

    it('绑定参数不符合插件参数定义时抛错', () => {
        const flow = createFlow({ name: '非法参数' })
        const node = addNode({ flow_id: flow.id, name: '节点' })
        const eventId = startEventId(node.id)
        // 创建目录插件要求必填 path
        expect(() => bindPlugin({ event_id: eventId, plugin_key: 'builtin.mkdir' })).toThrow(
            '参数校验失败'
        )
        expect(() =>
            bindPlugin({ event_id: eventId, plugin_key: 'builtin.mkdir', params: {} })
        ).toThrow('缺少必填参数：目录地址')
    })

    it('解除绑定并更新绑定参数', () => {
        const flow = createFlow({ name: '解绑' })
        const node = addNode({ flow_id: flow.id, name: '节点' })
        const eventId = startEventId(node.id)
        const binding = bindPlugin({
            event_id: eventId,
            plugin_key: 'builtin.mkdir',
            params: { path: 'backup/a' }
        })
        const updated = updateBinding(binding.id, { params: { path: 'backup/b' }, enabled: 0 })
        expect(updated.params).toEqual({ path: 'backup/b' })
        expect(updated.enabled).toBe(0)

        unbindPlugin(binding.id)
        const after = getFlowDetail(flow.id)
        const bound = after.nodes.find((item) => item.id === node.id)!.events.start.bindings
        expect(bound).toHaveLength(0)
    })
})

describe('版本发布与回滚', () => {
    it('发布生成版本快照并置流程为已发布', () => {
        const flow = createFlow({ name: '版本化' })
        addNode({ flow_id: flow.id, name: '中间' })
        const version = publishFlow(flow.id, { note: '首个版本' })
        expect(version.version_no).toBe(1)

        const versions = listVersions(flow.id)
        expect(versions).toHaveLength(1)
        expect(versions[0].publish_note).toBe('首个版本')

        const detail = getFlowDetail(flow.id)
        expect(detail.status).toBe('published')
    })

    it('连续发布版本号递增，回滚后草稿恢复为指定版本结构', () => {
        const flow = createFlow({ name: '回滚' })
        addNode({ flow_id: flow.id, name: 'V1节点' })
        publishFlow(flow.id, {})

        addNode({ flow_id: flow.id, name: 'V2节点' })
        const v2 = publishFlow(flow.id, { note: '第二个版本' })
        expect(v2.version_no).toBe(2)

        const versions = listVersions(flow.id)
        const v1 = versions.find((item) => item.version_no === 1)!
        const rolled = rollbackVersion(flow.id, { version_id: v1.id })
        const names = rolled.nodes.map((item) => item.name)
        expect(names).not.toContain('V2节点')
        expect(names).toContain('V1节点')
    })

    it('发布时绑定插件不存在则拒绝发布', () => {
        const flow = createFlow({ name: '非法发布' })
        const node = addNode({ flow_id: flow.id, name: '节点' })
        const eventId = startEventId(node.id)
        // 直接写库绕过 bindPlugin 校验，模拟脏数据
        db.insert(eventPlugins)
            .values({ event_id: eventId, plugin_key: 'ghost.plugin', sort_order: 0 })
            .run()
        expect(() => publishFlow(flow.id, {})).toThrow('插件不存在')
    })

    it('回滚不存在的版本时抛错', () => {
        const flow = createFlow({ name: '空回滚' })
        expect(() => rollbackVersion(flow.id, { version_id: 999 })).toThrow('版本不存在')
    })
})
