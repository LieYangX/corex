/**
 * RAG 语义分带重排（五步流水线 Step 4 + Step 5）
 *
 * 输入：W-RRF 融合后的 Top 候选。输出：按最终排序降序截取请求 Top。
 *
 *   第 1 步（纯语义打分·智能检索）：bge-reranker-base 交叉编码器对候选逐对打分，
 *   worker 同时返回 sigmoid 展示分与原始 logits；语义相关度 = logit min-max 展开分
 *   （线性空间，避免 sigmoid 顶端压缩导致分带失效——D7 修复）；模型缺失 / 超时 /
 *   开关关闭时回退 RRF 分归一化兜底。业务因子（时间 / 点击）与模型打分并行读取。
 *
 *   第 2 步（三因子加权分）：finalScore = α × 相关度（logit 展开分或 RRF 兜底）
 *                                       + β × Time_Score（时间半衰衰减）
 *                                       + γ × Click_Score（点击平滑 + 封顶）
 *   α = 0.70  β = 0.20  γ = 0.10（α + β + γ = 1，全部可配置）
 *
 *   第 3 步（语义分带重排·最终排序）：按语义展开分降序后，相邻候选差距
 *   ≤ relBand 且带内首尾跨度 ≤ bandCap 划入同一语义带；带内按三因子加权分排序
 *   （业务微调），带间顺序锁定——业务因子只能微调语义等值的候选，不能跨带翻盘。
 *   bandCap（带宽上限）阻止「0.77 → 1.0 链成一个带」（v2.2 链式贪心无上限）。
 *
 *   降级链：智能检索开关关闭 / 模型缺失 / 超时 → 跳过第 1 步打分，相关度回退
 *   RRF 分归一化；降级时**关闭语义分带**（RRF min-max 分顶端压缩，冒充语义分
 *   参与分带必然失效），直接按 finalScore 全局排序，rerank.enabled = false 透出
 *   （UI 显示「未使用智能检索」）。
 */

import { inArray } from 'drizzle-orm'
import { db } from '../../database/drizzle'
import { kbFiles } from '../../database/drizzle/schema'
import { logger } from '../../utils/logger'
import { getDecayClickCounts } from '../feedback'
import { ensureRerankModel, isRerankModelReady, RERANK_MODEL_NAME, scorePairs } from './model'
import { clickScore, timeScore } from './factors'
import type { KbMatchType, KbRerankMeta, KbRetrievalConfig } from '@shared/types'

/** 待重排的候选条目 */
export interface RerankItem {
    file_path: string
    chunk_index: number
    /** 候选块文本（供交叉编码器打分） */
    text: string
    /** W-RRF 融合分（模型降级时的 α 兜底） */
    rrfScore: number
    match_type?: KbMatchType
    meta_hit?: boolean
}

/** 重排后的条目（含三因子分与加权总分） */
export interface RerankedItem extends RerankItem {
    /** 三因子加权总分（带内排序依据；降级时全局排序依据） */
    finalScore: number
    /** 语义展开分（0~1，logit min-max 展开，排序主键；降级时 RRF 分归一化兜底） */
    rerank_score: number
    /** 绝对置信度（0~1，交叉编码器 sigmoid 原始分；模型生效时有值，跨查询可比） */
    relevance?: number
    /** 模型原始 logit（诊断 / 分带展开用，模型降级时为 undefined） */
    rerank_logit?: number
    /** 时间因子分（0~1） */
    time_score: number
    /** 点击因子分（0~1） */
    click_score: number
}

/** 重排结果 */
export interface RerankOutcome {
    items: RerankedItem[]
    meta: KbRerankMeta
}

