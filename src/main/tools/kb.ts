/**
 * 知识库类工具（kb_*，经 MCP 协议暴露给外部 AI 工具）
 *
 * 直接映射 kb.service 的已验证接口（薄壳，不改检索逻辑）：
 * 完整五步智能检索流水线——门控改写 → 双路召回（向量阈值过滤）→ RRF 融合 →
 * 智能检索（模型重排）→ 语义分带重排，命中附 resourceUri 供 readResource 读原文。
 */

import { z } from 'zod/v4'
import { defineTool, type ToolDefinition } from './types'

/** 检索模式枚举（与共享类型一致） */
const MODES = ['hybrid', 'semantic', 'keyword'] as const
/** 展示粒度枚举 */
const DISPLAYS = ['content', 'file'] as const
/** 命中片段展示上限（字符数，超出截断并提示） */
const SNIPPET_MAX = 800
/** 文件级结果代表片段展示上限（字符数） */
const PREVIEW_MAX = 300
/** 绝对置信度低于该值提示「可能误召回」 */
const LOW_CONFIDENCE = 0.3

/** 知识库文档资源 URI（kb:// 通道） */
function kbDocUri(filePath: string, chunkIndex?: number): string {
    const encoded = encodeURIComponent(filePath.replace(/\\/g, '/'))
    return chunkIndex === undefined ? `kb://doc/${encoded}` : `kb://chunk/${encoded}/${chunkIndex}`
}

/** 单条命中的展示文本（标题行带绝对路径 + 定位信息，正文按粒度截断） */
interface KbFormatHit {
    file_path?: string
    file_name?: string
    chunk_index?: number
    section_title?: string
    chunk_text?: string
    preview?: string
    score?: number
    relevance?: number
    match_type?: string
    meta_hit?: boolean
}

/** 单条命中的标题行（路径必须足够完整：AI 据此直接用 file:// 读原文，不必再全盘搜索） */
function formatHitHead(index: number, hit: KbFormatHit, display: string): string {
    const path = hit.file_path ?? hit.file_name ?? ''
    const parts: string[] = []
    const score = hit.score ?? 0
    parts.push(`相关度 ${score.toFixed(2)}`)
    if (hit.relevance !== undefined) {
        const low = hit.relevance < LOW_CONFIDENCE ? '，低置信·可能误召回' : ''
        parts.push(`绝对置信 ${hit.relevance.toFixed(2)}${low}`)
    }
    if (display === 'file') {
        parts.push('文件级')
    } else if (hit.chunk_index !== undefined) {
        parts.push(`块 #${hit.chunk_index}`)
    }
    if (hit.section_title) {
        parts.push(`§${hit.section_title}`)
    }
    if (hit.meta_hit) {
        parts.push('元信息命中')
    }
    return `${index + 1}. ${path}（${parts.join('｜')}）`
}

/**
 * 字节数转人读文本（KB / MB / GB，AI 看体积够用即可）
 *
 * @param bytes 字节数（缺省按 0）
 * @returns 可读大小
 */
function sizeText(bytes?: number): string {
    const value = bytes ?? 0
    if (value < 1024) return `${value} B`
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
    if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`
    return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`
}

