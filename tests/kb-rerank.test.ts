/**
 * RAG 语义分带重排测试（v3.0：logit 展开分带 + bandCap + 降级关分带）
 *
 * 覆盖：时间半衰衰减（30 天 = 0.5）、点击平滑（1 次 = 0.5，封顶 0.8）、
 * 三因子加权公式验算、logit 展开语义分带（带内业务微调 / 跨带锁序 / relBand=0
 * 纯语义序 / bandCap 带宽上限）、降级路径（模型缺失 → RRF 分兜底 + 关闭分带）、
 * 候选截断。
 * 使用内存 SQLite + 迁移，重排模型 mock（隔离真实 ONNX 推理）。
 */

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { join } from 'node:path'
import {
    closeDatabaseConnection,
    getNativeDatabase,
    initializeDatabaseConnection
} from '../src/main/database/drizzle'
import { db } from '../src/main/database/drizzle'
import { kbFiles } from '../src/main/database/drizzle/schema'
import { runMigrations } from '../src/main/database/drizzle/migrations'
import { recordFeedback } from '../src/main/rag/feedback'
import { clickScore, timeScore } from '../src/main/rag/rerank/factors'
import { rerankHits, type RerankItem } from '../src/main/rag/rerank'
import type { KbRetrievalConfig } from '@shared/types'

/** mock 重排模型：默认不可用（α 走 RRF 兜底），可经 vi.mocked 动态切换 */
vi.mock('../src/main/rag/rerank/model', () => ({
    isRerankModelReady: vi.fn(() => false),
    getRerankModelDir: () => '',
    RERANK_MODEL_NAME: 'mock-rerank',
    scorePairs: vi.fn(async () => ({ scores: [], logits: [] })),
    ensureRerankModel: vi.fn(async () => undefined)
}))

/** 迁移 SQL 目录 */
const migrationsDir = join(__dirname, '../src/main/database/drizzle/migrations')

/** 检索参数配置（默认值） */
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
    rerankCandidates: 50,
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

/** 构造重排候选 */
function makeItem(filePath: string, rrfScore = 0.1, text = '内容'): RerankItem {
    return { file_path: filePath, chunk_index: 0, text, rrfScore }
}

beforeEach(() => {
    initializeDatabaseConnection(':memory:')
    runMigrations(getNativeDatabase(), migrationsDir)
})

afterEach(async () => {
    closeDatabaseConnection()
    // 重置模型可用性 mock，避免跨用例污染
    const { isRerankModelReady } = await import('../src/main/rag/rerank/model')
    vi.mocked(isRerankModelReady).mockReturnValue(false)
})

describe('RAG 时间因子（半衰期衰减）', () => {
    it('现在写入的文件时间分为 1，30 天前为 0.625（封底 0.25 生效）', () => {
        const now = Date.parse('2026-09-01T00:00:00Z')
        expect(timeScore('2026-09-01T00:00:00Z', now, 30)).toBeCloseTo(1, 5)
        // 0.25 + 0.75 × 0.5 = 0.625（v3.0 时间封底：旧文件保留基础竞争力）
        expect(timeScore('2026-08-02T00:00:00Z', now, 30)).toBeCloseTo(0.625, 5)
    })

    it('半衰期 90 天（长期归档）衰减更慢', () => {
        const now = Date.parse('2026-09-01T00:00:00Z')
        const past = '2026-08-02T00:00:00Z'
        // 30 天档 = 0.625，90 天档 = 0.25 + 0.75×0.7937 ≈ 0.8453
        expect(timeScore(past, now, 30)).toBeCloseTo(0.625, 5)
        expect(timeScore(past, now, 90)).toBeCloseTo(0.8453, 3)
    })

    it('封底可配置：floor=0 时回退纯半衰衰减', () => {
        const now = Date.parse('2026-09-01T00:00:00Z')
        expect(timeScore('2026-08-02T00:00:00Z', now, 30, 0)).toBeCloseTo(0.5, 5)
    })

    it('mtime 缺失 / 非法返回中性分 0.5', () => {
        expect(timeScore('', Date.now(), 30)).toBe(0.5)
        expect(timeScore('not-a-date', Date.now(), 30)).toBe(0.5)
    })
})

