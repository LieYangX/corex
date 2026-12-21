/**
 * RAG 混合检索流水线（v3.0 六层编排，kb.search 入口）
 *
 *   L1 查询理解：改写（门控 + 相关性校验）→ 语义缓存近似命中 → 嵌入缓存复用
 *   L2 双路并行召回：关键词（term 分流 + 质量门）+ 向量（sqlite-vec 阈值过滤）
 *   L3 学习式融合：W-RRF（对称化 + 加权）+ 跨查询取 max 去重 + 惰性改写
 *   L4 两阶段重排：粗排截断 → cross-encoder 精排（logit 展开分带）→ 三因子微调
 *   L5 上下文组装：child → parent 聚合（Small-to-Big，去同文件冗余）
 *   L6 返回 Top-N + trace + 结果缓存（精确 + 语义）
 *
 * 与旧行为兼容：keyword 模式只有关键词路、semantic 模式只有向量路，
 * 关闭任一环节（rewrite / rerank 传 false）行为与现有版本一致（仅字段新增）。
 */

import type Database from 'better-sqlite3'
import { getNativeDatabase } from '../../database/drizzle'
import { embed } from '../../services/kb-embedder'
import { fingerprintKbRetrievalConfig, getKbRetrievalConfig } from '../config'
import {
    isRewriteModelReady,
    rewriteQuery,
    REWRITE_QUERY_WEIGHTS,
    type RewriteOutcome
} from '../rewrite'
import { rerankHits, type RerankedItem, type RerankItem } from '../rerank'
import { isRerankModelReady } from '../rerank/model'
import { normalizeText } from '../stopwords'
import { assembleHits } from '../assemble'
import { TraceBuilder } from '../trace'
import { runKeywordSearch, runKeywordFileSearch } from './keyword'
import { runVectorSearch } from './vector'
import { fuseByRrf, fuseQueries } from './rrf'
import { buildSearchCacheKey, getSearchCache, setSearchCache } from './cache'
import { getSemanticCache, setSemanticCache } from '../cache/semantic-cache'
import type { CandidateHit, FusedHit, VectorHit } from './types'
import type {
    KbDisplayMode,
    KbFileSearchHit,
    KbMatchType,
    KbRetrievalConfig,
    KbSearchHit,
    KbSearchMode,
    KbSearchResult
} from '@shared/types'

/** 检索选项（缺省跟随配置） */
export interface KbSearchOptions {
    /** 是否启用查询改写（缺省跟随配置；false 强制关闭） */
    rewrite?: boolean
    /** 是否启用三因子重排（缺省跟随配置；false 强制关闭） */
    rerank?: boolean
}

/** 语义检索默认 / 最大返回条数 */
const DEFAULT_TOP = 5
const MAX_TOP = 50
/** 双路召回每路预取候选数（供 RRF 融合） */
const FUSE_CANDIDATES = 50
/** 元信息块固定块序号（-1，独立于正文块 0..n-1） */
const META_CHUNK_INDEX = -1

/**
 * 混合检索主入口（六层流水线，v3.0）
 *
 * 精确缓存（L0）→ 改写（L1）→ 语义缓存近似命中（L1）→ 双路并行召回（L2）
 * → W-RRF 融合（L3，惰性改写）→ 重排（L4）→ 组装（L5）→ 返回（L6）。
 *
 * @param query 自然语言查询
 * @param top 返回条数（默认 5，上限 50）
 * @param mode 检索模式（默认 hybrid）
 * @param display 展示粒度（默认 content）
 * @param opts 检索选项（rewrite / rerank 开关）
 * @returns 检索结果（按语义展开分 / 加权总分降序，附改写 / 重排 / 缓存 / trace 元信息）
 * @throws 语义模式模型未就绪时抛出异常（hybrid 模式向量路失败时降级为仅关键词）
 */
