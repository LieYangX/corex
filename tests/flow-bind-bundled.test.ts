/**
 * 流程绑定分发包内置插件端到端验证
 *
 * 真实走完整链路：建流程 → 绑定分发包内置插件（builtin.write-file）→ 发布 → 运行，
 * 断言插件在流程引擎中真实执行（文件被创建、内容正确）。
 *
 * 覆盖此前修复的关键点：分发包内置插件在流程执行时的权限挂载
 * （getApprovedPermissions 对分发包 key 返回声明全量，fs 能力可用）。
 */

import { existsSync, readFileSync, rmSync } from 'fs'
import { join } from 'path'
import { and, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import './helpers/flow-test-env'
import { db } from '../src/main/database/drizzle'
import { nodeEvents } from '../src/main/database/drizzle/schema'
import { addNode, bindPlugin, createFlow, publishFlow } from '../src/main/services/flow.service'
import { flowEngine } from '../src/main/flow/engine'
import { pluginManager } from '../src/main/plugins/plugin-manager'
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

describe('流程绑定分发包内置插件', () => {
    it('builtin.write-file 在流程中绑定执行并真实写文件', async () => {
        // 分发包内置插件已随 flow-test-env 自动导入并注册
        const summary = pluginManager.list().find((p) => p.plugin_key === 'builtin.write-file')
        expect(summary, '分发包内置插件 builtin.write-file 应已注册').toBeDefined()

        // 绑定到中间节点开始事件，运行后该节点会触发插件
        const flow = createFlow({ name: '内置插件绑定验证' })
        const middle = addNode({ flow_id: flow.id, name: '写文件节点' })
        const relPath = `flow-bind-check-${Date.now()}.txt`
        bindPlugin({
            event_id: startEventId(middle.id),
            plugin_key: 'builtin.write-file',
            params: { path: relPath, content: '流程绑定执行成功' },
            on_error: 'abort'
        })
        publishFlow(flow.id, {})
        const run = await flowEngine.start(flow.id)
        const status = await waitForRun(run.id)

        try {
            expect(status, `运行应成功（当前：${status}）`).toBe('success')
            // 插件真实执行：文件被创建且内容正确（fs:write 权限已挂载）。
            // 纯 Node 测试环境 getFileRoot 回退 process.cwd()，插件写入处即项目根
            const file = join(process.cwd(), relPath)
            expect(existsSync(file)).toBe(true)
            expect(readFileSync(file, 'utf-8')).toBe('流程绑定执行成功')
        } finally {
            // 清理测试产物
            rmSync(join(process.cwd(), relPath), { force: true })
        }
    })
})
