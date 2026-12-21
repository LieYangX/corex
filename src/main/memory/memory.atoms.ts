/**
 * 记忆原子化：把一段长文本按语义边界切分为若干「一条一个事实」的原子记忆
 *
 * 记忆是注入上下文的检索单元，长文会同时污染召回精度与上下文预算
 * （召回一条等于召回一份报告）。切分规则纯函数、零依赖，便于单测与复用：
 *
 *   行（编号要点 / 列表项优先保留边界）→ 句子（。；！？）→ 分句（，、：）
 *   → 硬切兜底（超长单句）
 *
 * 切完再贪心装包（尽量少切：能合成的语义单元装进同一条不超过上限的记忆）。
 */

/** 单条原子记忆的默认长度上限（字符） */
export const DEFAULT_ATOMIC_MAX_CHARS = 300

/** 片段短于该值视为碎片（尽量并入上一条，避免产生「嗯」「另」这类无信息记忆） */
const FRAGMENT_MIN_CHARS = 12

/** 中文句子终止符（切句边界，保留标点） */
const SENTENCE_BOUNDARY = /(?<=[。；！？!?;])/

/** 中文分句符（句子仍超长时的次级边界） */
const CLAUSE_BOUNDARY = /(?<=[，,、：:])/

/** 行首列表标记（编号 / 圆点：`1.` `1、` `(1)` `-` `*` `•`） */
const LIST_MARKER = /^\s*(?:\(?\d+[.)、）]|[-*•·])\s*/

/**
 * 切分长文本为原子记忆片段
 *
 * 内容不超上限时原样返回单条（trim 后）；空内容返回空数组。
 *
 * @param content 原始内容
 * @param maxChars 单条上限（字符，缺省 300）
 * @returns 原子片段（顺序与原文一致，每段 ≤ maxChars）
 */
export function splitAtomicContent(
    content: string,
    maxChars: number = DEFAULT_ATOMIC_MAX_CHARS
): string[] {
    const limit = Math.max(40, Math.floor(maxChars) || DEFAULT_ATOMIC_MAX_CHARS)
    const text = content.replace(/\r\n?/g, '\n').trim()
    if (!text) {
        return []
    }
    if (text.length <= limit) {
        return [text]
    }
    const units = splitIntoUnits(text, limit)
    return packUnits(units, limit)
}

/**
 * 按「行 → 句 → 分句 → 硬切」把文本拆成不可再分的语义单元
 *
 * @param text 原始文本（已归一化换行）
 * @param limit 单条上限
 * @returns 语义单元列表
 */
function splitIntoUnits(text: string, limit: number): string[] {
    const units: string[] = []
    for (const rawLine of text.split('\n')) {
        const line = stripMarker(rawLine)
        if (!line.trim()) {
            continue
        }
        if (line.length <= limit) {
            units.push(line.trim())
            continue
        }
        for (const sentence of line.split(SENTENCE_BOUNDARY)) {
            const trimmed = sentence.trim()
            if (!trimmed) {
                continue
            }
            if (trimmed.length <= limit) {
                units.push(trimmed)
                continue
            }
            // 单句仍超长：按分句切，再不够就硬切（无标点的长串 / 代码块）
            for (const clause of trimmed.split(CLAUSE_BOUNDARY)) {
                for (const piece of hardCut(clause, limit)) {
                    if (piece.trim()) {
                        units.push(piece.trim())
                    }
                }
            }
        }
    }
    return units
}

/**
 * 贪心装包：把小单元合并成尽量少、且不超上限的片段
 *
 * @param units 语义单元
 * @param limit 单条上限
 * @returns 原子片段
 */
function packUnits(units: string[], limit: number): string[] {
    const chunks: string[] = []
    for (const unit of units) {
        if (!unit) {
            continue
        }
        const last = chunks.length > 0 ? chunks[chunks.length - 1] : ''
        if (last && last.length + 1 + unit.length <= limit) {
            chunks[chunks.length - 1] = `${last}\n${unit}`
            continue
        }
        if (!last && unit.length < FRAGMENT_MIN_CHARS) {
            // 首个碎片：先留着，下次合并
            chunks.push(unit)
            continue
        }
        chunks.push(unit)
    }
    // 碎片收尾：末尾片段过短且能被上一条容纳时并入
    if (chunks.length > 1) {
        const tail = chunks[chunks.length - 1]
        const prev = chunks[chunks.length - 2]
        if (tail.length < FRAGMENT_MIN_CHARS && prev.length + 1 + tail.length <= limit) {
            chunks[chunks.length - 2] = `${prev}\n${tail}`
            chunks.pop()
        }
    }
    return chunks
}

/**
 * 去掉行首列表标记（`1.` `-` 等），让每条原子记忆独立可读
 *
 * @param line 原始行
 * @returns 去标记后的行
 */
function stripMarker(line: string): string {
    return line.replace(LIST_MARKER, '')
}

/**
 * 硬切兜底：超长无标点片段按上限等分（尽量避免切在中文字符中间）
 *
 * @param text 片段
 * @param limit 单条上限
 * @returns 切分结果
 */
function hardCut(text: string, limit: number): string[] {
    const trimmed = text.trim()
    if (trimmed.length <= limit) {
        return trimmed ? [trimmed] : []
    }
    const chars = Array.from(trimmed)
    const pieces: string[] = []
    for (let index = 0; index < chars.length; index += limit) {
        pieces.push(chars.slice(index, index + limit).join(''))
    }
    return pieces
}
