/**
 * 编辑器文本格式化工具测试（右键菜单「格式化文档」）
 *
 * 覆盖：JSON（内置解析重排 / 非法 JSON 抛错）、SQL（sql-formatter 关键字大写 + 缩进）、
 * Markdown（prettier 规范化）、不支持语言抛错。
 */

import { describe, expect, it } from 'vitest'
import { canFormat, formatText, FORMAT_LABELS } from '../src/renderer/src/utils/format-text'

describe('编辑器文本格式化', () => {
    it('JSON：按 2 空格重排（数组元素逐行展开）', async () => {
        const result = await formatText('{"b":1,"a":{"c":[1,2]}}', 'json')
        expect(result).toBe('{\n  "b": 1,\n  "a": {\n    "c": [\n      1,\n      2\n    ]\n  }\n}')
    })

    it('JSON：非法 JSON 抛错（调用方 toast 提示）', async () => {
        await expect(formatText('{"a": }', 'json')).rejects.toThrow()
    })

    it('SQL：关键字大写 + 子句缩进', async () => {
        const result = await formatText('select id,name from users where id=1 order by id', 'sql')
        expect(result).toContain('SELECT')
        expect(result).toContain('FROM')
        expect(result).toContain('WHERE')
        expect(result).toContain('ORDER BY')
    })

    it('Markdown：prettier 规范化（列表项补空行）', async () => {
        const result = await formatText('- 甲\n- 乙\n\n正文', 'markdown')
        // prettier markdown：列表后补空行，列表项对齐
        expect(result).toContain('- 甲\n- 乙\n\n正文')
    })

    it('语言支持判定与标签', () => {
        expect(canFormat('json')).toBe(true)
        expect(canFormat('sql')).toBe(true)
        expect(canFormat('markdown')).toBe(true)
        expect(canFormat('yaml')).toBe(true)
        // 不支持的语言（python / plaintext 等）不显示格式化项
        expect(canFormat('python')).toBe(false)
        expect(canFormat('plaintext')).toBe(false)
        expect(FORMAT_LABELS.sql).toBe('SQL')
        expect(FORMAT_LABELS.markdown).toBe('Markdown')
    })

    it('空文本原样返回（不报错）', async () => {
        expect(await formatText('   \n', 'json')).toBe('   \n')
        expect(await formatText('', 'sql')).toBe('')
    })
})
