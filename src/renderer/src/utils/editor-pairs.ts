import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { EditorState, Prec, type Extension } from '@codemirror/state'
import { keymap } from '@codemirror/view'
import { shallowRef } from 'vue'
import type { EditorPairSettings } from '@shared/types'

/** 当前自动配对偏好；已打开的编辑器也随设置变化。 */
export const editorPairs = shallowRef<EditorPairSettings>({
    brackets: true,
    quotes: true,
    chinese: true
})

/** 应用加载或保存后的设置快照。 */
export function applyEditorPairs(options: EditorPairSettings): void {
    if (options) editorPairs.value = options
}

/** 由 CodeMirror 处理包裹选区、跳过已补的结束符和删除空配对。 */
export function editorPairExtensions(options: EditorPairSettings, language: string): Extension {
    const brackets = [
        ...(options.brackets ? ['(', '[', '{'] : []),
        ...(options.quotes ? ['"', "'", '`'] : []),
        ...(options.chinese && language === 'markdown'
            ? ['（', '［', '｛', '【', '《', '〈', '「', '『', '“', '‘']
            : [])
    ]
    if (!brackets.length) return []
    return [
        Prec.highest(
            EditorState.languageData.of(() => [
                { closeBrackets: { brackets, before: ')]}:;>）］｝】》〉」』”’、，。；：！？' } }
            ])
        ),
        closeBrackets(),
        keymap.of(closeBracketsKeymap)
    ]
}
