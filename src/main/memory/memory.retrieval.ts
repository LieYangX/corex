/**
 * AI 记忆检索管线：多路召回 → RRF 融合 → 记忆加权重排
 *
 *   final_score = rrf_fused(向量路, 关键词路) × w_importance × w_decay × w_recency
 *
 * 衰减 / 活跃只对候选集重排，不做全表扫描（性能与 kb 检索一致）；
 * 命中带 scoreBreakdown 得分分解，调参 / 排查「为什么排前面」一眼可查。
 */

import type Database from 'better-sqlite3'
import type { MemoryHit, MemoryType } from '@shared/types'
import {
    findMemoriesByIds,
    searchKeywordLikeMemories,
    searchKeywordMemories,
    searchVectorMemories,
    touchMemoryAccess,
    type MemoryRow
} from './memory.repository'
import type { EmbeddingProvider, MemoryConfig } from './memory.types'

/** 每路召回预取候选数（供 RRF 融合） */
const FUSE_CANDIDATES = 30

/** RRF 融合平滑常数 k（与 kb 同值） */
const RRF_K = 60

/** 关键词路 FTS 触发最小字符数（trigram 需 ≥3 字符，短查询走 LIKE） */
const FTS_MIN_LEN = 3

/** 检索选项 */
export interface RecallOptions {
    /** 返回条数（默认跟随配置，上限 recallTopMax） */
    top?: number
    /** 按类型过滤 */
    type?: MemoryType
    /** 重要度下限 */
    minImportance?: number
    /** 只看某来源对象 */
    sourceId?: string
    /** 项目范围，包含该项目与显式标记为全局的记忆 */
    projectKey?: string
    /** 是否包含已过期（默认否） */
    includeExpired?: boolean
    /** 是否应用时间衰减（定向检索默认关闭） */
    applyDecay?: boolean
    /** 相关度绝对门槛覆盖（缺省用配置 relevanceMin；查证弱匹配时可调低） */
    minRelevance?: number
}

/** 单路候选（融合用） */
interface RawCandidate {
    id: number
    /** 向量路相似度（无 = 0） */
    semantic: number
    /** 关键词路 BM25 分（无 = 0） */
    keyword: number
    /** 在向量路中的排名（1 起，未命中 = 无穷） */
    vecRank: number
    /** 在关键词路中的排名（1 起，未命中 = 无穷） */
    kwRank: number
    /** RRF 融合分（两路倒数排名融合，归一化 0~1） */
    fused: number
}

/**
 * 记忆召回主入口：双路召回 → RRF 融合 → 记忆加权 → 截取 Top-N
 *
 * 召回后按类型 / 重要度 / 来源 / 过期过滤（候选集小，JS 层过滤），
 * 对返回的命中累计访问计数（LRU 遗忘依据）。
 *
 * @param native SQLite 连接
 * @param embedder 嵌入 Provider
 * @param query 查询文本
 * @param opts 检索选项
 * @param config 记忆配置
 * @returns 按最终分降序的命中列表
 */
