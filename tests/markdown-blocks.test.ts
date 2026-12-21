/**
 * Markdown 预览按块渲染与就地编辑转换测试
 *
 * 覆盖：块行范围（局部更新定位的基础）、块列表与整篇渲染输出一致、
 * HTML → Markdown 往返（就地富文本编辑写回源码）。
 */

import { describe, expect, it } from 'vitest'
import { renderMarkdown, renderMarkdownBlocks } from '../src/renderer/src/utils/markdown'
import { htmlToMarkdown } from '../src/renderer/src/utils/markdown-edit'

describe('renderMarkdownBlocks', () => {
    it('每个块带上源码行范围且不重叠', () => {
        const source = ['# 标题', '', '段落一', '', '- a', '- b', '', '```js', 'x', '```'].join(
            '\n'
        )
        const blocks = renderMarkdownBlocks(source)
        expect(blocks.length).toBe(4)
        expect(blocks.map((block) => [block.startLine, block.endLine])).toEqual([
            [0, 1],
            [2, 3],
            [4, 6],
            [7, 10]
        ])
        // 行范围必须递增且不交叉，局部替换才能按块定位
        for (let i = 0; i < blocks.length; i++) {
            expect(blocks[i].startLine).toBeLessThan(blocks[i].endLine)
            if (i > 0) expect(blocks[i].startLine).toBeGreaterThanOrEqual(blocks[i - 1].endLine)
        }
    })

    it('块 HTML 拼接结果与整篇渲染一致', () => {
        const source = [
            '# 标题',
            '',
            '正文 **加粗**',
            '',
            '| a | b |',
            '| --- | --- |',
            '| 1 | 2 |'
        ].join('\n')
        const joined = renderMarkdownBlocks(source)
            .map((block) => block.html)
            .join('\n')
        expect(joined).toBe(renderMarkdown(source))
    })

    it('表格块的源码范围覆盖整张表', () => {
        const source = ['说明', '', '| a | b |', '| --- | --- |', '| 1 | 2 |', '', '尾部'].join(
            '\n'
        )
        const table = renderMarkdownBlocks(source).find((block) => block.html.includes('<table'))
        expect(table?.startLine).toBe(2)
        expect(table?.endLine).toBe(5)
    })

    it('空文档没有块', () => {
        expect(renderMarkdownBlocks('')).toEqual([])
    })
})

describe('htmlToMarkdown', () => {
    it('还原段落、标题与行内强调', () => {
        expect(htmlToMarkdown('<p>正文</p>')).toBe('正文')
        expect(htmlToMarkdown('<h2>标题</h2>')).toBe('## 标题')
        expect(htmlToMarkdown('<p><strong>粗</strong> 与 <em>斜</em></p>')).toBe('**粗** 与 *斜*')
    })

    it('还原列表与引用', () => {
        expect(htmlToMarkdown('<ul><li>a</li><li>b</li></ul>')).toBe('- a\n- b')
        expect(htmlToMarkdown('<ol><li>a</li><li>b</li></ol>')).toBe('1. a\n2. b')
        expect(htmlToMarkdown('<blockquote><p>引用</p></blockquote>')).toBe('> 引用')
    })

    it('还原围栏代码块与语言标记', () => {
        expect(htmlToMarkdown('<pre><code class="lang-js">a\nb</code></pre>')).toBe(
            '```js\na\nb\n```'
        )
    })

    it('还原表格为管道表格', () => {
        const html =
            '<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>'
        expect(htmlToMarkdown(html)).toBe('| a | b |\n| --- | --- |\n| 1 | 2 |')
    })

    it('还原链接与图片', () => {
        expect(htmlToMarkdown('<p><a href="https://a.com">站点</a></p>')).toBe(
            '[站点](https://a.com)'
        )
        expect(htmlToMarkdown('<p><img src="a.png" alt="图"></p>')).toBe('![图](a.png)')
    })

    it('渲染结果可往返：渲染后再还原仍是同一段文案', () => {
        const source = '正文 **加粗** 与 `代码`'
        expect(htmlToMarkdown(renderMarkdown(source))).toBe(source)
    })
})
