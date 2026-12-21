/**
 * 编辑器文本格式化（文件页右键菜单「格式化文档」）
 *
 * 支持：JSON（内置解析重排）/ SQL（sql-formatter）/
 * Markdown、YAML、CSS、SCSS、LESS、HTML、Vue、JS/TS/JSX/TSX（prettier/standalone）。
 * 格式化库均为动态 import 按需加载（首次使用才拉取，不拖累编辑器启动）。
 */

/** JSON：解析后按 2 空格重排（解析失败抛错，错误信息含位置） */
function formatJson(text: string): string {
    const parsed = JSON.parse(text)
    return JSON.stringify(parsed, null, 2)
}

/** prettier 语言配置（parser + 所需插件模块，动态加载） */
interface PrettierLang {
    /** prettier parser 名 */
    parser: string
    /** parser 依赖的插件模块（prettier 3 需显式传 plugins） */
    plugins: () => Promise<unknown[]>
}

/** prettier 支持的格式化语言映射 */
const PRETTIER_LANGS: Record<string, PrettierLang> = {
    markdown: {
        parser: 'markdown',
        plugins: () => Promise.all([import('prettier/plugins/markdown')])
    },
    yaml: {
        parser: 'yaml',
        plugins: () => Promise.all([import('prettier/plugins/yaml')])
    },
    css: {
        parser: 'css',
        plugins: () => Promise.all([import('prettier/plugins/postcss')])
    },
    scss: {
        parser: 'scss',
        plugins: () => Promise.all([import('prettier/plugins/postcss')])
    },
    less: {
        parser: 'less',
        plugins: () => Promise.all([import('prettier/plugins/postcss')])
    },
    html: {
        parser: 'html',
        plugins: () => Promise.all([import('prettier/plugins/html')])
    },
    vue: {
        parser: 'vue',
        plugins: () => Promise.all([import('prettier/plugins/html')])
    },
    javascript: {
        parser: 'babel',
        plugins: () =>
            Promise.all([import('prettier/plugins/babel'), import('prettier/plugins/estree')])
    },
    jsx: {
        parser: 'babel',
        plugins: () =>
            Promise.all([import('prettier/plugins/babel'), import('prettier/plugins/estree')])
    },
    typescript: {
        parser: 'typescript',
        plugins: () =>
            Promise.all([import('prettier/plugins/typescript'), import('prettier/plugins/estree')])
    },
    tsx: {
        parser: 'typescript',
        plugins: () =>
            Promise.all([import('prettier/plugins/typescript'), import('prettier/plugins/estree')])
    }
}

/** 格式化类型标签（右键菜单显示，如「格式化 SQL」） */
export const FORMAT_LABELS: Record<string, string> = {
    json: 'JSON',
    sql: 'SQL',
    markdown: 'Markdown',
    yaml: 'YAML',
    css: 'CSS',
    scss: 'SCSS',
    less: 'LESS',
    html: 'HTML',
    vue: 'Vue',
    javascript: 'JS',
    jsx: 'JSX',
    typescript: 'TS',
    tsx: 'TSX'
}

/** 该语言是否支持格式化（右键菜单据此显示格式化项） */
export function canFormat(langId: string): boolean {
    return langId === 'json' || langId === 'sql' || langId in PRETTIER_LANGS
}

/**
 * 按语言 ID 格式化文本
 *
 * @param text 原文
 * @param langId 语言 ID（detectLanguage 结果）
 * @returns 格式化后的文本
 * @throws 解析 / 格式化失败时抛错（调用方 toast 提示原因）
 */
export async function formatText(text: string, langId: string): Promise<string> {
    const trimmed = text.trim()
    if (!trimmed) {
        return text
    }
    if (langId === 'json') {
        return formatJson(text)
    }
    if (langId === 'sql') {
        // sql-formatter：关键字大写 + 子句换行缩进（语句本身不强制补分号）
        const { format } = await import('sql-formatter')
        return format(text, { keywordCase: 'upper' })
    }
    const conf = PRETTIER_LANGS[langId]
    if (!conf) {
        throw new Error(`暂不支持格式化 ${langId} 文件`)
    }
    const [prettier, plugins] = await Promise.all([import('prettier/standalone'), conf.plugins()])
    return prettier.format(text, { parser: conf.parser, plugins: plugins as never[] })
}
