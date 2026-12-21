/**
 * 知识库文件画像与切分策略
 *
 * 决定一个文件「值不值得全文向量化」：表格类数据（csv / tsv、Excel 转换产物、
 * 表格行占比高的 Markdown）与超大文件逐行切块既吃内存又几乎没有检索价值——
 * 这类文件只索引元信息与结构摘要（文件名 / 路径 / 表头列名 / 章节标题），
 * 正文不入库，检索时按文件名或字段名命中后直接打开原文。
 *
 * 纯函数模块（仅依赖 chunker 与类型），便于单元测试与参数收敛。
 */

import { basename, extname } from 'node:path'
// 只依赖分块器本身，不引整个检索包（本模块是纯函数，便于单测与复用）
import { splitChunksWithSections, type KbSection } from '../rag/chunker'
import type { KbIndexMode } from '@shared/types'

/** 文件画像类型：text 普通文本 / tabular 表格数据 / huge 超大文件 */
export type KbFileKind = 'text' | 'tabular' | 'huge'

/** 画像判定参数（集中一处，后续要接到设置页只需把这里换成读取配置） */
export interface KbProfileConfig {
    /** 超过该字节数只索引元信息与摘要（512KB） */
    metaOnlySize: number
    /** 预估正文块数超过该值只索引元信息与摘要（400 块） */
    metaOnlyChunks: number
    /** 切块目标字符数（仅用于预估块数，与检索配置 chunkSize 默认值一致） */
    chunkSizeEstimate: number
    /** 大文件只读取的头部字节数（生成元信息与摘要已足够，内存占用与文件大小无关） */
    metaReadBytes: number
    /** 大表格判定：表格行数下限 */
    tabularMinRows: number
    /** 大表格判定：表格行占比下限 */
    tabularLineRatio: number
    /** 短文档几乎全是表格时的占比下限（没有正文可检索，直接当数据文件处理） */
    tabularDominantRatio: number
    /** 短文档几乎全是表格时的表格行数下限 */
    tabularDominantMinRows: number
}

/** 画像判定默认参数 */
export const KB_PROFILE_CONFIG: KbProfileConfig = {
    metaOnlySize: 512 * 1024,
    metaOnlyChunks: 400,
    chunkSizeEstimate: 400,
    metaReadBytes: 256 * 1024,
    tabularMinRows: 20,
    tabularLineRatio: 0.5,
    tabularDominantRatio: 0.8,
    tabularDominantMinRows: 5
}

/** 结构摘要最大字符数（列名优先放前面：超出嵌入窗口也能被关键词索引命中） */
const SUMMARY_MAX_CHARS = 1200
/** 摘要保留的列名数上限 */
const SUMMARY_MAX_COLUMNS = 24
/** 摘要保留的样例行数 */
const SUMMARY_SAMPLE_ROWS = 3
/** 大纲保留的标题行数上限 */
const OUTLINE_MAX_LINES = 80
/** 无标题大文件的兜底摘要字符数 */
const HEAD_FALLBACK_CHARS = 300
/** 统计表格行时最多扫描的行数（超大文件只取开头，避免整篇切分） */
const SCAN_MAX_LINES = 20000

/** 画像判定输入 */
export interface KbProfileInput {
    /** 文件绝对路径 */
    path: string
    /** 文件大小（字节） */
    size: number
    /** 文件修改时间（ISO 字符串） */
    mtime: string
    /** 文件文本内容（大文件只含头部片段） */
    content: string
    /** 转换来源扩展名（.xls / .xlsx 产物才传，普通文件为空串） */
    sourceExt: string
    /** 内容是否只读取了文件头部（大文件：摘要据此标注覆盖范围） */
    truncated?: boolean
}

/** 单个文件的索引切分计划 */
export interface KbIndexPlan {
    /** 索引范围：full 全文 / meta 仅元信息与摘要 */
    mode: KbIndexMode
    /** 画像类型 */
    kind: KbFileKind
    /** 判定原因（日志与悬停说明） */
    reason: string
    /** 元信息块（固定 chunk_index = -1） */
    metaChunk: string
    /** 待嵌入的正文块 / 摘要块（chunk_index 从 0 起） */
    chunks: Array<{ text: string; sectionIndex: number | null }>
    /** 父段（仅 full 模式有，meta 模式为空） */
    sections: KbSection[]
}

