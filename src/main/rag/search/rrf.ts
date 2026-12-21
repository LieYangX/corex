/**
 * RAG 检索：加权 RRF 融合（W-RRF，v3.0）
 *
 * score(d) = Σ w_route / (k + rank)，只依赖排名不依赖量纲，无需跨路归一化。
 * v3.0 三点修正：
 * ① 对称化（§8.1）：关键词路候选数 > 2×向量路且向量路 ≥ 5 时，关键词路截断到
 *    2×向量路——RRF 对候选数多的路天然有利，垃圾位让给向量路
 * ② 加权（§8.2）：w 进配置（向量 1.0 / 关键词 0.85），修两路地位不均
 *    （纯 RRF 下关键词 50 条对向量 3 条是 17:1 的噪音比）
 * ③ 跨查询融合取**最大**贡献而非累加（D11）：改写查询与原查询语义相似，
 *    同一块被 q0 / q1 各计一次等于同一证据计两次；改写查询独有命中仍有效
 */

import type { KbMatchType } from '@shared/types'
import type { FusedHit, KeywordHit, VectorHit } from './types'

/** 块定位键（file_path + chunk_index，\0 分隔防路径歧义） */
const key = (filePath: string, chunkIndex: number): string => `${filePath}\0${chunkIndex}`

/** W-RRF 融合权重（默认向量 1.0 / 关键词 0.85） */
export interface FuseWeights {
    vector: number
    keyword: number
}

/** 跨查询融合的单路输入 */
export interface QueryFuseInput {
    vectorHits: VectorHit[]
    keywordHits: KeywordHit[]
    /** 跨查询融合权重（q0 = 1.0，改写查询 < 1） */
    weight: number
}

/**
 * 双路加权 RRF 融合（向量 + 关键词），返回融合后按分数降序的命中
 *
 * 对称化：关键词路候选数远多于向量路时先截断（防止垃圾位稀释向量权重）。
 * 命中来源标记：semantic（仅语义）/ keyword（仅关键词）/ both（双路命中）。
 *
 * @param vectorHits 向量路命中（按相似度降序）
 * @param keywordHits 关键词路命中（按 BM25 降序）
 * @param k RRF 平滑常数
 * @param top 返回条数
 * @param weights W-RRF 融合权重（缺省向量 1.0 / 关键词 0.85）
 * @returns 按融合分降序的命中列表
 */
export function fuseByRrf(
    vectorHits: VectorHit[],
    keywordHits: KeywordHit[],
    k: number,
    top: number,
    weights: FuseWeights = { vector: 1.0, keyword: 0.85 }
): FusedHit[] {
    // ① 对称化：关键词路候选数 > 2×向量路且向量路 ≥ 5 时截断到 2×向量路
    const [vecHits, kwHits] = symmetrize(vectorHits, keywordHits)
    const merged = new Map<
        string,
        { file_path: string; chunk_index: number; vecRank: number; kwRank: number }
    >()
    vecHits.forEach((hit, index) => {
        merged.set(key(hit.file_path, hit.chunk_index), {
            file_path: hit.file_path,
            chunk_index: hit.chunk_index,
            vecRank: index + 1,
            kwRank: 0
        })
    })
    kwHits.forEach((hit, index) => {
        const current = merged.get(key(hit.file_path, hit.chunk_index))
        if (current) {
            current.kwRank = index + 1
        } else {
            merged.set(key(hit.file_path, hit.chunk_index), {
                file_path: hit.file_path,
                chunk_index: hit.chunk_index,
                vecRank: 0,
                kwRank: index + 1
            })
        }
    })

    const results: FusedHit[] = []
    for (const item of merged.values()) {
        let score = 0
        let matchType: KbMatchType = 'keyword'
        if (item.vecRank > 0) {
            // ② W-RRF 加权：向量路权重（默认 1.0）
            score += weights.vector / (k + item.vecRank)
            matchType = item.kwRank > 0 ? 'both' : 'semantic'
        }
        if (item.kwRank > 0) {
            // ② W-RRF 加权：关键词路权重（默认 0.85）
            score += weights.keyword / (k + item.kwRank)
        }
        results.push({
            file_path: item.file_path,
            chunk_index: item.chunk_index,
            score,
            match_type: matchType,
            meta_hit: item.chunk_index < 0
        })
    }
    results.sort((a, b) => b.score - a.score)
    return results.slice(0, top)
}

/**
 * 双路候选数对称化（§8.1，D10 的另一半）
 *
 * RRF 对候选数少的路天然不利（第 N 名的分取决于 N）：向量路阈值过滤后
 * 可能仅 3~5 条，关键词路满额 40~50 条——对称化把关键词路截断到
 * 2×向量路候选数，垃圾位让给向量路。
 *
 * @param vectorHits 向量路候选
 * @param keywordHits 关键词路候选
 * @returns 对称化后的两路候选
 */
function symmetrize(
    vectorHits: VectorHit[],
    keywordHits: KeywordHit[]
): [VectorHit[], KeywordHit[]] {
    const nv = vectorHits.length
    if (keywordHits.length > 2 * nv && nv >= 5) {
        return [vectorHits, keywordHits.slice(0, 2 * nv)]
    }
    return [vectorHits, keywordHits]
}

/**
 * 跨查询融合（取最大贡献，D11 修复）
 *
 * 各查询已在其内部完成双路 RRF（列表按分数降序即排名），此处对每个候选
 * 取跨查询最大贡献 max(w_q / (k + rank)) 而非累加——同一证据只计一次最高分，
 * 改写查询的独有命中（q1 有 q0 无）仍有效，重叠命中不再双重计数。
 *
 * @param inputs 各查询的融合结果与权重
 * @param k RRF 平滑常数
 * @param top 返回条数
 * @returns 跨查询融合后的命中列表
 */
export function fuseQueries(
    inputs: Array<{ hits: FusedHit[]; weight: number }>,
    k: number,
    top: number
): FusedHit[] {
    const merged = new Map<
        string,
        {
            file_path: string
            chunk_index: number
            score: number
            match_type: KbMatchType
            meta_hit: boolean
        }
    >()
    for (const { hits, weight } of inputs) {
        hits.forEach((hit, index) => {
            const rank = index + 1
            const contribution = weight / (k + rank)
            const current = merged.get(key(hit.file_path, hit.chunk_index))
            if (!current) {
                merged.set(key(hit.file_path, hit.chunk_index), {
                    file_path: hit.file_path,
                    chunk_index: hit.chunk_index,
                    score: contribution,
                    match_type: hit.match_type,
                    meta_hit: hit.meta_hit
                })
            } else {
                // 取最大贡献：同一证据跨查询不叠加计数（改写查询的系统性优势消失）
                current.score = Math.max(current.score, contribution)
                // 来源标记取并集：任一查询双路命中即标记 both
                if (current.match_type !== hit.match_type) {
                    current.match_type = 'both'
                }
                if (hit.meta_hit) {
                    current.meta_hit = true
                }
            }
        })
    }
    const results: FusedHit[] = []
    for (const item of merged.values()) {
        results.push({
            file_path: item.file_path,
            chunk_index: item.chunk_index,
            score: item.score,
            match_type: item.match_type,
            meta_hit: item.meta_hit
        })
    }
    results.sort((a, b) => b.score - a.score)
    return results.slice(0, top)
}
