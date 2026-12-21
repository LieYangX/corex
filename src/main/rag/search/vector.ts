/**
 * RAG 检索：向量路（sqlite-vec，带相似度阈值过滤）
 *
 * 余弦计算在 SQLite C 层完成（vec_distance_cosine），只返回命中的少量行，
 * 不把全量向量拉进 JS；新增阈值过滤：score ≥ vectorSimilarityMin（默认 0.5），
 * 低于阈值在 WHERE 条件直接丢弃（过滤在 C 层完成），源头杜绝低质候选（宁缺毋滥）。
 */

import type Database from 'better-sqlite3'
import type { KbRetrievalConfig } from '@shared/types'
import type { VectorHit } from './types'

/**
 * 向量路检索：SQL 层余弦排序 + 相似度阈值过滤，取 Top-N
 *
 * @param native SQLite 连接
 * @param queryVec 查询向量
 * @param top 返回条数
 * @param config 检索参数配置（vectorSimilarityMin 阈值）
 * @returns 按相似度降序的命中列表（低于阈值已被 SQL 过滤）
 */
export function runVectorSearch(
    native: Database.Database,
    queryVec: Float32Array,
    top: number,
    config: KbRetrievalConfig
): VectorHit[] {
    const rows = native
        .prepare(
            `SELECT file_path, chunk_index,
                    vec_distance_cosine(embedding, ?) AS dist
             FROM kb_vectors
             WHERE 1 - vec_distance_cosine(embedding, ?) >= ?
             ORDER BY dist ASC
             LIMIT ?`
        )
        .all(
            Buffer.from(queryVec.buffer),
            Buffer.from(queryVec.buffer),
            config.vectorSimilarityMin,
            top
        ) as {
        file_path: string
        chunk_index: number
        dist: number
    }[]
    return rows.map((row) => ({
        file_path: row.file_path,
        chunk_index: row.chunk_index,
        score: 1 - row.dist
    }))
}
