/**
 * 任务节点插件触发
 *
 * 人工推进任务到某节点时，触发该节点在流程定义中绑定的 start / end 事件插件，
 * 复用插件管理器与模板解析，并遵循每个绑定的 on_error 策略：
 * - abort：插件失败即阻断推进（返回 aborted = true）
 * - continue：插件失败仅记警示，继续推进
 *
 * 与自动执行引擎（engine.ts）不同，这里针对单个节点的触发做了精简封装，
 * 不入会话、不自动推进，由任务服务在推进 / 回退时调用。
 */

import { RunContext } from './run-context'
import { resolveTemplates, type TemplateScope } from './templates'
import type { SnapshotNode } from './snapshot'
import { pluginManager } from '../plugins/plugin-manager'
import type { EventType } from '@shared/types'

/** 节点触发时写入任务日志的条目 */
export interface NodeFireLog {
    level: 'info' | 'warn' | 'error'
    message: string
    pluginKey: string
    nodeKey: string
    nodeName: string
    /** 触发日志的节点事件类型（start 开始事件 / end 结束事件） */
    eventType: EventType
}

/** 节点触发所需的上文信息 */
export interface TaskNodeFireContext {
    taskId: number
    flowId: number
    flowName: string
    versionNo: number
    /** 注入的流程入参（如任务信息），插件可用 {{input.xxx}} 模板读取 */
    input: Record<string, unknown>
    writeLog: (log: NodeFireLog) => void
}

/** 节点触发结果 */
export interface NodeFireResult {
    /** 是否因 abort 策略而阻断推进 */
    aborted: boolean
    /** 触发后累积的数据袋快照（供任务服务持久化） */
    context: Record<string, unknown>
}

/**
 * 进入节点：触发节点「开始事件」绑定的插件
 *
 * @param node 快照节点
 * @param initialContext 任务当前累积数据袋（跨节点可见）
 * @param ctx 触发上下文
 * @returns 触发结果
 */
export async function enterTaskNode(
    node: SnapshotNode,
    initialContext: Record<string, unknown>,
    ctx: TaskNodeFireContext
): Promise<NodeFireResult> {
    return fireEvents(node, [{ type: 'start', bindings: node.events.start }], initialContext, ctx)
}

/**
 * 离开节点：触发节点「结束事件」绑定的插件
 *
 * @param node 快照节点
 * @param initialContext 任务当前累积数据袋（跨节点可见）
 * @param ctx 触发上下文
 * @returns 触发结果
 */
export async function leaveTaskNode(
    node: SnapshotNode,
    initialContext: Record<string, unknown>,
    ctx: TaskNodeFireContext
): Promise<NodeFireResult> {
    return fireEvents(node, [{ type: 'end', bindings: node.events.end }], initialContext, ctx)
}

/**
 * 触发指定事件列表的绑定插件（按序执行，遵循 on_error）
 *
 * @param node 快照节点
 * @param events 要触发的事件列表
 * @param initialContext 任务当前累积数据袋（跨节点可见）
 * @param ctx 触发上下文
 * @returns 触发结果
 */
async function fireEvents(
    node: SnapshotNode,
    events: Array<{ type: EventType; bindings: typeof node.events.start }>,
    initialContext: Record<string, unknown>,
    ctx: TaskNodeFireContext
): Promise<NodeFireResult> {
    const controller = new AbortController()
    // 记录当前触发的事件类型，供日志标注「开始事件 / 结束事件」
    let currentEventType: EventType = events[0]?.type ?? 'start'
    const run = new RunContext({
        instanceId: ctx.taskId,
        input: ctx.input,
        abortSignal: controller.signal,
        writeLog: (entry) => {
            // 记录插件执行过程中的全部日志；无来源插件 key 时回退为 engine
            ctx.writeLog({
                level: entry.level,
                message: entry.message,
                pluginKey: entry.pluginKey ?? 'engine',
                nodeKey: node.key,
                nodeName: node.name,
                eventType: currentEventType
            })
        }
    })
    // 恢复任务已累积的数据袋，保证跨节点 {{context.x}} 可读
    run.restore(initialContext)

    const scope: TemplateScope = {
        input: run.input,
        context: run,
        node: { key: node.key, name: node.name, type: node.type },
        flow: { id: ctx.flowId, name: ctx.flowName, versionNo: ctx.versionNo }
    }

    for (const evt of events) {
        currentEventType = evt.type
        for (const binding of evt.bindings) {
            if (!binding.enabled) {
                continue
            }
            const params = resolveTemplates(binding.params, scope) as Record<string, unknown>
            mergeNodeParams(run, node.key, params)
            const result = await pluginManager.execute(binding.plugin, {
                event: { id: 0, type: evt.type },
                node: { key: node.key, name: node.name, type: node.type },
                flow: { id: ctx.flowId, name: ctx.flowName, versionNo: ctx.versionNo },
                run,
                binding: { params, onError: binding.onError }
            })
            if (result.status === 'failed') {
                ctx.writeLog({
                    level: 'error',
                    message: `插件 ${binding.plugin} 执行失败：${result.error ?? '未知错误'}`,
                    pluginKey: binding.plugin,
                    nodeKey: node.key,
                    nodeName: node.name,
                    eventType: evt.type
                })
                if (binding.onError === 'abort') {
                    return { aborted: true, context: run.snapshot() }
                }
            } else if (result.status === 'skipped') {
                ctx.writeLog({
                    level: 'warn',
                    message: `插件 ${binding.plugin} 已禁用，跳过`,
                    pluginKey: binding.plugin,
                    nodeKey: node.key,
                    nodeName: node.name,
                    eventType: evt.type
                })
            }
        }
    }
    return { aborted: false, context: run.snapshot() }
}

/**
 * 把插件参数按节点 key 追加写入数据袋（支持同一节点多个相同插件各自带参）
 *
 * @param run 数据袋
 * @param nodeKey 节点 key
 * @param params 插件参数
 */
function mergeNodeParams(run: RunContext, nodeKey: string, params: Record<string, unknown>): void {
    const existing = run.get(nodeKey)
    const list = Array.isArray(existing) ? existing : []
    run.set(nodeKey, [...list, params])
}
