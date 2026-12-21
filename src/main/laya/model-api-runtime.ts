import { decideNative, getLayaModelStatus } from './laya.service'
import { batchEmbed, embed, isKbModelReady } from '../services/kb-embedder'
import { isRerankModelReady, scorePairs, ensureRerankModel } from '../rag/rerank/model'
import { logger } from '../utils/logger'
import type { ModelApiEngines } from './model-api'

export const modelApiEngines: ModelApiEngines = {
    embed,
    embedMany: batchEmbed,
    rerank: async (query, documents) => {
        await ensureRerankModel()
        return scorePairs(query, documents, 8000)
    },
    embeddingReady: isKbModelReady,
    rerankReady: isRerankModelReady,
    layaStatus: getLayaModelStatus,
    decide: decideNative,
    logFailure: (error) =>
        logger.warn(
            `Laya 模型 API 推理失败：${error instanceof Error ? error.message : String(error)}`
        )
}