export async function searchKb(
    query: string,
    top = DEFAULT_TOP,
    mode: KbSearchMode = 'hybrid',
    display: KbDisplayMode = 'content',
    opts?: KbSearchOptions
): Promise<KbSearchResult> {
    const trimmed = query.trim()
    if (!trimmed) {
        return { query: '', mode, display, hits: [] }
    }
    const limit = clampTop(top)
    const config = getKbRetrievalConfig()
    const rewriteEnabled = opts?.rewrite !== false && mode !== 'keyword'
    const rerankEnabled = opts?.rerank !== false
    const native = getNativeDatabase()
    const normalized = normalizeText(trimmed)
    const startedAt = Date.now()
    const trace = new TraceBuilder()

    // L0 精确结果缓存：命中即返回（零计算），未命中走完整流水线
    // 模型就绪状态并入缓存键：模型缺失 / 安装切换后旧缓存自然失效（无需等待 TTL）
    trace.start('cache')
    const modelStatus = `rewrite:${rewriteEnabled && isRewriteModelReady()};rerank:${
        rerankEnabled && isRerankModelReady()
    }`
    const cacheKey = buildSearchCacheKey(
        normalized,
        mode,
        display,
        limit,
        rewriteEnabled,
        rerankEnabled,
        config,
        modelStatus
    )
    const cachedPayload = getSearchCache(native, cacheKey, config.cache.ttlSeconds)
    if (cachedPayload) {
        const cached = JSON.parse(cachedPayload) as KbSearchResult
        trace.end('cache')
        return {
            ...cached,
            cache: { hit: true, took_ms: Date.now() - startedAt }
        }
    }

    // L1 查询改写（门控触发；未触发 / 全部弃用则按原查询）
    trace.start('rewrite')
    let rewriteOutcome: RewriteOutcome | null = null
    if (rewriteEnabled) {
        rewriteOutcome = await rewriteQuery(normalized, config)
    }
    trace.end('rewrite')

    // L1 查询向量（经嵌入缓存复用；语义缓存判定与向量路共用）
    let queryVec: Float32Array | null = null
    if (mode !== 'keyword') {
        queryVec = await embed(normalized)
    }

    // L1 语义缓存近似命中（GPTCache 思路）：换说法问同一问题直接返回
    if (queryVec) {
        const semanticPayload = getSemanticCache(
            native,
            {
                mode,
                display,
                top: limit,
                rewrite: rewriteEnabled,
                rerank: rerankEnabled,
                fingerprint: fingerprintKbRetrievalConfig(config)
            },
            queryVec,
            config.semanticCacheThreshold
        )
        if (semanticPayload) {
            trace.end('cache')
            const cached = JSON.parse(semanticPayload) as KbSearchResult
            return {
                ...cached,
                cache: { hit: true, semantic: true, took_ms: Date.now() - startedAt }
            }
        }
    }

    // L2 + L3 双路召回 → W-RRF 融合（惰性改写：q0 召回充足时跳过改写查询）
    trace.start('recall')
    const lazyThreshold = config.rewriteLazyThreshold
    const queries = rewriteOutcome ? rewriteOutcome.queries : [normalized]
    const useLazy =
        queries.length > 1 && lazyThreshold > 0 && mode !== 'keyword' && mode !== 'semantic'
    const fusedAll = useLazy
        ? await recallWithLazy(native, queries, mode, config, queryVec, trace)
        : await recallAll(native, queries, mode, config, queryVec)
    trace.end('recall')

    // L4 候选准备：按展示粒度聚合 / 替换元信息块，并取文本供重排打分
    const candidates = prepareCandidates(native, fusedAll, display, config, queryVec, normalized)

    // L4 模型重排（智能检索）+ 三因子重排（或关闭时按 RRF 分排序）→ L5 组装 → 截取 Top-N
    trace.start('rerank')
    const result = rerankEnabled
        ? await buildRerankedResult(normalized, candidates, display, limit, config, native)
        : buildPlainResult(candidates, display, limit)
    trace.end('rerank')
    if (result.rerank) {
        // 分带诊断进 trace（D12）
        if (result.rerank.bandCount !== undefined && result.rerank.bandSpread !== undefined) {
            trace.setFusion(result.rerank.bandCount, result.rerank.bandSpread)
        }
        if (!result.rerank.enabled) {
            trace.degrade('rerank-fallback')
        }
    }

    const payload: KbSearchResult = {
        query: normalized,
        mode,
        display,
        hits: result.hits,
        ...(rewriteOutcome && rewriteOutcome.source !== 'raw'
            ? {
                  rewrite: {
                      source: rewriteOutcome.source,
                      model: rewriteOutcome.model,
                      took_ms: rewriteOutcome.took_ms,
                      validated: rewriteOutcome.validated,
                      dropped: rewriteOutcome.dropped
                  }
              }
            : {}),
        ...('rerank' in result && result.rerank ? { rerank: result.rerank } : {}),
        ...('context' in result && result.context ? { context: result.context } : {}),
        trace: trace.build(normalized)
    }
    // 写入两级缓存（payload 不含 cache 字段，命中时再附加）
    const payloadJson = JSON.stringify(payload)
    setSearchCache(native, cacheKey, payloadJson, config.cache.maxEntries)
    if (queryVec) {
        setSemanticCache(
            native,
            {
                mode,
                display,
                top: limit,
                rewrite: rewriteEnabled,
                rerank: rerankEnabled,
                fingerprint: fingerprintKbRetrievalConfig(config)
            },
            normalized,
            queryVec,
            payloadJson,
            config.semanticCacheMax
        )
    }
    return payload
}

