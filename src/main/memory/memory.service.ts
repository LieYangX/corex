/**
 * AI 记忆服务门面（唯一对外入口）
 *
 * 编排领域操作：写入（去重合并）→ 召回 / 检索 → 列表 / 详情 / 删除 →
 * 关联跳转（link_path 读知识库原文）→ 统计 → 维护（合并 / 过期 / LRU）。
 * 一切依赖显式注入（SQLite 访问器 + 嵌入 Provider + 配置），
 * 测试可全部替换为内存库 + fake embedder，毫秒级稳定。
 */

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import type Database from 'better-sqlite3'
import type {
    AiMemory,
    MemoryHit,
    MemoryListFilter,
    MemorySource,
    MemoryStats,
    MemoryStatus,
    MemoryType
} from '@shared/types'
import * as repo from './memory.repository'
import { recallMemories, toMemory, type RecallOptions } from './memory.retrieval'
import { splitAtomicContent } from './memory.atoms'
import {
    DEFAULT_MEMORY_CONFIG,
    memoryTypeRegistry,
    type EmbeddingProvider,
    type MemoryConfig
} from './memory.types'

/** 记忆写入入参 */
export interface AddMemoryInput {
    content: string
    type?: MemoryType
    importance?: number
    /** 有值则为临时记忆（小时），无值永久 */
    ttlHours?: number
    source?: MemorySource
    sourceId?: string
    linkPath?: string
    projectKey?: string | null
}

/** 记忆更新入参（字段缺省保持原值；ttlHours 传 null 转为永久；status 可恢复遗忘） */
export interface UpdateMemoryInput {
    content?: string
    type?: MemoryType
    importance?: number
    ttlHours?: number | null
    linkPath?: string | null
    status?: MemoryStatus
    projectKey?: string | null
}

/** 合并 / 清理结果 */
export interface MergeResult {
    merged: number
    removed: number
}

export interface CleanupResult {
    expired: number
    lru: number
    kept: number
}

/** 记忆拆分入参（超长记忆 → 多条原子记忆） */
export interface SplitMemoryInput {
    /** 单条上限（字符，缺省跟随配置 atomicMaxChars） */
    maxChars?: number
    /** 拆分后统一使用的类型（用于顺手纠正「任务流水被存成 knowledge」） */
    type?: MemoryType
    /** 是否软删原记忆（默认 true：拆分后原件不再参与召回） */
    forgetOriginal?: boolean
}

/** 记忆拆分结果 */
export interface SplitMemoryResult {
    /** 原记忆（拆分前快照） */
    source: AiMemory
    /** 新建的原子记忆（内容本就不超上限时为空） */
    created: AiMemory[]
}

/** 服务依赖（显式注入） */
export interface MemoryServiceDeps {
    /** SQLite 连接访问器（懒加载，避免模块加载期依赖数据库已初始化） */
    getNative: () => Database.Database
    /** 嵌入 Provider（复用 kb-embedder，测试传 fake） */
    embedder: EmbeddingProvider
    /** 记忆配置（缺省默认值） */
    config?: Partial<MemoryConfig>
    /** 相似合并阈值动态提供者（如跟随设置页配置；缺省用 config.mergeThreshold） */
    mergeThreshold?: () => number
}

/**
 * 记忆服务（门面）
 */
export class MemoryService {
    private readonly config: MemoryConfig

    /**
     * 构造记忆服务
     *
     * @param deps 服务依赖
     */
    constructor(private readonly deps: MemoryServiceDeps) {
        this.config = { ...DEFAULT_MEMORY_CONFIG, ...deps.config }
    }

