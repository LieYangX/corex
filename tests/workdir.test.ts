/**
 * 任务工作目录（一等字段）测试
 *
 * 覆盖：创建任务时确定工作目录并自动创建、非法字符清洗、
 * 不传 workdir 不建目录、启动失败回滚清理空目录、
 * 删除 / 取消任务可选清理工作目录。
 */

import { existsSync, rmSync } from 'fs'
import { join } from 'path'
import { and, eq } from 'drizzle-orm'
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
    listTaskWorkdirs,
    sanitizeWorkdir
} from '../src/main/services/task.service'
import type { FlowPlugin } from '../src/main/plugins/types'

/** 测试目录根（相对 process.cwd()，测试环境下文件根回退为 cwd） */
const TEST_DIR = 'data/workdir-tasks-test'

/**
 * 读取节点开始事件 ID
 *
 * @param nodeId 节点 ID
 * @returns 开始事件 ID
 */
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

/** 失败测试插件：固定返回失败（用于启动节点 abort 回滚） */
const failPlugin: FlowPlugin = {
    key: 'workdir.test.fail',
    name: '工作目录失败测试',
    version: '1.0.0',
    apiVersion: 2,
    description: '固定返回失败',
    requires: ['log'],
    handle: () => ({ ok: false as const, error: '模拟失败' })
}

/** 一次性注册测试插件 */
function ensureRegistered(plugin: FlowPlugin): void {
    if (!pluginManager.isRegistered(plugin.key)) {
        pluginManager.register(plugin, 'builtin')
        pluginManager.syncDatabase()
    }
}

/** 清理测试目录 */
function cleanup(): void {
    rmSync(join(process.cwd(), TEST_DIR), { recursive: true, force: true })
}

afterEach(cleanup)

describe('任务工作目录（一等字段）', () => {
    it('创建任务带 workdir：落库为一等字段并在文件根下自动创建', async () => {
        const flow = createFlow({ name: '工作目录流程' })
        addNode({ flow_id: flow.id, name: '环节' })
        publishFlow(flow.id, {})
        const task = await createTask({
            title: '目录任务',
            flow_id: flow.id,
            workdir: `${TEST_DIR}/项目A`
        })
        expect(task.workdir).toBe(`${TEST_DIR}/项目A`)
        expect(existsSync(join(process.cwd(), TEST_DIR, '项目A'))).toBe(true)
        // 工作目录映射直读一等字段，任务被列出
        const entry = listTaskWorkdirs().find((item) => item.task_id === task.id)
        expect(entry?.workdir).toBe(`${TEST_DIR}/项目A`)
    })

    it('工作目录自动清洗：非法字符替换、尾随点/空格剔除、设备保留名加前缀', () => {
        expect(sanitizeWorkdir(` 项目:A?/需求.. `)).toBe('项目-A/需求')
        expect(sanitizeWorkdir('con')).toBe('_con')
        expect(sanitizeWorkdir('a\\b\\c')).toBe('a/b/c')
        // 清洗后为空时返回空串（创建任务时据此阻断）
        expect(sanitizeWorkdir('??:')).toBe('')
        // .. 等越界段被剥除，无法逃逸文件根
        expect(sanitizeWorkdir('../escape')).toBe('escape')
    })

    it('未显式指定 workdir：默认使用清洗后的任务标题（统一规则）', async () => {
        const flow = createFlow({ name: '默认目录流程' })
        addNode({ flow_id: flow.id, name: '环节' })
        publishFlow(flow.id, {})
        const task = await createTask({ title: '默认:目录任务', flow_id: flow.id })
        // 工作目录 = 清洗后的标题，且目录自动创建、列入映射
        expect(task.workdir).toBe('默认-目录任务')
        expect(existsSync(join(process.cwd(), '默认-目录任务'))).toBe(true)
        expect(listTaskWorkdirs().find((item) => item.task_id === task.id)?.workdir).toBe(
            '默认-目录任务'
        )
        rmSync(join(process.cwd(), '默认-目录任务'), { recursive: true, force: true })
    })

    it('启动节点插件失败（abort 回滚）时清理本次新建的空工作目录', async () => {
        ensureRegistered(failPlugin)
        const flow = createFlow({ name: '回滚流程' })
        const start = getFlowDetail(flow.id).nodes.find((n) => n.node_type === 'start')!
        bindPlugin({
            event_id: startEventId(start.id),
            plugin_key: 'workdir.test.fail',
            on_error: 'abort'
        })
        addNode({ flow_id: flow.id, name: '环节' })
        publishFlow(flow.id, {})
        // 指定工作目录：建目录成功后启动节点插件失败 → 任务回滚 + 空目录被清理
        await expect(
            createTask({ title: '回滚任务', flow_id: flow.id, workdir: `${TEST_DIR}/临时A` })
        ).rejects.toThrow('任务创建被阻断')
        expect(existsSync(join(process.cwd(), TEST_DIR, '临时A'))).toBe(false)
    })

    it('删除任务：勾选 removeWorkdir 删除目录，不勾选保留目录', async () => {
        const flow = createFlow({ name: '删除流程' })
        addNode({ flow_id: flow.id, name: '环节' })
        publishFlow(flow.id, {})
        const a = await createTask({ title: '删除甲', flow_id: flow.id, workdir: `${TEST_DIR}/A` })
        const b = await createTask({ title: '删除乙', flow_id: flow.id, workdir: `${TEST_DIR}/B` })
        expect(existsSync(join(process.cwd(), TEST_DIR, 'A'))).toBe(true)
        expect(existsSync(join(process.cwd(), TEST_DIR, 'B'))).toBe(true)

        expect(deleteTask(a.id, { removeWorkdir: true })).toBe(true)
        expect(deleteTask(b.id)).toBe(true)
        expect(existsSync(join(process.cwd(), TEST_DIR, 'A'))).toBe(false)
        expect(existsSync(join(process.cwd(), TEST_DIR, 'B'))).toBe(true)
    })

    it('取消任务：勾选 removeWorkdir 时清理工作目录', async () => {
        const flow = createFlow({ name: '取消流程' })
        addNode({ flow_id: flow.id, name: '环节' })
        publishFlow(flow.id, {})
        const task = await createTask({
            title: '取消任务',
            flow_id: flow.id,
            workdir: `${TEST_DIR}/C`
        })
        expect(existsSync(join(process.cwd(), TEST_DIR, 'C'))).toBe(true)

        const cancelled = cancelTask(task.id, { removeWorkdir: true })
        expect(cancelled.status).toBe('cancelled')
        expect(existsSync(join(process.cwd(), TEST_DIR, 'C'))).toBe(false)
    })
})