/**
 * 全并行召回融合（D4 修复）：先并发嵌入全部查询，关键词 SQL 同步执行，await 后并行向量路
 *
 * @param native SQLite 连接
 * @param queries 查询列表（q0 + 改写）
 * @param mode 检索模式
 * @param config 检索参数配置
 * @param queryVec 主查询向量（keyword 模式为 null）
 * @returns W-RRF 融合结果
 */
async function recallAll(
    native: Database.Database,
    queries: string[],
    mode: KbSearchMode,
    config: KbRetrievalConfig,
    queryVec: Float32Array | null
): Promise<FusedHit[]> {
    // ① 并发发起全部查询嵌入（改写校验向量经嵌入缓存复用，零额外推理）
    const embedPromises = queries.map((q) => (mode === 'keyword' ? null : embed(q)))
    // ② 嵌入进行中同步执行关键词 SQL（纯同步，毫秒级）
    const keywordHits = queries.map((q) =>
        mode === 'semantic' ? [] : runKeywordSearch(native, q, FUSE_CANDIDATES, config)
    )
    // ③ await 嵌入完成后并行向量路
    const vectors = await Promise.all(embedPromises)
    const vectorHits = await Promise.all(
        vectors.map((vec) => {
            if (vec === null) {
                return Promise.resolve([] as VectorHit[])
            }
            return runVectorSearchSafe(native, vec, config, mode)
        })
    )
    // ④ 每查询 W-RRF → 跨查询取 max 去重融合
    const perQuery: Array<{ hits: FusedHit[]; weight: number }> = []
    for (let index = 0; index < queries.length; index++) {
        perQuery.push({
            hits: fuseByRrf(vectorHits[index], keywordHits[index], config.rrfK, config.rrfTopN, {
                vector: config.fuseWeights.vector,
                keyword: config.fuseWeights.keyword
            }),
            weight: REWRITE_QUERY_WEIGHTS[index] ?? 0.7
        })
    }
    // queryVec 未用时补：主查询向量（元信息块替换用）
    void queryVec
    return fuseQueries(perQuery, config.rrfK, config.rrfTopN)
}

/**
 * 惰性改写召回（§8.3）：q0 召回 ≥ rewriteLazyThreshold 时跳过改写查询的检索与融合
 *
 * 改写查询的系统性成本（嵌入 + SQL + 融合）仅在 q0 召回不足时发生。
 *
 * @param native SQLite 连接
 * @param queries 查询列表（q0 + 改写）
 * @param mode 检索模式
 * @param config 检索参数配置
 * @param queryVec 主查询向量（可空）
 * @param trace trace 收集器
 * @returns W-RRF 融合结果（可能仅含 q0）
 */
async function recallWithLazy(
    native: Database.Database,
    queries: string[],
    mode: KbSearchMode,
    config: KbRetrievalConfig,
    queryVec: Float32Array | null,
    trace: TraceBuilder
): Promise<FusedHit[]> {
    const threshold = config.rewriteLazyThreshold
    // 先做 q0（单查询召回）
    const q0 = queries[0]
    const q0Vec = mode === 'keyword' ? null : (queryVec ?? (await embed(q0)))
    const keywordQ0 =
        mode === 'semantic' ? [] : runKeywordSearch(native, q0, FUSE_CANDIDATES, config)
    const vectorQ0 = q0Vec === null ? [] : await runVectorSearchSafe(native, q0Vec, config, mode)
    const fusedQ0 = fuseByRrf(vectorQ0, keywordQ0, config.rrfK, config.rrfTopN, {
        vector: config.fuseWeights.vector,
        keyword: config.fuseWeights.keyword
    })
    // q0 召回充足：跳过改写查询（省算力），仅透出 q0 融合结果
    if (fusedQ0.length >= threshold) {
        trace.degrade('rewrite-lazy')
        return fusedQ0
    }
    // q0 召回不足：补做全部改写查询（与全并行路径一致）
    return recallAll(native, queries, mode, config, queryVec)
}

