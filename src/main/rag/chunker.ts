/**
 * RAG 段落感知分块器（splitChunksV2 + Parent-Child 两级切分，v3.0）
 *
 * 目标：分块以「完整内容」为单元，拒绝按字符数硬切导致语义割裂：
 * ① 结构感知：代码围栏（```）为最高优先边界，代码块整体一块、内部超长才按行切，绝不跨围栏
 * ② 标题优先：Markdown 标题（#~######）作为 section（parent）锚点，标题行开启新 section
 * ③ 段落优先：以空行分隔段落为块单元，多个短段落累积成块
 * ④ 句界折叠：超长段落按中文句子边界（。！？；\n）就近折叠成块（size ±15% 内尽量句界）
 * ⑤ 句界回卷：相邻块间 overlap 回卷，回卷点取就近句子 / 段落边界，杜绝半句重叠
 * ⑥ 兜底硬切：无标点长文按目标长度硬切（保证有限步终止、块不超限）
 *
 * v3.0 Parent-Child 分层（Small-to-Big）：
 * - child（检索单位）：splitChunksV2 切分，默认 400 字符（对齐重排器 512 token 窗口）
 * - parent（返回单位）：标题级 section（splitSections），默认 ≤4000 字符
 * - splitChunksWithSections 同时产出两层并建立 child → parent 映射（section_index）
 */

import { getKbRetrievalConfig } from './config'

/** 句子结束标点（中文句子边界，含换行） */
const SENTENCE_END = /[。！？；\n]/

/** 分块默认值（配置缺失 / 读取失败时兜底） */
const FALLBACK_CHUNK_SIZE = 400
const FALLBACK_CHUNK_OVERLAP = 80
const FALLBACK_PARENT_MAX_LEN = 4000

/**
 * 读取配置分块大小（配置读取失败回退默认值，兼容非 Electron 测试环境）
 *
 * @returns 分块大小
 */
function safeChunkSize(): number {
    try {
        return getKbRetrievalConfig().chunkSize
    } catch {
        return FALLBACK_CHUNK_SIZE
    }
}

/**
 * 读取配置分块重叠（配置读取失败回退默认值，兼容非 Electron 测试环境）
 *
 * @returns 分块重叠
 */
function safeChunkOverlap(): number {
    try {
        return getKbRetrievalConfig().chunkOverlap
    } catch {
        return FALLBACK_CHUNK_OVERLAP
    }
}

/**
 * 读取配置父段上限（配置读取失败回退默认值，兼容非 Electron 测试环境）
 *
 * @returns 父段上限字符数
 */
function safeParentMaxLen(): number {
    try {
        return getKbRetrievalConfig().parentMaxLen
    } catch {
        return FALLBACK_PARENT_MAX_LEN
    }
}