export async function recallMemories(
    native: Database.Database,
    embedder: EmbeddingProvider,
    query: string,
    opts: RecallOptions,
    config: MemoryConfig
): Promise<MemoryHit[]> {
    const trimmed = query.trim()
    if (!trimmed) {
        return []
    }
    const top = clampTop(opts?.top, config)
    const now = new Date()
    const nowIso = now.toISOString()
    const includeExpired = opts?.includeExpired === true

    // 双路并行召回（向量路语义 + 关键词路精确词）
    const queryVec = await embedder.embed(trimmed)
    const vecCands = searchVectorMemories(
        native,
        Buffer.from(queryVec.buffer, queryVec.byteOffset, queryVec.byteLength),
        FUSE_CANDIDATES,
        nowIso,
        includeExpired,
        opts.projectKey
    )
    const kwCands =
        trimmed.length >= FTS_MIN_LEN
            ? searchKeywordMemories(
                  native,
                  trimmed,
                  FUSE_CANDIDATES,
                  nowIso,
                  includeExpired,
                  opts.projectKey
              )
            : searchKeywordLikeMemories(
                  native,
                  trimmed,
                  FUSE_CANDIDATES,
                  nowIso,
                  includeExpired,
                  opts.projectKey
              )

    // RRF 融合：两路排名合并，归一化到 0~1
    const vecRank = new Map<number, number>()
    vecCands.forEach((cand, index) => vecRank.set(cand.id, index + 1))
    const kwRank = new Map<number, number>()
    kwCands.forEach((cand, index) => kwRank.set(cand.id, index + 1))
    const semanticScore = new Map<number, number>()
    vecCands.forEach((cand) => semanticScore.set(cand.id, cand.score))
    const keywordScore = new Map<number, number>()
    kwCands.forEach((cand) => keywordScore.set(cand.id, cand.bm))

    const ids = new Set<number>([...vecRank.keys(), ...kwRank.keys()])
    const candidates: RawCandidate[] = []
    for (const id of ids) {
        const vr = vecRank.get(id) ?? Number.POSITIVE_INFINITY
        const kr = kwRank.get(id) ?? Number.POSITIVE_INFINITY
        const fused = (1 / (RRF_K + vr) + 1 / (RRF_K + kr)) / (2 / (RRF_K + 1))
        candidates.push({
            id,
            semantic: semanticScore.get(id) ?? 0,
            keyword: keywordScore.get(id) ?? 0,
            vecRank: vr,
            kwRank: kr,
            fused
        })
    }

    // 拉取记忆行并按选项过滤
    const rows = findMemoriesByIds(native, [...ids])
    const byId = new Map(rows.map((row) => [row.id, row]))
    const filtered = candidates.filter((cand) => {
        const row = byId.get(cand.id)
        if (!row) {
            return false
        }
        if (opts?.type && row.type !== opts.type) {
            return false
        }
        if (opts?.minImportance !== undefined && row.importance < opts.minImportance) {
            return false
        }
        if (opts?.sourceId && row.source_id !== opts.sourceId) {
            return false
        }
        if (!includeExpired && row.expires_at && row.expires_at < nowIso) {
            return false
        }
        return true
    })

    // 记忆加权重排：重要度 × 时间衰减 × 近期活跃
    // relevance = 跨查询可比的绝对相关度（向量余弦；关键词命中取固定证据分），
    // 与 final（含重要度 / 衰减的业务加权分，只用于排序）分离——
    // 否则分数被压缩到 0.2~0.5 区间，既看不出区分度也没法按相关度截断
    const scored = filtered
        .map((cand) => {
            const row = byId.get(cand.id) as MemoryRow
            const importance = row.importance / 10
            const decay = computeDecay(row, now, opts?.applyDecay !== false, config)
            const recency = computeRecency(row, now, config)
            const relevance = computeRelevance(cand, config)
            return {
                memory: toMemory(row, nowIso),
                final: cand.fused * importance * decay * recency,
                relevance,
                // 关键词命中（内容确实包含查询）免背景显著性检验
                keywordOnly: cand.semantic <= 0 && Number.isFinite(cand.kwRank),
                scoreBreakdown: {
                    semantic: cand.semantic,
                    keyword: cand.keyword,
                    fused: cand.fused,
                    relevance,
                    importance,
                    decay,
                    recency
                }
            }
        })
        .sort((a, b) => b.final - a.final)

    // 按相关度截断（绝对门槛 + 背景显著性）后再截取 top：
    // 宁可返回 3 条准确，也不用低分候选凑满 top
    const kept = gateByRelevance(scored, {
        relevanceMin: clampRelevance(opts?.minRelevance, config.relevanceMin),
        relevanceMadFactor: config.relevanceMadFactor,
        relevanceMinSamples: config.relevanceMinSamples
    }).slice(0, top)

    // 命中的记忆累计访问计数（LRU 遗忘依据，与召回行为绑定）
    for (const hit of kept) {
        touchMemoryAccess(native, hit.memory.id)
    }
    return kept
}

/**
 * 计算单条候选的相关度（跨查询可比的绝对分）
 *
 * 向量路命中取余弦相似度（0~1，绝对量纲，跨查询可比）；
 * 仅关键词路命中（内容确实包含查询）取固定证据分；
 * 两路皆无（理论上不出现）取 0。
 *
 * @param cand 单路候选（含两路原始分）
 * @param config 记忆配置
 * @returns 相关度（0~1）
 */
function computeRelevance(cand: RawCandidate, config: MemoryConfig): number {
    if (cand.semantic > 0) {
        return Math.min(1, Math.max(0, cand.semantic))
    }
    if (Number.isFinite(cand.kwRank)) {
        return Math.min(1, Math.max(0, config.keywordEvidence))
    }
    return 0
}

/** 可被断层截断的命中（结构最小约束，便于纯函数测试） */
export interface GatedHit {
    /** 相关度（0~1，跨查询可比） */
    relevance: number
    memory: { id: number }
    /** 是否仅由关键词路命中（内容确实包含查询 → 免背景显著性检验） */
    keywordOnly?: boolean
}

/**
 * 相关度断层截断（宁可少而准，不用低分候选凑数）
 *
 * 以「相关度 = 向量余弦」这个绝对量为基准（不用 final：final 含重要度 / 衰减，
 * 量纲被压到 0.2~0.5，既看不出区分度也没法截断）。两条判据：
 *
 * 1. 绝对门槛 relevanceMin：低于即判无关。平坦噪声（问「我是谁」而库里没有
 *    自我介绍，实测整片 0.39~0.44）没有断层可捡，只有绝对门槛能整片砍掉；
 * 2. 背景显著性：泛化查询会把整个候选集背景抬高（实测「数据库连接方式」背景
 *    0.51~0.54），此时绝对门槛失效——要求相关度高出背景 median + k×MAD，
 *    才算与随机记忆有显著差别；候选太少（< relevanceMinSamples）时中位数 / MAD
 *    不可靠，只用绝对门槛；
 * 3. 关键词命中免检：内容确实包含查询原文，本身就是强证据。
 *
 * @param hits 命中（保持入参顺序返回）
 * @param config 记忆配置（relevanceMin / relevanceMadFactor / relevanceMinSamples）
 * @returns 截断后的命中
 */
