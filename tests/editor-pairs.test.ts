import { insertBracket } from '@codemirror/autocomplete'
import { javascript } from '@codemirror/lang-javascript'
import { markdown } from '@codemirror/lang-markdown'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { editorPairExtensions } from '../src/renderer/src/utils/editor-pairs'

const enabled = { brackets: true, quotes: true, chinese: true }

describe('编辑器自动配对', () => {
    it.each([
        ['(', ')'],
        ['[', ']'],
        ['{', '}'],
        ['"', '"'],
        ["'", "'"],
        ['`', '`'],
        ['（', '）'],
        ['［', '］'],
        ['｛', '｝'],
        ['【', '】'],
        ['《', '》'],
        ['〈', '〉'],
        ['「', '」'],
        ['『', '』'],
        ['“', '”'],
        ['‘', '’']
    ])('在 Markdown 中配对 %s 和 %s', (opening, closing) => {
        const state = EditorState.create({
            extensions: [markdown(), editorPairExtensions(enabled, 'markdown')]
        })
        const transaction = insertBracket(state, opening)
        expect(transaction?.newDoc.toString()).toBe(opening + closing)
        expect(transaction?.newSelection.main.head).toBe(opening.length)
    })

    it.each([
        ['brackets', '(', '"'],
        ['quotes', '"', '（'],
        ['chinese', '（', '(']
    ])('可以独立关闭 %s', (setting, disabled, stillEnabled) => {
        const state = EditorState.create({
            extensions: [
                markdown(),
                editorPairExtensions({ ...enabled, [setting]: false }, 'markdown')
            ]
        })
        expect(insertBracket(state, disabled)).toBeNull()
        expect(insertBracket(state, stillEnabled)).not.toBeNull()
    })

    it('其他语言不启用中文配对', () => {
        const state = EditorState.create({
            extensions: [javascript(), editorPairExtensions(enabled, 'javascript')]
        })
        expect(insertBracket(state, '（')).toBeNull()
        expect(insertBracket(state, '(')?.newDoc.toString()).toBe('()')
    })
})
