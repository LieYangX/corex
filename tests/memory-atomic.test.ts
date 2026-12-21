/**
 * 记忆原子化 + 相关度断层截断测试
 *
 * 覆盖三件事（对应「记忆一条塞一整篇」「分数没有区分度」两个问题的修复）：
 * 1. splitAtomicContent：长文本按语义边界切成 ≤ 上限的原子片段（编号 / 句子 / 硬切兜底）；
 * 2. gateByRelevance：按相关度断层截断（噪声底 + 最大落差截断 + 首条必留 + 保持原顺序）；
 * 3. MemoryService.split：拆分落到库里（原件软删、片段数正确、类型可纠正、语义可召回）。
 */

import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { join } from 'node:path'
import {
    closeDatabaseConnection,
    getNativeDatabase,
    initializeDatabaseConnection
} from '../src/main/database/drizzle'
import { runMigrations } from '../src/main/database/drizzle/migrations'
import { MemoryService } from '../src/main/memory/memory.service'
import { splitAtomicContent, DEFAULT_ATOMIC_MAX_CHARS } from '../src/main/memory/memory.atoms'
import { gateByRelevance } from '../src/main/memory/memory.retrieval'
import { DEFAULT_MEMORY_CONFIG, type EmbeddingProvider } from '../src/main/memory/memory.types'

/** 迁移 SQL 目录 */
const migrationsDir = join(__dirname, '../src/main/database/drizzle/migrations')

/** 字符二元组确定性向量（与 memory.test.ts 同款，512 维归一化） */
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

/** fake 嵌入 Provider */
const fakeEmbedder: EmbeddingProvider = {
    dimension: 512,
    isReady: () => true,
    embed: (text) => Promise.resolve(fakeEmbed(text))
}

/** 构造可被断层截断的最小命中（id + 相关度） */
function hit(id: number, relevance: number): { memory: { id: number }; relevance: number } {
    return { memory: { id }, relevance }
}

describe('splitAtomicContent：长文切原子', () => {
    it('短内容原样返回单条', () => {
        expect(splitAtomicContent('用户要求注释用中文')).toEqual(['用户要求注释用中文'])
    })

    it('空内容返回空数组（全空白同样为空）', () => {
        expect(splitAtomicContent('')).toEqual([])
        expect(splitAtomicContent('   \n\n  ')).toEqual([])
    })

    it('按编号要点切分，并去掉行首标记', () => {
        const content = [
            '1. 后端改造完成：新增待办流转接口 /todo/flow，加入状态机校验。',
            '2. 接口路径统一为 /api/todo/**，网关放行规则同步更新，联调已通过。',
            '3. 遗留：待办批量导出未实现，等确认字段口径后再补。'
        ].join('\n')
        const atoms = splitAtomicContent(content, 45)
        expect(atoms.length).toBeGreaterThanOrEqual(3)
        expect(atoms.every((atom) => atom.length <= 45)).toBe(true)
        // 行首编号被去掉，每条独立可读
        expect(atoms[0].startsWith('后端改造完成')).toBe(true)
        expect(atoms.some((atom) => atom.includes('遗留'))).toBe(true)
    })

    it('超长单句按句子边界拆开，每段不超上限', () => {
        const sentence = '这是一句用于测试切分的长句子，它需要被拆开。'
        const atoms = splitAtomicContent(sentence.repeat(20), 100)
        expect(atoms.length).toBeGreaterThan(1)
        expect(atoms.every((atom) => atom.length <= 100)).toBe(true)
        expect(atoms.join('')).toContain('这是一句')
    })

    it('无标点长串硬切兜底（不超上限、内容不丢）', () => {
        const raw = 'a'.repeat(1000)
        const atoms = splitAtomicContent(raw, 120)
        expect(atoms.every((atom) => atom.length <= 120)).toBe(true)
        expect(atoms.join('').length).toBe(1000)
    })

    it('CRLF 归一化 + 默认上限 300', () => {
        expect(DEFAULT_ATOMIC_MAX_CHARS).toBe(300)
        const content = `${'x'.repeat(250)}\r\n${'y'.repeat(250)}`
        const atoms = splitAtomicContent(content)
        expect(atoms.length).toBeGreaterThanOrEqual(2)
        expect(atoms.every((atom) => atom.length <= 300)).toBe(true)
        expect(atoms.join('')).not.toContain('\r')
    })

    it('上限过小时钳制到合法下限（避免把语义切碎）', () => {
        const atoms = splitAtomicContent('x'.repeat(200), 1)
        expect(atoms.every((atom) => atom.length <= 40)).toBe(true)
    })
})

