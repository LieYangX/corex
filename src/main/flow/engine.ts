/**
 * 单线流程执行引擎
 *
 * 按版本快照线性推进：启动节点 → 中间节点 → 结束节点，
 * 每个节点依次触发「开始事件」与「结束事件」，按序执行绑定插件。
 * 支持多实例并发运行，停止时通过 AbortController 中断。
 */

import { and, eq, sql } from 'drizzle-orm'
import { db } from '../database/drizzle'
import { flowRuns, nodeRuns, runLogs } from '../database/drizzle/schema'
import { getLatestVersion, getVersionById } from '../services/flow.service'
import { logger } from '../utils/logger'
import { pluginManager, type PluginManager } from '../plugins/plugin-manager'
import { parseSnapshot, type FlowSnapshot, type SnapshotNode } from './snapshot'
import { RunContext, type RunLogEntry } from './run-context'
import { resolveTemplates, type TemplateScope } from './templates'
import type { EventType, FlowRun } from '@shared/types'

/** 运行完成结果 */
type RunOutcome = 'success' | 'failed' | 'stopped'

/** 事件触发结果 */
type FireResult = 'ok' | 'abort'

/** 单次运行的会话状态 */
interface RunSession {
    runId: number
    flowId: number
    flowName: string
    versionNo: number
    controller: AbortController
    context: RunContext
}

/**
 * 单线流程执行引擎
 */
export class FlowEngine {
    private readonly sessions = new Map<number, RunSession>()

    /**
     * 构造引擎
     *
     * @param manager 插件管理器
     */
    constructor(private readonly manager: PluginManager) {}

    /**
     * 启动一次流程运行（立即返回，执行在后台推进）
     *
     * @param flowId 流程 ID
     * @param versionId 版本 ID（缺省取最新已发布版本）
     * @param input 启动入参
     * @returns 运行实例
     */
    async start(
        flowId: number,
        versionId?: number,
        input?: Record<string, unknown>
    ): Promise<FlowRun> {
        const version = versionId ? getVersionById(versionId) : getLatestVersion(flowId)
        if (!version) {
            throw new Error('流程尚未发布，无法启动')
        }
        const snapshot = parseSnapshot(version.definition_json)
        const safeInput = isPlainObject(input) ? input : {}
        const runRow = db
            .insert(flowRuns)
            .values({
                flow_id: flowId,
                flow_version_id: version.id,
                input: JSON.stringify(safeInput)
            })
            .returning()
            .get()
        const run: FlowRun = {
            id: runRow.id,
            flow_id: flowId,
            flow_version_id: runRow.flow_version_id,
            status: runRow.status as FlowRun['status'],
            input: safeInput,
            context: {},
            started_at: runRow.started_at,
            finished_at: runRow.finished_at
        }

        const controller = new AbortController()
        const context = new RunContext({
            instanceId: run.id,
            input: safeInput,
            abortSignal: controller.signal,
            writeLog: (entry) => this.writeRunLog(run.id, entry)
        })
        const session: RunSession = {
            runId: run.id,
            flowId,
            flowName: version.name,
            versionNo: version.version_no,
            controller,
            context
        }
        this.sessions.set(run.id, session)

        // 后台推进，结束后统一收尾
        void this.runOnce(session, snapshot)
            .then((outcome) => this.finish(session, outcome))
            .catch((error) => {
                context.log('error', `运行异常终止：${messageOf(error)}`)
                this.finish(session, 'failed')
            })
        return run
    }

    /**
     * 停止运行（中断当前节点与后续推进）
     *
     * @param runId 运行实例 ID
     */
    stop(runId: number): void {
        const run = db.select().from(flowRuns).where(eq(flowRuns.id, runId)).get()
        if (!run || run.status !== 'running') {
            return
        }
        this.sessions.get(runId)?.controller.abort()
    }

    /**
     * 取运行中会话的实时上下文快照（运行结束后无会话返回 null）
     *
     * 运行中的上下文尚未落库，详情查询用它展示实时数据袋。
     *
     * @param runId 运行实例 ID
     * @returns 实时上下文快照，无运行中会话时返回 null
     */
    getLiveContext(runId: number): Record<string, unknown> | null {
        const session = this.sessions.get(runId)
        return session ? session.context.snapshot() : null
    }

    /**
     * 单线推进全部节点
     *
     * @param session 运行会话
     * @param snapshot 流程快照
     * @returns 运行结果
     */
    private async runOnce(session: RunSession, snapshot: FlowSnapshot): Promise<RunOutcome> {
        for (const node of snapshot.nodes) {
            if (session.controller.signal.aborted) {
                return 'stopped'
            }
            const nodeRunId = this.createNodeRun(session.runId, node)
            session.context.setNodeRunId(nodeRunId)
            session.context.log('info', `进入节点：${node.name}`)
            if ((await this.fireEvent(session, node, 'start')) === 'abort') {
                return session.controller.signal.aborted ? 'stopped' : 'failed'
            }
            if ((await this.fireEvent(session, node, 'end')) === 'abort') {
                return session.controller.signal.aborted ? 'stopped' : 'failed'
            }
            db.update(nodeRuns)
                .set({ status: 'success', left_at: sql`(datetime('now','localtime'))` })
                .where(eq(nodeRuns.id, nodeRunId))
                .run()
        }
        return 'success'
    }

