/**
 * RAG 查询改写缓存
 *
 * 内存 LRU（上限 500），key = 归一化查询哈希，value 按改写来源（model / rules）
 * 分槽存储——模型可用性切换时不互相污染（模型缺失时规则结果不会误当成模型结果）。
 */

/** 改写来源（与返回元信息的 source 对应） */
export type RewriteSource = 'model' | 'rules'

/** 缓存条目 */
interface CacheEntry {
    /** 改写查询列表（不含原查询 q0） */
    queries: string[]
    /** 写入时间戳（LRU 按访问时间淘汰） */
    at: number
}

/** 缓存键 → 分槽条目 */
const store = new Map<string, { model?: CacheEntry; rules?: CacheEntry }>()

/** 缓存容量上限 */
const MAX_ENTRIES = 500

/**
 * 归一化查询 → 缓存键哈希
 *
 * @param query 归一化查询
 * @returns 缓存键
 */
export function cacheKeyOf(query: string): string {
    let hash = 0x811c9dc5
    for (let index = 0; index < query.length; index++) {
        hash ^= query.charCodeAt(index)
        hash = Math.imul(hash, 0x01000193)
    }
    return (hash >>> 0).toString(16)
}

/**
 * 读取改写缓存
 *
 * @param query 归一化查询
 * @param source 改写来源
 * @returns 缓存改写查询列表（未命中返回 null）
 */
export function getCachedRewrite(query: string, source: RewriteSource): string[] | null {
    const key = cacheKeyOf(query)
    const entry = store.get(key)
    if (!entry) {
        return null
    }
    const slot = entry[source]
    if (!slot) {
        return null
    }
    // 命中即刷新访问时间（LRU）
    slot.at = Date.now()
    return slot.queries
}

/**
 * 写入改写缓存（超容量时淘汰最久未访问的条目）
 *
 * @param query 归一化查询
 * @param source 改写来源
 * @param queries 改写查询列表
 */
export function setCachedRewrite(query: string, source: RewriteSource, queries: string[]): void {
    const key = cacheKeyOf(query)
    const existing = store.get(key) ?? {}
    existing[source] = { queries, at: Date.now() }
    store.set(key, existing)
    evictIfNeeded()
}

/**
 * 容量治理：超出上限时淘汰最久未访问的条目
 */
function evictIfNeeded(): void {
    if (store.size <= MAX_ENTRIES) {
        return
    }
    // 取各条目最近访问时间，淘汰最旧的一条
    let oldestKey: string | null = null
    let oldestAt = Infinity
    for (const [key, entry] of store.entries()) {
        const at = Math.max(entry.model?.at ?? 0, entry.rules?.at ?? 0)
        if (at < oldestAt) {
            oldestAt = at
            oldestKey = key
        }
    }
    if (oldestKey) {
        store.delete(oldestKey)
    }
}

/**
 * 清空改写缓存（测试 / 诊断用）
 */
export function clearRewriteCache(): void {
    store.clear()
}
