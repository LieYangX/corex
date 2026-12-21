/**
 * RAG 检索结果缓存（kb_search_cache 表，SQLite 持久化）
 *
 * 命中即返回（TTL 内零计算），重启不丢；容量按 created_at 淘汰最旧（LRU 语义）。
 * 失效联动：索引变更（向量化 / 清空 / 自动维护完成）时调用 clearSearchCache() 整表清空；
 * 参数变更经配置指纹入缓存键自然失效。
 */

import type Database from 'better-sqlite3'
import type { KbRetrievalConfig } from '@shared/types'
import type { KbSearchMode, KbDisplayMode } from '@shared/types'
import { fingerprintKbRetrievalConfig } from '../config'

/**
 * 构造检索缓存键（归一化查询 + 模式 + 粒度 + 条数 + 环节开关 + 配置指纹 + 模型状态）
 *
 * @param query 归一化查询
 * @param mode 检索模式
 * @param display 展示粒度
 * @param top 返回条数
 * @param rewrite 是否启用改写
 * @param rerank 是否启用重排
 * @param config 检索参数配置（指纹）
 * @param modelStatus 模型就绪状态（如 "rewrite:false;rerank:true"，模型安装/缺失切换后旧缓存自然失效）
 * @returns 缓存键
 */
export function buildSearchCacheKey(
    query: string,
    mode: KbSearchMode,
    display: KbDisplayMode,
    top: number,
    rewrite: boolean,
    rerank: boolean,
    config: KbRetrievalConfig,
    modelStatus = ''
): string {
    const fingerprint = fingerprintKbRetrievalConfig(config)
    return hashString(
        [query, mode, display, top, rewrite, rerank, fingerprint, modelStatus].join('')
    )
}

/**
 * 读取检索结果缓存（TTL 内有效；命中即刷新创建时间，真 LRU 语义）
 *
 * D13 修复：命中时刷新 created_at，热缓存不再被冷缓存按写入时间挤掉。
 *
 * @param native SQLite 连接
 * @param cacheKey 缓存键
 * @param ttlSeconds TTL（秒）
 * @returns 缓存的完整结果 JSON（未命中 / 过期返回 null）
 */
export function getSearchCache(
    native: Database.Database,
    cacheKey: string,
    ttlSeconds: number
): string | null {
    try {
        const row = native
            .prepare(
                `SELECT payload_json FROM kb_search_cache
                 WHERE cache_key = ? AND created_at >= datetime('now', 'localtime', ?)`
            )
            .get(cacheKey, `-${Math.floor(ttlSeconds)} seconds`) as
            { payload_json: string } | undefined
        if (row) {
            // 命中即刷新：LRU 淘汰按最近访问时间，而非写入时间
            native
                .prepare(
                    `UPDATE kb_search_cache SET created_at = datetime('now', 'localtime')
                     WHERE cache_key = ?`
                )
                .run(cacheKey)
            return row.payload_json
        }
        return null
    } catch {
        // 缓存表缺失 / 读取失败按未命中处理（不阻塞检索）
        return null
    }
}

/**
 * 写入检索结果缓存（超容量按 created_at 淘汰最旧）
 *
 * @param native SQLite 连接
 * @param cacheKey 缓存键
 * @param payloadJson 完整结果 JSON
 * @param maxEntries 容量上限
 */
export function setSearchCache(
    native: Database.Database,
    cacheKey: string,
    payloadJson: string,
    maxEntries: number
): void {
    try {
        native
            .prepare(
                `INSERT INTO kb_search_cache (cache_key, payload_json)
                 VALUES (?, ?)
                 ON CONFLICT(cache_key) DO UPDATE SET
                     payload_json = excluded.payload_json,
                     created_at = datetime('now', 'localtime')`
            )
            .run(cacheKey, payloadJson)
        // 容量治理：按创建时间淘汰最旧，防止无限膨胀
        const count = native.prepare(`SELECT count(*) AS c FROM kb_search_cache`).get() as {
            c: number
        }
        if (count.c > maxEntries) {
            native
                .prepare(
                    `DELETE FROM kb_search_cache WHERE cache_key IN (
                         SELECT cache_key FROM kb_search_cache
                         ORDER BY created_at ASC
                         LIMIT ?
                     )`
                )
                .run(count.c - maxEntries)
        }
    } catch {
        // 写入失败不影响主流程（缓存为尽力而为的加速层）
    }
}

/**
 * 整表清空检索结果缓存（索引变更时联动调用；语义缓存一并清空）
 *
 * 语义缓存（kb_semantic_cache）依赖索引内容，索引变更后同样失真，
 * 此处直接 SQL 清空（避免模块循环依赖）。
 *
 * @param native SQLite 连接
 */
export function clearSearchCache(native: Database.Database): void {
    try {
        native.prepare('DELETE FROM kb_search_cache').run()
        native.prepare('DELETE FROM kb_semantic_cache').run()
    } catch {
        // 清空失败不影响主流程
    }
}

/**
 * 简单字符串哈希（FNV-1a 32 位，缓存键用）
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
