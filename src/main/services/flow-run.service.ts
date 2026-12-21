/**
 * 流程运行业务服务
 *
 * 运行实例的启动（委托引擎）、停止、查询。
 */

import { asc, desc, eq } from 'drizzle-orm'
import { db } from '../database/drizzle'
import { flowRuns, nodeRuns, runLogs } from '../database/drizzle/schema'
import { flowEngine } from '../flow/engine'
import type { FlowRun, NodeRun, RunDetail, RunLog, StartRunDTO } from '@shared/types'

/**
 * 启动一次流程运行
 *
 * @param data 启动参数
 * @returns 运行实例
 */
export function startRun(data: StartRunDTO): Promise<FlowRun> {
    return flowEngine.start(data.flow_id, data.version_id, data.input)
}

/**
 * 停止运行
 *
 * @param runId 运行实例 ID
 * @returns 是否已请求停止
 */
export function stopRun(runId: number): boolean {
    flowEngine.stop(runId)
    return true
}

/**
 * 删除运行历史（节点记录与日志随运行实例级联删除）
 *
 * @param runId 运行实例 ID
 * @returns 是否删除成功
 */
export function deleteRun(runId: number): boolean {
    const run = db.select().from(flowRuns).where(eq(flowRuns.id, runId)).get()
    if (!run) {
        throw new Error('运行实例不存在')
    }
    db.delete(flowRuns).where(eq(flowRuns.id, runId)).run()
    return true
}

/**
 * 查询全部运行实例（按开始时间倒序）
 *
 * @returns 运行实例列表
 */
export function listRuns(): FlowRun[] {
    return db
        .select()
        .from(flowRuns)
        .orderBy(desc(flowRuns.id))
        .all()
        .map((row) => toRun(row))
}

/**
 * 查询运行详情（实例 + 节点记录 + 日志）
 *
 * @param runId 运行实例 ID
 * @returns 运行详情
 */
export function getRunDetail(runId: number): RunDetail {
    const run = db.select().from(flowRuns).where(eq(flowRuns.id, runId)).get()
    if (!run) {
        throw new Error('运行实例不存在')
    }
    const nodeRows = db
        .select()
        .from(nodeRuns)
        .where(eq(nodeRuns.run_id, runId))
        .orderBy(asc(nodeRuns.id))
        .all()
    const logRows = db
        .select()
        .from(runLogs)
        .where(eq(runLogs.run_id, runId))
        .orderBy(asc(runLogs.id))
        .all()
    const detail = toRun(run)
    // 运行中上下文尚未落库，用引擎内存中的实时快照覆盖，展示实时数据袋
    const liveContext = flowEngine.getLiveContext(runId)
    if (liveContext) {
        detail.context = liveContext
    }
    return {
        run: detail,
        node_runs: nodeRows as NodeRun[],
        logs: logRows as RunLog[]
    }
}

/**
 * 运行行转 DTO（解析 JSON 字段）
 *
 * @param row 运行行
 * @returns 运行 DTO
 */
function toRun(row: (typeof flowRuns)['$inferSelect']): FlowRun {
    return {
        id: row.id,
        flow_id: row.flow_id,
        flow_version_id: row.flow_version_id,
        status: row.status as FlowRun['status'],
        input: JSON.parse(row.input) as Record<string, unknown>,
        context: JSON.parse(row.context) as Record<string, unknown>,
        started_at: row.started_at,
        finished_at: row.finished_at
    }
}