/**
 * 向量路安全检索（hybrid 模式向量路失败时降级为仅关键词）
 *
 * @param native SQLite 连接
 * @param vec 查询向量
 * @param config 检索参数配置
 * @param mode 检索模式
 * @returns 向量路命中（失败时语义模式抛出，混合模式返回空）
 */
async function runVectorSearchSafe(
    native: Database.Database,
    vec: Float32Array,
    config: KbRetrievalConfig,
    mode: KbSearchMode
): Promise<VectorHit[]> {
    try {
        return runVectorSearch(native, vec, FUSE_CANDIDATES, config)
    } catch (error: unknown) {
        if (mode === 'semantic') {
            throw error
        }
        // 混合模式向量路失败时降级为仅关键词
        return []
    }
}

/**
 * 关键词模式文件级检索（保持旧行为：BM25 归一化 + 文件聚合）
 *
 * 供外部直接调用（keyword + file 组合时无需重排）。
 *
 * @param query 查询文本
 * @param top 返回条数
 * @returns 文件级检索结果
 */
export async function searchKeywordFiles(
    query: string,
    top = DEFAULT_TOP
): Promise<KbFileSearchHit[]> {
    const config = getKbRetrievalConfig()
    const native = getNativeDatabase()
    return runKeywordFileSearch(native, query.trim(), clampTop(top), config)
}

/**
 * 候选准备：按展示粒度从融合结果生成重排候选（含文本）
 *
 * display=content：元信息块（-1）替换为文件最相关正文块（仅作检索锚点，
 * 不作为结果内容返回）；display=file：按文件取代表块，元信息代表块同样替换。
 *
 * @param native SQLite 连接
 * @param fused RRF 融合后的命中
 * @param display 展示粒度
 * @param config 检索参数配置（rerankCandidates 截断）
 * @param queryVec 主查询向量（元信息块替换选正文块用，可空）
 * @param query 检索查询文本（关键词模式元信息块替换用，可空）
 * @returns 重排候选（含文本）
 */
function prepareCandidates(
    native: Database.Database,
    fused: FusedHit[],
    display: KbDisplayMode,
    config: KbRetrievalConfig,
    queryVec: Float32Array | null,
    query: string
): CandidateHit[] {
    const cap = config.rerankCandidates
    if (display === 'file') {
        const files = aggregateFiles(fused.slice(0, cap), cap)
        const keys: Array<[string, number]> = files.map((file) => [
            file.file_path,
            file.chunk_index
        ])
        const textMap = fetchChunkTexts(native, keys)
        return files.map((file) => {
            let text = textMap.get(chunkKey(file.file_path, file.chunk_index)) ?? ''
            // 元信息代表块（-1）无正文内容，替换为该文件最相关正文块文本（打分用）
            if (file.chunk_index === META_CHUNK_INDEX || !text) {
                const body = findBestBodyChunk(native, file.file_path, queryVec, query)
                if (body) {
                    text = body.chunk_text
                }
            }
            return {
                file_path: file.file_path,
                chunk_index: file.chunk_index,
                text,
                rrfScore: file.score,
                match_type: file.match_type,
                meta_hit: file.meta_hit
            }
        })
    }
    // content：元信息块替换为文件最相关正文块
    const resolved = replaceMetaBlocks(native, fused.slice(0, cap), queryVec, query)
    const textMap = fetchChunkTexts(
        native,
        resolved.map((hit) => [hit.file_path, hit.chunk_index])
    )
    return resolved.map((hit) => ({
        file_path: hit.file_path,
        chunk_index: hit.chunk_index,
        text: textMap.get(chunkKey(hit.file_path, hit.chunk_index)) ?? '',
        rrfScore: hit.score,
        match_type: hit.match_type,
        meta_hit: hit.meta_hit
    }))
}

