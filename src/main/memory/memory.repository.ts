/**
 * AI 记忆存储层：ai_memories / mem_vectors / mem_fts 三表读写
 *
 * 所有 SQL 的唯一归属（换存储 / 加索引 / 查性能只动这一个文件）。
 * 向量路用 sqlite-vec 余弦排序（与 kb.service 同模式），
 * 关键词路用 mem_fts（FTS5 trigram），写入时三表同步维护。
 */

import type Database from 'better-sqlite3'
import type { MemoryListFilter, MemoryStatus } from '@shared/types'

/** 记忆插入数据（服务层算好过期时间后落库） */
export interface MemoryInsert {
    type: string
    content: string
    importance: number
    ttlHours: number | null
    expiresAt: string | null
    source: string
    sourceId: string | null
    linkPath: string | null
    projectKey: string | null
}

/** 记忆行（ai_memories 原始列） */
export interface MemoryRow {
    id: number
    type: string
    content: string
    importance: number
    ttl_hours: number | null
    expires_at: string | null
    source: string
    source_id: string | null
    link_path: string | null
    project_key: string | null
    access_count: number
    last_access_at: string | null
    status: string
    created_at: string
    updated_at: string
}

/** 记忆可更新字段（ttlHours 传 null 表示转为永久记忆） */
export interface MemoryUpdateFields {
    type?: string
    content?: string
    importance?: number
    ttlHours?: number | null
    expiresAt?: string | null
    linkPath?: string | null
    projectKey?: string | null
}

/** 记忆行查询列（与表结构一一对应，避免手写散列） */
const MEMORY_COLUMNS =
    'id, type, content, importance, ttl_hours, expires_at, source, source_id, link_path, project_key, ' +
    'access_count, last_access_at, status, created_at, updated_at'

/** 向量路召回候选 */
export interface VectorCandidate {
    id: number
    score: number
}

/** 关键词路召回候选（BM25 分，越小越相关） */
export interface KeywordCandidate {
    id: number
    bm: number
}

/** 按类型计数行 */
export interface TypeCountRow {
    type: string
    c: number
}

/**
 * 插入一条记忆记录
 *
 * @param native SQLite 连接
 * @param data 记忆数据
 * @returns 新记忆行
 */
