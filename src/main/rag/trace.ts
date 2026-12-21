/**
 * RAG 全链路 trace 收集器（v3.0，D12 修复）
 *
 * 每层耗时 / 召回数 / 过滤数 / 降级原因结构化收集，随检索结果返回
 * （KbSearchResult.trace，traceEnabled 开关控制）+ 日志落盘（可复盘）。
 * 「没有数据不调参」——分带诊断（bandCount / bandSpread）也进 trace。
 */

import { logger } from '../utils/logger'
import type { KbTrace } from '@shared/types'

/** trace 构建器：记录各环节耗时与统计 */
export class TraceBuilder {
    /** 各环节耗时（按开始顺序） */
    private readonly steps: Array<{ name: string; took_ms: number }> = []
    /** 各环节开始时间戳 */
    private readonly starts = new Map<string, number>()
    /** 召回统计 */
    private routes: {
        keyword: number
        vector: number
        keywordFiltered: number
        vectorFiltered: number
    } = {
        keyword: 0,
        vector: 0,
        keywordFiltered: 0,
        vectorFiltered: 0
    }
    /** 降级原因列表 */
    private readonly degraded: string[] = []
    /** 分带诊断（智能检索生效时填充） */
    private fusion?: { bandCount: number; bandSpread: number }

    /**
     * 记录一个环节开始
     *
     * @param name 环节名（cache / rewrite / recall / fuse / rerank / assemble）
     */
    start(name: string): void {
        this.starts.set(name, Date.now())
    }

    /**
     * 记录一个环节结束（自动计算耗时）
     *
     * @param name 环节名（须先 start）
     */
    end(name: string): void {
        const start = this.starts.get(name)
        if (start === undefined) {
            return
        }
        this.steps.push({ name, took_ms: Date.now() - start })
        this.starts.delete(name)
    }

    /**
     * 设置召回统计
     *
     * @param routes 两路召回数（过滤前后）
     */
    setRoutes(routes: {
        keyword: number
        vector: number
        keywordFiltered: number
        vectorFiltered: number
    }): void {
        this.routes = routes
    }

    /**
     * 记录降级原因（非空时 UI 显示黄点）
     *
     * @param reason 降级原因（如 vector-fallback / rerank-timeout）
     */
    degrade(reason: string): void {
        if (!this.degraded.includes(reason)) {
            this.degraded.push(reason)
        }
    }

    /**
     * 设置分带诊断
     *
     * @param bandCount 带数
     * @param bandSpread 最大带内跨度
     */
    setFusion(bandCount: number, bandSpread: number): void {
        this.fusion = { bandCount, bandSpread }
    }

    /**
     * 构建 trace 并落日志
     *
     * @param query 检索查询（日志关联）
     * @returns 完整 trace
     */
    build(query: string): KbTrace {
        const trace: KbTrace = {
            steps: this.steps,
            routes: this.routes,
            ...(this.fusion ? { fusion: this.fusion } : {}),
            degraded: this.degraded
        }
        // 日志落盘：检索详情可复盘（traceEnabled 由调用方控制是否构建）
        const stepsText = this.steps.map((step) => `${step.name}:${step.took_ms}ms`).join(' ')
        const degradeText = this.degraded.length > 0 ? ` 降级[${this.degraded.join(',')}]` : ''
        logger.info(
            `[知识库检索] query="${query}" 召回(k:${this.routes.keyword}/${this.routes.keywordFiltered} ` +
                `v:${this.routes.vector}/${this.routes.vectorFiltered}) ${stepsText}${degradeText}`
        )
        return trace
    }
}
