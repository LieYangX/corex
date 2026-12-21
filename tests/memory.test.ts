/**
 * AI 记忆系统测试
 *
 * 覆盖：CRUD / 类型与重要度默认值 / 临时记忆过期 / 写入去重合并 /
 * 召回排序（重要度加权）/ 软删与恢复 / 永久删除 / 手动合并 / 过期与 LRU 清理 / 统计。
 * 使用内存 SQLite + 迁移（mem_fts 随迁移创建）+ fake embedder（字符二元组确定性向量）。
 */

import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { join } from 'node:path'
import {
    closeDatabaseConnection,
    getNativeDatabase,
    initializeDatabaseConnection
} from '../src/main/database/drizzle'
import { runMigrations } from '../src/main/database/drizzle/migrations'
// 直接导入核心模块（electron-free），绕过装配层 index.ts（其接线 kb-embedder 依赖 electron）
import { MemoryService } from '../src/main/memory/memory.service'
import type { EmbeddingProvider } from '../src/main/memory/memory.types'

/** 迁移 SQL 目录 */
const migrationsDir = join(__dirname, '../src/main/database/drizzle/migrations')

/**
 * 字符二元组确定性向量（512 维，L2 归一化）
 *
 * 共享二元组越多的文本向量越接近，语义「相似」可被余弦度量，
 * 使召回排序测试具有确定性（不加载真实 ONNX 模型）。
 */
function fakeEmbed(text: string): Float32Array {
    const dim = 512
    const vec = new Float32Array(dim)
    const lower = text.toLowerCase()
    for (let i = 0; i < lower.length - 1; i++) {
        let hash = 0
        for (let j = i; j < i + 2; j++) {
            hash = (hash * 31 + lower.charCodeAt(j)) >>> 0
        }
        vec[hash % dim] += 1
    }
    let norm = 0
    for (const value of vec) {
        norm += value * value
    }
    norm = Math.sqrt(norm) || 1
    for (let i = 0; i < dim; i++) {
        vec[i] /= norm
    }
    return vec
}

/** fake 嵌入 Provider（维度与真实模型一致） */
const fakeEmbedder: EmbeddingProvider = {
    dimension: 512,
    isReady: () => true,
    embed: (text) => Promise.resolve(fakeEmbed(text))
}

/** 测试服务实例（内存库 + fake embedder + 关闭写入合并便于单独测合并） */
let service: MemoryService

beforeEach(() => {
    initializeDatabaseConnection(':memory:')
    runMigrations(getNativeDatabase(), migrationsDir)
    // mergeThreshold 拉到 0.99：add 时不做自动合并，合并行为由测试显式触发；
    // relevanceMin 降到 0.1：fake 二元组嵌入的余弦量纲远低于真实模型
    // （默认 0.5 是按 bge-small-zh-v1.5 实测标定的），测试只验证截断算法本身
    service = new MemoryService({
        getNative: () => getNativeDatabase(),
        embedder: fakeEmbedder,
        config: { mergeThreshold: 0.99, relevanceMin: 0.1 }
    })
})

afterEach(() => {
    closeDatabaseConnection()
})