export function insertMemory(native: Database.Database, data: MemoryInsert): MemoryRow {
    const result = native
        .prepare(
            `INSERT INTO ai_memories
                (type, content, importance, ttl_hours, expires_at, source, source_id, link_path, project_key)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
            data.type,
            data.content,
            data.importance,
            data.ttlHours,
            data.expiresAt,
            data.source,
            data.sourceId,
            data.linkPath,
            data.projectKey
        )
    return findMemoryById(native, Number(result.lastInsertRowid)) as MemoryRow
}

/**
 * 插入记忆向量
 *
 * @param native SQLite 连接
 * @param memoryId 记忆 id
 * @param embedding 归一化向量字节
 */
export function insertVector(native: Database.Database, memoryId: number, embedding: Buffer): void {
    native
        .prepare('INSERT INTO mem_vectors (memory_id, embedding) VALUES (?, ?)')
        .run(memoryId, embedding)
}

/**
 * 插入记忆关键词索引（FTS5 trigram）
 *
 * @param native SQLite 连接
 * @param memoryId 记忆 id
 * @param content 记忆内容
 */
export function insertFts(native: Database.Database, memoryId: number, content: string): void {
    native.prepare('INSERT INTO mem_fts (memory_id, content) VALUES (?, ?)').run(memoryId, content)
}

/**
 * 删除记忆向量
 *
 * @param native SQLite 连接
 * @param memoryId 记忆 id
 */
export function deleteVectorByMemory(native: Database.Database, memoryId: number): void {
    native.prepare('DELETE FROM mem_vectors WHERE memory_id = ?').run(memoryId)
}

/**
 * 删除记忆关键词索引
 *
 * @param native SQLite 连接
 * @param memoryId 记忆 id
 */
export function deleteFtsByMemory(native: Database.Database, memoryId: number): void {
    native.prepare('DELETE FROM mem_fts WHERE memory_id = ?').run(memoryId)
}

/**
 * 查询单条记忆
 *
 * @param native SQLite 连接
 * @param id 记忆 id
 * @returns 记忆行（不存在返回 undefined）
 */
export function findMemoryById(native: Database.Database, id: number): MemoryRow | undefined {
    return native.prepare(`SELECT ${MEMORY_COLUMNS} FROM ai_memories WHERE id = ?`).get(id) as
        MemoryRow | undefined
}

/**
 * 按 id 批量查询记忆
 *
 * @param native SQLite 连接
 * @param ids 记忆 id 列表
 * @returns 记忆行列表（按 id 升序）
 */
export function findMemoriesByIds(native: Database.Database, ids: number[]): MemoryRow[] {
    if (ids.length === 0) {
        return []
    }
    const placeholders = ids.map(() => '?').join(', ')
    return native
        .prepare(`SELECT ${MEMORY_COLUMNS} FROM ai_memories WHERE id IN (${placeholders})`)
        .all(...ids) as MemoryRow[]
}

/**
 * 更新记忆字段（动态 SET，只写本次变更列）
 *
 * @param native SQLite 连接
 * @param id 记忆 id
 * @param fields 待更新字段
 * @returns 更新后的记忆行（不存在返回 undefined）
 */
export function updateMemoryFields(
    native: Database.Database,
    id: number,
    fields: MemoryUpdateFields
): MemoryRow | undefined {
    const sets: string[] = []
    const values: Array<string | number | null> = []
    if (fields.type !== undefined) {
        sets.push('type = ?')
        values.push(fields.type)
    }
    if (fields.content !== undefined) {
        sets.push('content = ?')
        values.push(fields.content)
    }
    if (fields.importance !== undefined) {
        sets.push('importance = ?')
        values.push(fields.importance)
    }
    if (fields.ttlHours !== undefined) {
        sets.push('ttl_hours = ?')
        values.push(fields.ttlHours)
    }
    if (fields.expiresAt !== undefined) {
        sets.push('expires_at = ?')
        values.push(fields.expiresAt)
    }
    if (fields.linkPath !== undefined) {
        sets.push('link_path = ?')
        values.push(fields.linkPath)
    }
    if (fields.projectKey !== undefined) {
        sets.push('project_key = ?')
        values.push(fields.projectKey)
    }
    if (sets.length === 0) {
        return findMemoryById(native, id)
    }
    sets.push("updated_at = datetime('now', 'localtime')")
    values.push(id)
    native.prepare(`UPDATE ai_memories SET ${sets.join(', ')} WHERE id = ?`).run(...values)
    return findMemoryById(native, id)
}

/**
 * 列表查询记忆（类型 / 状态 / 关键字 / 来源对象筛选）
 *
 * 关键字命中 content 做转义后的 LIKE 子串匹配（记忆短，无需 FTS）。
 *
 * @param native SQLite 连接
 * @param filter 筛选条件
 * @returns 记忆行列表（新建在前）
 */
export function listMemories(
    native: Database.Database,
    filter: MemoryListFilter = {}
): MemoryRow[] {
    const where: string[] = []
    const values: Array<string | number> = []
    if (filter.type) {
        where.push('type = ?')
        values.push(filter.type)
    }
    if (filter.status) {
        where.push('status = ?')
        values.push(filter.status)
    }
    if (filter.keyword) {
        where.push('content LIKE ? ESCAPE ?')
        values.push(`%${escapeLike(filter.keyword)}%`, '\\')
    }
    if (filter.sourceId) {
        where.push('source_id = ?')
        values.push(filter.sourceId)
    }
    if (filter.projectKey) {
        where.push("(project_key = ? OR project_key = '')")
        values.push(filter.projectKey)
    }
    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''
    return native
        .prepare(`SELECT ${MEMORY_COLUMNS} FROM ai_memories ${clause} ORDER BY id DESC`)
        .all(...values) as MemoryRow[]
}

/**
 * 向量路召回：sqlite-vec 余弦排序取 Top-N（仅生效记忆，可带过期过滤）
 *
 * @param native SQLite 连接
 * @param queryVec 查询向量
 * @param top 返回条数
 * @param nowIso 当前时间（ISO 字符串，过期过滤用）
 * @param includeExpired 是否包含已过期
 * @returns 按相似度降序的候选
 */
export function searchVectorMemories(
    native: Database.Database,
    queryVec: Buffer,
    top: number,
    nowIso: string,
    includeExpired: boolean,
    projectKey?: string
): VectorCandidate[] {
    const expiredClause = includeExpired ? '' : 'AND (m.expires_at IS NULL OR m.expires_at >= ?)'
    const projectClause = projectKey ? "AND (m.project_key = ? OR m.project_key = '')" : ''
    // SQL 中向量占位符仅一个（SELECT 内），与 kb 的 WHERE 阈值过滤不同，只传一份查询向量
    const params: Array<string | Buffer> = [queryVec]
    if (!includeExpired) {
        params.push(nowIso)
    }
    if (projectKey) params.push(projectKey)
    return native
        .prepare(
            `SELECT m.id, 1 - vec_distance_cosine(v.embedding, ?) AS score
             FROM mem_vectors v
             JOIN ai_memories m ON m.id = v.memory_id
             WHERE m.status = 'active' ${expiredClause} ${projectClause}
             ORDER BY score DESC
             LIMIT ?`
        )
        .all(...params, top) as VectorCandidate[]
}

/**
 * 关键词路召回：mem_fts MATCH（trigram 子串匹配）按 BM25 排序取 Top-N
 *
 * @param native SQLite 连接
 * @param query 查询文本（≥3 字符，短查询由调用方走 LIKE 兜底）
 * @param top 返回条数
 * @param nowIso 当前时间（ISO 字符串，过期过滤用）
 * @param includeExpired 是否包含已过期
 * @returns 按 BM25 升序（越相关越靠前）的候选
 */
export function searchKeywordMemories(
    native: Database.Database,
    query: string,
    top: number,
    nowIso: string,
    includeExpired: boolean,
    projectKey?: string
): KeywordCandidate[] {
    const expiredClause = includeExpired ? '' : 'AND (m.expires_at IS NULL OR m.expires_at >= ?)'
    const projectClause = projectKey ? "AND (m.project_key = ? OR m.project_key = '')" : ''
    const params: Array<string | number> = [buildFtsQuery(query)]
    if (!includeExpired) {
        params.push(nowIso)
    }
    if (projectKey) params.push(projectKey)
    return native
        .prepare(
            `SELECT m.id, bm25(mem_fts) AS bm
             FROM mem_fts
             JOIN ai_memories m ON m.id = mem_fts.memory_id
             WHERE mem_fts MATCH ? AND m.status = 'active' ${expiredClause} ${projectClause}
             ORDER BY bm ASC
             LIMIT ?`
        )
        .all(...params, top) as KeywordCandidate[]
}

/**
 * 关键词路短查询兜底：LIKE 子串扫描（trigram 无法为 <3 字符生成三元组）
 *
 * @param native SQLite 连接
 * @param query 查询文本
 * @param top 返回条数
 * @param nowIso 当前时间（ISO 字符串，过期过滤用）
 * @param includeExpired 是否包含已过期
 * @returns 按 id 降序（新建在前）的候选
 */
export function searchKeywordLikeMemories(
    native: Database.Database,
    query: string,
    top: number,
    nowIso: string,
    includeExpired: boolean,
    projectKey?: string
): KeywordCandidate[] {
    const expiredClause = includeExpired ? '' : 'AND (expires_at IS NULL OR expires_at >= ?)'
    const projectClause = projectKey ? "AND (project_key = ? OR project_key = '')" : ''
    const params: Array<string | number> = [`%${escapeLike(query)}%`, '\\']
    if (!includeExpired) {
        params.push(nowIso)
    }
    if (projectKey) params.push(projectKey)
    return native
        .prepare(
            `SELECT id, 0 AS bm FROM ai_memories
             WHERE status = 'active' AND content LIKE ? ESCAPE ? ${expiredClause} ${projectClause}
             ORDER BY id DESC
             LIMIT ?`
        )
        .all(...params, top) as KeywordCandidate[]
}

/**
 * 累计访问次数并刷新访问时间（召回 / 读取时调用，LRU 遗忘依据）
 *
 * @param native SQLite 连接
 * @param id 记忆 id
 */
export function touchMemoryAccess(native: Database.Database, id: number): void {
    native
        .prepare(
            `UPDATE ai_memories
             SET access_count = access_count + 1,
                 last_access_at = datetime('now', 'localtime')
             WHERE id = ?`
        )
        .run(id)
}

/**
 * 软删 / 恢复记忆（状态切换）
 *
 * @param native SQLite 连接
 * @param id 记忆 id
 * @param status 目标状态
 */
export function setMemoryStatus(native: Database.Database, id: number, status: MemoryStatus): void {
    native
        .prepare(
            `UPDATE ai_memories SET status = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`
        )
        .run(status, id)
}

/**
 * 物理删除记忆（级联删向量；FTS 行需调用方另行清理）
 *
 * @param native SQLite 连接
 * @param id 记忆 id
 */
export function deleteMemoryRow(native: Database.Database, id: number): void {
    native.prepare('DELETE FROM ai_memories WHERE id = ?').run(id)
}

/**
 * 查找与给定向量余弦相似度超过阈值的生效记忆（合并去重用）
 *
 * @param native SQLite 连接
 * @param queryVec 参照向量
 * @param threshold 相似度阈值
 * @param excludeId 排除的记忆 id（自身）
 * @returns 按相似度降序的候选（含相似度）
 */
export function findSimilarMemories(
    native: Database.Database,
    queryVec: Buffer,
    threshold: number,
    excludeId: number,
    identity: {
        projectKey: string | null
        source: string
        sourceId: string | null
        linkPath: string | null
    }
): VectorCandidate[] {
    return native
        .prepare(
            `SELECT m.id, 1 - vec_distance_cosine(v.embedding, ?) AS score
             FROM mem_vectors v
             JOIN ai_memories m ON m.id = v.memory_id
             WHERE m.status = 'active' AND m.id != ?
               AND m.project_key IS ? AND m.source = ? AND m.source_id IS ? AND m.link_path IS ?
               AND 1 - vec_distance_cosine(v.embedding, ?) >= ?
             ORDER BY score DESC
             LIMIT 10`
        )
        .all(
            queryVec,
            excludeId,
            identity.projectKey,
            identity.source,
            identity.sourceId,
            identity.linkPath,
            queryVec,
            threshold
        ) as VectorCandidate[]
}

/**
 * 过期记忆软删（清理任务用）
 *
 * @param native SQLite 连接
 * @param nowIso 当前时间（ISO 字符串）
 * @returns 软删条数
 */
export function expireMemories(native: Database.Database, nowIso: string): number {
    const result = native
        .prepare(
            `UPDATE ai_memories
             SET status = 'forgotten', updated_at = datetime('now', 'localtime')
             WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at < ?`
        )
        .run(nowIso)
    return result.changes
}

/**
 * LRU 冷落淘汰：超过空闲天数且重要度达标（≤ 下限）的记忆软删
 *
 * @param native SQLite 连接
 * @param cutoffIso 空闲截止时间（ISO 字符串，早于该时间视为冷落）
 * @param minImportance 重要度下限
 * @returns 软删条数
 */
export function lruMemories(
    native: Database.Database,
    cutoffIso: string,
    minImportance: number
): number {
    const result = native
        .prepare(
            `UPDATE ai_memories
             SET status = 'forgotten', updated_at = datetime('now', 'localtime')
             WHERE status = 'active' AND importance <= ?
               AND COALESCE(last_access_at, created_at) < ?`
        )
        .run(minImportance, cutoffIso)
    return result.changes
}

/**
 * 统计生效记忆总数
 *
 * @param native SQLite 连接
 * @returns 总数
 */
export function countActiveMemories(native: Database.Database): number {
    return (
        (
            native
                .prepare(`SELECT count(*) AS c FROM ai_memories WHERE status = 'active'`)
                .get() as {
                c: number
            }
        ).c ?? 0
    )
}

/**
 * 统计各类状态数量（总数 / 生效 / 已遗忘 / 已过期）
 *
 * @param native SQLite 连接
 * @param nowIso 当前时间（ISO 字符串）
 * @returns 各类数量
 */
export function countStatusMemories(
    native: Database.Database,
    nowIso: string
): { total: number; active: number; forgotten: number; expired: number } {
    const rows = native
        .prepare(
            `SELECT status,
                    count(*) AS c,
                    sum(CASE WHEN status = 'active' AND expires_at IS NOT NULL AND expires_at < ? THEN 1 ELSE 0 END) AS expired
             FROM ai_memories
             GROUP BY status`
        )
        .all(nowIso) as Array<{ status: string; c: number; expired: number }>
    let total = 0
    let active = 0
    let forgotten = 0
    let expired = 0
    for (const row of rows) {
        total += row.c
        if (row.status === 'active') {
            active += row.c
            expired += row.expired ?? 0
        } else if (row.status === 'forgotten') {
            forgotten += row.c
        }
    }
    return { total, active, forgotten, expired }
}

/**
 * 按类型统计生效记忆分布
 *
 * @param native SQLite 连接
 * @returns 类型 → 条数
 */
export function countByType(native: Database.Database): TypeCountRow[] {
    return native
        .prepare(
            `SELECT type, count(*) AS c FROM ai_memories WHERE status = 'active' GROUP BY type`
        )
        .all() as TypeCountRow[]
}

/**
 * 统计关联知识库文件的记忆数
 *
 * @param native SQLite 连接
 * @returns 关联条数
 */
export function countLinkedMemories(native: Database.Database): number {
    return (
        (
            native
                .prepare(
                    `SELECT count(*) AS c FROM ai_memories WHERE status = 'active' AND link_path IS NOT NULL`
                )
                .get() as { c: number }
        ).c ?? 0
    )
}

/**
 * 转义 LIKE 通配符（\ % _），保证按字面子串匹配
 *
 * @param text 原文
 * @returns 转义后文本
 */
function escapeLike(text: string): string {
    return text.replace(/[\\%_]/g, (ch) => `\\${ch}`)
}

/**
 * 构造 FTS5 MATCH 表达式（trigram 分词，整句短语匹配）
 *
 * 引号包裹 + 双引号转义，防止查询注入 FTS 语法。
 *
 * @param query 查询文本
 * @returns MATCH 表达式
 */
function buildFtsQuery(query: string): string {
    return `"${query.replace(/"/g, '""')}"`
}