/** kb_search 工具定义 */
export const kbSearch = defineTool({
    name: 'kb_search',
    title: '知识库智能检索',
    description:
        '核心检索工具：门控改写 → 双路召回（向量 + 关键词）→ RRF 融合 → 智能检索（模型重排）→ 语义分带重排。' +
        '知识库 = 人工维护的最终标准，AI 工作中优先查询。' +
        '表格数据（csv / tsv / Excel 产物）与超大文件只索引元信息与表结构 / 章节标题，命中后读原文件看明细。' +
        '每条命中都带绝对路径（file_path，知识库根目录下的真实文件）与块序号，可直接用 file:// 资源读取，不必再全盘搜索；' +
        '智能检索生效时另带「绝对置信」（跨查询可比的 sigmoid 分，低值说明可能误召回），未生效时「相关度」只是候选集内归一化分、仅用于排序。' +
        '模型未就绪时自动降级（语义路不可用则仅关键词），结果带 rewrite/rerank 元信息说明实际链路。' +
        '注意：本工具面向语义检索（知识沉淀）；要精确知道某个关键字 / 字段名出现在哪些文件的哪一行' +
        '（语义检索容易漏、表格类文件正文没入库），用 kb_grep 直接扫原文。',
    inputSchema: z.object({
        query: z.string().describe('自然语言查询，如「部署流程中如何切换 better-sqlite3 的 ABI」'),
        top: z.number().int().min(1).max(50).optional().describe('返回条数，默认 5，上限 50'),
        mode: z
            .enum(MODES)
            .optional()
            .describe('检索模式：hybrid 混合（默认）/ semantic 纯语义 / keyword 纯关键词'),
        display: z
            .enum(DISPLAYS)
            .optional()
            .describe(
                '结果粒度：content 内容片段（默认，回父段全文）/ file 文件级（每文件一条，带代表块片段 preview）'
            ),
        rewrite: z
            .boolean()
            .optional()
            .describe('是否启用查询改写（缺省跟随配置；false 强制关闭）'),
        rerank: z
            .boolean()
            .optional()
            .describe('是否启用智能检索重排（缺省跟随配置；false 强制关闭）')
    }),
    category: '知识库',
    async execute(args) {
        const { searchKb } = await import('../rag')
        const result = await searchKb(
            args.query,
            args.top,
            args.mode ?? 'hybrid',
            args.display ?? 'content',
            {
                rewrite: args.rewrite,
                rerank: args.rerank
            }
        )
        // 命中项附资源 URI：AI 可按需 readResource 读全文 / 定位块
        const hits = result.hits.map((hit) => ({
            ...hit,
            resourceUri: kbDocUri(hit.file_path, 'chunk_index' in hit ? hit.chunk_index : undefined)
        }))
        return { ...result, hits }
    },
    format(output) {
        const data = output as {
            display?: string
            hits: KbFormatHit[]
            rerank?: { enabled?: boolean }
        }
        const hits = data.hits ?? []
        if (!hits.length) {
            return '知识库无相关命中'
        }
        const display = data.display ?? 'content'
        const lines: string[] = []
        if (data.rerank?.enabled === false) {
            lines.push(
                '（未使用智能检索：相关度是候选集内归一化分，只用于排序，高分不代表真相关——判断相关性看片段内容）'
            )
        }
        hits.forEach((hit, index) => {
            const body =
                display === 'file' ? (hit.preview ?? '') : (hit.chunk_text ?? hit.preview ?? '')
            const snippet =
                body.length > (display === 'file' ? PREVIEW_MAX : SNIPPET_MAX)
                    ? `${body.slice(0, display === 'file' ? PREVIEW_MAX : SNIPPET_MAX)}…（已截断，完整内容用 file:// 资源读取该路径）`
                    : body
            lines.push(`${formatHitHead(index, hit, display)}\n${snippet}`)
        })
        return lines.join('\n\n')
    }
})

/** kb_similar 工具定义 */
export const kbSimilar = defineTool({
    name: 'kb_similar',
    title: '相似文件推荐',
    description: '以某个文件为样本，找出语义最接近的其他文件（发现同类 / 相关资料）。',
    inputSchema: z.object({
        path: z.string().describe('样本文件绝对路径（须位于文件管理根目录内）'),
        top: z.number().int().min(1).max(50).optional().describe('返回条数，默认 5')
    }),
    category: '知识库',
    async execute(args) {
        const { similarFiles } = await import('../services/kb.service')
        const result = await similarFiles(args.path, args.top)
        return {
            items: result.map((item) => ({
                ...item,
                resourceUri: kbDocUri((item as { path?: string }).path ?? '')
            }))
        }
    },
    format(output) {
        const data = output as { items?: { path?: string }[] }
        const items = data.items ?? []
        if (!items.length) {
            return '无相似文件'
        }
        return items
            .map((item, index) => `${index + 1}. ${item.path ?? JSON.stringify(item)}`)
            .join('\n')
    }
})

