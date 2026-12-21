/**
 * RAG 检索增强配置层
 *
 * 集中管理混合检索的全部关键参数（改写触发 / 向量阈值 / RRF / 三因子权重 /
 * 半衰期 / 分块 / 缓存等），持久化于 settings.json 的 kbRetrievalConfig 字段：
 * - 读取：深合并默认值，个别字段越界 / 缺失时回退默认（容错加载）
 * - 写入：先经 shared/validate 有界校验（α+β+γ=1、γ≤0.15 等硬约束），越界整体拒绝
 * - 指纹：参数变更后检索结果缓存失效（配置指纹入缓存键）
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { getAppDataPath } from '../utils/app-data-path'
import { validateKbRetrievalConfig } from '@shared/validate'
import type { KbRetrievalConfig } from '@shared/types'

/** 设置文件名（与 settings.service 共用同一文件） */
const SETTINGS_FILE = 'settings.json'

/** 配置字段名（settings.json 顶层键） */
const CONFIG_KEY = 'kbRetrievalConfig'

/**
 * 检索参数默认值（文档「关键参数总表」推荐值）
 */
export const DEFAULT_KB_RETRIEVAL_CONFIG: KbRetrievalConfig = {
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
    // 重排打分预算：粗排截断到 20 候选 × 对齐后文本（≤450 token），
    // 打分在子进程（不冻结 UI），超时放宽到 8s 防低配 CPU 频繁降级
    rerankTimeoutMs: 8000,
    // 语义带阈值：logit 展开空间相邻候选差距 ≤ 该值划入同一语义带（带内业务微调、带间锁序），
    // 0 = 纯语义序（业务因子完全不参与）
    relBand: 0.05,
    // 语义带宽上限：带内首尾跨度 ≤ 该值，阻止链式贪心把高分候选全部链进同一带（D7 修复）
    bandCap: 0.15,
    // 智能检索开关：开启加载 bge-reranker 模型（约 2GB 内存占用），
    // 关闭后跳过模型打分，α 相关度回退 RRF 分归一化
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

/** 设置文件路径 */
function getSettingsFilePath(): string {
    return getAppDataPath(SETTINGS_FILE)
}

/**
 * 读取设置文件原始内容（不存在或损坏时返回空对象）
 *
 * @returns 设置 JSON 对象
 */
function readRaw(): Record<string, unknown> {
    try {
        const raw = readFileSync(getSettingsFilePath(), 'utf-8')
        const parsed: unknown = JSON.parse(raw)
        return typeof parsed === 'object' && parsed !== null
            ? (parsed as Record<string, unknown>)
            : {}
    } catch {
        // 文件不存在或内容损坏：按默认设置处理
        return {}
    }
}

/**
 * 合并写入设置项（保留其余字段，与 settings.service 同一文件、互不覆盖）
 *
 * @param patch 本次要写入的字段
 */
function writeRaw(patch: Record<string, unknown>): void {
    mkdirSync(dirname(getSettingsFilePath()), { recursive: true })
    const next = { ...readRaw(), ...patch }
    writeFileSync(getSettingsFilePath(), JSON.stringify(next, null, 2), 'utf-8')
}

/**
 * 数值字段钳制到合法范围（配置被手工改坏时容错回退）
 *
 * @param value 原始值
 * @param fallback 默认值
 * @param min 下限
 * @param max 上限
 * @returns 钳制后的值
 */
function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return fallback
    }
    return Math.min(max, Math.max(min, value))
}

/**
 * 从 settings.json 读取检索参数（深合并默认值，字段级容错）
 *
 * @returns 完整检索参数配置
 */
