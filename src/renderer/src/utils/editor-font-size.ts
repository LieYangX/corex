/**
 * 编辑器字体大小应用工具
 *
 * CodeMirror 编辑器主题的正文 / 行号字号由 CSS 变量 --editor-font-size 驱动
 * （见 utils/editor-theme.ts），本工具把设置值写入根元素变量，设置页变更与
 * 应用启动时经此即时生效（无需重建编辑器实例）。
 */

/** 编辑器字号 CSS 变量名（main.css :root 提供默认值） */
export const EDITOR_FONT_SIZE_VAR = '--editor-font-size'

/**
 * 应用编辑器字号到根元素 CSS 变量（CodeMirror 主题即时跟随）
 *
 * @param size 字号（像素）
 */
export function applyEditorFontSize(size: number): void {
    document.documentElement.style.setProperty(EDITOR_FONT_SIZE_VAR, `${size}px`)
}
