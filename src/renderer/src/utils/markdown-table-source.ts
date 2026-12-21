/** 源行 offset 为原始 UTF-16 半开区间，保留 CRLF。 */
export interface MarkdownSourceLine {
    text: string
    start: number
    end: number
}

/** 来自当前预览的源地址，row=0 为表头。 */
export interface MarkdownTableCellAddress {
    tableLine: number
    row: number
    col: number
}

/** raw 保留 Markdown 语法与转义，排除边缘布局空白。 */
export interface MarkdownTableCellSource extends MarkdownTableCellAddress {
    start: number
    end: number
    raw: string
}

export interface MarkdownTableSource {
    tableLine: number
    start: number
    end: number
    nextLine: number
    rows: MarkdownTableCellSource[][]
}

/** 建立原始行索引，不归一化换行。 */
export function markdownSourceLines(source: string): MarkdownSourceLine[] {
    const lines: MarkdownSourceLine[] = []
    let start = 0
    for (const match of source.matchAll(/\r\n|\n/g)) {
        const end = match.index
        lines.push({ text: source.slice(start, end), start, end })
        start = end + match[0].length
    }
    lines.push({ text: source.slice(start), start, end: source.length })
    return lines
}

/** 反斜杠为偶数时，竖线才是分隔符。 */
export function hasMarkdownTablePipe(line: string): boolean {
    return /(^|[^\\])(\\\\)*\|/.test(line)
}

/** 空单元格仍有可插入的零宽范围。 */
function rowCells(line: MarkdownSourceLine): { start: number; end: number; raw: string }[] {
    const pipes: number[] = []
    let slashes = 0
    for (let i = 0; i < line.text.length; i++) {
        const ch = line.text[i]
        if (ch === '|' && slashes % 2 === 0) pipes.push(i)
        slashes = ch === '\\' ? slashes + 1 : 0
    }
    const bounds = [-1, ...pipes, line.text.length]
    const cells = bounds.slice(0, -1).map((left, i) => {
        const segment = line.text.slice(left + 1, bounds[i + 1])
        const leading = segment.length - segment.trimStart().length
        const raw = segment.trim()
        const start = line.start + left + 1 + leading
        return { start, end: start + raw.length, raw }
    })
    if (pipes.length && line.text.slice(0, pipes[0]).trim() === '') cells.shift()
    if (pipes.length && line.text.slice(pipes[pipes.length - 1] + 1).trim() === '') cells.pop()
    return cells
}

/** 在块起点解析表格，调用方负责排除代码与 HTML 块。 */
export function markdownTableAt(
    lines: MarkdownSourceLine[],
    tableLine: number
): MarkdownTableSource | null {
    if (!Number.isInteger(tableLine) || tableLine < 0) return null
    const header = lines[tableLine]
    const separator = lines[tableLine + 1]
    if (!header || !separator || !hasMarkdownTablePipe(header.text)) return null
    // 与 renderer 中优先于表格的块类型保持一致，块内部的竖线不是表格表头。
    if (/^(#{1,6})\s|^\s*(?:>\s?|[-*+]\s+|\d+[.)]\s+)|[─-╿]/.test(header.text)) return null
    const headCells = rowCells(header)
    const separators = rowCells(separator)
    if (
        !headCells.length ||
        separators.length !== headCells.length ||
        !separators.every((cell) => /^:?-+:?$/.test(cell.raw))
    )
        return null
    const rows: MarkdownTableCellSource[][] = []
    const addRow = (line: MarkdownSourceLine): void => {
        const row = rows.length
        rows.push(rowCells(line).map((cell, col) => ({ ...cell, tableLine, row, col })))
    }
    addRow(header)
    let nextLine = tableLine + 2
    while (nextLine < lines.length && hasMarkdownTablePipe(lines[nextLine].text)) {
        addRow(lines[nextLine])
        nextLine++
    }
    return { tableLine, start: header.start, end: lines[nextLine - 1].end, nextLine, rows }
}

/** 反引号与波浪线围栏使用同一规则。 */
export function markdownCodeFence(
    line: string
): { marker: string; length: number; lang: string } | null {
    const match = line.match(/^\s*(`{3,}|~{3,})([^\r\n]*)$/)
    if (!match || (match[1][0] === '`' && match[2].includes('`'))) return null
    return { marker: match[1][0], length: match[1].length, lang: match[2].trim().split(/\s/)[0] }
}

/** 定位当前源文；围栏和 HTML 内部不可编辑，越界返回 null。 */
export function locateMarkdownTableCell(
    source: string,
    address: MarkdownTableCellAddress
): MarkdownTableCellSource | null {
    const { tableLine, row, col } = address
    if (![tableLine, row, col].every((n) => Number.isInteger(n) && n >= 0)) return null
    const lines = markdownSourceLines(source)
    let fence: ReturnType<typeof markdownCodeFence> = null
    let htmlTable = false
    for (let i = 0; i <= tableLine && i < lines.length; i++) {
        const text = lines[i].text
        if (fence) {
            if (new RegExp(`^\\s*${fence.marker}{${fence.length},}\\s*$`).test(text)) fence = null
            continue
        }
        if (htmlTable || /^\s*<table[\s>]/i.test(text)) {
            htmlTable = !/<\/table>/i.test(text)
            continue
        }
        fence = markdownCodeFence(text)
        if (fence) continue
        const table = markdownTableAt(lines, i)
        if (table) {
            if (i === tableLine) return table.rows[row]?.[col] ?? null
            i = table.nextLine - 1
        }
    }
    return null
}

/** 仅编码结构字符，已有奇数反斜杠转义不重复编码。 */
export function escapeMarkdownTableCell(value: string): string {
    return value
        .replace(/\r\n|\r|\n/g, '<br>')
        .replace(
            /(\\*)\|/g,
            (_match, slashes: string) => `${slashes}${slashes.length % 2 === 0 ? '\\' : ''}|`
        )
}

/** 只改目标内容，其余字符、边缘空白及换行逐字保留。 */
export function replaceMarkdownTableCell(
    source: string,
    address: MarkdownTableCellAddress,
    value: string
): string | null {
    const cell = locateMarkdownTableCell(source, address)
    if (!cell) return null
    let replacement = escapeMarkdownTableCell(value)
    // 紧贴分隔符时，用布局空格隔开末尾奇数反斜杠，保留原值且不改动范围外字符。
    const trailingSlashes = replacement.match(/\\+$/)?.[0].length ?? 0
    if (source[cell.end] === '|' && trailingSlashes % 2 === 1) replacement += ' '
    return source.slice(0, cell.start) + replacement + source.slice(cell.end)
}
