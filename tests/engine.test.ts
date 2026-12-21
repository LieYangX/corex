/**
 * 流程引擎端到端测试
 *
 * 覆盖：成功链路（节点推进/日志留痕）、context 数据跨节点传递、
 * abort/continue 失败策略、插件超时、版本隔离、停止运行。
 * 内置插件仅「创建目录」一个（不在此处直接执行，避免写入真实数据目录），
 * 各场景使用一次性注册的测试插件驱动。
 */

import { and, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import './helpers/flow-test-env'
import { db } from '../src/main/database/drizzle'
import { nodeEvents, runLogs } from '../src/main/database/drizzle/schema'
import { flowEngine } from '../src/main/flow/engine'
import { pluginManager } from '../src/main/plugins/plugin-manager'
import {
    addNode,
    bindPlugin,
    createFlow,
    getFlowDetail,
    publishFlow
} from '../src/main/services/flow.service'
import { getRunDetail } from '../src/main/services/flow-run.service'
import type { FlowPlugin } from '../src/main/plugins/types'
import { waitForRun } from './helpers/flow-test-env'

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

/** 读取节点结束事件 ID */
function endEventId(nodeId: number): number {
    const event = db
        .select()
        .from(nodeEvents)
        .where(and(eq(nodeEvents.node_id, nodeId), eq(nodeEvents.event_type, 'end')))
        .get()
    if (!event) {
        throw new Error('缺少结束事件')
    }
    return event.id
}

/** 读取指定运行的全部日志内容 */
function runMessages(runId: number): string[] {
    return db
        .select()
        .from(runLogs)
        .where(eq(runLogs.run_id, runId))
        .all()
        .map((row) => row.message)
}

// ============================================================
// 测试插件（全局注册一次，驱动各执行场景）
// ============================================================

/** 日志测试插件：把 message 参数写入运行日志 */
const logPlugin: FlowPlugin = {
    key: 'test.log',
    name: '日志测试',
    version: '1.0.0',
    apiVersion: 2,
    description: '把 message 参数写入运行日志',
    requires: ['log'],
    handle: (event) => {
        event.run.log('info', String(event.binding.params.message ?? ''))
        return { ok: true }
    }
}

/** 上下文写入测试插件：把固定数据写入运行上下文 */
const ctxSetPlugin: FlowPlugin = {
    key: 'test.ctxset',
    name: '上下文写入测试',
    version: '1.0.0',
    apiVersion: 2,
    description: '把固定数据写入运行上下文',
    requires: ['log'],
    handle: (event) => {
        event.run.set('items', ['甲', '乙'])
        event.run.log('info', '已写入上下文')
        return { ok: true }
    }
}

/** 失败测试插件：固定返回失败 */
const failPlugin: FlowPlugin = {
    key: 'test.fail',
    name: '失败测试',
    version: '1.0.0',
    apiVersion: 2,
    description: '固定返回失败',
    requires: ['log'],
    handle: () => ({ ok: false as const, error: '模拟失败' })
}

/** 挂起测试插件：永不返回（触发超时兜底） */
const hangPlugin: FlowPlugin = {
    key: 'test.hang',
    name: '挂起测试',
    version: '1.0.0',
    apiVersion: 2,
    description: '永不返回',
    requires: ['log'],
    timeoutMs: 100,
    handle: () => new Promise(() => undefined)
}

/** 阻塞测试插件：轮询停止信号，用于停止运行场景 */
const blockPlugin: FlowPlugin = {
    key: 'test.block',
    name: '阻塞测试',
    version: '1.0.0',
    apiVersion: 2,
    description: '轮询 aborted，直到停止信号后返回',
    requires: ['log'],
    handle: async (event) => {
        while (!event.run.aborted) {
            await new Promise((resolve) => setTimeout(resolve, 20))
        }
        return { ok: true }
    }
}

/**
 * 一次性注册测试插件并同步数据库
 *
 * @param plugin 插件定义
 */
function ensureRegistered(plugin: FlowPlugin): void {
    if (!pluginManager.isRegistered(plugin.key)) {
        pluginManager.register(plugin, 'builtin')
        pluginManager.syncDatabase()
    }
}

describe('流程引擎', () => {
    it('成功链路：节点全部推进且日志留痕', async () => {
        ensureRegistered(logPlugin)
        const flow = createFlow({ name: '成功链路' })
        const node = addNode({ flow_id: flow.id, name: '中间节点' })
        bindPlugin({
            event_id: startEventId(node.id),
            plugin_key: 'test.log',
            params: { message: '节点开始' }
        })
        bindPlugin({
            event_id: endEventId(node.id),
            plugin_key: 'test.log',
            params: { message: '节点结束' }
        })
        publishFlow(flow.id, {})

        const run = await flowEngine.start(flow.id)
        expect(run.status).toBe('running')

        const status = await waitForRun(run.id)
        expect(status).toBe('success')

        const detail = getRunDetail(run.id)
        // 启动 + 中间 + 结束 三个节点
        expect(detail.node_runs).toHaveLength(3)
        expect(detail.node_runs.every((item) => item.status === 'success')).toBe(true)

        const messages = detail.logs.map((item) => item.message)
        expect(messages).toContain('节点开始')
        expect(messages).toContain('节点结束')
        expect(messages.some((item) => item.includes('运行结束：success'))).toBe(true)
    })

    it('context 数据跨节点传递（模板参数解析）', async () => {
        ensureRegistered(ctxSetPlugin)
        const flow = createFlow({ name: '数据流' })
        const middle = addNode({ flow_id: flow.id, name: '写入数据' })
        // 中间节点开始事件：把数据写入 context.items
        bindPlugin({ event_id: startEventId(middle.id), plugin_key: 'test.ctxset' })
        // 中间节点结束事件：把数量写入日志
        bindPlugin({
            event_id: endEventId(middle.id),
            plugin_key: 'test.log',
            params: { message: '数据数量 {{context.items.length}}' }
        })
        publishFlow(flow.id, {})

        const run = await flowEngine.start(flow.id)
        const status = await waitForRun(run.id)
        expect(status).toBe('success')

        const detail = getRunDetail(run.id)
        expect(detail.run.context.items).toHaveLength(2)
        expect(runMessages(run.id)).toContain('数据数量 2')
    })

    it('插件参数自动写入运行上下文（同节点多个相同插件各自带参）', async () => {
        ensureRegistered(logPlugin)
        const flow = createFlow({ name: '参数入上下文' })
        const node = addNode({ flow_id: flow.id, name: '参数节点' })
        const nodeKey = `n${node.id}`
        // 同一节点绑定两个相同插件，各自带参数
        bindPlugin({
            event_id: startEventId(node.id),
            plugin_key: 'test.log',
            params: { message: '第一组' }
        })
        bindPlugin({
            event_id: startEventId(node.id),
            plugin_key: 'test.log',
            params: { message: '第二组' }
        })
        // 结束事件读取上一步自动写入上下文的参数（按序号引用）
        bindPlugin({
            event_id: endEventId(node.id),
            plugin_key: 'test.log',
            params: { message: `第二组参数：{{context.${nodeKey}.1.message}}` }
        })
        publishFlow(flow.id, {})

        const run = await flowEngine.start(flow.id)
        const status = await waitForRun(run.id)
        expect(status).toBe('success')

        const detail = getRunDetail(run.id)
        const paramsList = detail.run.context[nodeKey] as Array<Record<string, unknown>>
        // 三个绑定各追加一组参数，按执行顺序排列
        expect(paramsList).toHaveLength(3)
        expect(paramsList[0]).toEqual({ message: '第一组' })
        expect(paramsList[1]).toEqual({ message: '第二组' })
        expect(runMessages(run.id)).toContain('第二组参数：第二组')
    })

    it('abort 策略：插件失败导致整个流程失败', async () => {
        ensureRegistered(failPlugin)
        const flow = createFlow({ name: '中止流程' })
        const node = addNode({ flow_id: flow.id, name: '会失败的节点' })
        bindPlugin({
            event_id: startEventId(node.id),
            plugin_key: 'test.fail',
            on_error: 'abort'
        })
        publishFlow(flow.id, {})

        const run = await flowEngine.start(flow.id)
        const status = await waitForRun(run.id)
        expect(status).toBe('failed')
        expect(runMessages(run.id).some((item) => item.includes('执行失败'))).toBe(true)
    })

    it('continue 策略：插件失败被记录但流程继续成功', async () => {
        ensureRegistered(failPlugin)
        const flow = createFlow({ name: '继续流程' })
        const node = addNode({ flow_id: flow.id, name: '会失败的节点' })
        bindPlugin({
            event_id: startEventId(node.id),
            plugin_key: 'test.fail',
            on_error: 'continue'
        })
        publishFlow(flow.id, {})

        const run = await flowEngine.start(flow.id)
        const status = await waitForRun(run.id)
        expect(status).toBe('success')
        expect(runMessages(run.id).some((item) => item.includes('执行失败'))).toBe(true)
    })

    it('插件超时兜底：挂起的插件被判定失败', async () => {
        ensureRegistered(hangPlugin)
        const flow = createFlow({ name: '超时流程' })
        const node = addNode({ flow_id: flow.id, name: '挂起节点' })
        bindPlugin({ event_id: startEventId(node.id), plugin_key: 'test.hang' })
        publishFlow(flow.id, {})

        const run = await flowEngine.start(flow.id)
        const status = await waitForRun(run.id)
        expect(status).toBe('failed')
        expect(runMessages(run.id).some((item) => item.includes('执行超时'))).toBe(true)
    })

    it('版本隔离：v2 发布后，v1 启动仍按旧结构运行', async () => {
        const flow = createFlow({ name: '版本隔离' })
        addNode({ flow_id: flow.id, name: '旧节点' })
        const v1 = publishFlow(flow.id, {})

        // 修改草稿：新增节点后发布 v2
        addNode({ flow_id: flow.id, name: '新节点' })
        const v2 = publishFlow(flow.id, {})
        expect(v2.version_no).toBe(2)

        // 显式用 v1 启动
        const run = await flowEngine.start(flow.id, v1.id)
        const status = await waitForRun(run.id)
        expect(status).toBe('success')
        const detail = getRunDetail(run.id)
        // 旧版本只有 启动 + 旧节点 + 结束
        expect(detail.node_runs.map((item) => item.node_name)).toEqual(['启动', '旧节点', '结束'])
    })

    it('停止运行：阻塞插件收到停止信号后置为 stopped', async () => {
        ensureRegistered(blockPlugin)
        const flow = createFlow({ name: '停止流程' })
        const startNode = getFlowDetail(flow.id).nodes.find((node) => node.node_type === 'start')!
        // 阻塞插件绑到启动节点开始事件，stop 时该节点处于"进行中"
        bindPlugin({
            event_id: startEventId(startNode.id),
            plugin_key: 'test.block'
        })
        publishFlow(flow.id, {})

        const run = await flowEngine.start(flow.id)
        // 等待引擎真正进入阻塞
        await new Promise((resolve) => setTimeout(resolve, 150))
        flowEngine.stop(run.id)
        const status = await waitForRun(run.id)
        expect(status).toBe('stopped')
        const detail = getRunDetail(run.id)
        // 进行中的节点被标记为跳过
        const skipped = detail.node_runs.find((item) => item.status === 'skipped')
        expect(skipped).toBeDefined()
    })
})
