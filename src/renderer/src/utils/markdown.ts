/**
 * 轻量 Markdown 渲染器
 *
 * 不引入第三方依赖，覆盖文件预览常用语法：
 * 标题、代码块（围栏）、引用、常见列表、表格、分隔线、段落，
 * 行内：粗体 / 斜体 / 删除线 / 行内代码 / 链接 / 图片（内嵌 data: 与 http(s) 白名单）。
 * 同时支持 Word / 网页导出的原始 HTML 表格（<table><tr><td> 等），
 * 通过白名单 + 文本转义安全渲染，防止 XSS。
 * 所有原始文本先转义 HTML；渲染结果通过 v-html 输出。
 */

import { CORE_X_FILE_HOST, CORE_X_FILE_SCHEME } from '@shared/constants'
import { LINK_HINT_TITLE, normalizeUrl, trimUrlTail, URL_RE } from './link'
import { markdownCodeFence, markdownSourceLines, markdownTableAt } from './markdown-table-source'

/** 行内代码占位符前后缀（防止被后续行内语法重复处理） */
const CODE_START = '\uE000'
const CODE_END = '\uE001'

/** 图片占位符前后缀（防止生成出的 <img> 标签被后续行内语法重复处理，与代码占位符同机制） */
const IMG_START = String.fromCharCode(0xe002)
const IMG_END = String.fromCharCode(0xe003)

/** Markdown 链接 + 裸 URL 统一识别正则（裸 URL 复用 link.ts 的 URL 模式） */
const LINK_RE = new RegExp(`\\[([^\\]]+)\\]\\(([^\\s)]+)\\)|(${URL_RE.source})`, 'gi')

/** Markdown 图片地址支持普通形式与尖括号形式（后者允许路径中的空格和括号）。 */
const IMG_RE = /!\[([^\]]*)\]\((?:&lt;([^\r\n]*?)&gt;|([^\s)]+))\)/g

/** 图片地址白名单：data:image 光栅格式 base64（拒绝 svg 脚本载体与任意协议） */
const DATA_IMG_RE =
    /^data:image\/(?:png|jpe?g|gif|webp|bmp|avif|apng|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/=]+$/
/** 图片地址白名单：http(s) 网络链接 */
const HTTP_IMG_RE = /^https?:\/\/[^\s<>"'`]+$/
/** 图片地址白名单：Windows 本地绝对路径（盘符开头，docx 转换产物图片的内嵌引用形式） */
const LOCAL_PATH_RE = /^[A-Za-z]:[\\/]/

/** Markdown 顶层块：html 与它在源文中的行范围（行号 0 起始，endLine 不含） */
export interface MarkdownBlock {
    html: string
    startLine: number
    endLine: number
    flowchart?: string
}

/**
 * 本地绝对路径 → 预览协议 URL（corex-file://local/C:/...）
 *
 * 主进程 protocol.handle 按锚定规则读取返回字节（渲染层浏览器禁止直接加载
 * file:// 资源，自定义协议在开发 http 与打包 file 两种模式下均可用）。
 * host 固定非空（CORE_X_FILE_HOST）：Chromium 网络栈会把「authority 为空 +
 * path 首段为盘符」的 URL 误解析（C: → host，盘符丢失），显式 host 后盘符
 * 完整保留在 pathname（协议约定见 shared/constants.ts 的 CORE_X_FILE_HOST）。
 * 反斜杠统一正斜杠；空白 / # / ? 编码防 URL 解析截断。
 * 供 markdown 图片预览与 HTML 文件预览（iframe src）共用。
 *
 * @param path 本地绝对路径（正斜杠或反斜杠均可）
 * @returns 预览协议 URL
 */
export function corexFileUrl(path: string): string {
    // host + pathname 形态：pathname 以 /C:/... 承载盘符绝对路径
    return `${CORE_X_FILE_SCHEME}://${CORE_X_FILE_HOST}/${encodeURI(path.replace(/\\/g, '/'))
        .replace(/#/g, '%23')
        .replace(/\?/g, '%3F')}`
}

/** 转义 HTML 特殊字符（& 必须最先处理） */
function escapeHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
}

/** 解码图片 HTML 属性实体；仅解一层，保留未知或无效实体原文。 */
function decodeHtmlEntities(text: string): string {
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
    return text.replace(/&(amp|lt|gt|quot|apos|#x[0-9a-f]+|#\d+);/gi, (entity, name: string) => {
        if (!name.startsWith('#')) return named[name.toLowerCase()] ?? entity
        const hex = name[1]?.toLowerCase() === 'x'
        const point = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10)
        if (point <= 0 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) return entity
        return String.fromCodePoint(point)
    })
}

