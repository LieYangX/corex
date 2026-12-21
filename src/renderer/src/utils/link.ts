/**
 * 网络链接工具
 * 编辑器（CodeMirror）与 Markdown 预览共用：识别文本中的 URL，并在系统浏览器打开。
 */

/** 网络链接正则（http/https/www 开头，排除空白、引号、尖括号与中文标点） */
export const URL_RE =
    /(?:https?:\/\/|www\.)[^\s<>"'`，。；：！？、（）【】《》「」『』“”‘’一-鿿]+/gi

/** 链接悬浮提示（引导 Ctrl+点击在浏览器打开） */
export const LINK_HINT_TITLE = 'Ctrl+点击在浏览器打开'

/**
 * 去掉 URL 末尾的常见标点（多为句子收尾，如句点、逗号、括号）
 *
 * @param url 原始 URL
 * @returns 清理后的 URL
 */
export function trimUrlTail(url: string): string {
    return url.replace(/[.,;:!?，。；：！？、)\]}》」』]+$/, '')
}

/**
 * 归一化链接：www 开头补 https 前缀，其余原样返回
 *
 * @param url 原始 URL
 * @returns 可打开的链接
 */
export function normalizeUrl(url: string): string {
    return url.startsWith('www.') ? `https://${url}` : url
}

/**
 * 在指定行的列位置查找网络链接（列位置落在链接区间内即命中，含右边界）
 *
 * @param line 行文本
 * @param col 列位置（文档偏移量）
 * @returns 命中链接或 null
 */
export function findUrlAt(line: string, col: number): string | null {
    URL_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = URL_RE.exec(line)) !== null) {
        const start = match.index
        const end = start + match[0].length
        if (col >= start && col <= end) {
            const url = trimUrlTail(match[0])
            if (!url) return null
            return normalizeUrl(url)
        }
    }
    return null
}

/**
 * 在系统浏览器中打开外部链接
 *
 * 浏览器模式下直接新开标签页；Electron 下 window.open 经主进程
 * setWindowOpenHandler 转交系统默认浏览器打开。
 *
 * @param url 外部链接
 */
export function openExternalUrl(url: string): void {
    window.open(url, '_blank', 'noopener,noreferrer')
}