    /**
     * 写入一条记忆（自动嵌入；与现有相似记忆余弦 > 阈值时合并去重）
     *
     * 嵌入失败时降级为仅关键词索引（记忆仍可被检索，不阻塞写入）。
     *
     * @param input 记忆数据
     * @returns 新记忆
     */
    async add(input: AddMemoryInput): Promise<AiMemory> {
        const content = input.content.trim()
        if (!content) {
            throw new Error('记忆内容不能为空')
        }
        const meta = memoryTypeRegistry.get(input.type ?? 'fact')
        const type = input.type ?? 'fact'
        const importance = clampImportance(input.importance ?? meta?.defaultImportance ?? 5)
        const ttlHours = input.ttlHours ?? meta?.defaultTtlHours ?? null
        const now = new Date()
        const expiresAt = ttlHours ? addHours(now, ttlHours).toISOString() : null
        const projectKey = normalizeProjectKey(input.projectKey ?? null)
        const native = this.deps.getNative()

        // 相似合并去重：与新内容余弦 > 阈值且重要度不高于新记忆的旧记忆，合并后删除
        const vector = await this.embedSafely(content)
        if (vector) {
            const similar = repo.findSimilarMemories(native, vector, this.getMergeThreshold(), -1, {
                projectKey,
                source: input.source ?? 'manual',
                sourceId: input.sourceId ?? null,
                linkPath: input.linkPath ?? null
            })
            for (const cand of similar) {
                const existing = repo.findMemoryById(native, cand.id)
                if (
                    existing &&
                    existing.project_key === projectKey &&
                    existing.importance <= importance
                ) {
                    const merged = repo.updateMemoryFields(native, existing.id, {
                        content: `${content}\n---\n${existing.content}`,
                        importance,
                        ttlHours: null,
                        expiresAt: null
                    })
                    // 内容变化需重建向量与关键词索引（保持三表一致）
                    this.reindexVector(native, merged as repo.MemoryRow, vector)
                    return toMemory(merged as repo.MemoryRow, now.toISOString())
                }
            }
        }

        // 无相似记忆：三表同事务写入（记忆 + 向量 + FTS）
        const insert = native.transaction(() => {
            const row = repo.insertMemory(native, {
                type,
                content,
                importance,
                ttlHours,
                expiresAt,
                source: input.source ?? 'manual',
                sourceId: input.sourceId ?? null,
                linkPath: input.linkPath ?? null,
                projectKey
            })
            if (vector) {
                repo.insertVector(native, row.id, vector)
            }
            repo.insertFts(native, row.id, content)
            return row
        })
        return toMemory(insert(), now.toISOString())
    }

    /**
     * 更新记忆（内容变化则重新嵌入；可改类型 / 重要度 / 续期 / 关联）
     *
     * @param id 记忆 id
     * @param patch 更新字段
     * @returns 更新后的记忆
     * @throws 记忆不存在时抛出异常
     */
    async update(id: number, patch: UpdateMemoryInput): Promise<AiMemory> {
        const native = this.deps.getNative()
        const current = repo.findMemoryById(native, id)
        if (!current) {
            throw new Error('记忆不存在')
        }
        const now = new Date()
        // 内容变化 → 重建向量 + 关键词索引
        let contentChanged = false
        if (patch.content !== undefined && patch.content.trim() !== current.content) {
            contentChanged = true
            await this.reindexContent(native, id, patch.content.trim())
        }
        // 续期 / 转永久：ttlHours 有值则重算过期时间，null 清除
        let ttlHours = current.ttl_hours
        let expiresAt = current.expires_at
        if (patch.ttlHours !== undefined) {
            ttlHours = patch.ttlHours
            expiresAt = patch.ttlHours ? addHours(now, patch.ttlHours).toISOString() : null
        }
        const fields: repo.MemoryUpdateFields = {
            type: patch.type,
            importance:
                patch.importance !== undefined ? clampImportance(patch.importance) : undefined,
            ttlHours,
            expiresAt,
            linkPath: patch.linkPath,
            projectKey:
                patch.projectKey === undefined ? undefined : normalizeProjectKey(patch.projectKey)
        }
        if (contentChanged) {
            fields.content = patch.content?.trim()
        }
        const updated = repo.updateMemoryFields(native, id, fields)
        // 状态切换（恢复遗忘记忆等）：不触发重新嵌入
        if (patch.status !== undefined) {
            repo.setMemoryStatus(native, id, patch.status)
            return toMemory(repo.findMemoryById(native, id) as repo.MemoryRow, now.toISOString())
        }
        return toMemory(updated as repo.MemoryRow, now.toISOString())
    }

    /**
     * 核心召回（任务开始 / 请求前调用，把相关记忆注入上下文）
     *
     * @param context 当前上下文（任务描述 / 用户请求）
     * @param opts 检索选项
     * @returns 命中列表
     */
    recall(context: string, opts?: Omit<RecallOptions, 'applyDecay'>): Promise<MemoryHit[]> {
        return recallMemories(
            this.deps.getNative(),
            this.deps.embedder,
            context,
            { ...opts, projectKey: normalizeProjectFilter(opts?.projectKey) },
            this.config
        )
    }