/** 表格块结构（列名 + 行数 + 样例） */
interface TableBlock {
    /** 列名 */
    columns: string[]
    /** 数据行数（不含表头 / 分隔行） */
    rows: number
    /** 样例行（原文，最多 SUMMARY_SAMPLE_ROWS 条） */
    sample: string[]
}

/**
 * 把文本按行切分并去掉空行（最多扫描 SCAN_MAX_LINES 行）
 *
 * @param content 文件内容
 * @returns 非空行数组
 */
function nonEmptyLines(content: string): string[] {
    const lines: string[] = []
    let start = 0
    for (let index = 0; index <= content.length; index++) {
        const isEnd = index === content.length
        if (!isEnd && content.charCodeAt(index) !== 10) continue
        const line = content.slice(start, index).trim()
        if (line !== '') lines.push(line)
        start = index + 1
        if (lines.length >= SCAN_MAX_LINES) break
    }
    return lines
}

/**
 * 判断是否 Markdown 表格行（至少两列）
 *
 * @param line 已去空白的行
 * @returns 是否表格行
 */
function isTableRow(line: string): boolean {
    return line.startsWith('|') && line.split('|').length >= 4
}

/**
 * 判断是否 Markdown 表格分隔行（| --- | --- |）
 *
 * @param line 已去空白的行
 * @returns 是否分隔行
 */
function isTableDivider(line: string): boolean {
    return /^\|(\s*:?-{2,}:?\s*\|)+$/.test(line)
}

/**
 * 统计表格行占比（代码围栏内的行不计入，避免代码里的竖线干扰判定）
 *
 * @param lines 非空行数组
 * @returns 表格行数与占比
 */
function measureTableRatio(lines: string[]): { tableRows: number; ratio: number } {
    let inFence = false
    let counted = 0
    let tableRows = 0
    for (const line of lines) {
        if (line.startsWith('```')) {
            inFence = !inFence
            continue
        }
        if (inFence) continue
        counted += 1
        if (isTableRow(line)) tableRows += 1
    }
    return { tableRows, ratio: counted > 0 ? tableRows / counted : 0 }
}

/**
 * 解析 Markdown 表格块（连续表格行成块，首行为表头）
 *
 * @param lines 非空行数组
 * @returns 表格块列表
 */
function parseMarkdownTables(lines: string[]): TableBlock[] {
    const blocks: TableBlock[] = []
    let current: string[] = []
    const flush = (): void => {
        if (current.length >= 2) {
            const header = current[0]
            const columns = header
                .split('|')
                .slice(1, -1)
                .map((cell) => cell.trim())
                .filter((cell) => cell !== '')
            const bodyLines = current.slice(1).filter((line) => !isTableDivider(line))
            if (columns.length > 0) {
                blocks.push({
                    columns,
                    rows: bodyLines.length,
                    sample: bodyLines.slice(0, SUMMARY_SAMPLE_ROWS)
                })
            }
        }
        current = []
    }
    for (const line of lines) {
        if (isTableRow(line)) {
            current.push(line)
            continue
        }
        flush()
    }
    flush()
    return blocks
}

/**
 * 解析分隔符文本（csv / tsv）为单个表格块
 *
 * @param lines 非空行数组
 * @param delimiter 分隔符
 * @returns 表格块（无内容时返回 null）
 */
function parseDelimited(lines: string[], delimiter: string): TableBlock | null {
    if (lines.length === 0) return null
    const columns = lines[0]
        .split(delimiter)
        .map((cell) => cell.trim())
        .filter((cell) => cell !== '')
    if (columns.length === 0) return null
    return {
        columns,
        rows: Math.max(0, lines.length - 1),
        sample: lines.slice(1, 1 + SUMMARY_SAMPLE_ROWS)
    }
}

/**
 * 截断文本到指定长度（超出时补省略号）
 *
 * @param text 原始文本
 * @param max 最大长度
 * @returns 截断后的文本
 */
function truncate(text: string, max: number): string {
    return text.length > max ? `${text.slice(0, max)}…` : text
}

