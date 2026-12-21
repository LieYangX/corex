/**
 * 任务业务服务测试
 *
 * 覆盖：任务创建（未发布流程拒绝 / 关联已发布版本）、推进/回退游标与状态、
 * 推进触发节点插件留痕、abort 策略阻断推进、取消任务、首页统计。
 * 用一次性注册的测试插件驱动，避免真实数据目录副作用。
 */

import { and, eq } from 'drizzle-orm'
import { rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import './helpers/flow-test-env'
import { db } from '../src/main/database/drizzle'
import { nodeEvents } from '../src/main/database/drizzle/schema'
import { pluginManager } from '../src/main/plugins/plugin-manager'
import {
    addNode,
    bindPlugin,
    createFlow,
    getFlowDetail,
    publishFlow
} from '../src/main/services/flow.service'
import {
    cancelTask,
    createTask,
    deleteTask,
    getHomeStats,
    getTaskDetail,
    listTaskWorkdirs,
    listTasks,
    moveTask,
    upgradeTaskVersion
} from '../src/main/services/task.service'
import type { FlowPlugin } from '../src/main/plugins/types'

/** 测试工作目录根（相对 process.cwd()，测试环境下文件根回退为 cwd） */
const TEST_DIR = 'data/task-workdirs-test'

/** 每个用例后清理测试目录（建在 cwd 下的工作目录） */
afterEach(() => {
    rmSync(join(process.cwd(), TEST_DIR), { recursive: true, force: true })
})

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

// ============================================================
// 一次性注册的测试插件
// ============================================================

/** 日志测试插件：把 message 写入任务日志 */
const logPlugin: FlowPlugin = {
    key: 'task.test.log',
    name: '任务日志测试',
    version: '1.0.0',
    apiVersion: 2,
    description: '把 message 参数写入运行日志',
    requires: ['log'],
    handle: (event) => {
        event.run.log('info', String(event.binding.params.message ?? ''))
        return { ok: true }
    }
}

/** 失败测试插件：固定返回失败（用于 abort 阻断） */
const failPlugin: FlowPlugin = {
    key: 'task.test.fail',
    name: '任务失败测试',
    version: '1.0.0',
    apiVersion: 2,
    description: '固定返回失败',
    requires: ['log'],
    handle: () => ({ ok: false as const, error: '模拟失败' })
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

describe('任务业务服务', () => {
    it('创建任务：未发布流程拒绝，已发布后关联最新版本并初始待处理', async () => {
        const flow = createFlow({ name: '发布流程' })
        // 未发布时创建任务应被拒绝
        await expect(createTask({ title: '未发布任务', flow_id: flow.id })).rejects.toThrow(
            '流程尚未发布'
        )

        addNode({ flow_id: flow.id, name: '中间节点' })
        publishFlow(flow.id, {})

        const task = await createTask({
            title: '首个任务',
            description: '描述',
            flow_id: flow.id,
            workdir: `${TEST_DIR}/首个任务`
        })
        expect(task.title).toBe('首个任务')
        expect(task.description).toBe('描述')
        expect(task.flow_id).toBe(flow.id)
        expect(task.flow_name).toBe('发布流程')
        expect(task.version_no).toBe(1)
        expect(task.status).toBe('pending')
        expect(task.current_node_index).toBe(0)
        expect(task.completed_at).toBeNull()
    })

    it('推进/回退：逐节点前进、后退，游标与状态正确，轨迹记录备注', async () => {
        ensureRegistered(logPlugin)
        const flow = createFlow({ name: '推进流程' })
        const m1 = addNode({ flow_id: flow.id, name: '审核' })
        const m2 = addNode({ flow_id: flow.id, name: '复核' })
        // 中间节点先绑定插件，推进到该节点时触发
        bindPlugin({
            event_id: startEventId(m1.id),
            plugin_key: 'task.test.log',
            params: { message: '进入审核' }
        })
        bindPlugin({
            event_id: startEventId(m2.id),
            plugin_key: 'task.test.log',
            params: { message: '进入复核' }
        })
        publishFlow(flow.id, {})
        const task = await createTask({
            title: '推进任务',
            flow_id: flow.id,
            workdir: `${TEST_DIR}/推进任务`
        })

        // 推进到审核（index1）
        let detail = await moveTask(task.id, { action: 'advance', remark: '开始审核' })
        expect(detail.task.current_node_index).toBe(1)
        expect(detail.task.status).toBe('running')
        expect(detail.events).toHaveLength(1)
        expect(detail.events[0].action).toBe('advance')
        expect(detail.events[0].remark).toBe('开始审核')
        expect(detail.events[0].to_node_name).toBe('审核')
        // 推进触发插件留痕（日志写入任务日志表，含节点名）
        expect(detail.logs.some((log) => log.message === '进入审核')).toBe(true)
        expect(detail.logs.some((log) => log.node_name === '审核')).toBe(true)

        // 推进到复核（index2）
        detail = await moveTask(task.id, { action: 'advance' })
        expect(detail.task.current_node_index).toBe(2)
        expect(detail.task.status).toBe('running')

        // 回退到审核（index1）
        detail = await moveTask(task.id, { action: 'retreat', remark: '退回复核' })
        expect(detail.task.current_node_index).toBe(1)
        expect(detail.task.status).toBe('running')
        expect(detail.events).toHaveLength(3)
        expect(detail.events[2].action).toBe('retreat')
        expect(detail.events[2].remark).toBe('退回复核')
    })

    it('推进到结束节点：任务置为已完成并记录完成时间', async () => {
        const flow = createFlow({ name: '完成流程' })
        addNode({ flow_id: flow.id, name: '唯一环节' })
        publishFlow(flow.id, {})
        const task = await createTask({
            title: '完成任务',
            flow_id: flow.id,
            workdir: `${TEST_DIR}/完成任务`
        })

        // 推进 index1（中间），再推进 index2（结束）→ completed
        await moveTask(task.id, { action: 'advance' })
        const detail = await moveTask(task.id, { action: 'advance' })
        expect(detail.task.status).toBe('completed')
        expect(detail.task.completed_at).not.toBeNull()
        expect(detail.nodes.every((node) => node.state === 'done')).toBe(true)
        // 已完成后再推进应被拒绝
        await expect(moveTask(task.id, { action: 'advance' })).rejects.toThrow('已到达结束节点')
    })

    it('abort 策略：推进进入节点时插件失败被阻断，游标不回退不回退', async () => {
        ensureRegistered(failPlugin)
        const flow = createFlow({ name: '阻断流程' })
        const node = addNode({ flow_id: flow.id, name: '会失败' })
        bindPlugin({
            event_id: startEventId(node.id),
            plugin_key: 'task.test.fail',
            on_error: 'abort'
        })
        publishFlow(flow.id, {})
        const task = await createTask({
            title: '阻断任务',
            flow_id: flow.id,
            workdir: `${TEST_DIR}/阻断任务`
        })

        // 推进到 index1 时插件失败，应抛错且游标保持在 index0
        await expect(moveTask(task.id, { action: 'advance' })).rejects.toThrow('推进被阻断')
        const detail = getTaskDetail(task.id)
        expect(detail.task.current_node_index).toBe(0)
        expect(detail.task.status).toBe('pending')
        // 失败也留有插件错误日志
        expect(detail.logs.some((log) => log.level === 'error')).toBe(true)
    })

    it('取消任务：进行中任务可取消，已取消不可重复取消', async () => {
        const flow = createFlow({ name: '取消流程' })
        addNode({ flow_id: flow.id, name: '环节' })
        publishFlow(flow.id, {})
        const task = await createTask({
            title: '取消任务',
            flow_id: flow.id,
            workdir: `${TEST_DIR}/取消任务`
        })

        const cancelled = cancelTask(task.id)
        expect(cancelled.status).toBe('cancelled')
        expect(() => cancelTask(task.id)).toThrow('已完成 / 已取消的任务无需再取消')
    })

    it('首页统计：按任务状态计数并返回最近任务', async () => {
        const flow = createFlow({ name: '统计流程' })
        addNode({ flow_id: flow.id, name: '环节' })
        publishFlow(flow.id, {})
        await createTask({ title: '待处理任务', flow_id: flow.id, workdir: `${TEST_DIR}/统计1` })
        const running = await createTask({
            title: '运行任务',
            flow_id: flow.id,
            workdir: `${TEST_DIR}/统计2`
        })
        const done = await createTask({
            title: '完成任务',
            flow_id: flow.id,
            workdir: `${TEST_DIR}/统计3`
        })
        const cancelled = await createTask({
            title: '取消任务',
            flow_id: flow.id,
            workdir: `${TEST_DIR}/统计4`
        })
        cancelTask(cancelled.id)
        // 一个任务保持待处理（running 不推进），done 推进两步到结束产生 completed
        void running
        await moveTask(done.id, { action: 'advance' })
        await moveTask(done.id, { action: 'advance' })
        // 统计在异步推进完成后进行
        return new Promise<void>((resolve) => {
            setTimeout(() => {
                const stats = getHomeStats()
                expect(stats.task_total).toBe(4)
                expect(stats.flow_total).toBe(1)
                // 最近任务页签：不含已完成
                expect(stats.recent_tasks.length).toBeGreaterThan(0)
                expect(
                    stats.recent_tasks.every(
                        (task) => task.status === 'pending' || task.status === 'running'
                    )
                ).toBe(true)
                // 已完成 / 待处理页签：各自成组返回对应状态
                expect(stats.recent_completed.length).toBeGreaterThan(0)
                expect(stats.recent_completed.every((task) => task.status === 'completed')).toBe(
                    true
                )
                expect(stats.recent_pending.length).toBeGreaterThan(0)
                expect(stats.recent_pending.every((task) => task.status === 'pending')).toBe(true)
                resolve()
            }, 20)
        })
    })

    it('列表按状态过滤、流程模板过滤与关键字搜索', async () => {
        const flow = createFlow({ name: '列表流程' })
        addNode({ flow_id: flow.id, name: '环节' })
        publishFlow(flow.id, {})
        await createTask({ title: '待办甲', flow_id: flow.id, workdir: `${TEST_DIR}/甲` })
        await createTask({ title: '待办乙', flow_id: flow.id, workdir: `${TEST_DIR}/乙` })

        const flowB = createFlow({ name: '另一流程' })
        addNode({ flow_id: flowB.id, name: '环节' })
        publishFlow(flowB.id, {})
        await createTask({ title: '待办丙', flow_id: flowB.id, workdir: `${TEST_DIR}/丙` })

        expect(listTasks()).toHaveLength(3)
        expect(listTasks({ keyword: '甲' })).toHaveLength(1)
        expect(listTasks({ status: 'pending' })).toHaveLength(3)
        expect(listTasks({ status: 'completed' })).toHaveLength(0)
        expect(listTasks({ flowId: flow.id })).toHaveLength(2)
        expect(listTasks({ flowId: flowB.id })).toHaveLength(1)
        expect(listTasks({ flowId: flowB.id, keyword: '丙' })).toHaveLength(1)
        expect(listTasks({ flowId: flowB.id, keyword: '甲' })).toHaveLength(0)
    })

    it('查询全部时按状态排序：待处理 → 进行中 → 已完成 → 已取消', async () => {
        const flow = createFlow({ name: '排序流程' })
        addNode({ flow_id: flow.id, name: '环节一' })
        addNode({ flow_id: flow.id, name: '环节二' })
        addNode({ flow_id: flow.id, name: '收尾' })
        publishFlow(flow.id, {})
        // 四个状态的任务依次创建（创建时间递增）
        const completed = await createTask({
            title: '已完成任务',
            flow_id: flow.id,
            workdir: `${TEST_DIR}/已完成`
        })
        const running = await createTask({
            title: '进行中任务',
            flow_id: flow.id,
            workdir: `${TEST_DIR}/进行中`
        })
        const cancelled = await createTask({
            title: '已取消任务',
            flow_id: flow.id,
            workdir: `${TEST_DIR}/已取消`
        })
        const pending = await createTask({
            title: '待处理任务',
            flow_id: flow.id,
            workdir: `${TEST_DIR}/待处理`
        })
        // 推进到中间节点：进行中；推进到末尾节点：已完成；取消：已取消
        // （快照含隐式启动 / 结束节点，3 个环节共 5 个位置，推进 4 次到达结束）
        await moveTask(running.id, { action: 'advance' })
        for (let i = 0; i < 4; i++) {
            await moveTask(completed.id, { action: 'advance' })
        }
        cancelTask(cancelled.id)

        const sorted = listTasks()
        expect(sorted.map((task) => task.status)).toEqual([
            'pending',
            'running',
            'completed',
            'cancelled'
        ])
        // 待处理任务最后创建仍排最前，已取消任务排最后
        expect(sorted[0].id).toBe(pending.id)
        expect(sorted[3].id).toBe(cancelled.id)
        // 仅查单一状态时不受影响
        expect(listTasks({ status: 'running' }).map((task) => task.id)).toEqual([running.id])
    })

    it('推进时把任务信息注入流程入参，插件参数模板可读取 {{input.title}}', async () => {
        ensureRegistered(logPlugin)
        const flow = createFlow({ name: '入参流程' })
        const node = addNode({ flow_id: flow.id, name: '读入参' })
        // 绑定插件参数使用 {{input.title}} 模板，运行时应替换成任务标题
        bindPlugin({
            event_id: startEventId(node.id),
            plugin_key: 'task.test.log',
            params: { message: '任务标题：{{input.title}}' }
        })
        publishFlow(flow.id, {})

        const task = await createTask({
            title: '特殊任务名',
            flow_id: flow.id,
            workdir: `${TEST_DIR}/特殊任务名`
        })
        await moveTask(task.id, { action: 'advance' })

        const detail = getTaskDetail(task.id)
        // 日志中应出现替换后的任务标题（证明 input 已注入任务信息）
        expect(detail.logs.some((log) => log.message === '任务标题：特殊任务名')).toBe(true)
    })

    it('子任务：继承主任务流程，主任务有子任务时禁止删除', async () => {
        const flow = createFlow({ name: '父子流程' })
        addNode({ flow_id: flow.id, name: '环节' })
        publishFlow(flow.id, {})

        const parent = await createTask({
            title: '主任务',
            flow_id: flow.id,
            workdir: `${TEST_DIR}/主任务`
        })
        const child = await createTask({
            title: '子任务',
            flow_id: flow.id,
            parent_task_id: parent.id,
            workdir: `${TEST_DIR}/子任务`
        })
        // 子任务挂到主任务下，冗余父标题
        expect(child.parent_task_id).toBe(parent.id)
        expect(child.parent_task_title).toBe('主任务')
        // 详情返回父子关系
        const parentDetail = getTaskDetail(parent.id)
        expect(parentDetail.subtasks).toHaveLength(1)
        expect(parentDetail.subtasks[0].title).toBe('子任务')
        const childDetail = getTaskDetail(child.id)
        expect(childDetail.parent_task?.title).toBe('主任务')
        // 列表带父标题
        expect(listTasks({ keyword: '子任务' })[0].parent_task_title).toBe('主任务')
        // 有子任务时禁止删除主任务
        expect(() => deleteTask(parent.id)).toThrow('请先删除子任务')
        // 删除子任务后主任务可删除
        deleteTask(child.id)
        expect(deleteTask(parent.id)).toBe(true)
    })

    it('事件语义：开始事件=进入节点，结束事件=离开节点', async () => {
        ensureRegistered(logPlugin)
        const flow = createFlow({ name: '事件语义' })
        const mid = addNode({ flow_id: flow.id, name: '中间' })
        const det = getFlowDetail(flow.id)
        const start = det.nodes.find((n) => n.node_type === 'start')!
        const end = det.nodes.find((n) => n.node_type === 'end')!
        // 启动节点：start 事件=进入启动；end 事件=离开启动
        bindPlugin({
            event_id: startEventId(start.id),
            plugin_key: 'task.test.log',
            params: { message: '进入启动' }
        })
        bindPlugin({
            event_id: endEventId(start.id),
            plugin_key: 'task.test.log',
            params: { message: '离开启动' }
        })
        // 中间节点：start 事件=进入中间
        bindPlugin({
            event_id: startEventId(mid.id),
            plugin_key: 'task.test.log',
            params: { message: '进入中间' }
        })
        // 结束节点：start 事件=进入结束（任务完成）
        bindPlugin({
            event_id: startEventId(end.id),
            plugin_key: 'task.test.log',
            params: { message: '进入结束' }
        })
        publishFlow(flow.id, {})

        const task = await createTask({
            title: '事件任务',
            flow_id: flow.id,
            workdir: `${TEST_DIR}/事件任务`
        })
        // 创建任务只触发启动节点的 start 事件（进入），不触发 end
        let msgs = getTaskDetail(task.id).logs.map((l) => l.message)
        expect(msgs).toContain('进入启动')
        expect(msgs).not.toContain('离开启动')

        // 推进：离开启动（触发其 end 事件）→ 进入中间（触发其 start 事件），顺序正确
        let detail = await moveTask(task.id, { action: 'advance' })
        msgs = detail.logs.map((l) => l.message)
        expect(msgs).toContain('离开启动')
        expect(msgs).toContain('进入中间')
        expect(msgs.indexOf('离开启动')).toBeLessThan(msgs.indexOf('进入中间'))

        // 推进到结束：进入结束（任务完成，触发其 start 事件）
        detail = await moveTask(task.id, { action: 'advance' })
        msgs = detail.logs.map((l) => l.message)
        expect(msgs).toContain('进入结束')
        expect(detail.task.status).toBe('completed')
    })

    it('listTaskWorkdirs：直读一等字段，显式与默认工作目录的任务均被列出', async () => {
        const flow = createFlow({ name: '工作目录映射' })
        addNode({ flow_id: flow.id, name: '环节' })
        publishFlow(flow.id, {})
        const withDir = await createTask({
            title: '工作目录任务',
            flow_id: flow.id,
            workdir: `${TEST_DIR}/项目A`
        })
        const byTitle = await createTask({ title: '默认目录任务', flow_id: flow.id })

        const entry = listTaskWorkdirs().find((w) => w.task_id === withDir.id)
        expect(entry).toBeTruthy()
        expect(entry!.workdir).toBe(`${TEST_DIR}/项目A`)
        expect(entry!.task_title).toBe('工作目录任务')
        expect(entry!.status).toBe('pending')
        // 默认工作目录 = 清洗后的任务标题，同样列入映射
        expect(byTitle.workdir).toBe('默认目录任务')
        expect(listTaskWorkdirs().find((w) => w.task_id === byTitle.id)?.workdir).toBe(
            '默认目录任务'
        )
        rmSync(join(process.cwd(), '默认目录任务'), { recursive: true, force: true })
    })

    it('listTaskWorkdirs：目录下仅一个文件时，标记仍固定打在任务目录上', async () => {
        const flow = createFlow({ name: '单文件映射' })
        addNode({ flow_id: flow.id, name: '环节' })
        publishFlow(flow.id, {})
        const task = await createTask({
            title: '单文件任务',
            flow_id: flow.id,
            workdir: `${TEST_DIR}/项目B`
        })
        // 工作目录已自动创建，模拟写入唯一文件
        writeFileSync(join(process.cwd(), TEST_DIR, '项目B', '报告.md'), '内容', 'utf-8')
        expect(listTaskWorkdirs().find((w) => w.task_id === task.id)!.workdir).toBe(
            `${TEST_DIR}/项目B`
        )
    })

    it('升级流程版本：任务切换到最新版本快照，游标重置到启动节点', async () => {
        const flow = createFlow({ name: '升级流程' })
        addNode({ flow_id: flow.id, name: '旧环节' })
        publishFlow(flow.id, {})
        const task = await createTask({
            title: '升级任务',
            flow_id: flow.id,
            workdir: `${TEST_DIR}/升级任务`
        })
        // 先推进产生进度
        await moveTask(task.id, { action: 'advance' })
        expect(getTaskDetail(task.id).task.status).toBe('running')

        // 流程发布新版本（新增节点，版本结构变化）
        addNode({ flow_id: flow.id, name: '新环节' })
        publishFlow(flow.id, {})

        const detail = upgradeTaskVersion(task.id)
        expect(detail.task.version_no).toBe(2)
        expect(detail.task.status).toBe('pending')
        expect(detail.task.current_node_index).toBe(0)
        expect(detail.task.completed_at).toBeNull()
        // 节点快照按新版本（旧环节 + 新增的新环节，共 4 个节点）
        expect(detail.nodes).toHaveLength(4)
        expect(detail.nodes.some((n) => n.node_name === '新环节')).toBe(true)
        expect(detail.nodes.some((n) => n.node_name === '旧环节')).toBe(true)
        // 升级留痕日志
        expect(detail.logs.some((log) => log.message.includes('流程版本已升级 v1 → v2'))).toBe(true)
    })

    it('升级流程版本：已完成任务不可升级，已是最新版本时报错', async () => {
        const flow = createFlow({ name: '升级边界' })
        addNode({ flow_id: flow.id, name: '环节' })
        publishFlow(flow.id, {})
        const task = await createTask({
            title: '边界任务',
            flow_id: flow.id,
            workdir: `${TEST_DIR}/边界任务`
        })
        // 已是最新版本：拒绝升级
        expect(() => upgradeTaskVersion(task.id)).toThrow('任务已在最新版本')
        // 推进到完成后再升级应被拒绝
        await moveTask(task.id, { action: 'advance' })
        await moveTask(task.id, { action: 'advance' })
        expect(getTaskDetail(task.id).task.status).toBe('completed')
        expect(() => upgradeTaskVersion(task.id)).toThrow('已完成 / 已取消的任务无法升级流程版本')
    })

    it('列表关键字搜索可命中工作目录', async () => {
        const flow = createFlow({ name: '目录搜索流程' })
        addNode({ flow_id: flow.id, name: '环节' })
        publishFlow(flow.id, {})
        const task = await createTask({
            title: '归档任务',
            flow_id: flow.id,
            workdir: 'data/task-workdirs-test/存档2026'
        })
        const byKeyword = listTasks({ keyword: '存档2026' })
        expect(byKeyword.map((item) => item.id)).toContain(task.id)
        rmSync(join(process.cwd(), 'data/task-workdirs-test'), { recursive: true, force: true })
    })
})
