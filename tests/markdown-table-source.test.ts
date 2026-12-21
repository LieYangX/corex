import { describe, expect, it } from 'vitest'
import {
    escapeMarkdownTableCell,
    locateMarkdownTableCell,
    replaceMarkdownTableCell
} from '../src/renderer/src/utils/markdown-table-source'
import { renderMarkdown } from '../src/renderer/src/utils/markdown'

const address = (
    tableLine = 0,
    row = 1,
    col = 0
): { tableLine: number; row: number; col: number } => ({ tableLine, row, col })

describe('Markdown 表格源文定位与局部回写', () => {
    it('读取原始粗体、链接与转义，保留外围空白和 CRLF', () => {
        const source =
            '前言😀\r\n\r\n  | 标题 | 值 |  \r\n| --- | --- |\r\n |  **重点** [链接](https://a.com) \\| x  |  2 | \r\n\r\n尾部'
        const cell = locateMarkdownTableCell(source, address(2))!
        expect(cell.raw).toBe('**重点** [链接](https://a.com) \\| x')
        expect(source.slice(cell.start, cell.end)).toBe(cell.raw)
        expect(replaceMarkdownTableCell(source, address(2), '新值')).toBe(
            source.slice(0, cell.start) + '新值' + source.slice(cell.end)
        )
        expect(replaceMarkdownTableCell(source, address(2), cell.raw)).toBe(source)
    })

    it('支持无外侧竖线、表头和真实空单元格', () => {
        const source = '  A | B  \n --- | :---: \n x | y\n|  | |\n'
        expect(locateMarkdownTableCell(source, address(0, 0, 1))?.raw).toBe('B')
        expect(replaceMarkdownTableCell(source, address(0, 0, 1), '**头**')).toContain(
            '  A | **头**  '
        )
        for (const col of [0, 1]) {
            const empty = locateMarkdownTableCell(source, address(0, 2, col))!
            expect(empty.raw).toBe('')
            expect(empty.start).toBe(empty.end)
            expect(replaceMarkdownTableCell(source, address(0, 2, col), '填')).toContain('填')
        }
    })

    it('相同表格按源行区分，排序后的 cell 自身地址不依赖视觉顺序', () => {
        const table = '| a | b |\n| --- | --- |\n| z | 1 |\n| a | 2 |'
        const source = table + '\n\n' + table
        const reversed = [address(0, 2, 0), address(0, 1, 0)]
        expect(reversed.map((a) => locateMarkdownTableCell(source, a)?.raw)).toEqual(['a', 'z'])
        const changed = replaceMarkdownTableCell(source, address(5, 1, 0), '第二表')!
        expect(changed.slice(0, table.length)).toBe(table)
        expect(changed).toContain('| 第二表 | 1 |')
    })

    it.each([1, 2, 3, 4])('紧贴分隔符时保留末尾 %s 个反斜杠及两列结构', (count) => {
        const source = '|A|B|\r\n|-|-|\r\n|a|b|\r\n尾部'
        const value = 'x' + '\\'.repeat(count)
        for (const row of [0, 1]) {
            for (const col of [0, 1]) {
                const target = address(0, row, col)
                const cell = locateMarkdownTableCell(source, target)!
                const changed = replaceMarkdownTableCell(source, target, value)!
                const padding = count % 2 ? ' ' : ''
                expect(changed).toBe(
                    source.slice(0, cell.start) + value + padding + source.slice(cell.end)
                )
                expect(locateMarkdownTableCell(changed, target)?.raw).toBe(value)
                expect(locateMarkdownTableCell(changed, address(0, row, 1 - col))?.raw).toBe(
                    row === 0 ? (col === 0 ? 'B' : 'A') : col === 0 ? 'b' : 'a'
                )
                expect(locateMarkdownTableCell(changed, address(0, row, 2))).toBeNull()
            }
        }
    })

    it.each(['', ' ', '  新值  ', 'x\\|y', 'x\\ ', 'x\\'])(
        '空值与边缘空白 %j 保留原布局',
        (value) => {
            const source = '| A | B |\n| - | - |\n| a | b |'
            const cell = locateMarkdownTableCell(source, address())!
            const changed = replaceMarkdownTableCell(source, address(), value)!
            expect(changed).toBe(source.slice(0, cell.start) + value + source.slice(cell.end))
            expect(locateMarkdownTableCell(changed, address())?.raw).toBe(value.trim())
            expect(locateMarkdownTableCell(changed, address(0, 1, 1))?.raw).toBe('b')
        }
    )

    it('换行安全编码且不重复转义已有竖线', () => {
        expect(escapeMarkdownTableCell('a|b \\| c\r\nd\re\nf')).toBe('a\\|b \\| c<br>d<br>e<br>f')
        expect(escapeMarkdownTableCell('\\\\|')).toBe('\\\\\\|')
        const source = '| A | B |\n| --- | --- |\n| x | y |'
        const changed = replaceMarkdownTableCell(source, address(), 'a|b\nc')!
        expect(locateMarkdownTableCell(changed, address())?.raw).toBe('a\\|b<br>c')
        expect(renderMarkdown(changed)).toContain('a|b<br>c')
    })

    it.each(['```md', '~~~~', '````'])('围栏 %s 内伪表格不可编辑', (fence) => {
        const source = fence + '\n| A | B |\n| --- | --- |\n| x | y |\n' + fence.replace('md', '')
        expect(locateMarkdownTableCell(source, address(1))).toBeNull()
        expect(renderMarkdown(source)).not.toContain('data-md-table-line')
    })

    it('行内代码中的 br 保持字面量，属性 br 不会执行', () => {
        const source = '| A | B |\n| --- | --- |\n| `<br>` | <br onclick="bad()"> |'
        const html = renderMarkdown(source)
        expect(html).toContain('<code>&lt;br&gt;</code>')
        expect(html).not.toContain('<br onclick=')
    })

    it.each(['# A | B', '> A | B', '- A | B', '1. A | B', '│ A | B'])(
        '其它块 %s 中不识别表格',
        (header) => {
            const source = header + '\n--- | ---\nx | y'
            expect(locateMarkdownTableCell(source, address())).toBeNull()
            expect(renderMarkdown(source)).not.toContain('data-md-table-line')
        }
    )

    it('HTML 表格只读，不生成编辑元数据', () => {
        const source = '<table>\n| A | B |\n| --- | --- |\n| x | y |\n</table>'
        expect(locateMarkdownTableCell(source, address(1))).toBeNull()
        expect(renderMarkdown('<table><tr><td>x</td></tr></table>')).not.toContain('data-md-')
    })

    it('越界、非整数及非法分隔行安全返回 null', () => {
        const source = '| A | B |\n| --- | --- |\n| x | y |'
        for (const a of [
            address(-1),
            address(99),
            address(0, -1),
            address(0, 99),
            address(0, 1, 99),
            address(0, 1, 0.5),
            address(NaN)
        ]) {
            expect(locateMarkdownTableCell(source, a)).toBeNull()
            expect(replaceMarkdownTableCell(source, a, 'x')).toBeNull()
        }
        expect(locateMarkdownTableCell('| A | B |\n| -- | invalid |', address())).toBeNull()
    })

    it('renderer 输出与原始 CRLF offset 一致的 table/cell 元数据', () => {
        const source = '前言\r\n| A | B |\r\n| --- | --- |\r\n| **x** | y |\r\n'
        const html = renderMarkdown(source)
        const cell = locateMarkdownTableCell(source, address(1))!
        expect(html).toContain('data-md-table-line="1" data-md-source-start="4"')
        expect(html).toContain(
            `data-md-row="1" data-md-col="0" data-md-cell-start="${cell.start}" data-md-cell-end="${cell.end}"`
        )
        expect(html).toContain('<strong>x</strong>')
    })
})
