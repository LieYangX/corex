/**
 * RAG 停用词表与文本归一化
 *
 * 两个用途：
 * - 改写前：喂改写模型的输入先做归一化 + 剔除下发查询的停用词（减少噪声）
 * - 召回前：关键词路分词时过滤停用词（避免「的/了/呢」等虚词单独成 term）
 *
 * 内置停用词表为常量；用户可在 data/kb-stopwords.txt 追加（每行一个），
 * 按文件 mtime 热重载（与同义词词典同机制）。
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import { getAppDataPath } from '../utils/app-data-path'

/** 用户扩展停用词文件名（位于程序数据目录，每行一个词） */
const USER_STOPWORDS_FILE = 'kb-stopwords.txt'

/**
 * 内置停用词表（中文语气词 / 助词 / 常见代词 / 疑问词 / 无意义前缀）
 */
const BUILTIN_STOPWORDS = new Set([
    // 语气词 / 助词
    '的',
    '了',
    '呢',
    '吧',
    '呀',
    '吗',
    '啊',
    '哦',
    '哈',
    '啦',
    '么',
    '嘛',
    '着',
    '过',
    '得',
    '地',
    // 口语疑问前缀（改写门控特征词，召回分词时剔除）
    '请问',
    '帮我',
    '求',
    '麻烦',
    '一下',
    '有没有',
    '咋',
    '啥',
    // 疑问代词
    '怎么',
    '为什么',
    '哪里',
    '多少',
    '哪个',
    '怎样',
    '如何',
    '何时',
    '什么',
    // 口语代词 / 连词
    '我',
    '你',
    '他',
    '她',
    '它',
    '我们',
    '你们',
    '他们',
    '这',
    '那',
    '这个',
    '那个',
    '然后',
    '就是',
    '东西',
    '还有',
    '而且',
    '但是',
    '因为',
    '所以',
    // 高频虚词（无检索区分度）
    '是',
    '在',
    '和',
    '与',
    '及',
    '或',
    '有',
    '就',
    '都',
    '很',
    '也',
    '还',
    '再',
    '又',
    '被',
    '把',
    '给',
    '让',
    '向',
    '对',
    '从',
    '到',
    '于',
    '关于',
    '对于'
])

/** 用户停用词缓存（{ mtime, words }，mtime 变化时重载） */
let userStopwordsCache: { mtimeMs: number; words: Set<string> } | null = null

/**
 * 读取用户扩展停用词表（data/kb-stopwords.txt，mtime 热重载）
 *
 * @returns 用户停用词集合（文件缺失 / 读取失败返回空集）
 */
function loadUserStopwords(): Set<string> {
    try {
        const filePath = getAppDataPath(USER_STOPWORDS_FILE)
        if (!existsSync(filePath)) {
            userStopwordsCache = null
            return new Set()
        }
        const mtimeMs = statSync(filePath).mtimeMs
        if (userStopwordsCache && userStopwordsCache.mtimeMs === mtimeMs) {
            return userStopwordsCache.words
        }
        const words = new Set<string>()
        for (const line of readFileSync(filePath, 'utf-8').split(/\r?\n/)) {
            const word = line.trim()
            if (word) {
                words.add(word)
            }
        }
        userStopwordsCache = { mtimeMs, words }
        return words
    } catch {
        // 读取失败按无用户停用词处理（不阻塞检索）
        return new Set()
    }
}

/**
 * 合并后的全部停用词表（内置 + 用户扩展）
 *
 * @returns 停用词集合
 */
export function getStopwords(): Set<string> {
    const merged = new Set(BUILTIN_STOPWORDS)
    for (const word of loadUserStopwords()) {
        merged.add(word)
    }
    return merged
}

/**
 * 文本归一化：全角转半角、合并空白、清理首尾标点
 *
 * @param text 原始文本
 * @returns 归一化文本
 */
export function normalizeText(text: string): string {
    let result = ''
    for (const ch of text) {
        const code = ch.charCodeAt(0)
        // 全角字符（FF01~FF5E）转半角（21~7E）；全角空格（3000）转半角空格
        if (code === 0x3000) {
            result += ' '
        } else if (code >= 0xff01 && code <= 0xff5e) {
            result += String.fromCharCode(code - 0xfee0)
        } else {
            result += ch
        }
    }
    // 合并空白 + 清理首尾标点
    return result
        .replace(/\s+/g, ' ')
        .replace(/^[\s,，。.!！?？;；:：、~～·]+|[\s,，。.!！?？;；:：、~～·]+$/g, '')
        .trim()
}

/**
 * 判断词是否为停用词（单字虚词或命中停用词表）
 *
 * @param term 待判断词
 * @returns 是否停用
 */
export function isStopword(term: string): boolean {
    return getStopwords().has(term)
}

/** 词边界正则：英文单词 / 数字串 / 连续中文串（与关键词路 term 提取一致） */
const WORD_PATTERN = /[A-Za-z][A-Za-z0-9_-]*|\d+(?:\.\d+)?|[一-鿿]+/g

/** 连续中文串判定 */
const CHINESE_RE = /[一-鿿]/

/**
 * 单字语气词 / 助词（精简查询时剔除；单字实词如「是 / 这 / 文档」保留，避免过度删除）
 */
const PARTICLE_CHARS = new Set([
    '的',
    '了',
    '呢',
    '吧',
    '呀',
    '吗',
    '啊',
    '哦',
    '哈',
    '啦',
    '么',
    '嘛',
    '着',
    '过',
    '得',
    '地'
])

/**
 * 从查询文本中剔除停用词（保留有检索区分度的词）
 *
 * 英文 / 数字按词边界整体判断；连续中文串内部按停用词子串剔除
 * （多字口语词 + 单字语气词，实词保留）。剔除后以空格连接。
 *
 * @param text 归一化后的文本
 * @returns 过滤停用词后的文本
 */
export function stripStopwords(text: string): string {
    const kept: string[] = []
    for (const match of text.match(WORD_PATTERN) ?? []) {
        if (isStopword(match) && match.length >= 2) {
            continue
        }
        if (match.length === 1 && PARTICLE_CHARS.has(match)) {
            continue
        }
        if (CHINESE_RE.test(match)) {
            // 连续中文串：剔除内部多字停用词与语气单字
            const stripped = stripChineseStopwords(match)
            if (stripped) {
                kept.push(stripped)
            }
        } else {
            kept.push(match)
        }
    }
    return kept.join(' ')
}

/**
 * 中文串内部停用词子串剔除（最长匹配优先，避免短词先删长词的一部分）
 *
 * @param token 连续中文串
 * @returns 剔除后的文本（可能为空串）
 */
function stripChineseStopwords(token: string): string {
    let result = token
    const words = [...getStopwords()].sort((a, b) => b.length - a.length)
    for (const word of words) {
        if (word.length >= 2 || PARTICLE_CHARS.has(word)) {
            result = result.split(word).join('')
        }
    }
    return result
}
