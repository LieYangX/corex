/**
 * 流程导入导出测试
 *
 * 覆盖：导出数据组装（头信息 + 节点全树 + 版本历史）、
 * 文件解析校验（非法结构拦截）、导入完整重建（round-trip）。
 */

import { describe, expect, it } from 'vitest'
import './helpers/flow-test-env'
import { db } from '../src/main/database/drizzle'
import { nodeEvents } from '../src/main/database/drizzle/schema'
import { and, eq } from 'drizzle-orm'
import {
    addNode,
    bindPlugin,
    createFlow,
    getFlowDetail,
    listVersions,
    publishFlow
} from '../src/main/services/flow.service'
import {
    FLOW_EXPORT_FORMAT,
    buildFlowExport,
    importFlowFromExport,
    parseFlowExport
} from '../src/main/services/flow-transfer.service'
import type { FlowExportFile } from '../src/main/services/flow-transfer.service'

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

/**
 * 构造一条含中间节点 / 插件绑定 / 版本历史的测试流程
 *
 * @param name 流程名
 * @returns 流程详情与导出数据
 */
function buildSampleFlow(name: string): { flowId: number; exported: FlowExportFile } {
    const flow = createFlow({ name, description: '样例流程' })
    const a = addNode({ flow_id: flow.id, name: '步骤A' })
    const b = addNode({ flow_id: flow.id, name: '步骤B' })
    bindPlugin({
        event_id: startEventId(a.id),
        plugin_key: 'builtin.mkdir',
        params: { path: 'backup/a' },
        on_error: 'continue'
    })
    bindPlugin({
        event_id: startEventId(b.id),
        plugin_key: 'builtin.mkdir',
        params: { path: 'backup/b' }
    })
    publishFlow(flow.id, { note: '首个版本' })
    return { flowId: flow.id, exported: buildFlowExport(flow.id) }
}

describe('流程导出', () => {
    it('导出数据包含头信息 / 节点全树 / 版本历史', () => {
        const { exported } = buildSampleFlow('导出结构')

        expect(exported.format).toBe(FLOW_EXPORT_FORMAT)
        expect(exported.format_version).toBe(1)
        expect(exported.exported_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
        // 头信息
        expect(exported.flow.name).toBe('导出结构')
        expect(exported.flow.description).toBe('样例流程')
        expect(exported.flow.status).toBe('published')
        expect(exported.flow.enabled).toBe(1)
        // 节点全树：start + 2 中间 + end
        expect(exported.flow.nodes.map((node) => node.node_type)).toEqual([
            'start',
            'normal',
            'normal',
            'end'
        ])
        expect(exported.flow.nodes.map((node) => node.name)).toEqual([
            '启动',
            '步骤A',
            '步骤B',
            '结束'
        ])
        // 绑定数据
        const aNode = exported.flow.nodes.find((node) => node.name === '步骤A')!
        expect(aNode.events.start).toHaveLength(1)
        expect(aNode.events.start[0].plugin_key).toBe('builtin.mkdir')
        expect(aNode.events.start[0].params).toEqual({ path: 'backup/a' })
        expect(aNode.events.start[0].on_error).toBe('continue')
        // 版本历史
        expect(exported.versions).toHaveLength(1)
        expect(exported.versions[0].version_no).toBe(1)
        expect(exported.versions[0].publish_note).toBe('首个版本')
        expect(exported.versions[0].definition_json).toContain('步骤A')
        // 导出数据不含数据库 ID
        expect(JSON.stringify(exported)).not.toContain('flow_id')
    })

    it('导出 JSON 序列化后 parseFlowExport 可原样通过', () => {
        const { exported } = buildSampleFlow('序列化往返')
        const parsed = parseFlowExport(JSON.parse(JSON.stringify(exported)))
        expect(parsed).toEqual(exported)
    })
})

describe('流程导入', () => {
    it('round-trip：导出 → 导入重建结构与版本一致', () => {
        const { flowId, exported } = buildSampleFlow('导入重建')

        const summary = importFlowFromExport(exported)
        // 概要：状态与版本号保留
        expect(summary.name).toBe('导入重建')
        expect(summary.status).toBe('published')
        expect(summary.latest_version_no).toBe(1)
        expect(summary.node_count).toBe(2)
        expect(summary.id).not.toBe(flowId)

        // 草稿树一致
        const detail = getFlowDetail(summary.id)
        expect(detail.nodes.map((node) => node.name)).toEqual(['启动', '步骤A', '步骤B', '结束'])
        const aDetail = detail.nodes.find((node) => node.name === '步骤A')!
        expect(aDetail.events.start.bindings).toHaveLength(1)
        expect(aDetail.events.start.bindings[0].plugin_key).toBe('builtin.mkdir')
        expect(aDetail.events.start.bindings[0].params).toEqual({ path: 'backup/a' })

        // 版本历史一致（含 definition_json）
        const versions = listVersions(summary.id)
        expect(versions).toHaveLength(1)
        expect(versions[0].version_no).toBe(1)
        expect(versions[0].publish_note).toBe('首个版本')
    })

    it('草稿流程导入后保持草稿状态', () => {
        const flow = createFlow({ name: '草稿导入' })
        const exported = buildFlowExport(flow.id)

        const summary = importFlowFromExport(exported)
        expect(summary.status).toBe('draft')
        expect(summary.latest_version_no).toBe(0)
    })

    it('导入生成全新数据库 ID（不与原流程冲突）', () => {
        const { flowId, exported } = buildSampleFlow('ID 冲突检查')
        const summary = importFlowFromExport(exported)
        // 新建流程 ID 必须大于原 ID（自增主键）
        expect(summary.id).toBeGreaterThan(flowId)
    })
})

describe('导出文件解析校验', () => {
    it('非对象内容抛错', () => {
        expect(() => parseFlowExport('hello')).toThrow('文件内容必须是对象')
        expect(() => parseFlowExport(null)).toThrow('文件内容必须是对象')
        expect(() => parseFlowExport([1, 2])).toThrow('文件内容必须是对象')
    })

    it('format 标识不匹配抛错', () => {
        expect(() => parseFlowExport({ format: 'other', format_version: 1 })).toThrow(
            '不是 CoreX 流程文件'
        )
        expect(() => parseFlowExport({ format: 'corex-flow', format_version: 2 })).toThrow(
            '不支持的导出文件版本'
        )
    })

    it('缺少启动 / 结束节点抛错', () => {
        const { exported } = buildSampleFlow('节点校验')
        exported.flow.nodes = [{ name: 'X', node_type: 'normal', events: { start: [], end: [] } }]
        expect(() => parseFlowExport(exported)).toThrow(
            '流程必须包含且仅包含一个启动节点与一个结束节点'
        )
    })

    it('版本号重复抛错', () => {
        const { exported } = buildSampleFlow('版本校验')
        exported.versions.push({ ...exported.versions[0] })
        expect(() => parseFlowExport(exported)).toThrow('版本号存在重复')
    })
})