/** kb_stats 工具定义 */
export const kbStats = defineTool({
    name: 'kb_stats',
    title: '知识库状态',
    description:
        '知识库索引与模型状态：文件总数 / 已索引 / 向量块数 / 嵌入、改写、重排三模型就绪状态 / 知识库根目录绝对路径。' +
        'AI 据此判断知识库是否可用、检索是否会降级、是否需要提示用户向量化新文档；' +
        '检索能力降级（模型缺失或智能检索开关关闭）时另给 retrieval_hint 说明如何恢复。',
    inputSchema: z.object({}),
    category: '知识库',
    async execute() {
        const { getKbStats } = await import('../services/kb.service')
        return getKbStats()
    },
    format(output) {
        const data = output as {
            model_name?: string
            dimension?: number
            ready?: boolean
            file_root?: string
            file_total?: number
            indexed?: number
            stale?: number
            not_indexed?: number
            skipped?: number
            meta_only?: number
            vector_total?: number
            index_bytes?: number
            vector_bytes?: number
            text_bytes?: number
            source_bytes?: number
            rewrite_model?: { ready?: boolean; enabled?: boolean }
            rerank_model?: { ready?: boolean; enabled?: boolean }
            retrieval_hint?: string
        }
        const modelLine = (label: string, model?: { ready?: boolean; enabled?: boolean }): string =>
            `${label} ${model?.enabled ? '已启用' : model?.ready ? '就绪但未启用' : '缺失'}`
        return [
            `知识库根目录：${data.file_root ?? '(未知)'}`,
            `文件 ${data.file_total ?? 0}（已索引 ${data.indexed ?? 0} / 过期 ${data.stale ?? 0} / 未索引 ${
                data.not_indexed ?? 0
            } / 跳过 ${data.skipped ?? 0} / 仅元信息 ${data.meta_only ?? 0}），向量块 ${
                data.vector_total ?? 0
            }`,
            `索引占用 ${sizeText(data.index_bytes)}（向量 ${sizeText(
                data.vector_bytes
            )} + 文本 ${sizeText(data.text_bytes)}），原文体积 ${sizeText(data.source_bytes)}`,
            ...(data.meta_only
                ? [
                      '提示：仅元信息 = 表格数据与超大文件只索引文件名 / 表结构 / 章节标题，正文未入库——用文件名或字段名检索，命中后读原文件。'
                  ]
                : []),
            `嵌入模型：${data.model_name ?? '-'}（${data.dimension ?? 0} 维，${
                data.ready ? '就绪' : '缺失'
            }）`,
            `智能检索：${modelLine('改写', data.rewrite_model)}；${modelLine('重排', data.rerank_model)}`,
            ...(data.retrieval_hint ? [`提示：${data.retrieval_hint}`] : [])
        ].join('\n')
    }
})

/** 单文件最多展示的命中行数（上下文预算：AI 只需定位，明细自行 file:// 读原文） */
const GREP_LINES_PER_FILE = 3
/** 命中行展示字符上限 */
const GREP_LINE_MAX = 200
/** kb_grep 默认返回的命中文件数 */
const GREP_TOP_DEFAULT = 30

/**
 * kb_grep 工具定义
 *
 * 与 kb_search 互补：kb_search 走索引（语义 / 关键词），本工具直接扫原文，
 * 覆盖「表格类文件正文没入库」「语义检索漏掉精确字段名」两个盲区。
 */
