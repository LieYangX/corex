/**
 * RAG 嵌入缓存（v3.0，D1 修复）
 *
 * 内存 LRU（默认 2000 条）：查询文本哈希 → 向量。任何一次 embed(query) 回写，
 * 改写校验向量、路由判定向量、向量路查询向量共用——一次推理多处复用。
 * 改写缓存命中路径不再重复嵌入（D1 的最热查询付最高成本问题）。
 *
 * 容量：2000 × 512 × 4B ≈ 4MB，可接受。
 * 失效：仅嵌入模型升级（模型版本并入缓存键，见 getEmbedCacheKey）。
 */

/** 缓存容量上限（默认 2000 条，≈4MB） */
const MAX_ENTRIES = 2000

/** 缓存条目（按访问时间 LRU 淘汰） */
interface CacheEntry {
    vec: Float32Array
    at: number
}

/** 缓存存储（插入序维护，命中刷新时间） */
const store = new Map<string, CacheEntry>()

/** 嵌入模型版本标识（模型升级后旧向量全部失效，并入缓存键） */
const EMBED_MODEL_VERSION = 'bge-small-zh-v1.5-q8'

/**
 * 构造嵌入缓存键（文本哈希 + 模型版本）
 *
 * @param text 查询 / 块文本
 * @returns 缓存键
 */
export function getEmbedCacheKey(text: string): string {
    return `${EMBED_MODEL_VERSION}:${hashString(text)}`
}

/**
 * 读取嵌入缓存
 *
 * @param text 查询 / 块文本
 * @returns 缓存的向量（未命中返回 null）
 */
export function getEmbedCache(text: string): Float32Array | null {
    const key = getEmbedCacheKey(text)
    const entry = store.get(key)
    if (!entry) {
        return null
    }
    // 命中即刷新访问时间（LRU）
    entry.at = Date.now()
    return entry.vec
}

/**
 * 写入嵌入缓存（超容量淘汰最久未访问）
 *
 * @param text 查询 / 块文本
 * @param vec 嵌入向量
 */
export function setEmbedCache(text: string, vec: Float32Array): void {
    const key = getEmbedCacheKey(text)
    store.set(key, { vec, at: Date.now() })
    if (store.size > MAX_ENTRIES) {
        evictOldest()
    }
}

/**
 * 嵌入缓存命中读取（带回写）：命中返回向量，未命中返回 null
 *
 * @param text 查询 / 块文本
 * @returns 缓存向量（未命中 null）
 */
export function tryGetEmbedCache(text: string): Float32Array | null {
    return getEmbedCache(text)
}

/**
 * 容量治理：淘汰最久未访问的一条
 */
function evictOldest(): void {
    let oldestKey: string | null = null
    let oldestAt = Infinity
    for (const [key, entry] of store.entries()) {
        if (entry.at < oldestAt) {
            oldestAt = entry.at
            oldestKey = key
        }
    }
    if (oldestKey) {
        store.delete(oldestKey)
    }
}

/**
 * 清空嵌入缓存（测试 / 模型升级用）
 */
export function clearEmbedCache(): void {
    store.clear()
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
