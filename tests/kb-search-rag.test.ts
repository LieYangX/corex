/**
 * RAG 检索流水线集成测试（searchKb 五步流水线）
 *
 * 覆盖：向量路相似度阈值过滤（宁缺毋滥）、多查询改写融合、rewrite / rerank /
 * cache 元信息透出、结果缓存命中。嵌入引擎 / 改写编排 / 重排模型均 mock，
 * 使用内存 SQLite + 迁移，隔离真实模型推理。
 */

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
    closeDatabaseConnection,
    getNativeDatabase,
    initializeDatabaseConnection
} from '../src/main/database/drizzle'
import { runMigrations } from '../src/main/database/drizzle/migrations'
import { vectorizeFiles } from '../src/main/services/kb.service'
import { searchKb } from '../src/main/rag/search'

/** 临时文件根目录（mock settings.service 的 getFileRoot 指向） */
const hoisted = vi.hoisted(() => ({ root: '' }))

/** mock 文件根目录：指向临时目录 */
vi.mock('../src/main/services/settings.service', () => ({
    getFileRoot: () => hoisted.root
}))

/** mock RAG 检索参数配置：默认值 + 固定指纹 */
vi.mock('../src/main/rag/config', () => {
    const DEFAULT = {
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
    return {
        DEFAULT_KB_RETRIEVAL_CONFIG: DEFAULT,
        getKbRetrievalConfig: () => ({ ...DEFAULT }),
        setKbRetrievalConfig: (config: unknown) => config,
        fingerprintKbRetrievalConfig: () => 'test-fingerprint'
    }
})

/** mock 改写编排：默认不触发改写（可经 mockResolvedValue 动态返回多查询） */
vi.mock('../src/main/rag/rewrite', () => ({
    rewriteQuery: vi.fn(async () => ({
        queries: [],
        source: 'raw',
        model: null,
        took_ms: 0,
        validated: false,
        dropped: 0,
        vectors: new Map()
    })),
    isRewriteModelReady: () => false,
    getRewriteModelDir: () => '',
    REWRITE_QUERY_WEIGHTS: [1.0, 0.85, 0.7]
}))

/** mock 重排模型：不可用（α 走 RRF 分兜底） */
vi.mock('../src/main/rag/rerank/model', () => ({
    isRerankModelReady: () => false,
    getRerankModelDir: () => '',
    RERANK_MODEL_NAME: 'mock-rerank',
    scorePairs: vi.fn(async () => []),
    ensureRerankModel: vi.fn(async () => undefined)
}))

/**
 * mock 嵌入引擎：
 * - 含「正交」→ 与块向量正交（余弦 0，阈值下被过滤）
 * - 含「弱相关」→ 与块向量余弦 ≈ 0.559（介于新默认 0.5 与旧默认 0.65 之间）
 * - 其余 → 与块向量同向（余弦 1）
 */
vi.mock('../src/main/services/kb-embedder', () => {
    const vecOf = (text: string): Float32Array => {
        if (text.includes('正交')) return new Float32Array([0, 1, 0, 0])
        if (text.includes('弱相关')) return new Float32Array([0.559, 0.829, 0, 0])
        return new Float32Array([1, 0, 0, 0])
    }
    return {
        embed: async (text: string) => vecOf(text),
        batchEmbed: async (texts: string[]) => texts.map((text) => vecOf(text)),
        getModelInfo: () => ({ model_name: 'mock-bge', dimension: 4, ready: true, model_path: '' })
    }
})

/** 迁移 SQL 目录 */
const migrationsDir = join(__dirname, '../src/main/database/drizzle/migrations')

/** 写测试文件并向量化 */
async function vectorize(rel: string, content: string): Promise<string> {
    const abs = join(hoisted.root, rel)
    mkdirSync(join(abs, '..'), { recursive: true })
    writeFileSync(abs, content, 'utf-8')
    await vectorizeFiles([abs])
    return abs
}

beforeEach(async () => {
    hoisted.root = mkdtempSync(join(tmpdir(), 'corex-rag-'))
    initializeDatabaseConnection(':memory:')
    runMigrations(getNativeDatabase(), migrationsDir)
})

afterEach(async () => {
    closeDatabaseConnection()
    vi.mocked(await import('../src/main/rag/rewrite').then((m) => m.rewriteQuery)).mockReset()
    if (hoisted.root) {
        rmSync(hoisted.root, { recursive: true, force: true })
        hoisted.root = ''
    }
})

describe('RAG 五步检索流水线', () => {
    it('向量阈值过滤：语义不相关的查询被阈值拦截（宁缺毋滥）', async () => {
        await vectorize('doc.md', '流程引擎的节点与事件绑定说明。')
        // 查询向量与块向量正交（余弦 0 < 0.5），向量路被阈值过滤 → 语义模式无命中
        const result = await searchKb('正交', 5, 'semantic', 'content', {
            rewrite: false,
            rerank: false
        })
        expect(result.hits.length).toBe(0)
    })

    it('语义相关查询正常命中（阈值内）', async () => {
        const path = await vectorize('doc.md', '关于流程引擎的节点与事件绑定。')
        const result = await searchKb('流程引擎', 5, 'semantic', 'content', {
            rewrite: false,
            rerank: false
        })
        expect(result.hits.length).toBeGreaterThan(0)
        expect(result.hits[0]).toMatchObject({ file_path: path })
    })

    it('弱相关（余弦 0.5~0.65 区间）可被召回：阈值下调后中等相关文档不再误杀', async () => {
        const path = await vectorize('weak.md', '包含与查询部分相关的文档内容。')
        // 余弦 ≈ 0.559 ≥ 0.5（新默认）→ 命中；旧默认 0.65 会被过滤
        const result = await searchKb('弱相关', 5, 'semantic', 'content', {
            rewrite: false,
            rerank: false
        })
        expect(result.hits.length).toBeGreaterThan(0)
        expect(result.hits[0]).toMatchObject({ file_path: path })
    })

    it('多查询融合：改写查询参与召回并透出 rewrite 元信息', async () => {
        const path = await vectorize('kb.md', '本库收录核心概念与最佳实践。')
        // 改写编排返回多查询：q0 原查询（不相关）+ q1 改写（命中）
        const { rewriteQuery } = await import('../src/main/rag/rewrite')
        vi.mocked(rewriteQuery).mockResolvedValue({
            queries: ['完全不相关的口语查询', '核心概念'],
            source: 'model',
            model: 'mock-rewrite',
            took_ms: 8,
            validated: true,
            dropped: 1,
            vectors: new Map()
        })
        const result = await searchKb('帮我找一下核心概念文档', 5, 'hybrid', 'content', {
            rerank: false
        })
        expect(result.hits.length).toBeGreaterThan(0)
        expect(result.hits.some((h) => (h as { file_path: string }).file_path === path)).toBe(true)
        expect(result.rewrite?.source).toBe('model')
        expect(result.rewrite?.dropped).toBe(1)
    })

    it('元信息透出：rewrite / rerank / cache 字段', async () => {
        const { rewriteQuery } = await import('../src/main/rag/rewrite')
        vi.mocked(rewriteQuery).mockResolvedValue({
            queries: ['帮我找一下核心概念文档', '核心概念'],
            source: 'model',
            model: 'mock-rewrite',
            took_ms: 5,
            validated: true,
            dropped: 0,
            vectors: new Map()
        })
        await vectorize('kb2.md', '本库收录核心概念与最佳实践。')
        const result = await searchKb('帮我找一下核心概念文档', 5, 'hybrid', 'content')
        // 改写元信息（model 来源）
        expect(result.rewrite?.source).toBe('model')
        expect(result.rewrite?.model).toBe('mock-rewrite')
        // 重排元信息：模型不可用 → enabled false（α 降级 RRF）
        expect(result.rerank?.enabled).toBe(false)
        // 命中项透出三因子分（重排启用时）
        expect(result.hits[0]).toHaveProperty('time_score')
        expect(result.hits[0]).toHaveProperty('click_score')

        // 结果缓存命中：同参数二次检索 cache.hit = true
        const second = await searchKb('帮我找一下核心概念文档', 5, 'hybrid', 'content')
        expect(second.cache?.hit).toBe(true)
        expect(second.hits.length).toBe(result.hits.length)
    })

    it('关闭重排：行为与旧版本一致（仅元信息新增，rerank 不返回）', async () => {
        await vectorize('kw.md', 'SQLite FTS5 支持中文全文检索。')
        const result = await searchKb('FTS5', 5, 'keyword', 'content', {
            rewrite: false,
            rerank: false
        })
        expect(result.mode).toBe('keyword')
        expect(result.hits.length).toBeGreaterThan(0)
        expect(result.rerank).toBeUndefined()
        expect(result.rewrite).toBeUndefined()
    })
})
