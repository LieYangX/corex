/**
 * 全局字体应用工具
 *
 * 设置页「全局字体」选择的是界面字体族名（仅覆盖 --font-sans），
 * CodeMirror 编辑器固定使用 --font-editor（Maple Mono CN）不受影响；
 * 设置变更与应用启动时经此写入根元素变量即时生效（无需刷新页面）。
 */

/** 全局字体 CSS 变量名（main.css :root 提供默认字体栈） */
const FONT_SANS_VAR = '--font-sans'

/** 选中字体失效时回退的系统字体栈（与 main.css 默认回退一致） */
const FONT_FALLBACK_STACK = [
    '-apple-system',
    "'Segoe UI'",
    "'PingFang SC'",
    "'Microsoft YaHei'",
    'system-ui',
    'sans-serif'
].join(', ')

/**
 * 把字体族名转成 CSS 字面量（转义引号与反斜杠）
 *
 * @param family 字体族名
 * @returns CSS 单引号字面量
 */
function cssFontName(family: string): string {
    const escaped = family.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
    return `'${escaped}'`
}

/**
 * 应用全局字体到根元素 CSS 变量（界面字体即时跟随）
 *
 * @param family 字体族名；空字符串 = 恢复 main.css 默认字体栈
 */
export function applyFontFamily(family: string): void {
    const root = document.documentElement
    if (!family.trim()) {
        root.style.removeProperty(FONT_SANS_VAR)
        return
    }
    root.style.setProperty(FONT_SANS_VAR, `${cssFontName(family.trim())}, ${FONT_FALLBACK_STACK}`)
}