    /**
     * 定向检索（AI 显式搜索，同上算法但不衰减）
     *
     * @param query 查询文本
     * @param opts 检索选项
     * @returns 命中列表
     */
    search(query: string, opts?: Omit<RecallOptions, 'applyDecay'>): Promise<MemoryHit[]> {
        return recallMemories(
            this.deps.getNative(),
            this.deps.embedder,
            query,
            { ...opts, projectKey: normalizeProjectFilter(opts?.projectKey), applyDecay: false },
            this.config
        )
    }

    /**
     * 列表查询
     *
     * @param filter 筛选条件
     * @returns 记忆列表（新建在前）
     */
    list(filter: MemoryListFilter = {}): AiMemory[] {
        const nowIso = new Date().toISOString()
        return repo
            .listMemories(this.deps.getNative(), {
                ...filter,
                projectKey: normalizeProjectFilter(filter.projectKey)
            })
            .map((row) => toMemory(row, nowIso))
    }

    /**
     * 查看单条记忆（读取即累计访问计数、刷新访问时间）
     *
     * @param id 记忆 id
     * @returns 记忆（不存在返回 null）
     */
    get(id: number): AiMemory | null {
        const native = this.deps.getNative()
        const row = repo.findMemoryById(native, id)
        if (!row) {
            return null
        }
        repo.touchMemoryAccess(native, id)
        // 触摸后重读：返回累计后的访问计数（旧行仍是触摸前快照）
        return toMemory(repo.findMemoryById(native, id) as repo.MemoryRow, new Date().toISOString())
    }

    /**
     * 删除记忆（软删 → status=forgotten；permanent 物理删除）
     *
     * @param id 记忆 id
     * @param opts 删除选项
     */
    remove(id: number, opts: { permanent?: boolean } = {}): void {
        const native = this.deps.getNative()
        if (opts.permanent) {
            repo.deleteFtsByMemory(native, id)
            repo.deleteMemoryRow(native, id)
            return
        }
        repo.setMemoryStatus(native, id, 'forgotten')
    }

    /**
     * 关联跳转：读取记忆 link_path 对应知识库文件内容片段（供 AI 读原文）
     *
     * @param id 记忆 id
     * @returns 路径与内容片段（无关联 / 文件不可读返回 null）
     */
    async resolveLink(id: number): Promise<{ path: string; content: string } | null> {
        const row = repo.findMemoryById(this.deps.getNative(), id)
        if (!row?.link_path) {
            return null
        }
        try {
            const text = await readFile(row.link_path, 'utf-8')
            return { path: row.link_path, content: text.slice(0, MAX_LINK_CONTENT) }
        } catch {
            // 关联文件缺失 / 非文本：返回 null（不阻塞记忆读取）
            return null
        }
    }

    /**
     * 统计概览
     *
     * @returns 统计信息
     */
    stats(): MemoryStats {
        const native = this.deps.getNative()
        const nowIso = new Date().toISOString()
        const status = repo.countStatusMemories(native, nowIso)
        const byType: Record<string, number> = {}
        for (const row of repo.countByType(native)) {
            byType[row.type] = row.c
        }
        return {
            total: status.total,
            active: status.active,
            forgotten: status.forgotten,
            expired: status.expired,
            byType,
            linked: repo.countLinkedMemories(native)
        }
    }

    /**
     * 相似合并：扫描余弦 > 阈值的记忆对，自动合并（保留高重要度，内容拼接）
     *
     * @param threshold 相似度阈值（缺省跟随配置）
     * @returns 合并结果
     */
    async merge(threshold?: number): Promise<MergeResult> {
        const native = this.deps.getNative()
        const min = threshold ?? this.getMergeThreshold()
        const rows = repo.listMemories(native, { status: 'active' })
        // 只对有向量的记忆做语义比较（无向量走关键词索引，不参与合并）
        const vectorRows = native
            .prepare('SELECT memory_id, embedding FROM mem_vectors')
            .all() as Array<{ memory_id: number; embedding: Buffer }>
        const vecById = new Map(vectorRows.map((row) => [row.memory_id, row.embedding]))
        let merged = 0
        let removed = 0
        const skipIds = new Set<number>()
        for (const row of rows) {
            if (skipIds.has(row.id)) {
                continue
            }
            const vec = vecById.get(row.id)
            if (!vec) {
                continue
            }
            const similar = repo.findSimilarMemories(native, vec, min, row.id, {
                projectKey: row.project_key,
                source: row.source,
                sourceId: row.source_id,
                linkPath: row.link_path
            })
            for (const cand of similar) {
                if (skipIds.has(cand.id)) {
                    continue
                }
                const other = repo.findMemoryById(native, cand.id)
                if (!other || other.id <= row.id || other.project_key !== row.project_key) {
                    continue
                }
                // 保留重要度更高者，内容拼接（旧内容作补充）
                const keep = other.importance >= row.importance ? other : row
                const drop = other.importance >= row.importance ? row : other
                const mergedContent = `${keep.content}\n---\n${drop.content}`
                repo.updateMemoryFields(native, keep.id, {
                    content: mergedContent,
                    importance: Math.max(keep.importance, drop.importance)
                })
                await this.reindexContent(native, keep.id, mergedContent)
                repo.deleteFtsByMemory(native, drop.id)
                repo.deleteMemoryRow(native, drop.id)
                skipIds.add(drop.id)
                merged++
                removed++
                if (drop.id === row.id) {
                    break
                }
            }
        }
        return { merged, removed }
    }