/**
 * 模型重排（智能检索）+ 三因子重排并组装结果（rerank 启用时）
 *
 * content 模式经 L5 上下文组装（child → parent 聚合，Small-to-Big）：
 * 同 parent 多 child 合并为 1 条（返回 parent 全文 + 命中高亮），
 * 同文件多 parent 限流，去同文件冗余（D2）。
 *
 * @param query 检索查询（交叉编码器打分用）
 * @param candidates 重排候选
 * @param display 展示粒度
 * @param limit 返回条数
 * @param config 检索参数配置
 * @param native SQLite 连接（组装查询 parent 映射用）
 * @returns 命中列表 / 重排元信息 / 上下文统计
 */
async function buildRerankedResult(
    query: string,
    candidates: CandidateHit[],
    display: KbDisplayMode,
    limit: number,
    config: KbRetrievalConfig,
    native: Database.Database
): Promise<{
    hits: KbSearchHit[] | KbFileSearchHit[]
    rerank?: KbSearchResult['rerank']
    context?: KbSearchResult['context']
}> {
    const rerankItems: RerankItem[] = candidates.map((candidate) => ({
        file_path: candidate.file_path,
        chunk_index: candidate.chunk_index,
        text: candidate.text,
        rrfScore: candidate.rrfScore,
        match_type: candidate.match_type,
        meta_hit: candidate.meta_hit
    }))
    const outcome = await rerankHits(query, rerankItems, config)
    // D8 展示统一：展示分 = 排序主键（智能检索生效 = 语义展开分 rerank_score；
    // 降级时关闭分带按 finalScore 全局排序，展示分 = finalScore）——百分比随顺序单调
    const displayScore = (item: RerankedItem): number =>
        outcome.meta.enabled ? item.rerank_score : item.finalScore
    // content 模式：L5 组装（parent 聚合去冗余）；file 模式：直接截断
    if (display === 'file') {
        const topItems = outcome.items.slice(0, limit)
        const hits = topItems.map((item) => ({
            file_path: item.file_path,
            file_name: basename(item.file_path),
            chunk_index: item.chunk_index,
            // 文件级结果补代表块片段：只给文件名等于没给信息，AI 无法判断是否值得打开
            preview: item.text,
            score: displayScore(item),
            ...(item.relevance !== undefined ? { relevance: item.relevance } : {}),
            ...(item.meta_hit ? { meta_hit: true } : {}),
            ...(item.match_type ? { match_type: item.match_type } : {}),
            rerank_score: item.rerank_score,
            time_score: item.time_score,
            click_score: item.click_score
        })) as KbFileSearchHit[]
        return { hits, rerank: outcome.meta }
    }
    // 组装输入取全部重排结果（聚合后条数减少，需保留更多候选再截断）
    const assembled = assembleHits(
        native,
        outcome.items.map((item) => ({
            file_path: item.file_path,
            chunk_index: item.chunk_index,
            chunk_text: item.text,
            score: displayScore(item),
            match_type: item.match_type,
            meta_hit: item.meta_hit
        }))
    )
    // 三因子分解：按代表 child 回查重排条目（hover 分解展示用）
    const byChild = new Map(
        outcome.items.map((item) => [`${item.file_path}\0${item.chunk_index}`, item])
    )
    const hits = assembled.hits.slice(0, limit).map((hit) => {
        const item = byChild.get(`${hit.file_path}\0${hit.chunk_index}`)
        return {
            file_path: hit.file_path,
            file_name: hit.file_name,
            chunk_index: hit.chunk_index,
            chunk_text: hit.chunk_text,
            score: hit.score,
            ...(hit.meta_hit ? { meta_hit: true } : {}),
            ...(hit.match_type ? { match_type: hit.match_type } : {}),
            ...(hit.section_index !== undefined ? { section_index: hit.section_index } : {}),
            ...(hit.section_title ? { section_title: hit.section_title } : {}),
            ...(hit.highlight ? { highlight: hit.highlight } : {}),
            ...(item
                ? {
                      rerank_score: item.rerank_score,
                      ...(item.relevance !== undefined ? { relevance: item.relevance } : {}),
                      time_score: item.time_score,
                      click_score: item.click_score
                  }
                : {})
        } as KbSearchHit
    })
    return { hits, rerank: outcome.meta, context: assembled.context }
}

/**
 * 组装无重排结果（关闭重排时：按 RRF 分归一化排序，行为与旧版本一致）
 *
 * @param candidates 候选
 * @param display 展示粒度
 * @param limit 返回条数
 * @returns 命中列表
 */
