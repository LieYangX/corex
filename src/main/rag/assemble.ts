/**
 * RAG 上下文组装（Layer 5，v3.0）
 *
 * 检索单位（child）与返回单位（parent）分离（Small-to-Big）：
 * 重排打分的 Top 候选是 child 级，返回前按 parent（标题级 section）聚合——
 * ① 同一 parent 内多个 child 命中：合并为 1 条，保留组内最高分 child 的高亮与序号
 * ② 同一文件多个 parent 命中：最多返回 maxPerFile 条（默认 2，去同文件冗余 D2）
 * ③ display=content 输出 parent 全文（上下文完整，不再碎片化）
 * ④ context 统计：返回的 parent 数量与总 token 估算（为未来 Chat RAG 备料）
 *
 * 旧索引（section_index 为 NULL）无 parent 映射：退化为每 child 一条（行为不变）。
 */

import type Database from 'better-sqlite3'
import type { KbMatchType } from '@shared/types'

/** 组装后的命中条目（parent 级，含代表 child 与高亮） */
export interface AssembledHit {
    file_path: string
    file_name: string
    /** 代表 child 的块序号（组内最高分） */
    chunk_index: number
    /** 展示文本：有 parent 时为 parent 全文，否则为 child 文本 */
    chunk_text: string
    /** 所属父段序号（旧索引为 undefined） */
    section_index?: number
    /** 父段标题（有 parent 且带标题时返回） */
    section_title?: string
    /** 命中 child 文本（高亮 / 调试用，有 parent 时返回） */
    highlight?: string
    /** 组内最高分（语义展开分 / finalScore，与 hits[].score 同语义） */
    score: number
    match_type?: KbMatchType
    meta_hit?: boolean
}

/** 组装统计（display=content 时返回，为 Chat RAG 备料） */
export interface AssembleContext {
    /** 返回的父段（parent）数量 */
    parents: number
    /** 上下文总 token 估算（字符近似） */
    tokens: number
}

/** 待组装的重排结果条目（child 级） */
export interface AssembleInput {
    file_path: string
    chunk_index: number
    /** 展示文本（child 文本） */
    chunk_text: string
    /** 排序分（展示用，语义展开分或 finalScore） */
    score: number
    match_type?: KbMatchType
    meta_hit?: boolean
}

/** 同文件允许返回的最大 parent 数（去冗余，可后续进配置） */
const MAX_PARENT_PER_FILE = 2

/**
 * 按 parent 聚合重排结果（Layer 5）
 *
 * 查询每个 child 的 section_index（kb_chunks），有映射的按 parent 分组：
 * 组内取最高分 child 为代表，文本返回 parent 全文；同文件多 parent 限流。
 * 无映射（旧索引）的 child 保持原样。
 *
 * @param native SQLite 连接
 * @param items 重排后的 Top 候选（child 级，按分降序）
 * @param maxPerFile 同文件最多返回的 parent 数（默认 2）
 * @returns 组装后的命中列表与上下文统计
 */
export function assembleHits(
    native: Database.Database,
    items: AssembleInput[],
    maxPerFile = MAX_PARENT_PER_FILE
): { hits: AssembledHit[]; context?: AssembleContext } {
    if (items.length === 0) {
        return { hits: [] }
    }
    // ① 查询 child → parent 映射（section_index + parent 文本）
    const parentMap = fetchParentMap(native, items)
    // ② 按 (file_path, section_index) 分组：组内取最高分 child 为代表
    const grouped = new Map<string, AssembledHit>()
    const parentsSeen = new Map<string, number>()
    const noParentKeys = new Set<string>()
    for (const item of items) {
        const parent = parentMap.get(`${item.file_path}\0${item.chunk_index}`)
        if (!parent) {
            // 旧索引 / 元信息块：无 parent 映射，保留原样（不合并）
            noParentKeys.add(`${item.file_path}\0${item.chunk_index}`)
            continue
        }
        const groupKey = `${item.file_path}\0${parent.section_index}`
        const current = grouped.get(groupKey)
        if (!current) {
            grouped.set(groupKey, {
                file_path: item.file_path,
                file_name: basename(item.file_path),
                chunk_index: item.chunk_index,
                chunk_text: parent.text,
                section_index: parent.section_index,
                ...(parent.title ? { section_title: parent.title } : {}),
                ...(item.chunk_text ? { highlight: item.chunk_text } : {}),
                score: item.score,
                match_type: item.match_type,
                meta_hit: item.meta_hit
            })
        } else if (item.score > current.score) {
            // 组内更高分 child：更新代表与高亮
            current.chunk_index = item.chunk_index
            current.score = item.score
            if (item.chunk_text) {
                current.highlight = item.chunk_text
            }
            if (item.match_type) {
                current.match_type = item.match_type
            }
            if (item.meta_hit) {
                current.meta_hit = true
            }
        }
    }
    // ③ 同文件多 parent 限流（保留高分者）
    const sorted = [...grouped.values()].sort((a, b) => b.score - a.score)
    const hits: AssembledHit[] = []
    let parents = 0
    let tokens = 0
    for (const hit of sorted) {
        const count = parentsSeen.get(hit.file_path) ?? 0
        if (count >= maxPerFile) {
            continue
        }
        parentsSeen.set(hit.file_path, count + 1)
        hits.push(hit)
        parents++
        tokens += hit.chunk_text.length
    }
    // 无 parent 映射的 child 按原样追加（保持高分在前）
    const noParents = items.filter((item) =>
        noParentKeys.has(`${item.file_path}\0${item.chunk_index}`)
    )
    for (const item of noParents) {
        hits.push({
            file_path: item.file_path,
            file_name: basename(item.file_path),
            chunk_index: item.chunk_index,
            chunk_text: item.chunk_text,
            score: item.score,
            match_type: item.match_type,
            meta_hit: item.meta_hit
        })
    }
    // 整体按分降序
    hits.sort((a, b) => b.score - a.score)
    return {
        hits,
        ...(hits.length > 0 ? { context: { parents, tokens } } : {})
    }
}

