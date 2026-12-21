/**
 * 语言 ID → CodeMirror 语言支持映射
 * 配合 file-lang.ts（文件名 → 语言 ID）实现按文件类型语法高亮。
 * 未知语言返回空扩展（纯文本，不高亮）。
 */

import { StreamLanguage } from '@codemirror/language'
import { javascript } from '@codemirror/lang-javascript'
import { markdown } from '@codemirror/lang-markdown'
import { json } from '@codemirror/lang-json'
import { html } from '@codemirror/lang-html'
import { css } from '@codemirror/lang-css'
import { vue } from '@codemirror/lang-vue'
import { python } from '@codemirror/lang-python'
import { sql } from '@codemirror/lang-sql'
import { java } from '@codemirror/lang-java'
import { cpp } from '@codemirror/lang-cpp'
import { xml } from '@codemirror/lang-xml'
import { yaml } from '@codemirror/lang-yaml'
import { php } from '@codemirror/lang-php'
import { rust } from '@codemirror/lang-rust'
import { go } from '@codemirror/lang-go'
import { csharp } from '@codemirror/legacy-modes/mode/clike'
import { shell } from '@codemirror/legacy-modes/mode/shell'
import { powerShell } from '@codemirror/legacy-modes/mode/powershell'
import { properties } from '@codemirror/legacy-modes/mode/properties'
import { toml } from '@codemirror/legacy-modes/mode/toml'
import { ruby } from '@codemirror/legacy-modes/mode/ruby'
import type { Extension } from '@codemirror/state'

/** 语言支持工厂：延迟构造，避免未使用语言初始化开销 */
type LangFactory = () => Extension

/** 语言 ID → 语言支持（与 file-lang.ts 的 ID 对齐） */
const LANG_SUPPORT: Record<string, LangFactory> = {
    javascript: () => javascript(),
    jsx: () => javascript({ jsx: true }),
    typescript: () => javascript({ typescript: true }),
    tsx: () => javascript({ jsx: true, typescript: true }),
    json: () => json(),
    markdown: () => markdown(),
    html: () => html(),
    css: () => css(),
    scss: () => css(),
    less: () => css(),
    vue: () => vue(),
    python: () => python(),
    sql: () => sql(),
    java: () => java(),
    c: () => cpp(),
    cpp: () => cpp(),
    csharp: () => StreamLanguage.define(csharp),
    go: () => go(),
    rust: () => rust(),
    ruby: () => StreamLanguage.define(ruby),
    php: () => php(),
    xml: () => xml(),
    yaml: () => yaml(),
    bash: () => StreamLanguage.define(shell),
    powershell: () => StreamLanguage.define(powerShell),
    ini: () => StreamLanguage.define(properties),
    toml: () => StreamLanguage.define(toml)
}

/**
 * 获取语言 ID 对应的 CodeMirror 语言扩展
 *
 * @param langId 语言 ID（file-lang.ts 产出）
 * @returns 语言扩展（未知语言返回空数组，纯文本展示）
 */
export function languageFor(langId: string): Extension {
    return LANG_SUPPORT[langId]?.() ?? []
}