function buildPlainResult(
    candidates: CandidateHit[],
    display: KbDisplayMode,
    limit: number
): { hits: KbSearchHit[] | KbFileSearchHit[]; rerank?: undefined } {
    const sorted = [...candidates].sort((a, b) => b.rrfScore - a.rrfScore).slice(0, limit)
    const scores = normalizeScores(sorted.map((item) => item.rrfScore))
    const hits =
        display === 'file'
            ? (sorted.map((item, index) => ({
                  file_path: item.file_path,
                  file_name: basename(item.file_path),
                  chunk_index: item.chunk_index,
                  // 文件级结果补代表块片段（同 buildRerankedResult 的 file 分支）
                  preview: item.text,
                  score: scores[index],
                  ...(item.meta_hit ? { meta_hit: true } : {}),
                  ...(item.match_type ? { match_type: item.match_type } : {})
              })) as KbFileSearchHit[])
            : (sorted.map((item, index) => ({
                  file_path: item.file_path,
                  file_name: basename(item.file_path),
                  chunk_index: item.chunk_index,
                  chunk_text: item.text,
                  score: scores[index],
                  ...(item.meta_hit ? { meta_hit: true } : {}),
                  ...(item.match_type ? { match_type: item.match_type } : {})
              })) as KbSearchHit[])
    return { hits }
}

/**
 * 把命中列表中的元信息块（chunk_index = -1）替换为该文件最相关的正文块
 *
 * @param native SQLite 连接
 * @param items 融合后命中（含元信息块）
 * @param queryVec 主查询向量（选正文块用，可空）
 * @param query 检索查询文本（关键词模式选正文块用，可空）
 * @returns 替换后的命中（不含元信息块）
 */
function replaceMetaBlocks(
    native: Database.Database,
    items: FusedHit[],
    queryVec: Float32Array | null,
    query: string
): FusedHit[] {
    const result: FusedHit[] = []
    for (const item of items) {
        if (item.chunk_index !== META_CHUNK_INDEX) {
            result.push(item)
            continue
        }
        // 元信息块命中：替换为文件最相关正文块，保留召回但展示实际内容
        const body = findBestBodyChunk(native, item.file_path, queryVec, query)
        if (body) {
            result.push({ ...item, chunk_index: body.chunk_index, meta_hit: true })
        }
    }
    return result
}

/**
 * 查询某文件最相关的正文块（元信息块命中时替换展示 / 打分用）
 *
 * 语义 / 混合模式按向量余弦取最优正文块；关键词模式按 BM25 取最优
 * （短查询回退 LIKE 子串匹配），正文无命中时回退到第一个正文块。
 *
 * @param native SQLite 连接
 * @param filePath 文件绝对路径
 * @param queryVec 查询向量（可空）
 * @param query 检索查询文本（非关键词模式可传空串）
 * @returns 最相关正文块（块序号 + 文本）；无正文块返回 null
 */
function findBestBodyChunk(
    native: Database.Database,
    filePath: string,
    queryVec: Float32Array | null,
    query: string
): { chunk_index: number; chunk_text: string } | null {
    if (queryVec) {
        const row = native
            .prepare(
                `SELECT c.chunk_index, c.chunk_text
                 FROM kb_vectors v
                 JOIN kb_chunks c ON c.file_path = v.file_path AND c.chunk_index = v.chunk_index
                 WHERE v.file_path = ? AND v.chunk_index >= 0
                 ORDER BY vec_distance_cosine(v.embedding, ?) ASC
                 LIMIT 1`
            )
            .get(filePath, Buffer.from(queryVec.buffer)) as
            { chunk_index: number; chunk_text: string } | undefined
        if (row) {
            return row
        }
    }
    // 关键词模式（query 非空）：短查询 trigram 无法匹配，回退 LIKE 子串匹配
    const isShort = query !== '' && Array.from(query.trim()).length < 3
    const ftsQuery = isShort ? '' : `"${query.replace(/"/g, '""')}"`
    if (ftsQuery) {
        const row = native
            .prepare(
                `SELECT chunk_index, chunk_text
                 FROM kb_fts
                 WHERE file_path = ? AND chunk_index >= 0 AND kb_fts MATCH ?
                 ORDER BY bm25(kb_fts) ASC
                 LIMIT 1`
            )
            .get(filePath, ftsQuery) as { chunk_index: number; chunk_text: string } | undefined
        if (row) {
            return row
        }
    }
    if (isShort) {
        const keyword = query.trim()
        const row = native
            .prepare(
                `SELECT chunk_index, chunk_text
                 FROM kb_chunks
                 WHERE file_path = ? AND chunk_index >= 0 AND chunk_text LIKE ? ESCAPE '\\'
                 ORDER BY instr(lower(chunk_text), lower(?)) ASC
                 LIMIT 1`
            )
            .get(filePath, `%${escapeLike(keyword)}%`, keyword) as
            { chunk_index: number; chunk_text: string } | undefined
        if (row) {
            return row
        }
    }
    // 关键词未命中正文时回退到第一个正文块（保留展示）
    const first = native
        .prepare(
            `SELECT chunk_index, chunk_text
             FROM kb_chunks
             WHERE file_path = ? AND chunk_index = 0`
        )
        .get(filePath) as { chunk_index: number; chunk_text: string } | undefined
    return first ?? null
}

