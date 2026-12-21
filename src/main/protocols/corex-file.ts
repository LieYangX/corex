/**
 * corex-file:// 自定义协议：本地锚定资源的图片预览通道
 *
 * 渲染层 markdown 预览把「本地绝对路径图片」映射为 corex-file://local/C:/... 形式，
 * 由主进程在这里按锚定规则读盘返回图片字节（开发 http 与打包 file 两种模式下
 * 均可加载，解决浏览器拒绝加载本地 file:// 资源的问题）。
 * URL 的 host 必须固定非空（CORE_X_FILE_HOST）：Chromium 网络栈会把 authority 为空的
 * URL（corex-file:///C:/...）中 path 首段盘符误解析为 host，导致盘符丢失、路径越界。
 *
 * 生命周期：scheme 特权注册必须在 app ready 之前（bootstrapApplication 调用
 * registerCorexFileScheme），handler 注册在 ready 后（registerCorexFileHandler）。
 */

import { net, protocol } from 'electron'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { CORE_X_FILE_HOST, CORE_X_FILE_SCHEME } from '@shared/constants'
import { isAllowedPath } from '../utils/path-anchor'
import { logger } from '../utils/logger'

/** 自定义协议名（渲染层 markdown 预览生成同前缀 URL） */
export { CORE_X_FILE_SCHEME } from '@shared/constants'

/**
 * HTML 预览注入的滚动条样式（与渲染层 main.css 的 ::-webkit-scrollbar 保持一致）
 *
 * iframe 是独立文档且与父页面跨源，父页面无法向其中注入样式；主进程在返回
 * HTML 字节前改写内容统一注入。颜色值与 main.css 的 --scroll-thumb / --line-strong
 * 令牌对应，改动设计令牌时须同步此处。
 */
const HTML_SCROLLBAR_STYLE_BY_THEME: Record<'light' | 'dark', string> = {
    light: [
        '::-webkit-scrollbar{width:8px;height:8px}',
        '::-webkit-scrollbar-track{background:transparent}',
        '::-webkit-scrollbar-thumb{background:#d6d4d3;border-radius:5px;border:2px solid transparent;background-clip:padding-box}',
        '::-webkit-scrollbar-thumb:hover{background:#d8d7d5;background-clip:padding-box;border:2px solid transparent}'
    ].join(''),
    dark: [
        '::-webkit-scrollbar{width:8px;height:8px}',
        '::-webkit-scrollbar-track{background:transparent}',
        '::-webkit-scrollbar-thumb{background:#44434a;border-radius:5px;border:2px solid transparent;background-clip:padding-box}',
        '::-webkit-scrollbar-thumb:hover{background:#4d4c53;background-clip:padding-box;border:2px solid transparent}'
    ].join('')
}

/**
 * 注册协议特权（app ready 前调用，仅一次）
 *
 * standard + secure：按 URL 规范解析 host/path；stream：支持流式响应；
 * supportFetchAPI：渲染层 fetch 也可访问（为将来扩展预留）。
 */
export function registerCorexFileScheme(): void {
    protocol.registerSchemesAsPrivileged([
        {
            scheme: CORE_X_FILE_SCHEME,
            privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true }
        }
    ])
}

/**
 * 向 HTML 文档注入滚动条样式（iframe 与父页面跨源，只能由主进程改写响应注入）
 *
 * 优先插到 </head> 前（位于页面自身样式之后，同特异性后者生效，可覆盖页面
 * 未用 !important 的默认滚动条声明）；无 </head> 时退化为 <head...> 之后，
 * 再退化到文档开头（HTML5 中 style 任意位置均合法）。
 *
 * @param html 原始 HTML 文本
 * @param theme 主题（light / dark）
 * @returns 注入样式后的 HTML
 */
function injectHtmlScrollbarStyle(html: string, theme: 'light' | 'dark'): string {
    const style = `<style data-corex-scrollbar>${HTML_SCROLLBAR_STYLE_BY_THEME[theme]}</style>`
    if (html.includes('</head>')) {
        return html.replace('</head>', `${style}</head>`)
    }
    const headMatch = html.match(/<head[^>]*>/i)
    if (headMatch?.index !== undefined) {
        const end = headMatch.index + headMatch[0].length
        return html.slice(0, end) + style + html.slice(end)
    }
    return style + html
}

/**
 * 注册协议处理（app ready 后调用）
 *
 * URL 形态：corex-file://local/C:/Users/.../data/images/x.png
 * host 固定为 CORE_X_FILE_HOST（非约定 host 一律拒绝，防歧义解析）；
 * pathname 首字符为 /，去掉后即盘符绝对路径；校验锚定后以 file: URL 走网络栈
 * 读取（自动推断 Content-Type），越界返回 403。
 * HTML 文档额外注入统一滚动条样式（query 参数 t 指定主题，渲染层 htmlPreviewSrc 附带）。
 */
export function registerCorexFileHandler(): void {
    protocol.handle(CORE_X_FILE_SCHEME, async (request) => {
        try {
            const url = new URL(request.url)
            // host 契约校验：非约定 host（如旧三斜杠形态被误提的盘符）直接拒绝
            if (url.host !== CORE_X_FILE_HOST) {
                return new Response('路径越界', { status: 403 })
            }
            // pathname 去掉首斜杠即 Windows 盘符绝对路径（如 /C:/x → C:/x）
            const rawPath = decodeURIComponent(url.pathname.replace(/^\//, ''))
            const filePath = resolve(rawPath)
            if (!isAllowedPath(filePath)) {
                return new Response('路径越界', { status: 403 })
            }
            const resp = await net.fetch(pathToFileURL(filePath).toString())
            // 仅 HTML 文档注入统一滚动条样式（主题由渲染层通过 query 参数附带）
            const contentType = resp.headers.get('content-type') ?? ''
            if (contentType.includes('text/html')) {
                const theme = url.searchParams.get('t') === 'dark' ? 'dark' : 'light'
                const html = await resp.text()
                return new Response(injectHtmlScrollbarStyle(html, theme), {
                    headers: { 'content-type': contentType }
                })
            }
            return resp
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error)
            logger.error(`corex-file 协议读取失败：${message}`)
            return new Response('读取失败', { status: 500 })
        }
    })
}