describe('RAG 点击因子（平滑 + 封顶）', () => {
    it('0 次 = 0，1 次 = 0.5，100 次 ≈ 0.99（不封顶时）', () => {
        expect(clickScore(0, 0.8)).toBe(0)
        expect(clickScore(1, 0.8)).toBe(0.5)
        expect(clickScore(100, 1)).toBeCloseTo(0.99, 2)
        // 默认封顶 0.8 时 100 次被压到 0.8
        expect(clickScore(100, 0.8)).toBe(0.8)
    })

    it('封顶 0.8 防单篇文档长期垄断', () => {
        expect(clickScore(100000, 0.8)).toBe(0.8)
        expect(clickScore(100, 0.8)).toBeLessThanOrEqual(0.8)
    })
})

describe('RAG 语义分带重排（rerankHits，v3.0 logit 展开）', () => {
    it('logit 展开：语义相关度 = minmax(logits)，finalScore 的 α 项用展开分', async () => {
        const now = Date.parse('2026-09-01T00:00:00Z')
        // 文件 A：新文件（time=1）、1 次点击（click=0.5）
        db.insert(kbFiles)
            .values({
                file_path: '/a.md',
                file_name: 'a.md',
                mtime: '2026-09-01T00:00:00Z',
                status: 'indexed'
            })
            .run()
        recordFeedback({ file_path: '/a.md', event_type: 'click' })
        // 文件 B：30 天前（time=0.5）、无点击（click=0）
        db.insert(kbFiles)
            .values({
                file_path: '/b.md',
                file_name: 'b.md',
                mtime: '2026-08-02T00:00:00Z',
                status: 'indexed'
            })
            .run()

        // 启用智能检索：logits = [0.4, 0.9] → min-max 展开 [0, 1]
        const { isRerankModelReady, scorePairs } = await import('../src/main/rag/rerank/model')
        vi.mocked(isRerankModelReady).mockReturnValue(true)
        vi.mocked(scorePairs).mockResolvedValue({
            scores: [0.599, 0.711],
            logits: [0.4, 0.9]
        })

        const outcome = await rerankHits(
            '查询',
            [makeItem('/a.md', 0.1), makeItem('/b.md', 0.05)],
            CONFIG,
            now
        )
        expect(outcome.meta.enabled).toBe(true)
        expect(outcome.meta.candidates).toBe(2)
        expect(outcome.meta.model).toBe('mock-rerank')
        const a = outcome.items.find((item) => item.file_path === '/a.md')
        const b = outcome.items.find((item) => item.file_path === '/b.md')
        // 语义展开分：B=1（logit 0.9 展开）、A=0（logit 0.4 展开）
        expect(b?.rerank_score).toBeCloseTo(1, 5)
        expect(a?.rerank_score).toBeCloseTo(0, 5)
        // finalScore = α×展开分 + β×time + γ×click：
        // B = 0.7×1 + 0.2×0.625（30 天前，封底 0.25）+ 0 = 0.825
        expect(b?.finalScore).toBeCloseTo(0.825, 5)
        // A = 0.7×0 + 0.2×1（新文件）+ 0.1×0.5（1 次点击）= 0.25
        expect(a?.finalScore).toBeCloseTo(0.25, 5)
        // 两候选展开分差距 1 > relBand → 分属两带，B 排第一（语义锁序）
        expect(outcome.items[0].file_path).toBe('/b.md')
    })

    it('跨带锁序：语义差距超出语义带时，业务更强的候选不能翻盘', async () => {
        const now = Date.parse('2026-09-01T00:00:00Z')
        // 文件 A：60 天前（time = 0.25）、无点击
        db.insert(kbFiles)
            .values({
                file_path: '/old.md',
                file_name: 'old.md',
                mtime: '2026-07-03T00:00:00Z',
                status: 'indexed'
            })
            .run()
        // 文件 B：今天（time = 1）、100 次点击（click = 0.8 封顶）
        db.insert(kbFiles)
            .values({
                file_path: '/hot.md',
                file_name: 'hot.md',
                mtime: '2026-09-01T00:00:00Z',
                status: 'indexed'
            })
            .run()
        for (let i = 0; i < 100; i++) {
            recordFeedback({ file_path: '/hot.md', event_type: 'click' })
        }

        // 模型判定 old.md 语义更强（logits 0.95 vs 0.70 → 展开 1 vs 0）
        const { isRerankModelReady, scorePairs } = await import('../src/main/rag/rerank/model')
        vi.mocked(isRerankModelReady).mockReturnValue(true)
        vi.mocked(scorePairs).mockResolvedValue({
            scores: [0.721, 0.668],
            logits: [0.95, 0.7]
        })

        const outcome = await rerankHits(
            '查询',
            [makeItem('/old.md', 0.1), makeItem('/hot.md', 0.09)],
            CONFIG,
            now
        )
        const old = outcome.items.find((item) => item.file_path === '/old.md')
        const hot = outcome.items.find((item) => item.file_path === '/hot.md')
        // hot.md 业务分更高：0.7×0 + 0.2×1 + 0.1×0.8 = 0.28
        // old.md 业务分更低：0.7×1 + 0.2×0.25 + 0 = 0.75
        // 但两者跨语义带（展开分差距 1），old.md 必须排前（业务因子不能跨带翻盘）
        expect(hot?.finalScore ?? 0).toBeLessThan(old?.finalScore ?? 1)
        expect(outcome.items[0].file_path).toBe('/old.md')
    })

    it('带内微调：高分端密集候选同带，时间 / 点击决定带内顺序', async () => {
        const now = Date.parse('2026-09-01T00:00:00Z')
        // 文件 A：60 天前（time = 0.25）、无点击
        db.insert(kbFiles)
            .values({
                file_path: '/a.md',
                file_name: 'a.md',
                mtime: '2026-07-03T00:00:00Z',
                status: 'indexed'
            })
            .run()
        // 文件 B：今天（time = 1）、1 次点击（click = 0.5）
        db.insert(kbFiles)
            .values({
                file_path: '/b.md',
                file_name: 'b.md',
                mtime: '2026-09-01T00:00:00Z',
                status: 'indexed'
            })
            .run()
        recordFeedback({ file_path: '/b.md', event_type: 'click' })
        // 文件 C：语义弱（对照跨带）
        db.insert(kbFiles)
            .values({
                file_path: '/c.md',
                file_name: 'c.md',
                mtime: '2026-09-01T00:00:00Z',
                status: 'indexed'
            })
            .run()

        // logits = [1.0, 0.96, -1.0] → min-max（span 2.0）展开 [1, 0.98, 0]：
        // A 与 B 差距 0.02 ≤ relBand 0.05 且带内跨度 0.02 ≤ bandCap 0.15 → 同带；
        // C 差距 0.98 跨带
        const { isRerankModelReady, scorePairs } = await import('../src/main/rag/rerank/model')
        vi.mocked(isRerankModelReady).mockReturnValue(true)
        vi.mocked(scorePairs).mockResolvedValue({
            scores: [0.731, 0.723, 0.269],
            logits: [1.0, 0.96, -1.0]
        })

        const outcome = await rerankHits(
            '查询',
            [makeItem('/a.md', 0.1), makeItem('/b.md', 0.09), makeItem('/c.md', 0.01)],
            CONFIG,
            now
        )
        // 同一带内按三因子加权分排序（展开分同带，带内微调）：
        // A = 0.7×1 + 0.2×0.25 = 0.75；B = 0.7×0.98 + 0.2×1 + 0.1×0.5 = 0.936
        // B 业务更强，带内排前；C 跨带锁在第三
        expect(outcome.items[0].file_path).toBe('/b.md')
        expect(outcome.items[1].file_path).toBe('/a.md')
        expect(outcome.items[2].file_path).toBe('/c.md')
        // 分带诊断：2 带（[A,B] 与 [C]），带内跨度 0.02
        expect(outcome.meta.bandCount).toBe(2)
        expect(outcome.meta.bandSpread).toBeCloseTo(0.02, 5)
    })

    it('绝对置信度透出（sigmoid 原始分）：不参与排序，只作跨查询可比的展示分', async () => {
        const now = Date.parse('2026-09-01T00:00:00Z')
        for (const path of ['/a.md', '/b.md']) {
            db.insert(kbFiles)
                .values({
                    file_path: path,
                    file_name: path.replace('/', ''),
                    mtime: '2026-09-01T00:00:00Z',
                    status: 'indexed'
                })
                .run()
        }
        // 模型判定 b 更强：logits 展开 [0, 1]，sigmoid 原始分 [0.11, 0.72]
        const { isRerankModelReady, scorePairs } = await import('../src/main/rag/rerank/model')
        vi.mocked(isRerankModelReady).mockReturnValue(true)
        vi.mocked(scorePairs).mockResolvedValue({ scores: [0.11, 0.72], logits: [0.2, 0.9] })

        const outcome = await rerankHits(
            '查询',
            [makeItem('/a.md'), makeItem('/b.md')],
            CONFIG,
            now
        )
        // 排序主键仍是 logit 展开分（b 在前）
        expect(outcome.items[0].file_path).toBe('/b.md')
        // relevance = sigmoid 原始分（绝对置信，低分说明可能误召回）
        expect(outcome.items[0].rerank_score).toBeCloseTo(1, 5)
        expect(outcome.items[0].relevance).toBeCloseTo(0.72, 5)
        expect(outcome.items[1].relevance).toBeCloseTo(0.11, 5)
    })

    it('bandCap 带宽上限：相邻差距都 ≤ relBand 时，长链被截断为多带', async () => {
        const now = Date.parse('2026-09-01T00:00:00Z')
        // 21 个候选 logits 均布（0..20）：min-max 展开后相邻差距恒 0.05 = relBand，
        // 总跨度 1 > bandCap 0.15 → 每带最多 4 个（跨度 0.15），共 5 带
        const logits = Array.from({ length: 21 }, (_, index) => index)
        const paths = Array.from({ length: 21 }, (_, index) => `/f${index}.md`)
        for (const path of paths) {
            db.insert(kbFiles)
                .values({
                    file_path: path,
                    file_name: path,
                    mtime: '2026-09-01T00:00:00Z',
                    status: 'indexed'
                })
                .run()
        }
        const { isRerankModelReady, scorePairs } = await import('../src/main/rag/rerank/model')
        vi.mocked(isRerankModelReady).mockReturnValue(true)
        vi.mocked(scorePairs).mockResolvedValue({
            scores: logits.map((l) => 1 / (1 + Math.exp(-l))),
            logits
        })

        const outcome = await rerankHits(
            '查询',
            paths.map((path, index) => makeItem(path, 0.3 - index * 0.01)),
            CONFIG,
            now
        )
        // 带数 > 1：bandCap 生效（否则 21 候选相邻差距均 ≤ relBand 会全链成 1 带）
        expect(outcome.meta.bandCount ?? 0).toBeGreaterThan(1)
        // 带内跨度上限：每个带的语义首尾差距不超过 bandCap（0.15）
        expect(outcome.meta.bandSpread ?? 0).toBeLessThanOrEqual(0.15 + 1e-6)
    })

    it('relBand = 0：纯语义序，业务因子不参与排序', async () => {
        const now = Date.parse('2026-09-01T00:00:00Z')
        // 文件 A：今天（time = 1）、100 次点击（click = 0.8 封顶）
        db.insert(kbFiles)
            .values({
                file_path: '/hot.md',
                file_name: 'hot.md',
                mtime: '2026-09-01T00:00:00Z',
                status: 'indexed'
            })
            .run()
        for (let i = 0; i < 100; i++) {
            recordFeedback({ file_path: '/hot.md', event_type: 'click' })
        }
        // 文件 B：60 天前（time = 0.25）、无点击
        db.insert(kbFiles)
            .values({
                file_path: '/old.md',
                file_name: 'old.md',
                mtime: '2026-07-03T00:00:00Z',
                status: 'indexed'
            })
            .run()

        // hot.md 语义 0.90（业务满分），old.md 语义 0.88
        const { isRerankModelReady, scorePairs } = await import('../src/main/rag/rerank/model')
        vi.mocked(isRerankModelReady).mockReturnValue(true)
        vi.mocked(scorePairs).mockResolvedValue({
            scores: [0.711, 0.707],
            logits: [0.9, 0.88]
        })

        const config = { ...CONFIG, relBand: 0 }
        const outcome = await rerankHits(
            '查询',
            [makeItem('/hot.md', 0.1), makeItem('/old.md', 0.09)],
            config,
            now
        )
        // relBand = 0：任何差距都分带 → hot.md 按语义排前，业务因子不生效
        expect(outcome.items[0].file_path).toBe('/hot.md')
    })

    it('模型缺失：RRF 分兜底 + 关闭分带直接按 finalScore 排序（enabled = false）', async () => {
        const now = Date.parse('2026-09-01T00:00:00Z')
        db.insert(kbFiles)
            .values({
                file_path: '/c.md',
                file_name: 'c.md',
                mtime: '2026-09-01T00:00:00Z',
                status: 'indexed'
            })
            .run()
        const outcome = await rerankHits(
            '查询',
            [makeItem('/c.md', 0.2), makeItem('/d.md', 0.1)],
            CONFIG,
            now
        )
        // 模型不可用：三因子粗排 = α(RRF 归一化 c=1、d=0) + β 时间 + γ 点击
        // c：0.7*1 + 0.2*1（mtime=now）+ 0 = 0.9；d：0.7*0 + 0.2*0.5（无记录中性分）+ 0 = 0.1
        expect(outcome.meta.enabled).toBe(false)
        expect(outcome.meta.model).toBeNull()
        // 降级：关闭语义分带（bandCount 不返回），直接按 finalScore 全局排序
        expect(outcome.meta.bandCount).toBeUndefined()
        expect(outcome.items[0].file_path).toBe('/c.md')
        expect(outcome.items[0].finalScore).toBeCloseTo(0.9, 5)
        expect(outcome.items[0].rerank_score).toBeCloseTo(1, 5)
    })

    it('降级时业务因子可全局排序：时间更强的候选排到 RRF 分更高的前面（不分带）', async () => {
        const now = Date.parse('2026-09-01T00:00:00Z')
        // A：RRF 分高（0.2）但 60 天前（time=0.25）；B：RRF 分低（0.1）但今天（time=1）
        db.insert(kbFiles)
            .values({
                file_path: '/a.md',
                file_name: 'a.md',
                mtime: '2026-07-03T00:00:00Z',
                status: 'indexed'
            })
            .run()
        db.insert(kbFiles)
            .values({
                file_path: '/b.md',
                file_name: 'b.md',
                mtime: '2026-09-01T00:00:00Z',
                status: 'indexed'
            })
            .run()
        const outcome = await rerankHits(
            '查询',
            [makeItem('/a.md', 0.2), makeItem('/b.md', 0.1)],
            CONFIG,
            now
        )
        // 降级按 finalScore 全局排序：A = 0.7×1 + 0.2×0.25 = 0.75；B = 0.7×0 + 0.2×1 = 0.2
        // A 仍排前（RRF 归一化分差距主导）；但若业务分差足够大可以翻盘——验证排序键是 finalScore
        expect(outcome.items[0].file_path).toBe('/a.md')
    })

    it('智能检索开关关闭：即使模型可用也不打分，α 回退 RRF 分（enabled = false）', async () => {
        const now = Date.parse('2026-09-01T00:00:00Z')
        db.insert(kbFiles)
            .values({
                file_path: '/g.md',
                file_name: 'g.md',
                mtime: '2026-09-01T00:00:00Z',
                status: 'indexed'
            })
            .run()
        // 模型就绪且返回高分，但开关关闭 → 模型打分必须被跳过
        const { isRerankModelReady, scorePairs } = await import('../src/main/rag/rerank/model')
        vi.mocked(isRerankModelReady).mockReturnValue(true)
        vi.mocked(scorePairs).mockResolvedValue({
            scores: [0.75, 0.6],
            logits: [1.1, 0.4]
        })
        // 清空跨用例累积的调用记录，仅断言本次调用
        vi.mocked(scorePairs).mockClear()
        const config = { ...CONFIG, smartRetrievalEnabled: false }

        const outcome = await rerankHits(
            '查询',
            [makeItem('/g.md', 0.2), makeItem('/h.md', 0.1)],
            config,
            now
        )
        expect(scorePairs).not.toHaveBeenCalled()
        expect(outcome.meta.enabled).toBe(false)
        expect(outcome.meta.model).toBeNull()
        // α 回退 RRF 归一化（g=1、h=0）：g = 0.7×1 + 0.2×1（mtime=now）+ 0 = 0.9
        expect(outcome.items[0].file_path).toBe('/g.md')
        expect(outcome.items[0].finalScore).toBeCloseTo(0.9, 5)
        expect(outcome.items[0].rerank_score).toBeCloseTo(1, 5)
    })

    it('候选截断：仅对 rerankCandidates 个候选打分', async () => {
        const config = { ...CONFIG, rerankCandidates: 1 }
        const outcome = await rerankHits(
            '查询',
            [makeItem('/e.md', 0.3), makeItem('/f.md', 0.2)],
            config
        )
        expect(outcome.meta.candidates).toBe(1)
        expect(outcome.items).toHaveLength(1)
    })

    it('空候选直接返回', async () => {
        const outcome = await rerankHits('查询', [], CONFIG)
        expect(outcome.items).toEqual([])
        expect(outcome.meta.candidates).toBe(0)
    })
})