/**
 * 语义分带重排：纯语义打分 → 业务因子并行 → 带内三因子微调，降序返回
 *
 * 第 1 步（纯语义打分·智能检索）：bge-reranker-base 交叉编码器对候选
 * 逐对打分，语义相关度 = logit min-max 展开分（线性空间分带的前提）；
 * 模型缺失 / 超时 / 开关关闭 → 回退 RRF 分归一化。
 * 业务因子（时间 / 点击）与模型打分并行读取。
 * 第 2 步（三因子加权分）：α 相关度 + β 时间（半衰衰减）+ γ 点击（平滑
 * 封顶）合成 finalScore，作为带内排序依据。
 * 第 3 步（语义分带重排）：按语义展开分降序后，相邻候选差距 ≤ relBand
 * 且带内首尾跨度 ≤ bandCap 划入同一语义带；带内按 finalScore 排序（业务
 * 微调），带间顺序锁定——业务因子只能微调语义等值的候选，不能跨带翻盘。
 * 降级时关闭分带，直接按 finalScore 全局排序。
 *
 * 降级链：智能检索开关关闭 / 模型缺失 / 超时 → 跳过第 1 步打分，
 * 相关度回退 RRF 分归一化（enabled = false，UI 显示「未使用智能检索」）。
 *
 * @param query 检索查询（交叉编码器打分用）
 * @param items RRF 融合后的候选
 * @param config 检索参数配置
 * @param now 当前时间戳（测试可注入）
 * @returns 重排结果（含元信息与分带诊断）
 */
export async function rerankHits(
    query: string,
    items: RerankItem[],
    config: KbRetrievalConfig,
    now: number = Date.now()
): Promise<RerankOutcome> {
    const startedAt = Date.now()
    // 候选截断：仅对 RRF Top rerankCandidates 处理，控制计算量
    const candidates = items.slice(0, config.rerankCandidates)
    if (candidates.length === 0) {
        return { items: [], meta: { enabled: false, model: null, candidates: 0, took_ms: 0 } }
    }

    // 第 1 步：纯语义打分（智能检索）——先发起交叉编码器打分（子进程，秒级），
    // 期间同步读取业务因子（毫秒级）实现并行；开关关闭 / 模型缺失 / 超时跳过打分
    let scoring: Promise<{ scores: number[]; logits: number[] }> | null = null
    if (config.smartRetrievalEnabled !== false && isRerankModelReady()) {
        scoring = (async () => {
            // 预热：fork 子进程并加载模型（279MB，超时不计入打分预算），
            // 打分在子进程内完成（主进程仅转发，不冻结 UI），超时由子进程客户端管理
            await ensureRerankModel()
            return scorePairs(
                query,
                candidates.map((item) => item.text),
                config.rerankTimeoutMs
            )
        })()
    }

    // 业务因子（时间 / 点击）按文件取值（kb_files.mtime 已在库中，无需新表），
    // 与模型打分并行读取；点击因子用 kb_feedback 半衰衰减计数（D15 修复）
    const filePaths = [...new Set(candidates.map((item) => item.file_path))]
    const mtimes = fetchFileMtimes(filePaths)
    const clickCounts = getDecayClickCounts(filePaths, config.clickHalfLifeDays, now)

    // 语义相关度与排序主键：
    // - 模型生效：语义展开分 = logits min-max（线性空间，分带可靠）
    // - 降级：RRF 分 min-max 归一化兜底（不做语义分带，见第 3 步）
    let relevance = minMaxNormalize(candidates.map((item) => item.rrfScore))
    let logits: number[] | null = null
    let confidences: number[] | null = null
    let modelName: string | null = null
    if (scoring) {
        try {
            const result = await scoring
            // logits 为空（模型返回异常）时按降级处理
            if (result.logits.length === result.scores.length && result.logits.length > 0) {
                logits = result.logits
                relevance = minMaxNormalize(result.logits)
                // 绝对置信度（sigmoid 原始分）：跨查询可比，供 UI / MCP 展示与低置信告警，
                // 不参与排序（排序主键仍是展开分 + 三因子），避免候选集归一化把无关命中抬成 1.00
                confidences = result.scores
                modelName = RERANK_MODEL_NAME
            } else {
                logits = null
            }
        } catch (error: unknown) {
            // 模型缺失 / 超时 / 推理失败：相关度回退 RRF 分（错误落日志，便于排查）
            logger.warn(
                `[知识库重排] 模型打分失败，智能检索降级（相关度回退 RRF 分）：${
                    error instanceof Error ? error.message : String(error)
                }`
            )
        }
    }

    // 第 2 步：三因子加权分（α 相关度 + β 时间 + γ 点击），作为带内排序依据
    const alpha = config.weights.model
    const beta = config.weights.time
    const gamma = config.weights.click
    const scored: RerankedItem[] = candidates.map((candidate, index) => {
        const mtime = mtimes.get(candidate.file_path) ?? ''
        const clickCount = clickCounts.get(candidate.file_path) ?? 0
        // 时间封底（D14）：旧文件保留基础竞争力，抑制「整文件变新」副作用
        const timeValue = timeScore(mtime, now, config.halfLifeDays, config.timeFloor)
        const clickValue = clickScore(clickCount, config.clickCap)
        return {
            ...candidate,
            finalScore: alpha * relevance[index] + beta * timeValue + gamma * clickValue,
            rerank_score: relevance[index],
            ...(confidences ? { relevance: clamp01(confidences[index]) } : {}),
            ...(logits ? { rerank_logit: logits[index] } : {}),
            time_score: timeValue,
            click_score: clickValue
        }
    })

    // 第 3 步：语义分带重排（最终排序）
    // 模型生效：logit 展开空间分带——相邻差距 ≤ relBand 且带内首尾跨度 ≤ bandCap
    // 划入同一语义带；带内按 finalScore 微调，带间锁序（业务不能跨带翻盘）。
    // 降级：RRF min-max 分顶端压缩，冒充语义分参与分带必然失效 → 关闭分带，
    // 直接按 finalScore 全局排序（带概念只在模型分下成立）
    const ranked = logits ? bandedRank(scored, config) : sortByFinalScore(scored)

    // 分带诊断（trace 用）：带数与最大带内语义跨度
    const bandCount = logits ? countBands(scored, config) : 0
    const bandSpread = logits ? maxBandSpread(scored, config) : 0

    const meta: KbRerankMeta = {
        enabled: modelName !== null,
        model: modelName,
        candidates: candidates.length,
        took_ms: Date.now() - startedAt,
        ...(logits ? { bandCount, bandSpread } : {})
    }
    return { items: ranked, meta }
}