export function getKbRetrievalConfig(): KbRetrievalConfig {
    const raw = readRaw()[CONFIG_KEY]
    const record =
        typeof raw === 'object' && raw !== null && !Array.isArray(raw)
            ? (raw as Record<string, unknown>)
            : {}
    const weightsRaw =
        typeof record.weights === 'object' && record.weights !== null
            ? (record.weights as Record<string, unknown>)
            : {}
    const fuseRaw =
        typeof record.fuseWeights === 'object' && record.fuseWeights !== null
            ? (record.fuseWeights as Record<string, unknown>)
            : {}
    const cacheRaw =
        typeof record.cache === 'object' && record.cache !== null
            ? (record.cache as Record<string, unknown>)
            : {}
    const defaults = DEFAULT_KB_RETRIEVAL_CONFIG
    return {
        rewriteTriggerLen: clampNumber(record.rewriteTriggerLen, defaults.rewriteTriggerLen, 5, 20),
        rewriteOralThreshold: clampNumber(
            record.rewriteOralThreshold,
            defaults.rewriteOralThreshold,
            15,
            40
        ),
        rewriteSimilarityMin: clampNumber(
            record.rewriteSimilarityMin,
            defaults.rewriteSimilarityMin,
            0.45,
            0.7
        ),
        vectorSimilarityMin: clampNumber(
            record.vectorSimilarityMin,
            defaults.vectorSimilarityMin,
            0.35,
            0.75
        ),
        rrfK: clampNumber(record.rrfK, defaults.rrfK, 50, 80),
        rrfTopN: clampNumber(record.rrfTopN, defaults.rrfTopN, 30, 100),
        halfLifeDays: clampNumber(record.halfLifeDays, defaults.halfLifeDays, 15, 90),
        weights: {
            model: clampNumber(weightsRaw.model, defaults.weights.model, 0.6, 0.8),
            time: clampNumber(weightsRaw.time, defaults.weights.time, 0.15, 0.25),
            click: clampNumber(weightsRaw.click, defaults.weights.click, 0.05, 0.15)
        },
        clickCap: clampNumber(record.clickCap, defaults.clickCap, 0.6, 0.9),
        rerankCandidates: clampNumber(record.rerankCandidates, defaults.rerankCandidates, 10, 30),
        rerankTimeoutMs: clampNumber(record.rerankTimeoutMs, defaults.rerankTimeoutMs, 500, 15000),
        relBand: clampNumber(record.relBand, defaults.relBand, 0, 0.2),
        bandCap: clampNumber(record.bandCap, defaults.bandCap, 0.05, 0.5),
        // 布尔开关容错：非 false 一律视为开启（旧配置无此字段时默认开启）
        smartRetrievalEnabled: record.smartRetrievalEnabled !== false,
        rewriteTimeoutMs: clampNumber(
            record.rewriteTimeoutMs,
            defaults.rewriteTimeoutMs,
            500,
            15000
        ),
        chunkSize: clampNumber(record.chunkSize, defaults.chunkSize, 200, 1000),
        chunkOverlap: clampNumber(record.chunkOverlap, defaults.chunkOverlap, 0, 300),
        parentMaxLen: clampNumber(record.parentMaxLen, defaults.parentMaxLen, 1000, 8000),
        keywordQualityGate: clampNumber(
            record.keywordQualityGate,
            defaults.keywordQualityGate,
            1,
            5
        ),
        keywordBM25Quantile: clampNumber(
            record.keywordBM25Quantile,
            defaults.keywordBM25Quantile,
            0,
            0.5
        ),
        fuseWeights: {
            vector: clampNumber(fuseRaw.vector, defaults.fuseWeights.vector, 0.5, 1.5),
            keyword: clampNumber(fuseRaw.keyword, defaults.fuseWeights.keyword, 0.3, 1.5)
        },
        rewriteLazyThreshold: clampNumber(
            record.rewriteLazyThreshold,
            defaults.rewriteLazyThreshold,
            0,
            50
        ),
        timeFloor: clampNumber(record.timeFloor, defaults.timeFloor, 0, 0.5),
        clickHalfLifeDays: clampNumber(
            record.clickHalfLifeDays,
            defaults.clickHalfLifeDays,
            30,
            365
        ),
        dwellPositiveMs: clampNumber(record.dwellPositiveMs, defaults.dwellPositiveMs, 3000, 60000),
        semanticCacheThreshold: clampNumber(
            record.semanticCacheThreshold,
            defaults.semanticCacheThreshold,
            0.9,
            0.99
        ),
        semanticCacheMax: clampNumber(record.semanticCacheMax, defaults.semanticCacheMax, 50, 1000),
        kwQueryStyle:
            record.kwQueryStyle === 'phrase' || record.kwQueryStyle === 'terms'
                ? record.kwQueryStyle
                : 'both',
        cache: {
            ttlSeconds: clampNumber(cacheRaw.ttlSeconds, defaults.cache.ttlSeconds, 30, 86400),
            maxEntries: clampNumber(cacheRaw.maxEntries, defaults.cache.maxEntries, 100, 100000)
        }
    }
}

/**
 * 校验并保存检索参数配置
 *
 * 越界值整体拒绝（不写入部分字段）。完整设置快照由 settings.service 组装。
 *
 * @param config 新配置
 * @returns 保存后的检索参数配置
 * @throws 任一字段越界时抛出异常（整体回滚）
 */
export function setKbRetrievalConfig(config: KbRetrievalConfig): KbRetrievalConfig {
    validateKbRetrievalConfig(config)
    writeRaw({ [CONFIG_KEY]: config })
    return getKbRetrievalConfig()
}

/**
 * 计算配置指纹（检索结果缓存键的一部分）
 *
 * 参数变更 → 指纹变化 → 旧缓存自然失效，无需显式清空。
 * 传入 config 时用其计算（避免重复读盘），缺省读取当前配置。
 *
 * @param config 检索参数配置（可空）
 * @returns 配置指纹字符串
 */
export function fingerprintKbRetrievalConfig(config?: KbRetrievalConfig): string {
    return hashString(JSON.stringify(config ?? getKbRetrievalConfig()))
}

/**
 * 简单字符串哈希（FNV-1a 32 位，缓存键 / 指纹用，不追求密码学强度）
 *
 * @param text 输入文本
 * @returns 十六进制哈希
 */
function hashString(text: string): string {
    let hash = 0x811c9dc5
    for (let index = 0; index < text.length; index++) {
        hash ^= text.charCodeAt(index)
        hash = Math.imul(hash, 0x01000193)
    }
    return (hash >>> 0).toString(16)
}
