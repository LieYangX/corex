/**
 * RAG 查询改写：规则词典兜底
 *
 * 仅当改写模型缺失 / 超时 / 解析失败时启用（模型可用时完全跳过，行为单一、省时）。
 * 词典 data/kb-synonyms.json 用户可编辑（{"原词": ["同义词1", "同义词2"]}），
 * 按文件 mtime 热重载；替换为同义词子串最长匹配（无分词依赖）。
 * 产出约束同模型：1~3 条（归一化原句 + 最高优替换变体 + 关键词精简版），
 * 后续统一经改写相关性校验（不合格同样弃用）。
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import { getAppDataPath } from '../../utils/app-data-path'
import { stripStopwords } from '../stopwords'

/** 用户同义词词典文件名（位于程序数据目录） */
const SYNONYMS_FILE = 'kb-synonyms.json'

/** 同义词词典（原词 → 同义词列表，按声明顺序优先级递减） */
type SynonymDict = Record<string, string[]>

/** 词典缓存（{ mtime, dict }，mtime 变化时重载） */
let dictCache: { mtimeMs: number; dict: SynonymDict } | null = null

/**
 * 读取同义词词典（data/kb-synonyms.json，mtime 热重载）
 *
 * @returns 同义词映射（文件缺失 / 损坏返回空对象）
 */
export function getSynonymDict(): SynonymDict {
    try {
        const filePath = getAppDataPath(SYNONYMS_FILE)
        if (!existsSync(filePath)) {
            dictCache = null
            return {}
        }
        const mtimeMs = statSync(filePath).mtimeMs
        if (dictCache && dictCache.mtimeMs === mtimeMs) {
            return dictCache.dict
        }
        const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf-8'))
        const dict: SynonymDict =
            typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
                ? (parsed as SynonymDict)
                : {}
        dictCache = { mtimeMs, dict }
        return dict
    } catch {
        // 词典缺失 / 损坏按空词典处理（不阻塞检索）
        return {}
    }
}

/**
 * 规则改写：产出 1~3 条改写候选
 *
 * 始终包含：归一化原句 + 最高优替换变体 + 关键词精简版（停用词剔除）。
 * 替换采用最长匹配：优先替换更长的原词（如「文档」优先于「文」）。
 *
 * @param query 归一化后的查询文本
 * @returns 改写候选列表（可能为空数组，调用方兜底用原查询）
 */
export function rewriteByRules(query: string): string[] {
    const dict = getSynonymDict()
    const replacements = findReplacements(query, dict)
    const variants: string[] = []
    if (replacements.length > 0) {
        // 最高优替换变体：用第一个匹配替换生成
        const variant = applyReplacement(query, replacements[0])
        if (variant && variant !== query) {
            variants.push(variant)
        }
    }
    // 关键词精简版：剔除停用词（有区分度时保留）
    const stripped = stripStopwords(query)
    if (stripped && stripped !== query) {
        variants.push(stripped)
    }
    // 去重（保持顺序），上限 2 条改写（加原句共 3 条）
    const unique: string[] = []
    for (const variant of variants) {
        if (!unique.includes(variant) && variant !== query) {
            unique.push(variant)
        }
        if (unique.length >= 2) {
            break
        }
    }
    return unique
}

/**
 * 找出查询命中的同义词替换（按原词长度降序，优先最长匹配）
 *
 * @param query 查询文本
 * @param dict 同义词词典
 * @returns 命中的替换列表 [{原词, 同义词}]
 */
function findReplacements(
    query: string,
    dict: SynonymDict
): Array<{ key: string; synonym: string }> {
    const matches: Array<{ key: string; synonym: string }> = []
    for (const [key, synonyms] of Object.entries(dict)) {
        if (!key || !synonyms.length || !query.includes(key)) {
            continue
        }
        matches.push({ key, synonym: synonyms[0] })
    }
    // 最长匹配优先（避免短词先替换掉长词的一部分）
    return matches.sort((a, b) => b.key.length - a.key.length)
}

/**
 * 对查询应用一次同义词替换
 *
 * @param query 查询文本
 * @param replacement 替换项
 * @returns 替换后的文本
 */
function applyReplacement(query: string, replacement: { key: string; synonym: string }): string {
    return query.split(replacement.key).join(replacement.synonym)
}