/**
 * 生成表格摘要块：列名 + 行数 + 样例
 *
 * 列名放在最前面，保证被嵌入窗口截断时字段名仍能被关键词路（FTS5）命中。
 *
 * @param content 文件内容
 * @param lines 非空行数组
 * @param ext 文件扩展名（.csv / .tsv 走分隔符解析）
 * @returns 摘要文本（无表格结构时回退为开头片段）
 */
function buildTabularSummary(content: string, lines: string[], ext: string): string {
    const delimiter = ext === '.tsv' ? '\t' : ','
    const blocks =
        ext === '.csv' || ext === '.tsv'
            ? [parseDelimited(lines, delimiter)].filter((block): block is TableBlock => !!block)
            : parseMarkdownTables(lines)
    if (blocks.length === 0) {
        // 兜底：内容里没有可解析的表格结构时，用开头片段保证仍可按内容召回
        return truncate(content.trim().slice(0, HEAD_FALLBACK_CHARS), SUMMARY_MAX_CHARS)
    }
    const parts: string[] = []
    blocks.slice(0, 20).forEach((block, index) => {
        const shown = block.columns.slice(0, SUMMARY_MAX_COLUMNS)
        const more =
            block.columns.length > SUMMARY_MAX_COLUMNS ? `（共 ${block.columns.length} 列）` : ''
        parts.push(`表格 ${index + 1} 列：${shown.join('、')}${more}；约 ${block.rows} 行`)
        if (block.sample.length > 0) {
            parts.push(`样例：${block.sample.join(' / ')}`)
        }
    })
    return truncate(parts.join('\n'), SUMMARY_MAX_CHARS)
}

/**
 * 生成章节大纲摘要（超大文件只索引标题，正文不入库）
 *
 * @param content 文件内容
 * @param lines 非空行数组
 * @returns 大纲文本（无标题时回退为开头片段）
 */
