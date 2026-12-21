/**
 * 文件搜索的纯匹配逻辑，供字面搜索与正则工作线程共用。
 *
 * 正则严格逐行执行；不做整篇正则预筛，避免锚点、环视与换行边界的语义漂移。
 *
 * @author xiangwei
 */

import type { KbGrepLine, KbGrepOptions, KbGrepSpan } from '@shared/types'

/** 单文件最多返回的命中行数。 */
const GREP_MAX_MATCHES_PER_FILE = 30
/** 单行最多返回的命中区间数。 */
const GREP_MAX_SPANS_PER_LINE = 10
/** 展示行文本最大字符数。 */
const GREP_MAX_LINE_CHARS = 400
/** 长行中首个命中之前保留的上下文长度。 */
const GREP_LINE_LEAD = 80
/** 裁剪标记，计入展示文本长度。 */
const GREP_ELLIPSIS = '…'

/** 单行命中查找器，区间按 UTF-16 下标返回，直接供前端切片。 */
type SpanFinder = (line: string) => KbGrepSpan[]

/** 单份文本的匹配结果；文件名模式只返回是否命中。 */
export interface GrepTextMatch {
    /** 供展示的命中行。 */
    lines: KbGrepLine[]
    /** 实际命中行数，可能大于展示行数。 */
    total: number
}

/** 编译一次后可重复使用的纯文本匹配器。 */
export type GrepTextMatcher = (text: string) => GrepTextMatch

/**
 * 编译查询并返回纯匹配器，用户正则仅允许由工作线程调用本函数。
 *
 * @param options 已清洗的查询选项
 * @returns 文本匹配器
 * @throws 正则非法时抛出可读错误
 * @author xiangwei
 */
export function createGrepTextMatcher(options: KbGrepOptions): GrepTextMatcher {
    const plain = !options.useRegex && !options.wholeWord
    const sensitive = options.caseSensitive === true
    const needle = sensitive ? options.query : options.query.toLowerCase()
    const find = plain
        ? (line: string) => collectPlainSpans(line, needle, sensitive)
        : createRegexFinder(options)
    return (text) => {
        if (options.fileNameOnly) {
            return { lines: [], total: find(text).length > 0 ? 1 : 0 }
        }
        // 仅字面子串可以安全地整篇预筛；正则与全词模式保持逐行语义。
        if (plain && !(sensitive ? text : text.toLowerCase()).includes(needle)) {
            return { lines: [], total: 0 }
        }
        return scanLines(text, find)
    }
}

/**
 * 构造可复用的行内正则查找器，每行开始时重置游标。
 *
 * @param options 查询选项
 * @returns 行内命中查找器
 * @author xiangwei
 */
function createRegexFinder(options: KbGrepOptions): SpanFinder {
    const pattern = options.useRegex
        ? options.query
        : options.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const source = options.wholeWord ? `(?<!\\w)(?:${pattern})(?!\\w)` : pattern
    let finder: RegExp
    try {
        finder = new RegExp(source, options.caseSensitive ? 'gu' : 'giu')
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        throw new Error(`正则表达式无效：${reason}`)
    }
    return (line) => collectRegexSpans(line, finder)
}

/**
 * 查找字面子串，大小写不敏感时先归一化再按 indexOf 逐处推进。
 *
 * @param line 行文本
 * @param needle 已归一化的非空关键词
 * @param caseSensitive 是否区分大小写
 * @returns 命中区间
 * @author xiangwei
 */
function collectPlainSpans(line: string, needle: string, caseSensitive: boolean): KbGrepSpan[] {
    const haystack = caseSensitive ? line : line.toLowerCase()
    const spans: KbGrepSpan[] = []
    let from = 0
    while (needle.length > 0 && spans.length < GREP_MAX_SPANS_PER_LINE) {
        const at = haystack.indexOf(needle, from)
        if (at < 0) break
        spans.push({ start: at, end: at + needle.length })
        from = at + needle.length
    }
    return spans
}

/**
 * 查找行内正则命中，零宽结果不展示，并按码点前进以免落到代理对中间。
 *
 * @param line 行文本
 * @param finder 带 gu 标志的正则实例
 * @returns 命中区间
 * @author xiangwei
 */
function collectRegexSpans(line: string, finder: RegExp): KbGrepSpan[] {
    finder.lastIndex = 0
    const spans: KbGrepSpan[] = []
    let match: RegExpExecArray | null
    while (spans.length < GREP_MAX_SPANS_PER_LINE && (match = finder.exec(line)) !== null) {
        if (match[0].length === 0) {
            // Unicode 正则会把代理对中间的游标退回码点开头，必须跳过完整码点。
            const point = line.codePointAt(finder.lastIndex)
            finder.lastIndex += point !== undefined && point > 0xffff ? 2 : 1
            continue
        }
        spans.push({ start: match.index, end: match.index + match[0].length })
    }
    return spans
}

/**
 * 以首个命中为中心裁剪长行，并将区间平移到展示文本内。
 *
 * @param line 原始行文本
 * @param spans 原始命中区间
 * @returns 展示文本与对齐后的命中区间
 * @author xiangwei
 */
function clipLine(line: string, spans: KbGrepSpan[]): { text: string; spans: KbGrepSpan[] } {
    if (line.length <= GREP_MAX_LINE_CHARS) return { text: line, spans }
    const anchor = spans.length > 0 ? spans[0].start : 0
    let start = Math.max(0, anchor - GREP_LINE_LEAD)
    const bodyMax = GREP_MAX_LINE_CHARS - 2
    if (start + bodyMax > line.length) start = Math.max(0, line.length - bodyMax)
    const end = Math.min(line.length, start + bodyMax)
    const head = start > 0 ? GREP_ELLIPSIS : ''
    const tail = end < line.length ? GREP_ELLIPSIS : ''
    const text = head + line.slice(start, end) + tail
    const shift = head.length - start
    const kept = spans
        .filter((span) => span.end > start && span.start < end)
        .map((span) => ({
            start: Math.max(0, span.start + shift),
            end: Math.min(text.length, span.end + shift)
        }))
        .filter((span) => span.end > span.start)
    return { text, spans: kept }
}

/**
 * 逐行匹配并统计全部命中行，只保存单文件展示上限内的结果。
 *
 * @param text 文件文本
 * @param find 行内命中查找器
 * @returns 展示行与实际命中行数
 * @author xiangwei
 */
function scanLines(text: string, find: SpanFinder): GrepTextMatch {
    const lines: KbGrepLine[] = []
    let total = 0
    let start = 0
    let lineNo = 0
    while (start <= text.length) {
        const nl = text.indexOf('\n', start)
        const end = nl === -1 ? text.length : nl
        lineNo += 1
        const raw = text.slice(start, end)
        const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
        if (line.length > 0) {
            const spans = find(line)
            if (spans.length > 0) {
                total += 1
                if (lines.length < GREP_MAX_MATCHES_PER_FILE) {
                    lines.push({ line: lineNo, ...clipLine(line, spans) })
                }
            }
        }
        if (nl === -1) break
        start = nl + 1
    }
    return { lines, total }
}