/**
 * 语义分带排序：按语义展开分降序 → 相邻差距 ≤ relBand 且带内跨度 ≤ bandCap
 * 划入同一带 → 带内按 finalScore 微调，带间锁序
 *
 * @param scored 已打分的候选（含 rerank_score）
 * @param config 检索参数配置（relBand / bandCap）
 * @returns 带间锁序、带内按 finalScore 排序的结果
 */
function bandedRank(scored: RerankedItem[], config: KbRetrievalConfig): RerankedItem[] {
    const sorted = [...scored].sort((a, b) => b.rerank_score - a.rerank_score)
    const ranked: RerankedItem[] = []
    for (const band of partitionBands(sorted, config)) {
        band.sort((a, b) => b.finalScore - a.finalScore)
        ranked.push(...band)
    }
    return ranked
}

/**
 * 降级排序：按三因子加权分全局降序（不分组带）
 *
 * @param scored 已打分的候选
 * @returns 按 finalScore 降序的结果
 */
function sortByFinalScore(scored: RerankedItem[]): RerankedItem[] {
    return [...scored].sort((a, b) => b.finalScore - a.finalScore)
}

/**
 * 统计语义带数量（分带诊断用）
 *
 * @param scored 已打分的候选
 * @param config 检索参数配置
 * @returns 带数（候选少于 2 个时为 1）
 */
