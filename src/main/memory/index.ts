/**
 * AI 记忆模块装配入口
 *
 * 把核心模块（electron-free）与主进程基础设施接线：
 * SQLite 连接访问器（懒加载）+ 复用 kb-embedder 的嵌入 Provider。
 * 调用方（api 注册表 / 未来 MCP）只依赖此处的 memoryService 单例。
 */

import { getNativeDatabase } from '../database/drizzle'
import { embed, getModelInfo } from '../services/kb-embedder'
import { getSettings } from '../services/settings.service'
import { MemoryService } from './memory.service'
import type { EmbeddingProvider } from './memory.types'

/** 复用知识库嵌入引擎的 Provider 适配（bge-small-zh-v1.5，512 维，本地离线） */
const kbEmbeddingProvider: EmbeddingProvider = {
    dimension: getModelInfo().dimension,
    isReady: () => getModelInfo().ready,
    embed: (text) => embed(text)
}

/**
 * 记忆服务单例（api 注册表 / 测试统一入口）
 *
 * SQLite 连接经访问器懒获取：模块加载期数据库可能尚未初始化，
 * 首次调用服务方法时才取连接（与 kb.service 的 db 引用同一实例）。
 */
export const memoryService = new MemoryService({
    getNative: () => getNativeDatabase(),
    embedder: kbEmbeddingProvider,
    // 相似合并阈值跟随设置页配置（动态读取，改设置即时生效）
    mergeThreshold: () => getSettings().memoryMergeThreshold
})

export { MemoryService } from './memory.service'
export type { AddMemoryInput, UpdateMemoryInput } from './memory.service'
export { DEFAULT_MEMORY_CONFIG, memoryTypeRegistry } from './memory.types'
export type { EmbeddingProvider, MemoryConfig } from './memory.types'