describe('基础读写', () => {
    it('写入一条记忆并读取（默认类型 / 重要度 / 来源）', async () => {
        const memory = await service.add({ content: '用户环境是 Windows 11' })
        expect(memory.id).toBeGreaterThan(0)
        expect(memory.type).toBe('fact')
        expect(memory.importance).toBe(5)
        expect(memory.source).toBe('manual')
        expect(memory.expired).toBe(false)
        // 读取即累计访问计数
        const fetched = service.get(memory.id)
        expect(fetched?.content).toBe('用户环境是 Windows 11')
        expect(fetched?.access_count).toBe(1)
        // 列表与统计
        expect(service.list()).toHaveLength(1)
        const stats = service.stats()
        expect(stats.active).toBe(1)
        expect(stats.byType.fact).toBe(1)
    })

    it('支持自定义类型 / 重要度 / 来源 / 关联文件', async () => {
        const memory = await service.add({
            content: '注释必须用中文',
            type: 'preference',
            importance: 8,
            source: 'ai',
            sourceId: 'task-3',
            linkPath: '/tmp/guide.md'
        })
        expect(memory.type).toBe('preference')
        expect(memory.importance).toBe(8)
        expect(memory.source).toBe('ai')
        expect(memory.source_id).toBe('task-3')
        expect(memory.link_path).toBe('/tmp/guide.md')
        // 关联文件计数
        expect(service.stats().linked).toBe(1)
    })

    it('更新记忆（内容变化重建索引，续期与恢复）', async () => {
        const memory = await service.add({ content: '旧内容' })
        // 改内容
        const updated = await service.update(memory.id, { content: '新内容' })
        expect(updated.content).toBe('新内容')
        // 升重要度
        const boosted = await service.update(memory.id, { importance: 9 })
        expect(boosted.importance).toBe(9)
        // 设临时过期
        const temp = await service.update(memory.id, { ttlHours: 24 })
        expect(temp.ttl_hours).toBe(24)
        expect(temp.expires_at).not.toBeNull()
        // 转永久
        const permanent = await service.update(memory.id, { ttlHours: null })
        expect(permanent.ttl_hours).toBeNull()
        expect(permanent.expires_at).toBeNull()
        // 更新后内容变化可被召回
        const hits = await service.search('新内容')
        expect(hits.length).toBeGreaterThan(0)
        expect(hits[0].memory.content).toBe('新内容')
    })

    it('更新不存在的记忆抛异常', async () => {
        await expect(service.update(999, { importance: 5 })).rejects.toThrow('记忆不存在')
    })
})

describe('临时记忆过期', () => {
    it('过期记忆不参与召回（includeExpired 可包含）', async () => {
        await service.add({ content: '临时提醒：明天提交 PR', type: 'reminder', ttlHours: 24 })
        // 强制把过期时间改为过去
        getNativeDatabase()
            .prepare(
                "UPDATE ai_memories SET expires_at = datetime('now','-1 day') WHERE content LIKE '%临时提醒%'"
            )
            .run()
        // 默认召回不含过期
        const hits = await service.recall('提交 PR', { top: 5 })
        expect(hits).toHaveLength(0)
        // 显式包含过期
        const withExpired = await service.recall('提交 PR', { top: 5, includeExpired: true })
        expect(withExpired.length).toBeGreaterThan(0)
        expect(withExpired[0].memory.expired).toBe(true)
        // 统计过期数
        expect(service.stats().expired).toBe(1)
    })
})

describe('写入去重合并', () => {
    it('相似记忆写入时自动合并（保留高重要度）', async () => {
        // 先写一条重要度 5 的记忆
        await service.add({ content: '用户要求注释必须使用中文', importance: 5 })
        // 再写内容完全相同的记忆（重要度 8）→ 余弦 1.0 触发合并去重
        const merged = await service.add({
            content: '用户要求注释必须使用中文',
            importance: 8
        })
        expect(service.list()).toHaveLength(1)
        expect(merged.importance).toBe(8)
        expect(merged.content).toContain('注释必须使用中文')
    })
})

describe('召回排序', () => {
    it('相关记忆排在无关记忆前，且按相关度断层截断无关候选', async () => {
        await service.add({ content: '用户要求注释用中文', importance: 5 })
        await service.add({ content: '今天天气很好适合散步', importance: 5 })
        const hits = await service.recall('代码注释用什么语言', { top: 5 })
        // 断层截断：无关记忆与首位相关记忆相关度落差过大时直接丢弃，不再用低分候选凑满 top
        expect(hits.length).toBeGreaterThanOrEqual(1)
        expect(hits[0].memory.content).toContain('注释')
        // 相关度是绝对分（跨查询可比），且与 scoreBreakdown.relevance 一致
        expect(hits[0].relevance).toBeGreaterThan(0)
        expect(hits.every((hit) => hit.scoreBreakdown.relevance === hit.relevance)).toBe(true)
        // 命中带分数分解（可观测）
        expect(hits[0].scoreBreakdown.fused).toBeGreaterThan(0)
        expect(hits[0].scoreBreakdown.importance).toBe(0.5)
    })

    it('重要度高的记忆排前', async () => {
        // 内容高度相似（但低于 0.99 阈值避免写入合并），重要度不同
        await service.add({ content: '部署需要先构建前端产物', importance: 2 })
        await service.add({ content: '部署必须构建前端再发布', importance: 10 })
        const hits = await service.recall('部署发布', { top: 5 })
        expect(hits[0].memory.importance).toBe(10)
    })

    it('按类型 / 重要度下限过滤', async () => {
        await service.add({ content: '用户喜欢深色主题', type: 'preference', importance: 6 })
        await service.add({ content: '项目当前处于重构阶段', type: 'task_state', importance: 4 })
        const pref = await service.recall('主题偏好', { type: 'preference' })
        expect(pref.every((hit) => hit.memory.type === 'preference')).toBe(true)
        const important = await service.recall('重构', { minImportance: 5 })
        expect(important.every((hit) => hit.memory.importance >= 5)).toBe(true)
    })
})

