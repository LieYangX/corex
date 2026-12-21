/**
 * RAG 学习式融合测试（v3.0：W-RRF 加权 + 对称化 + 跨查询取 max 去重 + 质量门）
 *
 * 覆盖：W-RRF 权重（向量 1.0 / 关键词 0.85 影响融合分）、双路候选数对称化截断、
 * 跨查询取 max（同一证据不重复计数 / 改写独有命中仍有效）、关键词质量门
 * （term 数门 + BM25 分位门）。
 */

import { describe, expect, it } from 'vitest'
import { fuseByRrf, fuseQueries } from '../src/main/rag/search/rrf'
import { applyQualityGate, extractTerms } from '../src/main/rag/search/keyword'
import type { KeywordHit } from '../src/main/rag/search/types'
import type { KbRetrievalConfig } from '@shared/types'

/** 检索参数配置（keyword 测试用） */
const CONFIG: KbRetrievalConfig = {
    rewriteTriggerLen: 10,
    rewriteOralThreshold: 25,
    rewriteSimilarityMin: 0.55,
    vectorSimilarityMin: 0.5,
    rrfK: 60,
    rrfTopN: 50,
    halfLifeDays: 30,
    weights: { model: 0.7, time: 0.2, click: 0.1 },
    clickCap: 0.8,
    rerankCandidates: 20,
    rerankTimeoutMs: 3000,
    relBand: 0.05,
    bandCap: 0.15,
    smartRetrievalEnabled: true,
    rewriteTimeoutMs: 3000,
    chunkSize: 400,
    chunkOverlap: 80,
    parentMaxLen: 4000,
    keywordQualityGate: 2,
    keywordBM25Quantile: 0.25,
    fuseWeights: { vector: 1.0, keyword: 0.85 },
    rewriteLazyThreshold: 10,
    timeFloor: 0.25,
    clickHalfLifeDays: 90,
    dwellPositiveMs: 10000,
    semanticCacheThreshold: 0.95,
    semanticCacheMax: 200,
    kwQueryStyle: 'both',
    cache: { ttlSeconds: 900, maxEntries: 2000 }
}

/** 构造向量路命中 */
function vecHit(
    path: string,
    index = 0
): { file_path: string; chunk_index: number; score: number } {
    return { file_path: path, chunk_index: index, score: 0.8 }
}

/** 构造关键词路命中 */
function kwHit(path: string, index = 0, termHits = 1): KeywordHit {
    return { file_path: path, chunk_index: index, bm: -5, termHits }
}

describe('W-RRF 加权融合（fuseByRrf）', () => {
    it('默认权重：双路命中 > 单路命中（向量权重 1.0 主导）', () => {
        const fused = fuseByRrf(
            [vecHit('/v.md'), vecHit('/both.md')],
            [kwHit('/k.md'), kwHit('/both.md')],
            60,
            50
        )
        const byPath = new Map(fused.map((hit) => [hit.file_path, hit]))
        // both.md 双路命中分最高
        expect(fused[0].file_path).toBe('/both.md')
        expect(fused[0].match_type).toBe('both')
        // 向量第 1 名 > 关键词第 1 名（向量权重 1.0 > 关键词 0.85）
        const v = byPath.get('/v.md')?.score ?? 0
        const k = byPath.get('/k.md')?.score ?? 0
        expect(v).toBeGreaterThan(k)
        expect(v).toBeCloseTo(1 / 61, 5)
        expect(k).toBeCloseTo(0.85 / 61, 5)
    })

    it('自定义权重：关键词权重调高后关键词单路分可超向量单路', () => {
        const fused = fuseByRrf([vecHit('/v.md')], [kwHit('/k.md')], 60, 50, {
            vector: 1.0,
            keyword: 1.5
        })
        const v = fused.find((hit) => hit.file_path === '/v.md')?.score ?? 0
        const k = fused.find((hit) => hit.file_path === '/k.md')?.score ?? 0
        expect(k).toBeGreaterThan(v)
    })
})

describe('双路候选数对称化（§8.1）', () => {
    it('关键词路候选数 > 2×向量路且向量路 ≥ 5 时，关键词路截断到 2×向量路', () => {
        const vectorHits = Array.from({ length: 5 }, (_, i) => vecHit(`/v${i}.md`))
        const keywordHits = Array.from({ length: 30 }, (_, i) => kwHit(`/k${i}.md`))
        const fused = fuseByRrf(vectorHits, keywordHits, 60, 50)
        // 关键词路第 6 名（索引 5）之后的候选被截断，不参与融合
        const beyond = fused.find((hit) => hit.file_path === '/k12.md')
        expect(beyond).toBeUndefined()
        // 截断边界内（2×5=10）的关键词候选仍在
        const within = fused.find((hit) => hit.file_path === '/k9.md')
        expect(within).toBeDefined()
    })

    it('向量路不足 5 条时不截断（垃圾位有限，截断无收益）', () => {
        const vectorHits = Array.from({ length: 3 }, (_, i) => vecHit(`/v${i}.md`))
        const keywordHits = Array.from({ length: 20 }, (_, i) => kwHit(`/k${i}.md`))
        const fused = fuseByRrf(vectorHits, keywordHits, 60, 50)
        expect(fused.find((hit) => hit.file_path === '/k19.md')).toBeDefined()
    })
})

