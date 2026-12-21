/**
 * RAG 包入口（混合检索增强）
 *
 * 独立于知识库管理（扫描 / 向量化 / 维护），承载检索增强的完整闭环：
 * 配置 / 停用词 / 段落感知分块 / 门控改写（子进程）/ 双路召回 / RRF 融合 /
 * 三因子重排 / 点击埋点 / 结果缓存。
 *
 * 对外只暴露检索主入口与少量工具（供 kb.service / api 层接入）。
 */

export { searchKb, searchKeywordFiles, type KbSearchOptions } from './search'
// splitChunksV2 为正名，splitChunks 为兼容名（kb.service 沿用旧导出）
export {
    splitChunksV2,
    splitChunksV2 as splitChunks,
    splitSections,
    splitChunksWithSections
} from './chunker'
export type { KbSection, KbChildChunk } from './chunker'
export { incrementClick, getClickCounts, recordFeedback, getDecayClickCounts } from './feedback'
export {
    getKbRetrievalConfig,
    setKbRetrievalConfig,
    DEFAULT_KB_RETRIEVAL_CONFIG,
    fingerprintKbRetrievalConfig
} from './config'
export { getStopwords, normalizeText, stripStopwords } from './stopwords'
export { clearSearchCache } from './search/cache'
export { getRewriteModelDir, isRewriteModelReady, REWRITE_MODEL_NAME } from './rewrite'
export { getRerankModelDir, isRerankModelReady, RERANK_MODEL_NAME } from './rerank/model'
export { timeScore, clickScore } from './rerank/factors'
