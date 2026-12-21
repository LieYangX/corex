/**
 * RAG 检索模块内部类型（向量路 / 关键词路 / 融合 / 重排候选的中间结构）
 */

import type { KbMatchType } from '@shared/types'

/** 向量路命中（内部中间结构） */
export interface VectorHit {
    file_path: string
    chunk_index: number
    /** 余弦相似度（0~1，越大越相关） */
    score: number
}

/** 关键词路命中（内部中间结构） */
export interface KeywordHit {
    file_path: string
    chunk_index: number
    /** BM25 原始分（负值，越小越相关；LIKE 回退为负排名分） */
    bm: number
    /** 是否为 LIKE 子串匹配（负排名分，量纲与真实 BM25 不同，不与 BM25 直接比较——D9） */
    like?: boolean
    /** 命中的 term 数（分词路多 term 并集累计，排序主键） */
    termHits?: number
}

/** 融合后命中（含来源标记） */
export interface FusedHit {
    file_path: string
    chunk_index: number
    score: number
    match_type: KbMatchType
    /** 是否由文件元信息锚点召回 */
    meta_hit: boolean
}

/** 重排候选条目（RRF 融合 → 取文本 → 三因子打分） */
export interface CandidateHit {
    file_path: string
    chunk_index: number
    /** 候选块文本 */
    text: string
    /** RRF 融合分（相关度因子降级时的 α 兜底） */
    rrfScore: number
    match_type?: KbMatchType
    meta_hit?: boolean
}
