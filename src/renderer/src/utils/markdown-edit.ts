/**
 * Markdown 预览就地编辑：渲染产物 HTML → Markdown 源码
 *
 * 就地编辑的块是一段渲染后的 HTML，写回源码前要还原成 Markdown。
 * 这里不依赖 DOM（用正则解析），一来可在 Node 环境直接单测，
 * 二来转换不触碰真实文档。只覆盖 preview 渲染器会产出的标签。
 */

/** 行内标签 → Markdown 标记 */
const INLINE_MARKS: Record<string, string> = {
    strong: '**',
    b: '**',
    em: '*',
    i: '*',
    del: '~~',
    s: '~~',
    strike: '~~',
    code: '`'
}

/** 解码常见 HTML 实体（渲染器只产出这些） */
function decodeEntities(text: string): string {
    return text
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
}

/**
 * 把预览块 HTML 还原为 Markdown 源码
 *
 * @param html 块 HTML（预览渲染产物或就地编辑后的 DOM 序列化结果）
 * @returns Markdown 源码
 */
export function htmlToMarkdown(html: string): string {
    const text = renderBlocks(html.trim())
    return text
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
}

/**
 * 按块级标签切分并渲染
 *
 * @param html HTML 片段
 * @returns Markdown 文本
 */
function renderBlocks(html: string): string {
    const parts: string[] = []
    let rest = html
    // 逐段消费：命中块级标签就整段渲染，否则按行内处理
    const blockRe = /<(h[1-6]|p|div|blockquote|pre|ul|ol|table)\b[^>]*>([\s\S]*?)<\/\1>|<hr\s*\/?>/i
    while (rest.length) {
        const match = blockRe.exec(rest)
        if (!match) {
            const tail = renderInline(rest).trim()
            if (tail) parts.push(tail)
            break
        }
        const before = rest.slice(0, match.index).trim()
        if (before) parts.push(renderInline(before).trim())
        const tag = match[1]?.toLowerCase()
        if (!tag) {
            parts.push('---')
        } else {
            parts.push(renderBlock(tag, match[2]))
        }
        rest = rest.slice(match.index + match[0].length)
    }
    return parts.filter(Boolean).join('\n\n')
}

/**
 * 渲染单个块级元素
 *
 * @param tag 标签名（小写）
 * @param inner 内部 HTML
 * @returns Markdown 文本
 */
function renderBlock(tag: string, inner: string): string {
    if (/^h[1-6]$/.test(tag)) {
        const level = Number(tag[1])
        return `${'#'.repeat(level)} ${renderInline(inner).trim()}`
    }
    if (tag === 'blockquote') {
        return renderBlocks(inner)
            .split('\n')
            .map((line) => (line ? `> ${line}` : '>'))
            .join('\n')
    }
    if (tag === 'pre') {
        const lang = /<code[^>]*class="[^"]*lang-([\w-]+)/i.exec(inner)?.[1] ?? ''
        const body = decodeEntities(inner.replace(/<[^>]+>/g, '').replace(/^\n+|\n+$/g, ''))
        return `\`\`\`${lang}\n${body}\n\`\`\``
    }
    if (tag === 'ul' || tag === 'ol') {
        const ordered = tag === 'ol'
        const items = Array.from(inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi))
        return items
            .map((item, index) => {
                const prefix = ordered ? `${index + 1}. ` : '- '
                return `${prefix}${renderInline(item[1]).trim()}`
            })
            .join('\n')
    }
    if (tag === 'table') return renderTable(inner)
    return renderInline(inner).trim()
}

/**
 * 渲染表格为 Markdown 管道表格
 *
 * @param inner 表格内部 HTML
 * @returns Markdown 表格
 */
function renderTable(inner: string): string {
    const rows = Array.from(inner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)).map((row) =>
        Array.from(row[1].matchAll(/<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi)).map((cell) =>
            renderInline(cell[1]).trim().replace(/\|/g, '\\|')
        )
    )
    if (!rows.length) return ''
    const columns = Math.max(...rows.map((row) => row.length))
    const pad = (row: string[]): string =>
        `| ${Array.from({ length: columns }, (_v, i) => row[i] ?? '').join(' | ')} |`
    const [head, ...body] = rows
    const separator = `| ${Array.from({ length: columns }, () => '---').join(' | ')} |`
    return [pad(head), separator, ...body.map(pad)].join('\n')
}

/**
 * 渲染行内 HTML 为 Markdown 行内文本
 *
 * @param html 行内 HTML
 * @returns Markdown 行内文本
 */
function renderInline(html: string): string {
    let out = html
    // 换行标签 → 硬换行
    out = out.replace(/<br\s*\/?>/gi, '\n')
    // 图片与链接先于其它标签处理（内部可能还含强调，递归渲染文字部分）
    out = out.replace(/<img\b[^>]*>/gi, (tag) => {
        const src =
            /\bdata-md-source\s*=\s*"([^"]*)"/i.exec(tag)?.[1] ??
            /\bsrc\s*=\s*"([^"]*)"/i.exec(tag)?.[1] ??
            ''
        const alt = /\balt\s*=\s*"([^"]*)"/i.exec(tag)?.[1] ?? ''
        const decoded = decodeEntities(src)
        const destination = /[\s()<>]/.test(decoded)
            ? `&lt;${decoded.replace(/</g, '%3C').replace(/>/g, '%3E')}&gt;`
            : decoded
        return `![${decodeEntities(alt)}](${destination})`
    })
    out = out.replace(
        /<a\b[^>]*href\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi,
        (_match, href: string, text: string) =>
            `[${renderInline(text).trim()}](${decodeEntities(href)})`
    )
    // 强调类标签：同名标签可能嵌套，从内向外逐层替换
    for (const [tag, mark] of Object.entries(INLINE_MARKS)) {
        const paired = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'gi')
        let guard = 0
        while (paired.test(out) && guard++ < 20) {
            out = out.replace(paired, (_match, body: string) => {
                const text = body.trim()
                // 标记两侧不能紧贴空白，否则 Markdown 不识别
                return text ? `${mark}${text}${mark}` : body
            })
        }
    }
    // 其余标签去掉，保留文字
    out = out.replace(/<[^>]+>/g, '')
    return decodeEntities(out).replace(/[ \t]{2,}/g, ' ')
}