/**
 * 批量查询 child → parent 映射（section_index + parent 文本 + 标题）
 *
 * 从 kb_chunks 取 section_index，再联 kb_sections 取 parent 全文。
 *
 * @param native SQLite 连接
 * @param items 候选条目
 * @returns 键为 "file_path\0chunk_index" 的映射（无映射返回空 Map）
 */
function fetchParentMap(
    native: Database.Database,
    items: AssembleInput[]
): Map<string, { section_index: number; text: string; title: string | null }> {
    const map = new Map<string, { section_index: number; text: string; title: string | null }>()
    if (items.length === 0) {
        return map
    }
    try {
        const keys = items.map((item) => [item.file_path, item.chunk_index] as const)
        const placeholders = keys.map(() => '(?, ?)').join(', ')
        const params: Array<string | number> = []
        for (const [path, index] of keys) {
            params.push(path, index)
        }
        // 一次查询取全部 child 的 section_index（旧索引为 NULL）
        const rows = native
            .prepare(
                `SELECT c.file_path, c.chunk_index, c.section_index
                 FROM kb_chunks c
                 WHERE (c.file_path, c.chunk_index) IN (VALUES ${placeholders})`
            )
            .all(...params) as {
            file_path: string
            chunk_index: number
            section_index: number | null
        }[]
        const sectionKeys: Array<[string, number]> = []
        const byChunk = new Map<string, number>()
        for (const row of rows) {
            if (row.section_index !== null) {
                byChunk.set(`${row.file_path}\0${row.chunk_index}`, row.section_index)
                sectionKeys.push([row.file_path, row.section_index])
            }
        }
        if (sectionKeys.length === 0) {
            return map
        }
        // 再查 parent 文本（kb_sections）
        const sp = sectionKeys.map(() => '(?, ?)').join(', ')
        const sectionParams: Array<string | number> = []
        for (const [path, index] of sectionKeys) {
            sectionParams.push(path, index)
        }
        const sections = native
            .prepare(
                `SELECT file_path, section_index, section_title, section_text
                 FROM kb_sections
                 WHERE (file_path, section_index) IN (VALUES ${sp})`
            )
            .all(...sectionParams) as {
            file_path: string
            section_index: number
            section_title: string | null
            section_text: string
        }[]
        const sectionById = new Map<string, { text: string; title: string | null }>()
        for (const section of sections) {
            sectionById.set(`${section.file_path}\0${section.section_index}`, {
                text: section.section_text,
                title: section.section_title
            })
        }
        for (const [key, sectionIndex] of byChunk) {
            const parent = sectionById.get(`${key.split('\0')[0]}\0${sectionIndex}`)
            if (parent) {
                map.set(key, { section_index: sectionIndex, ...parent })
            }
        }
        return map
    } catch {
        // 映射查询失败：按无 parent 处理（退化为每 child 一条，不阻塞检索）
        return map
    }
}

/**
 * 取文件基名（展示用）
 *
 * @param path 文件路径
 * @returns 文件名
 */
function basename(path: string): string {
    return path.split(/[\\/]/).pop() ?? path
}