/** 文件级命中条目（按文件聚合后，含来源标记） */
interface FileHitItem {
    file_path: string
    chunk_index: number
    score: number
    match_type?: KbMatchType
    meta_hit: boolean
}

/**
 * 按文件聚合块级命中（取每文件最高 RRF 分块），记录来源标记
 *
 * @param items 块级命中（按相关度降序）
 * @param top 返回文件数
 * @returns 按文件相关度降序的文件级条目
 */
function aggregateFiles(items: FusedHit[], top: number): FileHitItem[] {
    const bestByFile = new Map<string, FileHitItem>()
    for (const item of items) {
        const current = bestByFile.get(item.file_path)
        if (!current || item.score > current.score) {
            bestByFile.set(item.file_path, {
                file_path: item.file_path,
                chunk_index: item.chunk_index,
                score: item.score,
                match_type: item.match_type,
                meta_hit: item.meta_hit
            })
        }
    }
    return [...bestByFile.values()].sort((a, b) => b.score - a.score).slice(0, top)
}

/**
 * 批量回查文本块内容（命中 Top-N 后再延迟取文本）
 *
 * @param native SQLite 连接
 * @param keys 命中的 (file_path, chunk_index) 列表
 * @returns 键为 "file_path\0chunk_index" 的文本映射
 */
function fetchChunkTexts(
    native: Database.Database,
    keys: Array<[string, number]>
): Map<string, string> {
    const map = new Map<string, string>()
    if (keys.length === 0) {
        return map
    }
    const placeholders = keys.map(() => '(?, ?)').join(', ')
    const params: Array<string | number> = []
    for (const [path, index] of keys) {
        params.push(path, index)
    }
    const rows = native
        .prepare(
            `SELECT file_path, chunk_index, chunk_text
             FROM kb_chunks
             WHERE (file_path, chunk_index) IN (VALUES ${placeholders})`
        )
        .all(...params) as { file_path: string; chunk_index: number; chunk_text: string }[]
    for (const row of rows) {
        map.set(chunkKey(row.file_path, row.chunk_index), row.chunk_text)
    }
    return map
}

/**
 * 把任意"越大越相关"的分数集归一化为 0~1 相关度（min-max）
 *
 * @param values 分数数组
 * @returns 归一化相关度数组（0~1，越大越相关）
 */
function normalizeScores(values: number[]): number[] {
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

/**
 * 转义 LIKE 通配符（\ % _），保证按字面子串匹配
 *
 * @param text 原始文本
 * @returns 转义后的文本
 */
function escapeLike(text: string): string {
    return text.replace(/[\\%_]/g, (ch) => `\\${ch}`)
}

/**
 * 归一化返回条数到合法区间
 *
 * @param top 请求条数
 * @returns 限制后的条数
 */
function clampTop(top: number): number {
    if (!Number.isFinite(top)) {
        return DEFAULT_TOP
    }
    return Math.max(1, Math.min(MAX_TOP, Math.floor(top)))
}

/**
 * 块定位键（file_path + chunk_index，\0 分隔防路径歧义）
 *
 * @param filePath 文件绝对路径
 * @param chunkIndex 块序号
 * @returns 定位键
 */
function chunkKey(filePath: string, chunkIndex: number): string {
    return `${filePath}\0${chunkIndex}`
}

/**
 * 取文件基名（展示用）
 *
 * @param path 文件路径
 * @returns 文件名
 */
function basename(path: string): string {
    return path.split(/[\\/]/).pop() ?? path
}