    /**
     * 清理：过期记忆软删 + LRU 冷落淘汰
     *
     * @returns 清理结果
     */
    cleanup(): CleanupResult {
        const native = this.deps.getNative()
        const now = new Date()
        const nowIso = now.toISOString()
        const expired = repo.expireMemories(native, nowIso)
        const cutoff = new Date(now.getTime() - this.config.lruIdleDays * 86_400_000).toISOString()
        const lru = repo.lruMemories(native, cutoff, this.config.lruMinImportance)
        const kept = repo.countActiveMemories(native)
        return { expired, lru, kept }
    }

    /**
     * 拆分超长记忆为多条原子记忆（把「一条塞一整篇」的历史数据纠正过来）
     *
     * 拆分按语义边界（行 / 句 / 分句，见 memory.atoms）进行，每条 ≤ maxChars；
     * 原记忆默认软删（forgetOriginal=false 可保留，两者并存便于人工比对）。
     * 先软删原件再写入原子片段：避免写入时的相似合并把新片段又合并回原件。
     *
     * @param id 记忆 id
     * @param input 拆分选项（上限 / 统一类型 / 是否软删原件）
     * @returns 原记忆快照与新建的原子记忆（内容本就不超上限时 created 为空）
     * @throws 记忆不存在时抛出异常
     */
    async split(id: number, input: SplitMemoryInput = {}): Promise<SplitMemoryResult> {
        const native = this.deps.getNative()
        const row = repo.findMemoryById(native, id)
        if (!row) {
            throw new Error('记忆不存在')
        }
        const source = toMemory(row, new Date().toISOString())
        const atoms = splitAtomicContent(
            row.content,
            clampAtomicMaxChars(input.maxChars ?? this.config.atomicMaxChars)
        )
        if (atoms.length <= 1) {
            return { source, created: [] }
        }
        const forgetOriginal = input.forgetOriginal !== false
        if (forgetOriginal) {
            repo.setMemoryStatus(native, id, 'forgotten')
        }
        const ttlHours = remainingTtlHours(row)
        const created: AiMemory[] = []
        try {
            for (const atom of atoms) {
                created.push(
                    await this.add({
                        content: atom,
                        type: (input.type ?? row.type) as MemoryType,
                        importance: row.importance,
                        ...(ttlHours !== null ? { ttlHours } : {}),
                        source: row.source as MemorySource,
                        projectKey: row.project_key,
                        ...(row.source_id ? { sourceId: row.source_id } : {}),
                        ...(row.link_path ? { linkPath: row.link_path } : {})
                    })
                )
            }
        } catch (error: unknown) {
            // 原子写入失败：恢复原记忆状态，避免「既没拆开也找不回原件」
            if (forgetOriginal) {
                repo.setMemoryStatus(native, id, 'active')
            }
            throw error
        }
        return { source, created }
    }

    /**
     * 读取原子记忆长度上限（工具层提示 / 校验用）
     *
     * @returns 上限字符数
     */
    getAtomicMaxChars(): number {
        return this.config.atomicMaxChars
    }

    /**
     * 失效链接校正（P5：知识库 ↔ 记忆联动）
     *
     * 扫描带 link_path 的生效记忆，指向的文件已被删除时清空链接
     * （知识库变更 / 自动维护时调用，保证「记忆 → 原文」始终可核对）。
     *
     * @returns 校正的记忆数
     */
    reconcileLinks(): number {
        const native = this.deps.getNative()
        const rows = repo.listMemories(native, { status: 'active' })
        let fixed = 0
        for (const row of rows) {
            if (row.link_path && !existsSync(row.link_path)) {
                repo.updateMemoryFields(native, row.id, { linkPath: null })
                fixed++
            }
        }
        return fixed
    }