describe('跨查询取 max 去重（fuseQueries，D11 修复）', () => {
    it('同一块跨查询取最大贡献，不叠加计数', () => {
        // 块 X 在 q0 排名 1、q1 排名 1（改写查询与原查询语义相似，重叠命中）
        const inputs = [
            {
                hits: [
                    {
                        file_path: '/x.md',
                        chunk_index: 0,
                        score: 0,
                        match_type: 'both',
                        meta_hit: false
                    }
                ],
                weight: 1.0
            },
            {
                hits: [
                    {
                        file_path: '/x.md',
                        chunk_index: 0,
                        score: 0,
                        match_type: 'both',
                        meta_hit: false
                    }
                ],
                weight: 0.85
            }
        ]
        // 手动构造：q0 中 x 排名 1，q1 中 x 排名 1 → 贡献 = max(1/61, 0.85/61) = 1/61
        const fused = fuseQueries(
            inputs.map((input, idx) => ({
                hits: input.hits,
                weight: idx === 0 ? 1.0 : 0.85
            })),
            60,
            50
        )
        const x = fused.find((hit) => hit.file_path === '/x.md')
        expect(x?.score).toBeCloseTo(1 / 61, 5)
    })

    it('改写独有命中（q1 有 q0 无）仍有效', () => {
        const q0Hit = {
            file_path: '/a.md',
            chunk_index: 0,
            score: 0,
            match_type: 'semantic',
            meta_hit: false
        }
        const q1Hit = {
            file_path: '/b.md',
            chunk_index: 0,
            score: 0,
            match_type: 'semantic',
            meta_hit: false
        }
        const fused = fuseQueries(
            [
                { hits: [q0Hit], weight: 1.0 },
                { hits: [q1Hit], weight: 0.85 }
            ],
            60,
            50
        )
        // 两个不同块各自贡献，互不干扰
        expect(fused.find((hit) => hit.file_path === '/a.md')?.score).toBeCloseTo(1 / 61, 5)
        expect(fused.find((hit) => hit.file_path === '/b.md')?.score).toBeCloseTo(0.85 / 61, 5)
    })
})

describe('关键词质量门（D10 修复）', () => {
    it('term 提取：按词边界切分并过滤停用词', () => {
        // 连续中文串按整段提取（无分词库）；「的」等停用词被过滤
        expect(extractTerms('流程引擎 的 用法')).toEqual(['流程引擎', '用法'])
        // 英文 / 数字 / 代码 token 各自成 term
        expect(extractTerms('FTS5 支持 1024 token')).toEqual(['FTS5', '支持', '1024', 'token'])
    })

    it('质量门：命中 term 数 ≥ gate 的候选放行，未达标且分位靠后丢弃', () => {
        // 8 条候选：前 2 条 termHits 达标（3 / 2），其余 termHits 1
        const hits: KeywordHit[] = Array.from({ length: 8 }, (_, i) => ({
            file_path: `/f${i}.md`,
            chunk_index: 0,
            // bm 越小越相关：f0 最相关
            bm: -10 + i,
            termHits: i < 2 ? 3 : 1
        }))
        const kept = applyQualityGate(hits, CONFIG)
        // termHits ≥ 2 的 2 条必放行；其余 termHits=1 的须位于前 25% 分位
        // （8 条 × 0.25 = 前 2 条）→ 前 2 条（bm -10 / -9）经分位门放行
        expect(kept.map((hit) => hit.file_path)).toEqual(['/f0.md', '/f1.md'])
        expect(kept.length).toBeLessThanOrEqual(8)
    })

    it('质量门：BM25 分位门放行高分位内单 term 命中', () => {
        // 4 条候选全部 termHits=1：前 25% 分位（1 条）放行
        const hits: KeywordHit[] = Array.from({ length: 4 }, (_, i) => ({
            file_path: `/g${i}.md`,
            chunk_index: 0,
            bm: -10 + i,
            termHits: 1
        }))
        const kept = applyQualityGate(hits, CONFIG)
        // 前 25% 分位 = 排序后索引 0（bm 最小 = 最相关）
        expect(kept.map((hit) => hit.file_path)).toEqual(['/g0.md'])
    })

    it('质量门截断 ≤ 40 条', () => {
        const hits: KeywordHit[] = Array.from({ length: 60 }, (_, i) => ({
            file_path: `/h${i}.md`,
            chunk_index: 0,
            bm: -i,
            termHits: 1
        }))
        const kept = applyQualityGate(hits, CONFIG)
        expect(kept.length).toBeLessThanOrEqual(40)
    })
})