/** 代码围栏行（``` 或 ~~~，可带语言标识如 ```js，围栏本身不进入分块内容） */
const FENCE_LINE = /^\s*(```+|~~~+)[\w-]*\s*$/

/** Markdown 标题行（#~###### + 空格） */
const HEADING_LINE = /^#{1,6}\s/

/** 空行分隔的段落 */
const PARAGRAPH_SPLIT = /\n\s*\n/

/** 块内段落间连接符 */
const PARA_JOIN = '\n\n'

/**
 * 段落感知分块（V2，签名兼容原 splitChunks）
 *
 * @param text 原始文本
 * @param size 目标块字符长度（缺省取配置 chunkSize，配置读取失败回退 1000）
 * @param overlap 相邻块重叠字符数（缺省取配置 chunkOverlap，配置读取失败回退 200）
 * @returns 文本块数组
 */
export function splitChunksV2(
    text: string,
    size = safeChunkSize(),
    overlap = safeChunkOverlap()
): string[] {
    const clean = text.replace(/\r\n/g, '\n').trim()
    if (!clean) {
        return []
    }
    const chunks: string[] = []
    const push = (chunk: string): void => {
        const trimmed = chunk.trim()
        if (trimmed) {
            chunks.push(trimmed)
        }
    }
    // ① 代码围栏切分：围栏内 / 外交替成段
    for (const segment of splitByFences(clean)) {
        if (segment.isCode) {
            // ⑤ 代码块整体一块；内部超长才按行切
            for (const piece of splitCodeBlock(segment.content, size)) {
                push(piece)
            }
        } else {
            // ② 标题切分后，文本段按段落累积 + 句界折叠 + 句界回卷
            for (const section of splitByHeadings(segment.content)) {
                pushSection(section, size, overlap, push)
            }
        }
    }
    return chunks
}

/**
 * 处理一段普通文本：段落累积成块，块间句界回卷
 *
 * @param text 不含代码围栏的文本段
 * @param size 目标块大小
 * @param overlap 重叠字符数
 * @param push 块收集回调
 */
function pushSection(
    text: string,
    size: number,
    overlap: number,
    push: (chunk: string) => void
): void {
    const blocks: string[] = []
    let buffer = ''
    const flush = (): void => {
        const trimmed = buffer.trim()
        if (trimmed) {
            blocks.push(trimmed)
        }
        buffer = ''
    }
    // ③ 以空行分隔段落为块单元，短段落累积到 size 附近
    for (const paragraph of text.split(PARAGRAPH_SPLIT)) {
        const para = paragraph.trim()
        if (!para) {
            continue
        }
        if (para.length > size) {
            // ④ 超长段落：句子边界折叠
            flush()
            blocks.push(...foldParagraph(para, size))
            continue
        }
        if (buffer && buffer.length + para.length + PARA_JOIN.length > Math.floor(size * 1.15)) {
            flush()
        }
        buffer = buffer ? buffer + PARA_JOIN + para : para
    }
    flush()
    // ⑤ 相邻块间 overlap 回卷：重叠段 = 上一块尾部 overlap 字（起点对齐句子边界）
    if (overlap > 0) {
        const maxLen = Math.floor(size * 1.15)
        for (let index = 1; index < blocks.length; index++) {
            const prev = blocks[index - 1]
            const current = blocks[index]
            const windowStart = findSentenceBoundary(prev, Math.max(0, prev.length - overlap), true)
            const overlapPart = prev.slice(windowStart)
            if (
                overlapPart.length > 0 &&
                current.length + overlapPart.length + PARA_JOIN.length <= maxLen
            ) {
                blocks[index] = overlapPart + PARA_JOIN + current
            }
        }
    }
    for (const block of blocks) {
        push(block)
    }
}

/**
 * 代码围栏切分（``` / ~~~ 配对），围栏行本身丢弃
 *
 * @param text 原始文本
 * @returns 交替的代码段与文本段
 */
function splitByFences(text: string): Array<{ isCode: boolean; content: string }> {
    const segments: Array<{ isCode: boolean; content: string }> = []
    const lines = text.split('\n')
    let inCode = false
    let buffer: string[] = []
    let bufferIsCode = false
    const flush = (): void => {
        if (buffer.length > 0) {
            segments.push({ isCode: bufferIsCode, content: buffer.join('\n') })
            buffer = []
        }
    }
    for (const line of lines) {
        if (FENCE_LINE.test(line)) {
            // 围栏行：切换代码态并落上一段
            flush()
            inCode = !inCode
            continue
        }
        if (buffer.length === 0) {
            bufferIsCode = inCode
        }
        buffer.push(line)
    }
    flush()
    return segments
}

/**
 * Markdown 标题切分（标题行作为新块锚点）
 *
 * @param text 文本段
 * @returns 标题分隔后的子段（标题行位于子段开头）
 */
function splitByHeadings(text: string): string[] {
    const sections: string[] = []
    let current = ''
    const flush = (): void => {
        if (current.trim()) {
            sections.push(current)
        }
        current = ''
    }
    for (const line of text.split('\n')) {
        if (HEADING_LINE.test(line)) {
            flush()
            current = line
        } else {
            current = current ? `${current}\n${line}` : line
        }
    }
    flush()
    return sections
}

/**
 * 代码块分块：整体一块，内部超长才按行切（不跨围栏）
 *
 * @param content 代码块内容
 * @param size 目标块大小
 * @returns 代码块数组
 */
function splitCodeBlock(content: string, size: number): string[] {
    if (content.length <= size) {
        return [content]
    }
    const chunks: string[] = []
    let buffer = ''
    for (const line of content.split('\n')) {
        if (buffer && buffer.length + line.length + 1 > size) {
            chunks.push(buffer)
            buffer = line
        } else {
            buffer = buffer ? `${buffer}\n${line}` : line
        }
    }
    if (buffer) {
        chunks.push(buffer)
    }
    return chunks
}

/**
 * 超长段落按句子边界折叠成块
 *
 * 句界优先：按。！？；\n 切句后贪心累积到 size 附近；单句超长（无标点长文）
 * 走硬切兜底（保证每块不超限、有限步终止）。
 *
 * @param paragraph 超长段落
 * @param size 目标块大小
 * @returns 折叠后的块数组
 */
function foldParagraph(paragraph: string, size: number): string[] {
    if (paragraph.length <= size) {
        return [paragraph]
    }
    const sentences = splitSentences(paragraph)
    const pieces: string[] = []
    let buffer = ''
    for (const sentence of sentences) {
        if (sentence.length > size) {
            // 单句超长（无标点长文）：硬切兜底
            if (buffer) {
                pieces.push(buffer)
                buffer = ''
            }
            for (let index = 0; index < sentence.length; index += size) {
                pieces.push(sentence.slice(index, index + size))
            }
            continue
        }
        if (buffer && buffer.length + sentence.length > Math.floor(size * 1.15)) {
            pieces.push(buffer)
            buffer = sentence
        } else {
            buffer = buffer ? buffer + sentence : sentence
        }
    }
    if (buffer) {
        pieces.push(buffer)
    }
    return pieces
}

/**
 * 按句子边界切句（保留标点）
 *
 * @param text 文本
 * @returns 句子数组
 */
function splitSentences(text: string): string[] {
    return text.split(/(?<=[。！？；\n])/).filter((part) => part.trim().length > 0)
}

/**
 * 从指定位置向指定方向找最近的句子边界
 *
 * @param text 文本
 * @param position 起始位置
 * @param forward 是否向后查找（false 向前）
 * @returns 边界后的字符位置（找不到返回文本两端）
 */
function findSentenceBoundary(text: string, position: number, forward: boolean): number {
    const len = text.length
    if (forward) {
        for (let index = Math.max(0, position); index < len; index++) {
            if (SENTENCE_END.test(text[index])) {
                return index + 1
            }
        }
        return len
    }
    for (let index = Math.min(len - 1, position - 1); index >= 0; index--) {
        if (SENTENCE_END.test(text[index])) {
            return index + 1
        }
    }
    return 0
}

// ---------------------------------------------------------------------------
// v3.0 Parent-Child 两级切分（Small-to-Big）
// ---------------------------------------------------------------------------

/** 父段（返回 / 组装单位）：标题级 section */
export interface KbSection {
    /** 父段序号（0..n-1，独立于 child 序号） */
    index: number
    /** 父段标题（无标题为 null） */
    title: string | null
    /** 父段全文（≤ parentMaxLen 字符） */
    text: string
}

/** 带父段归属的 child 块（检索单位） */
export interface KbChildChunk {
    /** child 文本 */
    text: string
    /** 所属父段序号（-1 = 不属于任何父段，如纯代码块前导段） */
    section_index: number
}

/**
 * 标题级父段切分（Parent-Child 的 parent，返回 / 组装单位）
 *
 * 以 Markdown 标题（#~######）为 section 锚点，标题行开启新 section；
 * 无标题的连续正文累积成无标题 section。section 超过 parentMaxLen 时
 * 按段落边界就近截断（段落是语义完整的最小单元）。
 *
 * @param text 原始文本
 * @param parentMaxLen 父段上限字符数（缺省取配置 parentMaxLen，读取失败回退 4000）
 * @returns 父段数组（按出现顺序）
 */
export function splitSections(text: string, parentMaxLen = safeParentMaxLen()): KbSection[] {
    const clean = text.replace(/\r\n/g, '\n').trim()
    if (!clean) {
        return []
    }
    const sections: KbSection[] = []
    // ① 代码围栏切分：围栏段整体是一个「代码 section」（无标题），不拆散代码
    for (const segment of splitByFences(clean)) {
        if (segment.isCode) {
            // 代码段按行累积成 parent（代码语义单元是行，超长按 parentMaxLen 截断）
            for (const part of splitCodeSection(segment.content, parentMaxLen)) {
                sections.push({ index: sections.length, title: null, text: part })
            }
            continue
        }
        // ② 文本段按标题切分：每标题一个 section，无标题段累积为无标题 section
        for (const raw of splitByHeadings(segment.content)) {
            const { title, body } = extractTitle(raw)
            for (const part of splitLongSection(body, parentMaxLen)) {
                sections.push({ index: sections.length, title, text: part })
            }
        }
    }
    return sections
}

/**
 * 两级切分：先切 parent（标题级 section），再在每个 parent 内部切 child
 *
 * 返回的 children 与 sections 关联：child.section_index 指向其在
 * sections 中的序号（kb_chunks / kb_vectors 落库用）。
 *
 * @param text 原始文本
 * @param size 目标 child 块字符长度（缺省取配置 chunkSize）
 * @param overlap 相邻 child 重叠字符数（缺省取配置 chunkOverlap）
 * @param parentMaxLen 父段上限字符数（缺省取配置 parentMaxLen）
 * @returns child 块列表（带 parent 归属）与 parent 段列表
 */
export function splitChunksWithSections(
    text: string,
    size = safeChunkSize(),
    overlap = safeChunkOverlap(),
    parentMaxLen = safeParentMaxLen()
): { children: KbChildChunk[]; sections: KbSection[] } {
    const sections = splitSections(text, parentMaxLen)
    const children: KbChildChunk[] = []
    for (const section of sections) {
        // 每个 parent 内部按段落累积 + 句界折叠 + 句界回卷切 child
        const chunks = splitChunksV2(section.text, size, overlap)
        for (const chunk of chunks) {
            children.push({ text: chunk, section_index: section.index })
        }
    }
    return { children, sections }
}

/**
 * 从标题开头的子段中提取标题行与正文
 *
 * @param raw 可能以标题行开头的子段
 * @returns 标题（无标题为 null）与正文
 */
function extractTitle(raw: string): { title: string | null; body: string } {
    const lines = raw.split('\n')
    const first = lines[0]
    const heading = first.match(/^#{1,6}\s+(.+)$/)
    if (heading) {
        return { title: heading[1].trim(), body: lines.slice(1).join('\n') }
    }
    return { title: null, body: raw }
}

/**
 * 超长 section 按段落边界截断成多个 parent（不拆散段落）
 *
 * @param body section 正文
 * @param parentMaxLen 父段上限
 * @returns 截断后的父段数组
 */
function splitLongSection(body: string, parentMaxLen: number): string[] {
    if (body.length <= parentMaxLen) {
        return [body]
    }
    const parts: string[] = []
    let buffer = ''
    for (const paragraph of body.split(PARAGRAPH_SPLIT)) {
        const para = paragraph.trim()
        if (!para) {
            continue
        }
        if (para.length > parentMaxLen) {
            // 单段落超长：按行 / 句界兜底切
            if (buffer) {
                parts.push(buffer)
                buffer = ''
            }
            parts.push(...foldParagraph(para, parentMaxLen))
            continue
        }
        if (buffer && buffer.length + para.length + PARA_JOIN.length > parentMaxLen) {
            parts.push(buffer)
            buffer = para
        } else {
            buffer = buffer ? buffer + PARA_JOIN + para : para
        }
    }
    if (buffer) {
        parts.push(buffer)
    }
    return parts
}

/**
 * 代码段按 parentMaxLen 按行累积切分（代码语义单元是行，不跨行截断）
 *
 * @param content 代码段内容
 * @param parentMaxLen 父段上限
 * @returns 切分后的代码段数组
 */
function splitCodeSection(content: string, parentMaxLen: number): string[] {
    if (content.length <= parentMaxLen) {
        return [content]
    }
    const parts: string[] = []
    let buffer = ''
    for (const line of content.split('\n')) {
        if (buffer && buffer.length + line.length + 1 > parentMaxLen) {
            parts.push(buffer)
            buffer = line
        } else {
            buffer = buffer ? `${buffer}\n${line}` : line
        }
    }
    if (buffer) {
        parts.push(buffer)
    }
    return parts
}
