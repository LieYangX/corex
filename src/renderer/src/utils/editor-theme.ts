/**
 * CodeMirror 6 编辑器主题与语法高亮配色
 * 全部颜色走设计令牌（var(--...)），浅/深双主题随 <html data-theme> 自动适配。
 */

import { EditorView } from '@codemirror/view'
import { HighlightStyle } from '@codemirror/language'
import { tags as t } from '@lezer/highlight'

/**
 * 折叠标记图标（mdi:chevron-right，与 components/icons.ts 的 IconChevronRight 同源）
 *
 * 以 CSS mask 渲染：形状由图标 path 决定，颜色走 background-color 令牌；
 * 展开态整体旋转 90° 即 chevron-down，无需第二份图标数据。
 */
const FOLD_MARKER_MASK = `url("data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M8.59 16.58L13.17 12L8.59 7.41L10 6l6 6l-6 6z"/></svg>'
)}")`

/** 编辑器基础主题：融入扁平设计风格（透明底、等宽字体、蓝色光标） */
export const cmEditorTheme = EditorView.theme({
    '&': {
        backgroundColor: 'transparent',
        color: 'var(--ink)',
        // 显式撑满宿主宽度：宿主为 flex 容器时，flex 子项默认按内容宽度
        // 收缩，会导致滚动条停在文字末尾而不是面板右缘
        width: '100%',
        height: '100%',
        // 字号走 CSS 变量（设置页「编辑器字体大小」驱动，默认 13px）
        fontSize: 'var(--editor-font-size, 13px)'
    },
    '&.cm-focused': {
        outline: 'none'
    },
    '.cm-scroller': {
        // 编辑器固定使用 --font-editor（Maple Mono CN），不随设置页全局字体变化
        fontFamily: 'var(--font-editor)',
        lineHeight: '1.7',
        overflow: 'auto'
    },
    '.cm-content': {
        padding: '16px 0 40px',
        // 兜底：IME 输入法等场景原生光标短暂可见时用文字色而非强调色
        caretColor: 'var(--ink)'
    },
    '.cm-line': {
        padding: '0'
    },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': {
        backgroundColor: 'var(--selection-bg)'
    },
    '.cm-activeLine': {
        backgroundColor: 'var(--soft)'
    },
    '.cm-gutters': {
        // 固定行号栏必须是不透明表面，遮住横向滚动到其下方的正文与选区
        backgroundColor: 'var(--card)',
        color: 'var(--ink-faint)',
        border: 'none',
        // 行号与正文保持一致字体（--font-editor，不随全局字体变化）
        fontFamily: 'var(--font-editor)',
        // 行号随正文字号等比缩放（约 0.85 倍）
        fontSize: 'calc(var(--editor-font-size, 13px) * 0.85)'
    },
    '.cm-lineNumbers .cm-gutterElement': {
        padding: '0 10px 0 14px',
        minWidth: '28px'
    },
    // 折叠标记槽（行号右侧，标记居中；选择器带 .cm-foldGutter 前缀盖过 CodeMirror 基础主题）
    '.cm-foldGutter .cm-gutterElement': {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        minWidth: '20px',
        padding: '0 4px 0 2px'
    },
    // 折叠标记：mdi chevron（折叠朝右 / 展开朝下），形状走 mask、颜色走令牌
    '.cm-foldGutter .cm-foldMarker': {
        display: 'block',
        width: '14px',
        height: '14px',
        backgroundColor: 'var(--ink-faint)',
        WebkitMaskImage: FOLD_MARKER_MASK,
        maskImage: FOLD_MARKER_MASK,
        WebkitMaskSize: '100% 100%',
        maskSize: '100% 100%',
        transition:
            'transform var(--dur-fast) var(--ease-motion), background-color var(--dur-fast) var(--ease-motion)'
    },
    '.cm-foldGutter .cm-foldMarker-open': {
        transform: 'rotate(90deg)'
    },
    '.cm-foldGutter .cm-foldMarker:hover': {
        backgroundColor: 'var(--ink)'
    },
    // 折叠后的占位符（覆盖 CodeMirror 默认灰块，改为令牌化扁平样式）
    '.cm-foldPlaceholder': {
        backgroundColor: 'var(--soft)',
        border: '1px solid var(--line)',
        color: 'var(--ink-soft)',
        borderRadius: '4px',
        margin: '0 2px',
        padding: '0 6px',
        cursor: 'pointer'
    },
    '.cm-matchingBracket': {
        backgroundColor: 'var(--accent-soft)',
        outline: '1px solid var(--accent)'
    }
})

/** 语法高亮配色：标签 → 令牌颜色（浅/深随主题） */
export const cmHighlightStyle = HighlightStyle.define([
    { tag: t.keyword, color: 'var(--syntax-keyword)' },
    { tag: [t.string, t.special(t.string)], color: 'var(--syntax-string)' },
    { tag: [t.number, t.bool, t.null], color: 'var(--syntax-number)' },
    {
        tag: [t.comment, t.lineComment, t.blockComment],
        color: 'var(--syntax-comment)',
        fontStyle: 'italic'
    },
    {
        tag: [t.function(t.variableName), t.function(t.propertyName), t.labelName],
        color: 'var(--syntax-func)'
    },
    { tag: [t.propertyName, t.attributeName, t.attributeValue], color: 'var(--syntax-property)' },
    {
        tag: [t.typeName, t.className, t.namespace, t.definition(t.typeName)],
        color: 'var(--syntax-type)'
    },
    { tag: [t.operator, t.operatorKeyword], color: 'var(--syntax-operator)' },
    { tag: [t.variableName, t.definition(t.variableName)], color: 'var(--syntax-variable)' },
    { tag: [t.regexp], color: 'var(--syntax-string)' },
    { tag: [t.link, t.url], color: 'var(--syntax-link)', textDecoration: 'underline' },
    {
        tag: [t.heading, t.heading1, t.heading2, t.heading3],
        color: 'var(--syntax-heading)',
        fontWeight: '600'
    },
    { tag: [t.meta, t.processingInstruction], color: 'var(--syntax-meta)' },
    { tag: [t.monospace, t.escape], color: 'var(--syntax-escape)' },
    { tag: [t.invalid], color: 'var(--syntax-invalid)' },
    { tag: t.strong, fontWeight: '700' },
    { tag: t.emphasis, fontStyle: 'italic' },
    { tag: t.strikethrough, textDecoration: 'line-through' }
])
