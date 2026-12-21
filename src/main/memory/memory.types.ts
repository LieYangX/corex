/**
 * AI 记忆领域类型：记忆类型注册表 + 配置 + 嵌入 Provider 接口
 *
 * 核心代码零 electron 依赖（嵌入模型路径由 Provider 注入），
 * 可在纯 Node 下测试 / 被独立 MCP 服务复用。
 */

import type { MemoryType } from '@shared/types'

/**
 * 记忆类型元数据
 *
 * 新类型 = 注册表加一行，存储 / 检索 / 维护逻辑自动适配（核心代码不 switch 类型）。
 */
export interface MemoryTypeMeta {
    /** 类型唯一标识 */
    type: MemoryType
    /** 中文名（展示 / 提示词用） */
    label: string
    /** 默认重要度 */
    defaultImportance: number
    /** 默认过期时长（小时，缺省 = 永久） */
    defaultTtlHours?: number
    /** 是否参与时间衰减 */
    decayEnabled: boolean
}

/**
 * 记忆类型注册表（扩展点：加新类型不改核心代码）
 */
export class MemoryTypeRegistry {
    private readonly metas = new Map<string, MemoryTypeMeta>()

    /**
     * 注册一个记忆类型
     *
     * @param meta 类型元数据
     */
    register(meta: MemoryTypeMeta): void {
        this.metas.set(meta.type, meta)
    }

    /**
     * 查询类型元数据
     *
     * @param type 类型标识
     * @returns 元数据（未注册返回 undefined）
     */
    get(type: string): MemoryTypeMeta | undefined {
        return this.metas.get(type)
    }

    /**
     * 列出全部已注册类型
     *
     * @returns 元数据列表
     */
    list(): MemoryTypeMeta[] {
        return [...this.metas.values()]
    }
}

/** 全局类型注册表（内置六种类型） */
export const memoryTypeRegistry = new MemoryTypeRegistry()

// 内置类型注册：fact / preference / knowledge / task_state / episode / reminder
memoryTypeRegistry.register({
    type: 'fact',
    label: '事实',
    defaultImportance: 5,
    decayEnabled: true
})
memoryTypeRegistry.register({
    type: 'preference',
    label: '偏好',
    defaultImportance: 6,
    decayEnabled: true
})
memoryTypeRegistry.register({
    type: 'knowledge',
    label: '经验',
    defaultImportance: 6,
    decayEnabled: true
})
memoryTypeRegistry.register({
    type: 'task_state',
    label: '任务状态',
    defaultImportance: 5,
    decayEnabled: true
})
memoryTypeRegistry.register({
    type: 'episode',
    label: '交互摘要',
    defaultImportance: 4,
    decayEnabled: true
})
memoryTypeRegistry.register({
    type: 'reminder',
    label: '提醒',
    defaultImportance: 3,
    defaultTtlHours: 24,
    decayEnabled: true
})

/**
 * 记忆系统配置（集中定义，消灭魔法数）
 */
export interface MemoryConfig {
    /** 相似合并阈值（余弦，写入 / 手动合并用） */
    mergeThreshold: number
    /** 永久记忆衰减半衰期（天） */
    halfLifeDays: number
    /** 近期活跃窗口（天） */
    recencyWindowDays: number
    /** 近期活跃加成系数 */
    recencyBoost: number
    /** 召回默认条数 */
    recallTopDefault: number
    /** 召回上限 */
    recallTopMax: number
    /** LRU 冷落天数（超过且重要度达标可淘汰） */
    lruIdleDays: number
    /** LRU 淘汰重要度下限（重要度 ≤ 此值才可被淘汰） */
    lruMinImportance: number
    /** 相关度噪声底（低于此值的候选直接判为「无关」丢弃，不再用低分候选凑满 top） */
    relevanceMin: number
    /** 背景显著性倍数：相关度需高出该查询候选集背景（median + 倍数 × MAD）才判定为真相关 */
    relevanceMadFactor: number
    /** 背景统计最少候选数（候选太少时中位数 / MAD 不可靠，只走绝对门槛） */
    relevanceMinSamples: number
    /** 仅关键词命中的相关度证据分（内容含查询本身即为中等强度证据，免背景检验） */
    keywordEvidence: number
    /** 单条原子记忆长度上限（字符；超过则拆分，避免一条塞一整篇） */
    atomicMaxChars: number
}

/** 默认记忆配置（settings 可覆盖） */
export const DEFAULT_MEMORY_CONFIG: MemoryConfig = {
    mergeThreshold: 0.85,
    halfLifeDays: 30,
    recencyWindowDays: 30,
    recencyBoost: 0.3,
    recallTopDefault: 5,
    recallTopMax: 20,
    lruIdleDays: 90,
    lruMinImportance: 3,
    // 相关度 = 向量余弦（绝对分）。阈值按随包嵌入模型 bge-small-zh-v1.5 在真实记忆库实测标定：
    // 背景（无关文本）通常 0.38~0.48，真相关 ≥ 0.55；但「数据库连接方式」这类泛化查询会把
    // 整个背景抬到 0.51~0.54，单靠绝对门槛压不住 → 再加一层「显著高于背景」判据。
    relevanceMin: 0.5,
    relevanceMadFactor: 2,
    relevanceMinSamples: 8,
    keywordEvidence: 0.55,
    // 300 字：一条事实 / 一个结论 / 一个踩坑，而不是一份报告
    atomicMaxChars: 300
}

/**
 * 嵌入 Provider 接口（扩展点：换模型 / 加云端零成本）
 */
export interface EmbeddingProvider {
    /** 向量维度 */
    readonly dimension: number
    /** 模型是否就绪 */
    isReady(): boolean
    /**
     * 计算文本归一化向量
     *
     * @param text 文本
     * @returns 归一化向量
     */
    embed(text: string): Promise<Float32Array>
}