function countBands(scored: RerankedItem[], config: KbRetrievalConfig): number {
    return partitionBands(scored, config).length
}

/**
 * 统计最大带内语义跨度（分带诊断用：接近 0 说明带划分正常，接近 1 说明退化）
 *
 * @param scored 已打分的候选
 * @param config 检索参数配置
 * @returns 最大带内首尾跨度（无候选为 0）
 */
function maxBandSpread(scored: RerankedItem[], config: KbRetrievalConfig): number {
    let maxSpread = 0
    for (const band of partitionBands(scored, config)) {
        if (band.length > 0) {
            const spread = band[0].rerank_score - band[band.length - 1].rerank_score
            maxSpread = Math.max(maxSpread, spread)
        }
    }
    return maxSpread
}

/**
 * 语义分带：按语义展开分降序后，相邻差距 ≤ relBand 且带内首尾跨度 ≤ bandCap
 * 划入同一语义带（分带规则唯一来源：排序 / 诊断共用，保证一致）
 *
 * bandCap（带宽上限）阻止链式贪心把高分候选全部链进同一带（v2.2 无上限缺陷）。
 *
 * @param scored 已打分的候选（含 rerank_score）
 * @param config 检索参数配置（relBand / bandCap）
 * @returns 按语义降序的带数组（带内仍按语义降序，未做 finalScore 微调）
 */
function partitionBands(scored: RerankedItem[], config: KbRetrievalConfig): RerankedItem[][] {
    const sorted = [...scored].sort((a, b) => b.rerank_score - a.rerank_score)
    if (sorted.length === 0) {
        return []
    }
    const bandCap = config.bandCap ?? 0.15
    const bands: RerankedItem[][] = []
    let bandStart = 0
    for (let index = 1; index <= sorted.length; index++) {
        // 相邻差距 ≤ relBand（划入同带的必要条件）
        const adjacentClose =
            index < sorted.length &&
            sorted[index - 1].rerank_score - sorted[index].rerank_score <= config.relBand
        // 带内首尾跨度 ≤ bandCap（防止链式贪心把高分候选全部链进同一带）
        const spanWithinCap =
            index < sorted.length &&
            sorted[bandStart].rerank_score - sorted[index].rerank_score <= bandCap
        if (!adjacentClose || !spanWithinCap) {
            bands.push(sorted.slice(bandStart, index))
            bandStart = index
        }
    }
    return bands
}

/**
 * 批量查询候选文件的修改时间（kb_files 表）
 *
 * @param paths 文件路径列表
 * @returns 路径 → mtime（ISO 字符串）
 */
function fetchFileMtimes(paths: string[]): Map<string, string> {
    const result = new Map<string, string>()
    if (paths.length === 0) {
        return result
    }
    try {
        const rows = db
            .select({ file_path: kbFiles.file_path, mtime: kbFiles.mtime })
            .from(kbFiles)
            .where(inArray(kbFiles.file_path, paths))
            .all()
        for (const row of rows) {
            result.set(row.file_path, row.mtime)
        }
    } catch {
        // 读取失败按无 mtime 处理（时间因子取中性分，不阻塞检索）
    }
    return result
}

/**
 * 归一化返回条数到合法区间
 *
 * @param value 原始分数
 * @returns 0~1 区间的分数
 */
function clamp01(value: number): number {
    if (!Number.isFinite(value)) {
        return 0
    }
    return Math.min(1, Math.max(0, value))
}

/**
 * min-max 归一化到 0~1（重排相关度因子）
 *
 * @param values 原始分数数组
 * @returns 归一化数组（全相等时恒 1）
 */
function minMaxNormalize(values: number[]): number[] {
    if (values.length === 0) {
        return []
    }
    const max = Math.max(...values)
    const min = Math.min(...values)
    if (max === min) {
        return values.map(() => 1)
    }
    return values.map((value) => (value - min) / (max - min))
}