    /**
     * 触发节点事件：按序执行绑定插件
     *
     * @param session 运行会话
     * @param node 快照节点
     * @param eventType 事件类型
     * @returns 是否中止
     */
    private async fireEvent(
        session: RunSession,
        node: SnapshotNode,
        eventType: EventType
    ): Promise<FireResult> {
        // 已请求停止时直接中止，保证进行中的节点能被正确标记为跳过
        if (session.controller.signal.aborted) {
            return 'abort'
        }
        const bindings = node.events[eventType]
        const scope = this.buildScope(session, node)
        for (const binding of bindings) {
            if (session.controller.signal.aborted) {
                return 'abort'
            }
            if (!binding.enabled) {
                continue
            }
            const params = resolveTemplates(binding.params, scope) as Record<string, unknown>
            // 自动把插件填写的参数写入运行上下文（按节点 key 追加为参数组），
            // 后续节点 / 插件可通过 {{context.<节点key>.<序号>.<参数key>}} 或 run.get 读取
            this.mergeNodeParams(session.context, node.key, params)
            const result = await this.manager.execute(binding.plugin, {
                event: { id: 0, type: eventType },
                node: scope.node,
                flow: scope.flow,
                run: session.context,
                binding: { params, onError: binding.onError }
            })
            if (result.status === 'failed') {
                session.context.log(
                    'error',
                    `插件 ${binding.plugin} 执行失败：${result.error ?? '未知错误'}`,
                    binding.plugin
                )
                if (binding.onError === 'abort') {
                    return 'abort'
                }
            } else if (result.status === 'skipped') {
                session.context.log('warn', `插件 ${binding.plugin} 已禁用，跳过`, binding.plugin)
            }
        }
        return 'ok'
    }

    /**
     * 组装模板解析作用域
     *
     * @param session 运行会话
     * @param node 快照节点
     * @returns 作用域
     */
    private buildScope(session: RunSession, node: SnapshotNode): TemplateScope {
        return {
            input: session.context.input,
            context: session.context,
            node: { key: node.key, name: node.name, type: node.type },
            flow: { id: session.flowId, name: session.flowName, versionNo: session.versionNo }
        }
    }

    /**
     * 把插件参数追加写入运行上下文（按节点 key 存为参数组数组）
     *
     * 每个绑定执行时追加一组参数，同一节点可绑定多个相同插件、各自带参数；
     * 模板中可用 {{context.<节点key>.length}} 与 {{context.<节点key>.<序号>.<参数key>}} 引用。
     *
     * @param context 运行上下文
     * @param nodeKey 节点 key
     * @param params 插件参数
     */
    private mergeNodeParams(
        context: RunContext,
        nodeKey: string,
        params: Record<string, unknown>
    ): void {
        const existing = context.get(nodeKey)
        const list = Array.isArray(existing) ? existing : []
        context.set(nodeKey, [...list, params])
    }

    /**
     * 创建节点执行记录
     *
     * @param runId 运行实例 ID
     * @param node 快照节点
     * @returns 节点执行记录 ID
     */
    private createNodeRun(runId: number, node: SnapshotNode): number {
        const row = db
            .insert(nodeRuns)
            .values({ run_id: runId, node_key: node.key, node_name: node.name })
            .returning()
            .get()
        return row.id
    }

    /**
     * 运行收尾：落库最终状态与运行数据袋
     *
     * @param session 运行会话
     * @param outcome 运行结果
     */
    private finish(session: RunSession, outcome: RunOutcome): void {
        this.sessions.delete(session.runId)
        const currentNodeRunId = session.context.getNodeRunId()
        // 中止或失败时，未完成的当前节点标记为跳过
        if (outcome !== 'success' && currentNodeRunId) {
            db.update(nodeRuns)
                .set({ status: 'skipped', left_at: sql`(datetime('now','localtime'))` })
                .where(and(eq(nodeRuns.id, currentNodeRunId), eq(nodeRuns.status, 'running')))
                .run()
        }
        db.update(flowRuns)
            .set({
                status: outcome,
                context: JSON.stringify(session.context.snapshot()),
                finished_at: sql`(datetime('now','localtime'))`
            })
            .where(eq(flowRuns.id, session.runId))
            .run()
        session.context.log('info', `运行结束：${outcome}`)
    }

    /**
     * 写运行日志（落库 + 主进程日志）
     *
     * @param runId 运行实例 ID
     * @param entry 日志条目
     */
    private writeRunLog(runId: number, entry: RunLogEntry): void {
        db.insert(runLogs)
            .values({
                run_id: runId,
                node_run_id: entry.nodeRunId,
                plugin_key: entry.pluginKey ?? 'engine',
                level: entry.level,
                message: entry.message
            })
            .run()
        if (entry.level === 'error') {
            logger.error(`[流程运行:${runId}] ${entry.message}`)
        } else {
            logger.info(`[流程运行:${runId}] ${entry.message}`)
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

/** 全局流程引擎单例 */
export const flowEngine = new FlowEngine(pluginManager)

/**
 * 提取异常信息
 *
 * @param error 异常
 * @returns 异常信息字符串
 */
function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}
