/**
 * RAG 查询改写：触发门控
 *
 * 改写不在每次检索都发生——只有「长查询 / 高口语化」才动用改写模型：
 *   触发 = 长度(归一化后查询) > rewriteTriggerLen(默认 10)
 *        或 口语化评分 ≥ rewriteOralThreshold(默认 25)
 * 短词、明确词直接走原查询，零模型调用，平均计算量大幅下降。
 */

import { normalizeText } from '../stopwords'
import type { KbRetrievalConfig } from '@shared/types'

/** 口语化特征：语气词 / 口语前缀（每命中一处 +8） */
const ORAL_PREFIX_WORDS = ['帮我', '请问', '有没有', '啥', '咋', '呢', '吗', '啊', '求', '麻烦']

/** 口语化特征：疑问代词（每命中一处 +6） */
const QUESTION_WORDS = ['怎么', '为什么', '哪里', '多少', '哪个', '怎样', '如何']

/** 口语化特征：口语代词 / 连词（每命中一处 +4） */
const ORAL_CONNECTIVES = ['我', '你', '这', '那', '然后', '就是', '东西']

/** 高度口语碎片整句长度上限（整句 < 4 字 +10） */
const FRAGMENT_LEN = 4
/** 高度口语碎片加分 */
const FRAGMENT_SCORE = 10

/**
 * 计算口语化评分（启发式，逐特征累加）
 *
 * @param query 归一化后的查询文本
 * @returns 口语化评分（0 起累加，越高越口语化）
 */
export function oralScore(query: string): number {
    let score = 0
    for (const word of ORAL_PREFIX_WORDS) {
        if (query.includes(word)) {
            score += 8
        }
    }
    for (const word of QUESTION_WORDS) {
        if (query.includes(word)) {
            score += 6
        }
    }
    for (const word of ORAL_CONNECTIVES) {
        if (query.includes(word)) {
            score += 4
        }
    }
    if (Array.from(query).length < FRAGMENT_LEN) {
        score += FRAGMENT_SCORE
    }
    return score
}

/**
 * 归一化查询（改写前的统一前置处理）
 *
 * 全角转半角、合并空白、清理首尾标点。
 *
 * @param query 原始查询
 * @returns 归一化查询
 */
export function normalizeQuery(query: string): string {
    return normalizeText(query.trim())
}

/**
 * 触发门控判定：是否需要改写
 *
 * @param query 归一化后的查询文本
 * @param config 检索参数配置
 * @returns 是否触发改写
 */
export function shouldRewrite(query: string, config: KbRetrievalConfig): boolean {
    const length = Array.from(query).length
    if (length > config.rewriteTriggerLen) {
        return true
    }
    return oralScore(query) >= config.rewriteOralThreshold
}
