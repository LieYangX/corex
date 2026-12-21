/**
 * 文件名 → 语言 ID 映射
 * 预留语法高亮使用：当前编辑器为纯文本，接入 CodeMirror / Monaco 等
 * 高亮方案时直接使用 detectLanguage 的结果即可。
 */

/** 常见扩展名 → 语言 ID 映射表 */
const EXT_LANG: Record<string, string> = {
    js: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    ts: 'typescript',
    mts: 'typescript',
    cts: 'typescript',
    jsx: 'jsx',
    tsx: 'tsx',
    json: 'json',
    md: 'markdown',
    markdown: 'markdown',
    html: 'html',
    htm: 'html',
    css: 'css',
    scss: 'scss',
    less: 'less',
    vue: 'vue',
    py: 'python',
    java: 'java',
    c: 'c',
    h: 'c',
    cpp: 'cpp',
    hpp: 'cpp',
    cc: 'cpp',
    cs: 'csharp',
    go: 'go',
    rs: 'rust',
    rb: 'ruby',
    php: 'php',
    sql: 'sql',
    sh: 'bash',
    bash: 'bash',
    zsh: 'bash',
    yml: 'yaml',
    yaml: 'yaml',
    xml: 'xml',
    svg: 'xml',
    toml: 'toml',
    ini: 'ini',
    conf: 'ini',
    bat: 'batch',
    cmd: 'batch',
    ps1: 'powershell',
    txt: 'plaintext',
    log: 'plaintext'
}

/**
 * 根据文件名检测语言 ID（无匹配扩展名时返回 plaintext）
 *
 * @param name 文件名（含扩展名）
 * @returns 语言 ID
 */
export function detectLanguage(name: string): string {
    const dotIndex = name.lastIndexOf('.')
    if (dotIndex <= 0) return 'plaintext'
    return EXT_LANG[name.slice(dotIndex + 1).toLowerCase()] ?? 'plaintext'
}