/**
 * 白名单行内标签映射（来源标签 → 安全输出标签）
 *
 * 仅保留无属性的语义标签与经图片白名单校验的 img，其余标签丢弃（保留文本），
 * 所有文本内容仍会被转义，从源头杜绝 XSS。
 */
const INLINE_TAG_MAP: Record<string, string> = {
    b: 'strong',
    strong: 'strong',
    i: 'em',
    em: 'em',
    s: 'del',
    strike: 'del',
    del: 'del',
    code: 'code',
    br: 'br'
}

/**
 * 清理含原始 HTML 的行内片段（用于表格单元格等导出内容）
 *
 * 遍历标签：属于白名单的改写为安全标签，img 转为统一校验的 Markdown 图片，
 * 其余标签丢弃、仅保留文本；标签之外的纯文本统一转义防 XSS。
 *
 * @param raw 含原始 HTML 的文本
 * @returns 安全的行内 HTML
 */
function stripInlineHtml(raw: string): string {
    let result = ''
    let last = 0
    const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9]*)[^>]*>/g
    let m: RegExpExecArray | null

    while ((m = tagRe.exec(raw)) !== null) {
        // 标签前的文本段转义后拼入
        result += escapeHtml(raw.slice(last, m.index))

        const fullTag = m[0]
        const name = m[1].toLowerCase()
        const isClose = fullTag.startsWith('</')
        const normalized = INLINE_TAG_MAP[name]

        if (name === 'img' && !isClose) {
            // Word 无表头表格由 turndown 保留为 HTML；图片仍经统一白名单校验。
            const srcMatch = fullTag.match(/\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i)
            const src = escapeHtml(decodeHtmlEntities(srcMatch?.[1] ?? srcMatch?.[2] ?? ''))
            if (safeImageSrc(src)) {
                const altMatch = fullTag.match(/\salt\s*=\s*(?:"([^"]*)"|'([^']*)')/i)
                const alt = escapeHtml(decodeHtmlEntities(altMatch?.[1] ?? altMatch?.[2] ?? ''))
                    .replace(/\[/g, '&#91;')
                    .replace(/\]/g, '&#93;')
                result += `![${alt}](&lt;${src}&gt;)`
            }
        } else if (normalized) {
            // 空元素 <br /> 只输出一次，其它按开闭标签改写
            if (name === 'br' && !isClose) {
                result += '<br>'
            } else if (name !== 'br') {
                result += isClose ? `</${normalized}>` : `<${normalized}>`
            }
        }
        // 其余标签直接丢弃，内部文本在下一轮循环里被转义保留

        last = m.index + fullTag.length
    }
    // 尾部残留文本
    result += escapeHtml(raw.slice(last))
    return result
}

/**
 * 校验图片地址是否在白名单内（data:image 光栅 base64 / http(s) 链接 /
 * Windows 本地绝对路径）
 *
 * 本地路径转为 corex-file 协议 URL 渲染（仅放行盘符绝对路径，杜绝任意协议与
 * 相对路径逃逸）；拒绝 javascript: 等任意协议与 svg 载体（img 装载的 SVG 虽不
 * 执行脚本，但严守白名单策略，与渲染器全局防 XSS 基线一致）；非法来源保留为原文本。
 *
 * @param src 图片地址（已转义 HTML）
 * @returns 合法地址（本地路径转为协议 URL），非法返回空串
 */
function safeImageSrc(src: string): string {
    const decoded = decodeHtmlEntities(src)
    if (DATA_IMG_RE.test(decoded) || HTTP_IMG_RE.test(decoded)) {
        return escapeHtml(decoded)
    }
    if (LOCAL_PATH_RE.test(decoded)) {
        return escapeHtml(corexFileUrl(decoded))
    }
    return ''
}

/**
 * 渲染行内语法（粗体 / 斜体 / 删除线 / 链接 / 行内代码 / 图片）
 *
 * 行内代码先提取为占位符，避免代码内容中的 * _ 等被误解析。
 *
 * @param text 已转义 HTML 的文本
 * @returns 行内 HTML
 */