    /**
     * 获取相似合并阈值（优先动态提供者，如设置页配置）
     *
     * @returns 合并阈值
     */
    private getMergeThreshold(): number {
        return this.deps.mergeThreshold?.() ?? this.config.mergeThreshold
    }

    /**
     * 内容变更后重建向量与关键词索引（保证三表一致，调用方 await 后才返回）
     *
     * @param native SQLite 连接
     * @param id 记忆 id
     * @param content 新内容
     */
    private async reindexContent(
        native: Database.Database,
        id: number,
        content: string
    ): Promise<void> {
        repo.deleteVectorByMemory(native, id)
        repo.deleteFtsByMemory(native, id)
        repo.insertFts(native, id, content)
        // 重新嵌入失败时降级为仅关键词索引（不抛异常）
        const vec = await this.embedSafely(content)
        if (vec) {
            repo.insertVector(native, id, vec)
        }
    }

    /**
     * 用新向量替换记忆向量（合并去重场景：保留旧记忆 id，换新向量）
     *
     * @param native SQLite 连接
     * @param row 记忆行
     * @param vector 新向量
     */
    private reindexVector(native: Database.Database, row: repo.MemoryRow, vector: Buffer): void {
        repo.deleteVectorByMemory(native, row.id)
        repo.insertVector(native, row.id, vector)
        repo.deleteFtsByMemory(native, row.id)
        repo.insertFts(native, row.id, row.content)
    }

    /**
     * 安全嵌入（模型缺失 / 推理失败返回 null，不抛异常）
     *
     * @param text 文本
     * @returns 向量字节或 null
     */
    private async embedSafely(text: string): Promise<Buffer | null> {
        try {
            const vec = await this.deps.embedder.embed(text)
            return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength)
        } catch {
            // 嵌入模型缺失 / 推理失败：降级为仅关键词索引，不阻塞记忆写入
            return null
        }
    }
}

/** 关联文件内容片段最大字符数 */
const MAX_LINK_CONTENT = 12_000

/** 规范项目标识，空串表示显式全局，null 表示未指定。 */
function normalizeProjectKey(value: string | null): string | null {
    if (value === null || value === '') return value
    const normalized = value.trim()
    if (!normalized || normalized.length > 200) throw new Error('项目标识不能为空或超过 200 个字符')
    return normalized
}

/** 查询时空白项目标识视为错误，避免意外扩大查询范围。 */
function normalizeProjectFilter(value: string | undefined): string | undefined {
    if (value === undefined) return undefined
    const normalized = normalizeProjectKey(value)
    if (!normalized) throw new Error('查询项目标识不能为空')
    return normalized
}

/** 原子记忆上限的合法区间（过小会切碎语义，过大失去原子性） */
const ATOMIC_MIN_CHARS = 40
const ATOMIC_MAX_CHARS = 2000

/**
 * 归一化原子记忆长度上限到合法区间
 *
 * @param value 上限字符数
 * @returns 限制后的上限
 */
function clampAtomicMaxChars(value: number): number {
    if (!Number.isFinite(value)) {
        return DEFAULT_MEMORY_CONFIG.atomicMaxChars
    }
    return Math.max(ATOMIC_MIN_CHARS, Math.min(ATOMIC_MAX_CHARS, Math.floor(value)))
}

/**
 * 计算临时记忆的剩余时长（拆分时沿用，避免续期或提前过期）
 *
 * @param row 记忆行
 * @returns 剩余小时数（永久记忆返回 null）
 */
function remainingTtlHours(row: repo.MemoryRow): number | null {
    if (!row.expires_at) {
        return null
    }
    const remainingMs = new Date(row.expires_at).getTime() - Date.now()
    return Math.max(1, Math.round(remainingMs / 3_600_000))
}

/**
 * 归一化重要度到合法区间（1-10）
 *
 * @param value 重要度
 * @returns 限制后的重要度
 */
function clampImportance(value: number): number {
    if (!Number.isFinite(value)) {
        return 5
    }
    return Math.max(1, Math.min(10, Math.round(value)))
}

/**
 * 时间加小时
 *
 * @param date 基准时间
 * @param hours 小时数
 * @returns 计算后的时间
 */
function addHours(date: Date, hours: number): Date {
    return new Date(date.getTime() + hours * 3_600_000)
}