describe('删除与恢复', () => {
    it('软删后不参与召回，可恢复', async () => {
        const memory = await service.add({ content: '踩坑记录：迁移后必须重新构建', importance: 7 })
        service.remove(memory.id)
        // 状态为遗忘，不再被召回
        expect(service.get(memory.id)?.status).toBe('forgotten')
        expect(await service.recall('迁移构建', { top: 5 })).toHaveLength(0)
        // 恢复
        await service.update(memory.id, { status: 'active' })
        expect(service.get(memory.id)?.status).toBe('active')
        expect(await service.recall('迁移构建', { top: 5 })).toHaveLength(1)
    })

    it('永久删除后记录消失', async () => {
        const memory = await service.add({ content: '临时草稿记忆' })
        service.remove(memory.id, { permanent: true })
        expect(service.get(memory.id)).toBeNull()
        expect(service.list()).toHaveLength(0)
    })
})

describe('维护：合并 / 清理', () => {
    it('手动合并相似记忆对', async () => {
        // 高度相似但低于 0.99（写入时不自动合并），merge(0.5) 才触发
        await service.add({ content: '发布流程包含版本号自增', importance: 5 })
        await service.add({ content: '发布流程必须包含版本号自增', importance: 6 })
        const result = await service.merge(0.5)
        expect(result.merged).toBe(1)
        expect(result.removed).toBe(1)
        // 合并后只剩一条，保留高重要度
        const list = service.list()
        expect(list).toHaveLength(1)
        expect(list[0].importance).toBe(6)
    })

    it('清理过期与 LRU 冷落记忆', async () => {
        // 过期记忆（临时 + 强制过期）
        await service.add({ content: '过期提醒', type: 'reminder', ttlHours: 1 })
        getNativeDatabase()
            .prepare(
                "UPDATE ai_memories SET expires_at = datetime('now','-1 day') WHERE content = '过期提醒'"
            )
            .run()
        // LRU 冷落记忆（重要度 1 + 久未访问）
        await service.add({ content: '冷落记忆', importance: 1 })
        getNativeDatabase()
            .prepare(
                "UPDATE ai_memories SET last_access_at = datetime('now','-100 day') WHERE content = '冷落记忆'"
            )
            .run()
        // 常驻记忆（高重要度，不被清理）
        await service.add({ content: '重要常驻记忆', importance: 9 })

        const result = service.cleanup()
        expect(result.expired).toBe(1)
        expect(result.lru).toBe(1)
        expect(result.kept).toBe(1)
        // 常驻记忆仍生效
        expect(service.stats().active).toBe(1)
    })
})

describe('列表筛选与统计', () => {
    it('按类型 / 状态 / 关键字筛选', async () => {
        await service.add({ content: '用户喜欢扁平化界面', type: 'preference' })
        await service.add({ content: '本轮迭代已完成', type: 'episode' })
        // 关键字
        expect(service.list({ keyword: '扁平化' })).toHaveLength(1)
        // 类型
        expect(service.list({ type: 'episode' })).toHaveLength(1)
        // 软删后按状态筛选可见
        const memory = service.list({ type: 'preference' })[0]
        service.remove(memory.id)
        expect(service.list({ status: 'forgotten' })).toHaveLength(1)
        expect(service.list({ status: 'active' })).toHaveLength(1)
    })

    it('统计按类型分布', async () => {
        await service.add({ content: '事实 A', type: 'fact' })
        await service.add({ content: '偏好 B', type: 'preference' })
        await service.add({ content: '偏好 C', type: 'preference' })
        const stats = service.stats()
        expect(stats.total).toBe(3)
        expect(stats.byType.fact).toBe(1)
        expect(stats.byType.preference).toBe(2)
    })
})