function renderInline(text: string, tableBreaks = false): string {
    // 保护行内代码
    const stash: string[] = []
    let result = text.replace(/`([^`]+)`/g, (_match, code: string) => {
        stash.push(`<code>${code}</code>`)
        return `${CODE_START}${stash.length - 1}${CODE_END}`
    })

    // 表格编辑的换行仅允许无属性 br；行内代码已被占位保护。
    if (tableBreaks) result = result.replace(/&lt;br\s*\/?&gt;/gi, '<br>')

    // 转义竖线还原为字面竖线（表格单元格已在拆分阶段还原，此处覆盖段落 / 标题等其余场景）
    result = result.replace(/\\\|/g, '|')

    // 图片：先于链接处理整体提取为占位符——[alt](url) 会被链接正则拆成 "!<a>"，
    // 且生成的 <img> 标签不参与后续行内语法（防止 src 里的 http 地址被套 <a>）
    const images: string[] = []
    result = result.replace(IMG_RE, (match, alt: string, bracketSrc: string, plainSrc: string) => {
        const safe = safeImageSrc(bracketSrc ?? plainSrc)
        if (!safe) return match
        images.push(
            `<img src="${safe}" data-md-source="${bracketSrc ?? plainSrc}" alt="${alt}" loading="lazy">`
        )
        return `${IMG_START}${images.length - 1}${IMG_END}`
    })

    // 链接：Markdown 链接 [text](url) 与裸 URL（http/https/www 开头）统一成链。
    // 单次正则交替匹配：优先识别 [text](url) 整段，避免 href 属性内的 URL 被二次套 <a>；
    // 裸 URL 自动补全 www 前缀，链接带悬浮提示引导 Ctrl+点击在浏览器打开
    result = result.replace(
        LINK_RE,
        (_match, text: string | undefined, url: string | undefined, bare: string | undefined) => {
            const href = trimUrlTail(url ?? bare ?? '')
            if (!href) return ''
            const link = normalizeUrl(href)
            return `<a href="${link}" target="_blank" rel="noopener noreferrer" title="${LINK_HINT_TITLE}">${text ?? link}</a>`
        }
    )
    // 粗体 / 斜体 / 删除线（先粗后斜，避免 * 冲突）。
    // 下划线强调贴近 CommonMark 规则：定界符外侧必须是非单词字符（行首/尾、空白、标点），
    // 且强调内容首尾不能是空白——否则 OVERALL_INCOME_STATUS、foo__bar__baz 这类
    // 词内下划线会被当成强调而吞掉（* 强调无此限制，CommonMark 允许词内 *，故保持宽松）
    result = result
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(
            /(^|[^\p{L}\p{N}_])__(\S(?:.*?\S)?)__(?=$|[^\p{L}\p{N}_])/gu,
            '$1<strong>$2</strong>'
        )
        .replace(/\*([^*]+)\*/g, '<em>$1</em>')
        .replace(/(^|[^\p{L}\p{N}_])_(\S(?:.*?\S)?)_(?=$|[^\p{L}\p{N}_])/gu, '$1<em>$2</em>')
        .replace(/~~([^~]+)~~/g, '<del>$1</del>')

    // 还原行内代码
    result = result.replace(
        new RegExp(`${CODE_START}(\\d+)${CODE_END}`, 'g'),
        (_match, index: string) => stash[Number(index)] ?? ''
    )
    // 还原图片占位符（与代码占位符互不干扰）
    result = result.replace(
        new RegExp(`${IMG_START}(\\d+)${IMG_END}`, 'g'),
        (_match, index: string) => images[Number(index)] ?? ''
    )
    return result
}

/**
 * 解析原始 HTML 表格（<table><tbody><tr><td> 等）为安全表格 HTML
 *
 * 仅提取 <tr>/<td>/<th> 结构，单元格内容经 stripInlineHtml 清理后
 * 再走 renderInline 处理可能的 Markdown 行内语法；首行若无 <th>，
 * 按表格惯例提升为表头，保证导出表格有正确的表头样式。
 *
 * @param raw 原始表格 HTML
 * @returns 安全表格 HTML；无有效行时返回空字符串
 */
function renderRawTable(raw: string): string {
    const rows: { cell: string; isHeader: boolean }[][] = []
    const rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi
    const cellRe = /<(t[dh])[^>]*>([\s\S]*?)<\/t[dh]>/gi

    for (const tr of raw.matchAll(rowRe)) {
        const cells: { cell: string; isHeader: boolean }[] = []
        for (const cm of tr[1].matchAll(cellRe)) {
            const isHeader = cm[1].toLowerCase() === 'th'
            cells.push({ cell: renderInline(stripInlineHtml(cm[2])), isHeader })
        }
        if (cells.length) {
            rows.push(cells)
        }
    }
    if (!rows.length) {
        return ''
    }

    const hasTh = rows.some((row) => row.some((cell) => cell.isHeader))
    const renderRow = (row: { cell: string; isHeader: boolean }[], forceTh = false): string =>
        `<tr>${row
            .map((cell) =>
                forceTh || cell.isHeader ? `<th>${cell.cell}</th>` : `<td>${cell.cell}</td>`
            )
            .join('')}</tr>`

    if (hasTh) {
        const head = rows.find((row) => row.some((cell) => cell.isHeader)) ?? []
        const body = rows.filter((row) => row !== head)
        return `<table><thead>${renderRow(head)}</thead><tbody>${body
            .map((row) => renderRow(row))
            .join('')}</tbody></table>`
    }

    // 无 <th>：首行提升为表头（Word 导出表格的常见形式）
    const [headRow, ...dataRows] = rows
    return `<table><thead>${headRow ? renderRow(headRow, true) : ''}</thead><tbody>${dataRows
        .map((row) => renderRow(row))
        .join('')}</tbody></table>`
}

/**
 * 判断行是否为块级语法起点（用于段落收集边界）
 *
 * @param line 行文本
 * @returns 是否为块级起点
 */
/** 方框制表字符（U+2500 ~ U+257F）：识别 ASCII / 制表符绘制的表格，等宽渲染保留对齐 */
const BOX_DRAWING_RE = /[─-╿]/

function isBlockStart(line: string): boolean {
    return (
        /^\s*(```|#{1,6}\s|>\s?|[-*+]\s+\S|(\d+[.)]\s+\S)|(?:---|\*\*\*|___)\s*$)/.test(line) ||
        BOX_DRAWING_RE.test(line)
    )
}