function buildOutline(content: string, lines: string[]): string {
    const titles: string[] = []
    for (const line of lines) {
        if (/^#{1,6}\s+/.test(line)) {
            titles.push(line.replace(/^#+\s+/, '').trim())
            if (titles.length >= OUTLINE_MAX_LINES) break
        }
    }
    if (titles.length === 0) {
        return truncate(content.trim().slice(0, HEAD_FALLBACK_CHARS), SUMMARY_MAX_CHARS)
    }
    return truncate(`章节：${titles.join(' / ')}`, SUMMARY_MAX_CHARS)
}

/** 画像判定结果 */
export interface KbFileProfile {
    /** 画像类型 */
    kind: KbFileKind
    /** 索引范围 */
    mode: KbIndexMode
    /** 判定原因（日志与悬停说明） */
    reason: string
}

/**
 * 判定文件画像与索引范围
 *
 * 判定顺序（前面的优先）：表格数据 → 超大文件 → 普通文本。
 * 表格优先是因为大表格的列名摘要比章节大纲更有检索价值。
 *
 * @param input 画像输入
 * @param config 判定参数
 * @returns 画像类型、索引范围与原因
 */
export function classifyKbFile(
    input: KbProfileInput,
    config: KbProfileConfig = KB_PROFILE_CONFIG
): KbFileProfile {
    return classifyWithLines(input, nonEmptyLines(input.content), config)
}

/**
 * 用已切好的行做画像判定（避免同一内容重复切行）
 *
 * @param input 画像输入
 * @param lines 非空行数组
 * @param config 判定参数
 * @returns 画像判定结果
 */
function classifyWithLines(
    input: KbProfileInput,
    lines: string[],
    config: KbProfileConfig
): KbFileProfile {
    const ext = extname(input.path).toLowerCase()
    const sourceExt = input.sourceExt.toLowerCase()
    if (ext === '.csv' || ext === '.tsv') {
        return { kind: 'tabular', mode: 'meta', reason: '表格数据文件（csv / tsv）' }
    }
    if (sourceExt === '.xls' || sourceExt === '.xlsx') {
        return { kind: 'tabular', mode: 'meta', reason: 'Excel 文档转换产物（表格数据）' }
    }
    const { tableRows, ratio } = measureTableRatio(lines)
    // 大表格（行数达标且占主体）或几乎纯表格的短文件，才当数据文件处理；
    // 正文为主的笔记里零星几张表仍走全文索引，避免误伤可检索内容
    const bigTable = tableRows >= config.tabularMinRows && ratio >= config.tabularLineRatio
    const dominantTable =
        tableRows >= config.tabularDominantMinRows && ratio >= config.tabularDominantRatio
    if (bigTable || dominantTable) {
        const percent = Math.round(ratio * 100)
        return { kind: 'tabular', mode: 'meta', reason: `表格行占比 ${percent}%` }
    }
    const estimatedChunks = Math.ceil(input.content.length / config.chunkSizeEstimate)
    if (input.size > config.metaOnlySize || estimatedChunks > config.metaOnlyChunks) {
        return {
            kind: 'huge',
            mode: 'meta',
            reason: `文件较大（${Math.round(input.size / 1024)}KB / 约 ${estimatedChunks} 块）`
        }
    }
    return { kind: 'text', mode: 'full', reason: '' }
}

/**
 * 构造元信息锚定块（YAML）
 *
 * 文件名 / 目录 / 路径等文件级特征参与嵌入与全文索引，
 * 检索时按文件名、目录名、扩展名也能命中，提升召回率。
 *
 * @param input 画像输入
 * @param profile 画像判定结果
 * @param config 判定参数（取头部读取上限用于说明）
 * @returns YAML 文本
 */
function buildMetaChunk(
    input: KbProfileInput,
    profile: KbFileProfile,
    config: KbProfileConfig
): string {
    const name = basename(input.path)
    const ext = extname(input.path)
    const rows = [
        'file:',
        `  name: ${name}`,
        `  basename: ${name.slice(0, name.length - ext.length)}`,
        `  path: ${input.path}`,
        `  dir: ${dirnameOf(input.path)}`,
        `  size: ${input.size}`,
        `  mtime: ${input.mtime}`,
        `  index_mode: ${profile.mode}`
    ]
    if (profile.mode === 'meta') {
        rows.push(`  index_scope: 仅元信息与结构摘要（${profile.reason}），正文未入库`)
    }
    if (input.truncated) {
        const readKb = Math.round(config.metaReadBytes / 1024)
        rows.push(`  content_scope: 仅读取文件头部 ${readKb}KB 生成摘要，全文未读入`)
    }
    return rows.join('\n')
}

/**
 * 取文件所在目录（与历史元信息块口径一致）
 *
 * @param path 文件绝对路径
 * @returns 目录路径
 */
function dirnameOf(path: string): string {
    const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
    return index > 0 ? path.slice(0, index) : path
}

/**
 * 给摘要补「只覆盖文件头部」的说明（大文件不读全文）
 *
 * @param text 摘要正文
 * @param truncated 内容是否只读取了头部
 * @returns 带说明的摘要
 */
function withHeadNotice(text: string, truncated: boolean): string {
    if (!truncated) {
        return text
    }
    return `${truncate(text, SUMMARY_MAX_CHARS)}\n（文件较大：仅读取头部片段生成摘要，正文未入库）`
}

/**
 * 生成单个文件的索引切分计划
 *
 * full 模式：元信息块 + 标题级父段切分出的正文块；
 * meta 模式：元信息块 + 一份结构摘要（表格列名 / 章节标题），正文不入库。
 * 大文件（内容只读取了头部）只在摘要里标注覆盖范围，正文从不读入内存。
 *
 * @param input 画像输入
 * @param config 判定参数
 * @returns 切分计划
 */
export function planKbIndex(
    input: KbProfileInput,
    config: KbProfileConfig = KB_PROFILE_CONFIG
): KbIndexPlan {
    // 行切分只做一次：画像判定与摘要都复用同一份行数据
    const lines = nonEmptyLines(input.content)
    const profile = classifyWithLines(input, lines, config)
    const metaChunk = buildMetaChunk(input, profile, config)
    if (profile.mode === 'meta') {
        const summary =
            profile.kind === 'tabular'
                ? buildTabularSummary(input.content, lines, extname(input.path).toLowerCase())
                : buildOutline(input.content, lines)
        const text = summary ? withHeadNotice(summary, input.truncated === true) : ''
        return {
            ...profile,
            metaChunk,
            chunks: text ? [{ text, sectionIndex: null }] : [],
            sections: []
        }
    }
    const { children, sections } = splitChunksWithSections(input.content)
    return {
        ...profile,
        metaChunk,
        chunks: children.map((child) => ({
            text: child.text,
            sectionIndex: child.section_index
        })),
        sections
    }
}