describe('记忆项目范围', () => {
    it('项目查询包含该项目和全局记忆，不包含其他项目及未指定范围', async () => {
        const global = await service.add({ content: '审批规则验证', projectKey: '' })
        const projectA = await service.add({ content: '审批规则验证', projectKey: '项目A' })
        const projectB = await service.add({ content: '审批规则验证', projectKey: '项目B' })
        const unknown = await service.add({ content: '审批规则验证' })

        expect(new Set(service.list({ projectKey: '项目A' }).map((item) => item.id))).toEqual(
            new Set([global.id, projectA.id])
        )
        expect(service.list()).toHaveLength(4)
        for (const query of ['审批规则验证', '审批']) {
            const hits = await service.search(query, { projectKey: '项目A', minRelevance: 0 })
            expect(new Set(hits.map((item) => item.memory.id))).toEqual(
                new Set([global.id, projectA.id])
            )
        }
        const recalled = await service.recall('审批规则验证', {
            projectKey: '项目B',
            minRelevance: 0
        })
        expect(new Set(recalled.map((item) => item.memory.id))).toEqual(
            new Set([global.id, projectB.id])
        )
        expect(unknown.project_key).toBeNull()
    })

    it('自动去重和手动合并不跨范围，修改范围后可按新范围查询', async () => {
        const projectA = await service.add({ content: '审批流程金额校验', projectKey: '项目A' })
        const projectB = await service.add({ content: '审批流程金额校验', projectKey: '项目B' })
        expect(projectB.id).not.toBe(projectA.id)
        expect((await service.merge(0.8)).merged).toBe(0)
        await service.update(projectB.id, { projectKey: '' })
        expect(service.list({ projectKey: '项目A' }).map((item) => item.id)).toContain(projectB.id)
        await service.update(projectB.id, { projectKey: null })
        expect(service.list({ projectKey: '项目A' }).map((item) => item.id)).not.toContain(
            projectB.id
        )
    })

    it('相似内容来自不同任务或原文时保留各自来源', async () => {
        const first = await service.add({
            content: '审批流程金额校验',
            projectKey: '项目A',
            source: 'task',
            sourceId: '1',
            linkPath: 'a.md'
        })
        const second = await service.add({
            content: '审批流程金额校验',
            projectKey: '项目A',
            source: 'task',
            sourceId: '2',
            linkPath: 'b.md'
        })
        expect(second.id).not.toBe(first.id)
        expect((await service.merge(0.8)).merged).toBe(0)
        expect(service.get(first.id)?.link_path).toBe('a.md')
        expect(service.get(second.id)?.link_path).toBe('b.md')
    })

    it('拒绝空白项目筛选，避免意外查询全部记忆', async () => {
        await service.add({ content: '项目范围验证', projectKey: ' 项目A ' })
        expect(service.list({ projectKey: ' 项目A ' })).toHaveLength(1)
        expect(() => service.list({ projectKey: '  ' })).toThrow('项目标识')
        expect(() => service.recall('项目范围验证', { projectKey: '' })).toThrow('项目标识')
        await expect(service.add({ content: '无效项目', projectKey: '  ' })).rejects.toThrow(
            '项目标识'
        )
    })

    it('其他项目的相似记忆不会占满当前项目的候选', async () => {
        const target = await service.add({ content: '审批规则样例', projectKey: '项目A' })
        for (let index = 0; index < 110; index++) {
            await service.add({
                content: '审批规则样例',
                projectKey: '项目B',
                source: 'task',
                sourceId: String(index)
            })
        }
        const hits = await service.search('审批规则样例', { projectKey: '项目A', minRelevance: 0 })
        expect(hits.map((item) => item.memory.id)).toEqual([target.id])
        const merged = await service.add({ content: '审批规则样例', projectKey: '项目A' })
        expect(merged.id).toBe(target.id)
    })
})