describe('gateByRelevance：相关度截断（绝对门槛 + 背景显著性）', () => {
    const config = DEFAULT_MEMORY_CONFIG

    it('绝对门槛：平坦噪声整片砍掉（候选太少时不做背景统计）', () => {
        // 实测「问我是谁但库里没有自我介绍」的相关度就挤在 0.39~0.44，全是背景噪声
        const flat = [hit(1, 0.443), hit(2, 0.439), hit(3, 0.437), hit(4, 0.433)]
        expect(gateByRelevance(flat, config)).toHaveLength(0)
    })

    it('背景显著性：高出背景（median + 2×MAD）的才是真相关，断层后的尾巴砍掉', () => {
        // 近似实测「Oracle 标识符长度」的分布：真相关 0.60，其后整片 0.40~0.50 是噪声
        const hits = [
            hit(1, 0.6),
            hit(2, 0.5),
            hit(3, 0.48),
            hit(4, 0.47),
            hit(5, 0.46),
            hit(6, 0.46),
            hit(7, 0.45),
            hit(8, 0.44),
            hit(9, 0.43),
            hit(10, 0.42),
            hit(11, 0.41),
            hit(12, 0.4)
        ]
        const kept = gateByRelevance(hits, config).map((item) => item.memory.id)
        // 真相关保留、背景带（0.40~0.50）不凑数
        expect(kept).toContain(1)
        expect(kept.length).toBeLessThanOrEqual(2)
        expect(kept).not.toContain(12)
    })

    it('背景整体抬高时绝对门槛失效，靠显著性判定返回空（泛化查询不再凑 10 条）', () => {
        // 近似实测「数据库连接方式」：整个候选集背景被抬到 0.50~0.54
        const noisy = [0.54, 0.53, 0.525, 0.52, 0.515, 0.51, 0.505, 0.502, 0.5, 0.5].map(
            (value, index) => hit(index + 1, value)
        )
        expect(gateByRelevance(noisy, config)).toHaveLength(0)
    })

    it('同带候选全部保留（多个镜头都在背景之上）', () => {
        // 近似实测「Laya 决策模型怎么用」的 top10：0.550 / 0.532 / 0.523 显著高于背景
        const values = [0.55, 0.532, 0.523, 0.504, 0.497, 0.496, 0.495, 0.494, 0.492, 0.491]
        const hits = values.map((value, index) => hit(index + 1, value))
        expect(gateByRelevance(hits, config).map((item) => item.memory.id)).toEqual([1, 2, 3])
    })

    it('关键词命中免背景检验（内容确实包含查询原文）', () => {
        const noisy = [0.54, 0.53, 0.525, 0.52, 0.515, 0.51, 0.505, 0.502, 0.5, 0.5].map(
            (value, index) => hit(index + 1, value)
        )
        noisy[0] = { ...noisy[0], keywordOnly: true, relevance: 0.55 }
        const kept = gateByRelevance(noisy, config)
        expect(kept).toHaveLength(1)
        expect(kept[0].memory.id).toBe(1)
    })

    it('保持入参顺序（截断只看相关度，不改写业务排序）', () => {
        const hits = [hit(5, 0.62), hit(6, 0.6), hit(7, 0.58)]
        expect(gateByRelevance(hits, config).map((item) => item.memory.id)).toEqual([5, 6, 7])
    })

    it('门槛可调低（查证弱匹配的旧记忆）', () => {
        const relaxed = { relevanceMin: 0.35, relevanceMadFactor: 2, relevanceMinSamples: 8 }
        const hits = [hit(1, 0.4), hit(2, 0.38), hit(3, 0.37)]
        expect(gateByRelevance(hits, relaxed)).toHaveLength(3)
    })

    it('最高分低于门槛时返回空（不再「至少给一条」）', () => {
        expect(gateByRelevance([hit(9, 0.45)], config)).toEqual([])
    })

    it('空列表返回空列表', () => {
        expect(gateByRelevance([], config)).toEqual([])
    })
})

describe('MemoryService.split：超长记忆拆分落库', () => {
    let service: MemoryService

    beforeEach(() => {
        initializeDatabaseConnection(':memory:')
        runMigrations(getNativeDatabase(), migrationsDir)
        service = new MemoryService({
            getNative: () => getNativeDatabase(),
            embedder: fakeEmbedder,
            // relevanceMin 0.1：fake 嵌入的余弦量纲远低于真实 bge 模型（默认 0.5 按真实模型标定）
            config: { mergeThreshold: 0.99, relevanceMin: 0.1 }
        })
    })

    afterEach(() => {
        closeDatabaseConnection()
    })

    it('长记忆拆成多条原子记忆，原件软删', async () => {
        const content = [
            '1. 稽核待办流转后端改造完成：新增 /audit/todo/transfer 接口，状态机校验通过。',
            '2. 前端详情页接入流转按钮，权限点 AUDIT_TODO_TRANSFER 已配置。',
            '3. 遗留：批量流转未做，等口径确认。'
        ].join('\n')
        const memory = await service.add({ content, type: 'knowledge', importance: 7 })
        const result = await service.split(memory.id, { maxChars: 60, type: 'episode' })
        expect(result.created.length).toBeGreaterThan(1)
        expect(result.created.every((item) => item.content.length <= 60)).toBe(true)
        // 类型可顺带纠正（任务流水 → episode）
        expect(result.created.every((item) => item.type === 'episode')).toBe(true)
        // 原件软删，不再参与召回
        expect(service.get(memory.id)?.status).toBe('forgotten')
        expect(
            (await service.recall(content, { top: 10 })).some((hit) => hit.memory.id === memory.id)
        ).toBe(false)
        // 片段可被召回
        const hits = await service.recall('稽核待办流转', { top: 10 })
        expect(hits.length).toBeGreaterThan(0)
        expect(hits[0].memory.content).toContain('稽核待办流转')
    })

    it('内容本就短于上限时不拆分', async () => {
        const memory = await service.add({ content: '用户环境是 Windows 11' })
        const result = await service.split(memory.id, { maxChars: 300 })
        expect(result.created).toHaveLength(0)
        expect(service.get(memory.id)?.status).toBe('active')
    })

    it('拆不存在的记忆抛异常', async () => {
        await expect(service.split(999)).rejects.toThrow('记忆不存在')
    })

    it('forgetOriginal=false 时原件保留', async () => {
        const content = `${'甲'.repeat(80)}。${'乙'.repeat(80)}。`
        const memory = await service.add({ content })
        const result = await service.split(memory.id, { maxChars: 60, forgetOriginal: false })
        expect(result.created.length).toBeGreaterThan(1)
        expect(service.get(memory.id)?.status).toBe('active')
    })
})