export const kbGrep = defineTool({
    name: 'kb_grep',
    title: '知识库原文匹配',
    description:
        '按关键字 / 正则直接扫描知识库文件的**原文**，返回「文件绝对路径 + 行号 + 命中行内容」，' +
        '完全不走向量索引、不依赖向量化状态：未索引、仅元信息、已跳过的文件同样能搜到。' +
        '适用：① 找具体字段名 / 接口名 / 报错文本出现在哪些文件的哪一行（语义检索容易漏）；' +
        '② 表格类与超大文件的正文（这类文件只索引了元信息，kb_search 搜不到正文）；③ 需要精确行号时。' +
        '代价是全量读盘（单文件上限 4MB、累计 512MB、最多 1000 行命中），' +
        '所以**先 kb_search 做语义定位，只在需要精确原文命中时用本工具**；' +
        'fileNameOnly=true 时只匹配文件名与相对路径、不读内容（更快）。' +
        '命中文件的完整内容用 file:// 资源读取。',
    inputSchema: z.object({
        query: z.string().min(1).describe('关键字或正则源码，如「better_sqlite3.node」'),
        useRegex: z.boolean().optional().describe('按正则表达式匹配（语法错误会报错）'),
        caseSensitive: z.boolean().optional().describe('区分大小写，默认忽略'),
        wholeWord: z
            .boolean()
            .optional()
            .describe('全词匹配：英文按单词边界，中文等同子串（默认关闭）'),
        fileNameOnly: z
            .boolean()
            .optional()
            .describe('只匹配文件名与相对路径，不读文件内容（更快，适合按名称定位文件）'),
        top: z
            .number()
            .int()
            .min(1)
            .max(200)
            .optional()
            .describe(`最多返回的命中文件数，默认 ${GREP_TOP_DEFAULT}`)
    }),
    category: '知识库',
    async execute(args) {
        const { grepKbFiles } = await import('../services/kb-grep.service')
        const result = await grepKbFiles({
            query: args.query,
            useRegex: args.useRegex,
            caseSensitive: args.caseSensitive,
            wholeWord: args.wholeWord,
            fileNameOnly: args.fileNameOnly
        })
        // 命中行去掉 spans（高亮位置只给 UI 用，AI 看行号与原文即可）
        const top = args.top ?? GREP_TOP_DEFAULT
        return {
            query: result.query,
            file_count: result.file_count,
            match_count: result.match_count,
            scanned_files: result.scanned_files,
            scanned_bytes: result.scanned_bytes,
            skipped_large: result.skipped_large,
            truncated: result.truncated || result.file_count > top,
            took_ms: result.took_ms,
            files: result.files.slice(0, top).map((file) => ({
                file_path: file.path,
                file_name: file.name,
                relative: file.relative,
                size: file.size,
                match_count: file.match_count,
                lines: file.matches.map((line) => ({ line: line.line, text: line.text })),
                resourceUri: `file://${encodeURIComponent(file.path.replace(/\\/g, '/'))}`
            }))
        }
    },
    format(output) {
        const data = output as {
            query?: string
            file_count?: number
            match_count?: number
            scanned_files?: number
            skipped_large?: number
            truncated?: boolean
            took_ms?: number
            files?: Array<{
                file_path: string
                match_count: number
                lines: Array<{ line: number; text: string }>
            }>
        }
        const files = data.files ?? []
        if (!files.length) {
            const skipped = data.skipped_large
                ? `（另有 ${data.skipped_large} 个超 4MB 文件未参与匹配）`
                : ''
            return `未找到包含「${data.query ?? ''}」的原文${skipped}`
        }
        const lines: string[] = [
            `原文命中 ${data.match_count ?? 0} 处 / ${data.file_count ?? 0} 个文件（扫描 ${
                data.scanned_files ?? 0
            } 文件，${data.took_ms ?? 0}ms）`
        ]
        if (data.truncated) {
            lines.push('（结果已达上限，仅列出前若干个文件：缩小关键字或改用正则收紧范围）')
        }
        if (data.skipped_large) {
            lines.push(`（${data.skipped_large} 个超 4MB 文件未参与匹配）`)
        }
        files.forEach((file, index) => {
            lines.push(`${index + 1}. ${file.file_path}（${file.match_count} 处命中）`)
            for (const line of file.lines.slice(0, GREP_LINES_PER_FILE)) {
                const text =
                    line.text.length > GREP_LINE_MAX
                        ? `${line.text.slice(0, GREP_LINE_MAX)}…`
                        : line.text
                lines.push(`   ${line.line}: ${text}`)
            }
            const hidden = file.match_count - Math.min(file.lines.length, GREP_LINES_PER_FILE)
            if (hidden > 0) {
                lines.push(`   …另有 ${hidden} 行命中，完整内容用 file:// 读该路径`)
            }
        })
        return lines.join('\n')
    }
})

/** kb_vectorize 工具定义 */
export const kbVectorize = defineTool({
    name: 'kb_vectorize',
    title: '向量化文档',
    description:
        '把文件管理根目录内的文本文件切块 + 本地嵌入，写入知识库索引（AI 写入新知识文档后调用）。表格数据（csv / tsv / Excel 产物）与超大文件只建元信息与结构摘要，返回的 chunks 很小属正常。',
    inputSchema: z.object({
        paths: z.array(z.string()).min(1).describe('待向量化的文件绝对路径列表')
    }),
    category: '知识库',
    async execute(args) {
        const { vectorizeFiles } = await import('../services/kb.service')
        return vectorizeFiles(args.paths)
    }
})

/** 知识库类工具清单 */
export const KB_TOOLS: ToolDefinition[] = [kbSearch, kbGrep, kbSimilar, kbStats, kbVectorize]