/**
 * 渲染 Markdown 为 HTML 字符串
 *
 * @param source Markdown 源文本
 * @returns HTML 字符串（供 v-html 使用）
 */
export function renderMarkdown(source: string): string {
    return renderMarkdownBlocks(source)
        .map((block) => block.html)
        .join('\n')
}

/**
 * 按顶层块渲染 Markdown，并给每个块标注源码行范围
 *
 * 预览按块渲染的意义：编辑某个块时只重渲染该块并原地替换 DOM，
 * 其余节点不动，滚动位置与已增强的表格状态天然保留。
 *
 * @param source Markdown 源文本
 * @returns 块列表（html 与源码行范围，行号 0 起始、end 不含）
 */
export function renderMarkdownBlocks(source: string): MarkdownBlock[] {
    const sourceLines = markdownSourceLines(source)
    const lines = sourceLines.map((line) => line.text)
    const blocks: MarkdownBlock[] = []
    let i = 0

    /** 记录一个块（startLine 为该块首行行号，endLine 为末行行号 + 1） */
    const push = (html: string, startLine: number, endLine: number, flowchart?: string): void => {
        if (!html) return
        blocks.push({ html, startLine, endLine, ...(flowchart === undefined ? {} : { flowchart }) })
    }

    while (i < lines.length) {
        const blockStart = i
        const line = lines[i]

        // 原始 HTML 表格（Word / 网页导出的 <table> 结构），收集到 </table> 为止
        if (/^\s*<table[\s>]/i.test(line)) {
            const block: string[] = [line]
            i++
            while (i < lines.length && !/<\/table>/i.test(block[block.length - 1])) {
                block.push(lines[i])
                i++
            }
            push(renderRawTable(block.join('')), blockStart, i)
            continue
        }

        // 围栏代码块
        const fence = markdownCodeFence(line)
        if (fence) {
            const lang = fence.lang
            const code: string[] = []
            i++
            while (
                i < lines.length &&
                !new RegExp(`^\\s*${fence.marker}{${fence.length},}\\s*$`).test(lines[i])
            ) {
                code.push(lines[i])
                i++
            }
            // 跳过结束围栏（源码中确实存在时）
            if (i < lines.length) i++
            const text = code.join('\n')
            const isFlowchart =
                lang.toLowerCase() === 'mermaid' ||
                (!lang && /^\s*(?:flowchart|graph)[ \t]+(?:TB|TD|BT|RL|LR)(?=[\s;]|$)/.test(text))
            push(
                `<pre><code${lang ? ` class="lang-${escapeHtml(lang)}"` : ''}>${escapeHtml(text)}</code></pre>`,
                blockStart,
                i,
                isFlowchart ? text : undefined
            )
            continue
        }

        // 标题（# 到 ######）
        const heading = line.match(/^(#{1,6})\s+(.*)$/)
        if (heading) {
            const level = heading[1].length
            i++
            push(`<h${level}>${renderInline(escapeHtml(heading[2]))}</h${level}>`, blockStart, i)
            continue
        }

        // 分隔线
        if (/^\s*(?:---|\*\*\*|___)\s*$/.test(line)) {
            i++
            push('<hr>', blockStart, i)
            continue
        }

        // 引用块（连续 > 行）
        if (/^\s*>\s?/.test(line)) {
            const quote: string[] = []
            while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
                quote.push(lines[i].replace(/^\s*>\s?/, ''))
                i++
            }
            push(
                `<blockquote>${quote
                    .map((q) => `<p>${renderInline(escapeHtml(q))}</p>`)
                    .join('')}</blockquote>`,
                blockStart,
                i
            )
            continue
        }

        // 无序列表（连续 - * + 行）
        if (/^\s*[-*+]\s+/.test(line)) {
            const items: string[] = []
            while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
                items.push(lines[i].replace(/^\s*[-*+]\s+/, ''))
                i++
            }
            push(
                `<ul>${items.map((item) => `<li>${renderInline(escapeHtml(item))}</li>`).join('')}</ul>`,
                blockStart,
                i
            )
            continue
        }

        // 有序列表（连续 数字. | 数字) 行）
        if (/^\s*\d+[.)]\s+/.test(line)) {
            const items: string[] = []
            while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
                items.push(lines[i].replace(/^\s*\d+[.)]\s+/, ''))
                i++
            }
            push(
                `<ol>${items.map((item) => `<li>${renderInline(escapeHtml(item))}</li>`).join('')}</ol>`,
                blockStart,
                i
            )
            continue
        }

        // 方框制表字符块（┌─┬┐│├┼┘ 等绘制的 ASCII 表格）：按等宽 <pre> 渲染，
        // 保留列对齐与空白（HTML 段落会折叠连续空格导致表格错乱）
        if (BOX_DRAWING_RE.test(line)) {
            const block: string[] = []
            while (i < lines.length && BOX_DRAWING_RE.test(lines[i])) {
                block.push(escapeHtml(lines[i]))
                i++
            }
            push(`<pre>${block.join('\n')}</pre>`, blockStart, i)
            continue
        }

        // 表格源范围与定位、回写共享解析规则，每个单元格保持自己的源地址。
        const table = markdownTableAt(sourceLines, i)
        if (table) {
            const renderRow = (row: (typeof table.rows)[number], tag: 'th' | 'td'): string =>
                `<tr>${row
                    .map(
                        (cell) =>
                            `<${tag} data-md-row="${cell.row}" data-md-col="${cell.col}" data-md-cell-start="${cell.start}" data-md-cell-end="${cell.end}">${renderInline(escapeHtml(cell.raw), true)}</${tag}>`
                    )
                    .join('')}</tr>`
            push(
                `<table data-md-table-line="${table.tableLine}" data-md-source-start="${table.start}" data-md-source-end="${table.end}"><thead>${renderRow(table.rows[0], 'th')}</thead><tbody>${table.rows
                    .slice(1)
                    .map((row) => renderRow(row, 'td'))
                    .join('')}</tbody></table>`,
                blockStart,
                table.nextLine
            )
            i = table.nextLine
            continue
        }

        // 空行跳过
        if (line.trim() === '') {
            i++
            continue
        }

        // 普通段落（收集连续非块级起点行，换行用 <br>）
        const paragraph: string[] = [line]
        i++
        while (
            i < lines.length &&
            lines[i].trim() !== '' &&
            !isBlockStart(lines[i]) &&
            !markdownCodeFence(lines[i]) &&
            !markdownTableAt(sourceLines, i)
        ) {
            paragraph.push(lines[i])
            i++
        }
        push(
            `<p>${paragraph.map((p) => renderInline(escapeHtml(p))).join('<br>')}</p>`,
            blockStart,
            i
        )
    }

    return blocks
}