export function gateByRelevance<T extends GatedHit>(
    hits: T[],
    config: Pick<MemoryConfig, 'relevanceMin' | 'relevanceMadFactor' | 'relevanceMinSamples'>
): T[] {
    if (!hits.length) {
        return []
    }
    const backgroundFloor =
        hits.length >= config.relevanceMinSamples
            ? backgroundSignificanceFloor(
                  hits.map((hit) => hit.relevance),
                  config.relevanceMadFactor
              )
            : 0
    const floor = Math.max(config.relevanceMin, backgroundFloor)
    return hits.filter(
        (hit) =>
            hit.relevance >= floor ||
            (hit.keywordOnly === true && hit.relevance >= config.relevanceMin)
    )
}

/**
 * 计算「显著高于背景」的相关度门槛（中位数 + 倍数 × MAD，稳健统计，抗离群）
 *
 * MAD（中位数绝对偏差）比标准差稳健：少数真相关命中不会把背景估高，
 * 从而避免「越相关越难通过」的自指问题。
 *
 * @param values 候选相关度
 * @param factor 倍数（2 表示显著高于背景）
 * @returns 背景门槛
 */
function backgroundSignificanceFloor(values: number[], factor: number): number {
    const center = median(values)
    const deviation = median(values.map((value) => Math.abs(value - center))) * 1.4826
    // MAD 为 0（相关度高度一致）时退回中位数本身：任何高于背景的都会通过
    return center + factor * (deviation || 0)
}

/**
 * 中位数（偶数个取中间两值均值）
 *
 * @param values 数值列表
 * @returns 中位数
 */
function median(values: number[]): number {
    const sorted = [...values].sort((a, b) => a - b)
    const mid = Math.floor(sorted.length / 2)
    if (!sorted.length) {
        return 0
    }
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/**
 * 计算时间衰减因子（0~1）
 *
 * 永久记忆：指数衰减 exp(-ln2 · 天数 / 半衰期)；临时记忆：线性衰减 1 - 已过时长/ttl。
 *
 * @param row 记忆行
 * @param now 当前时间
 * @param applyDecay 是否应用衰减
 * @param config 记忆配置
 * @returns 衰减因子
 */
function computeDecay(
    row: MemoryRow,
    now: Date,
    applyDecay: boolean,
    config: MemoryConfig
): number {
    if (!applyDecay) {
        return 1
    }
    const created = new Date(row.created_at)
    const days = Math.max(0, (now.getTime() - created.getTime()) / 86_400_000)
    if (row.expires_at && row.ttl_hours) {
        const elapsedRatio = Math.min(1, days / (row.ttl_hours / 24))
        return Math.max(0, 1 - elapsedRatio)
    }
    return Math.exp((-Math.log(2) * days) / config.halfLifeDays)
}

/**
 * 计算近期活跃加成（≥1，模拟「最近常想起的」加分）
 *
 * @param row 记忆行
 * @param now 当前时间
 * @param config 记忆配置
 * @returns 加成因子
 */
function computeRecency(row: MemoryRow, now: Date, config: MemoryConfig): number {
    if (!row.last_access_at) {
        return 1
    }
    const days = Math.max(0, (now.getTime() - new Date(row.last_access_at).getTime()) / 86_400_000)
    const factor = Math.max(0, 1 - days / config.recencyWindowDays)
    return 1 + config.recencyBoost * factor
}

/**
 * 行转对外记忆对象（补 expired 标记）
 *
 * @param row 记忆行
 * @param nowIso 当前时间（ISO 字符串）
 * @returns 记忆对象
 */
export function toMemory(row: MemoryRow, nowIso: string): MemoryHit['memory'] {
    return {
        id: row.id,
        type: row.type as MemoryType,
        content: row.content,
        importance: row.importance,
        ttl_hours: row.ttl_hours,
        expires_at: row.expires_at,
        source: row.source as MemoryHit['memory']['source'],
        source_id: row.source_id,
        link_path: row.link_path,
        project_key: row.project_key,
        access_count: row.access_count,
        last_access_at: row.last_access_at,
        status: row.status as MemoryHit['memory']['status'],
        expired: row.expires_at !== null && row.expires_at < nowIso,
        created_at: row.created_at,
        updated_at: row.updated_at
    }
}

/**
 * 归一化返回条数到合法区间
 *
 * @param top 请求条数
 * @param config 记忆配置
 * @returns 限制后的条数
 */
function clampTop(top: number | undefined, config: MemoryConfig): number {
    if (top === undefined || !Number.isFinite(top)) {
        return config.recallTopDefault
    }
    return Math.max(1, Math.min(config.recallTopMax, Math.floor(top)))
}

/**
 * 归一化相关度门槛（越界回退配置值，保证 0~1）
 *
 * @param value 请求门槛（可空）
 * @param fallback 配置门槛
 * @returns 生效门槛
 */
function clampRelevance(value: number | undefined, fallback: number): number {
    if (value === undefined || !Number.isFinite(value)) {
        return fallback
    }
    return Math.max(0, Math.min(1, value))
}
