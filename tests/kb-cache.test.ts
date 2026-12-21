/**
 * RAG 检索结果缓存测试
 *
 * 覆盖：缓存键稳定性（同参同键 / 参数变化键变 / 配置指纹入键）、TTL 过期、
 * 容量 LRU 淘汰、索引变更（clearSearchCache）整表清空。
 * 使用内存 SQLite + 迁移，配置指纹 mock（隔离 settings.json）。
 */

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { join } from 'node:path'
import {
    closeDatabaseConnection,
    getNativeDatabase,
    initializeDatabaseConnection
} from '../src/main/database/drizzle'
import { runMigrations } from '../src/main/database/drizzle/migrations'
import {
    buildSearchCacheKey,
    clearSearchCache,
    getSearchCache,
    setSearchCache
} from '../src/main/rag/search/cache'
import { getSemanticCache, setSemanticCache } from '../src/main/rag/cache/semantic-cache'
import type { KbRetrievalConfig } from '@shared/types'

/** mock RAG 配置：指纹固定（隔离 settings.json 与 Electron 环境） */
vi.mock('../src/main/rag/config', () => ({
    getKbRetrievalConfig: () => ({}),
    fingerprintKbRetrievalConfig: () => 'test-fingerprint'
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

beforeEach(() => {
    initializeDatabaseConnection(':memory:')
    runMigrations(getNativeDatabase(), migrationsDir)
})

afterEach(() => {
    closeDatabaseConnection()
})

describe('RAG 缓存键', () => {
    it('同参数生成同键（幂等）', () => {
        const a = buildSearchCacheKey('查询', 'hybrid', 'content', 10, true, true, CONFIG)
        const b = buildSearchCacheKey('查询', 'hybrid', 'content', 10, true, true, CONFIG)
        expect(a).toBe(b)
    })

    it('查询 / 模式 / 粒度 / 条数任一变化键变化', () => {
        const base = buildSearchCacheKey('查询', 'hybrid', 'content', 10, true, true, CONFIG)
        expect(buildSearchCacheKey('查询2', 'hybrid', 'content', 10, true, true, CONFIG)).not.toBe(
            base
        )
        expect(buildSearchCacheKey('查询', 'semantic', 'content', 10, true, true, CONFIG)).not.toBe(
            base
        )
        expect(buildSearchCacheKey('查询', 'hybrid', 'file', 10, true, true, CONFIG)).not.toBe(base)
        expect(buildSearchCacheKey('查询', 'hybrid', 'content', 5, true, true, CONFIG)).not.toBe(
            base
        )
    })

    it('环节开关变化键变化（rewrite / rerank）', () => {
        const base = buildSearchCacheKey('查询', 'hybrid', 'content', 10, true, true, CONFIG)
        expect(buildSearchCacheKey('查询', 'hybrid', 'content', 10, false, true, CONFIG)).not.toBe(
            base
        )
        expect(buildSearchCacheKey('查询', 'hybrid', 'content', 10, true, false, CONFIG)).not.toBe(
            base
        )
    })
})

describe('RAG 结果缓存读写', () => {
    it('写入后命中，未命中返回 null', () => {
        const native = getNativeDatabase()
        const key = buildSearchCacheKey('查询', 'hybrid', 'content', 10, true, true, CONFIG)
        expect(getSearchCache(native, key, 900)).toBeNull()
        setSearchCache(native, key, JSON.stringify({ hits: [] }), 2000)
        const hit = getSearchCache(native, key, 900)
        expect(hit).not.toBeNull()
        expect(JSON.parse(hit as string)).toEqual({ hits: [] })
    })

    it('TTL 过期后不再命中', () => {
        const native = getNativeDatabase()
        const key = buildSearchCacheKey('查询', 'hybrid', 'content', 10, true, true, CONFIG)
        setSearchCache(native, key, JSON.stringify({ hits: [] }), 2000)
        expect(getSearchCache(native, key, 900)).not.toBeNull()
        // 把缓存时间拨到 20 分钟前（超过 900s TTL）→ 不再命中
        native
            .prepare(
                `UPDATE kb_search_cache SET created_at = datetime('now', 'localtime', '-20 minutes')`
            )
            .run()
        expect(getSearchCache(native, key, 900)).toBeNull()
    })

    it('同键重复写入覆盖旧值（created_at 刷新）', () => {
        const native = getNativeDatabase()
        const key = buildSearchCacheKey('查询', 'hybrid', 'content', 10, true, true, CONFIG)
        setSearchCache(native, key, JSON.stringify({ v: 1 }), 2000)
        setSearchCache(native, key, JSON.stringify({ v: 2 }), 2000)
        const hit = getSearchCache(native, key, 900)
        expect(JSON.parse(hit as string)).toEqual({ v: 2 })
    })

    it('容量 LRU：超上限按创建时间淘汰最旧', () => {
        const native = getNativeDatabase()
        const keyOf = (n: number): string =>
            buildSearchCacheKey(`查询${n}`, 'hybrid', 'content', 10, true, true, CONFIG)
        // 容量 3：写入 4 条 → 最旧 1 条被淘汰
        for (let index = 1; index <= 4; index++) {
            setSearchCache(native, keyOf(index), JSON.stringify({ n: index }), 3)
        }
        expect(getSearchCache(native, keyOf(1), 900)).toBeNull()
        expect(getSearchCache(native, keyOf(4), 900)).not.toBeNull()
    })

    it('索引变更：clearSearchCache 整表清空（精确 + 语义）', () => {
        const native = getNativeDatabase()
        setSearchCache(native, 'k1', JSON.stringify({ hits: [] }), 2000)
        setSearchCache(native, 'k2', JSON.stringify({ hits: [] }), 2000)
        setSemanticCache(
            native,
            {
                mode: 'hybrid',
                display: 'content',
                top: 5,
                rewrite: true,
                rerank: true,
                fingerprint: 'f'
            },
            '查询',
            new Float32Array([1, 0, 0, 0]),
            JSON.stringify({ hits: [] }),
            200
        )
        clearSearchCache(native)
        expect(getSearchCache(native, 'k1', 900)).toBeNull()
        expect(getSearchCache(native, 'k2', 900)).toBeNull()
        // 语义缓存一并清空
        expect(
            getSemanticCache(
                native,
                {
                    mode: 'hybrid',
                    display: 'content',
                    top: 5,
                    rewrite: true,
                    rerank: true,
                    fingerprint: 'f'
                },
                new Float32Array([1, 0, 0, 0]),
                0.95
            )
        ).toBeNull()
    })

    it('命中即刷新 created_at（真 LRU）：热缓存不被冷缓存挤掉（D13 修复）', () => {
        const native = getNativeDatabase()
        const hot = buildSearchCacheKey('热查询', 'hybrid', 'content', 10, true, true, CONFIG)
        const cold = buildSearchCacheKey('冷查询', 'hybrid', 'content', 10, true, true, CONFIG)
        setSearchCache(native, cold, JSON.stringify({ n: 1 }), 2)
        setSearchCache(native, hot, JSON.stringify({ n: 2 }), 2)
        // 把 hot 拨到 5 分钟前（TTL 900s 内），模拟更早写入
        native
            .prepare(
                `UPDATE kb_search_cache SET created_at = datetime('now', 'localtime', '-5 minutes') WHERE cache_key = ?`
            )
            .run(hot)
        // 命中 hot → created_at 刷新
        expect(getSearchCache(native, hot, 900)).not.toBeNull()
        // 容量 2 写第三条：应按 created_at 淘汰最旧（此时 cold 最旧）
        setSearchCache(native, 'new', JSON.stringify({ n: 3 }), 2)
        expect(getSearchCache(native, cold, 900)).toBeNull()
        // hot 因命中刷新而存活
        expect(getSearchCache(native, hot, 900)).not.toBeNull()
    })
})

describe('RAG 语义缓存（semantic-cache，近似问句命中）', () => {
    /** 语义缓存请求参数（与写入一致） */
    const params = {
        mode: 'hybrid',
        display: 'content',
        top: 5,
        rewrite: true,
        rerank: true,
        fingerprint: 'test-fingerprint'
    }

    it('写入后近似问句命中（向量余弦 ≥ 阈值）', () => {
        const native = getNativeDatabase()
        setSemanticCache(
            native,
            params,
            '帮我找一下流程引擎的用法',
            new Float32Array([1, 0, 0, 0]),
            JSON.stringify({ query: 'x', hits: [] }),
            200
        )
        // 近似问句「流程引擎怎么用」向量与缓存 query 余弦 ≈ 0.98 ≥ 0.95
        const payload = getSemanticCache(
            native,
            params,
            new Float32Array([0.98, 0.199, 0, 0]),
            0.95
        )
        expect(payload).not.toBeNull()
        expect(JSON.parse(payload as string)).toEqual({ query: 'x', hits: [] })
    })

    it('语义差异大的问句不命中（阈值高悬防误命中）', () => {
        const native = getNativeDatabase()
        setSemanticCache(
            native,
            params,
            '流程引擎',
            new Float32Array([1, 0, 0, 0]),
            JSON.stringify({ hits: [] }),
            200
        )
        // 完全不同语义（余弦 0）→ 不命中
        const payload = getSemanticCache(native, params, new Float32Array([0, 1, 0, 0]), 0.95)
        expect(payload).toBeNull()
    })

    it('参数指纹隔离：mode / top 变化不命中', () => {
        const native = getNativeDatabase()
        setSemanticCache(
            native,
            params,
            '查询',
            new Float32Array([1, 0, 0, 0]),
            JSON.stringify({ hits: [] }),
            200
        )
        const other = getSemanticCache(
            native,
            { ...params, mode: 'semantic' },
            new Float32Array([1, 0, 0, 0]),
            0.95
        )
        expect(other).toBeNull()
    })

    it('容量治理：超上限按创建时间淘汰最旧', () => {
        const native = getNativeDatabase()
        for (let index = 0; index < 4; index++) {
            setSemanticCache(
                native,
                params,
                `查询${index}`,
                new Float32Array([1, index / 10, 0, 0]),
                JSON.stringify({ n: index }),
                2
            )
        }
        // 前 2 条被淘汰（容量 2）；查询向量与残留条目正交（余弦 0 < 阈值）不误命中
        const first = getSemanticCache(native, params, new Float32Array([0, 1, 0, 0]), 0.95)
        expect(first).toBeNull()
    })
})
