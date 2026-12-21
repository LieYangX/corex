import { describe, expect, it } from 'vitest'
import { isVisibleInDirectoryView } from '../src/renderer/src/views/file-view/directory-view'

describe('目录视图', () => {
    const converted = new Set(['/docs/报告.md'])

    it('人类视图隐藏转换产物，保留源文件和普通文件', () => {
        expect(isVisibleInDirectoryView('/docs/报告.md', false, 'human', converted)).toBe(false)
        expect(isVisibleInDirectoryView('/docs/报告.docx', false, 'human', converted)).toBe(true)
        expect(isVisibleInDirectoryView('/docs/未转换.xlsx', false, 'human', converted)).toBe(true)
        expect(isVisibleInDirectoryView('/docs/笔记.md', false, 'human', converted)).toBe(true)
    })

    it('AI 视图隐藏可转换源文件，保留转换产物、普通文件和目录', () => {
        expect(isVisibleInDirectoryView('/docs/报告.md', false, 'ai', converted)).toBe(true)
        expect(isVisibleInDirectoryView('/docs/报告.DOCX', false, 'ai', converted)).toBe(false)
        expect(isVisibleInDirectoryView('/docs/未转换.xlsx', false, 'ai', converted)).toBe(false)
        expect(isVisibleInDirectoryView('/docs/笔记.md', false, 'ai', converted)).toBe(true)
        expect(isVisibleInDirectoryView('/docs/文件夹.doc', true, 'ai', converted)).toBe(true)
    })
})
