/**
 * Markdown 渲染器单元测试
 *
 * 覆盖自研轻量渲染器的核心能力：
 * 基础语法（标题 / 列表 / 管道表格）不回归，
 * Word / 网页导出的原始 HTML 表格可安全渲染，
 * 以及 XSS（脚本 / 事件属性 / javascript 链接）被拦截。
 */

import { describe, expect, it } from 'vitest'
import { renderMarkdown } from '../src/renderer/src/utils/markdown'

describe('renderMarkdown 基础语法', () => {
    it('渲染标题', () => {
        expect(renderMarkdown('# 标题')).toContain('<h1>标题</h1>')
    })

    it('渲染管道表格', () => {
        const md = '| 序号 | 内容 |\n| --- | --- |\n| 1 | 调整 |'
        const html = renderMarkdown(md)
        expect(html).toContain('<table data-md-table-line=')
        expect(html).toMatch(/<th\b[^>]*>序号<\/th>/)
        expect(html).toMatch(/<td\b[^>]*>1<\/td>/)
        expect(html).toMatch(/<td\b[^>]*>调整<\/td>/)
    })

    it('单元格内转义的竖线不切分新单元格，并按字面竖线渲染', () => {
        const md = '| 说明 | 值 |\n| --- | --- |\n| a \\| b | c |'
        const html = renderMarkdown(md)
        expect(html).toMatch(/<td\b[^>]*>a \| b<\/td>/)
        expect(html).toMatch(/<td\b[^>]*>c<\/td>/)
        // 转义竖线不得拆出第三个单元格
        expect(html.match(/<td\b[^>]*>/g)).toHaveLength(2)
    })

    it('表头内的转义竖线同样处理', () => {
        const html = renderMarkdown('| a \\| b | c |\n| --- | --- |\n| 1 | 2 |')
        expect(html).toMatch(/<th\b[^>]*>a \| b<\/th>/)
        expect(html).toMatch(/<th\b[^>]*>c<\/th>/)
    })

    it('段落中的转义竖线按字面渲染，且不构成表格', () => {
        expect(renderMarkdown('说明：a \\| b')).toContain('说明：a | b')
        expect(renderMarkdown('说明：a \\| b\n---')).not.toContain('<table data-md-table-line=')
    })

    it('渲染代码块时为字面量转义', () => {
        const html = renderMarkdown('```html\n<a href="x">y</a>\n```')
        expect(html).toContain('&lt;a href=&quot;x&quot;&gt;y&lt;/a&gt;')
        expect(html).not.toContain('<a')
    })

    it('方框制表字符绘制的表格按等宽 <pre> 渲染，保留列对齐空白', () => {
        const md =
            '┌────────────┬────────────┐\n│ 导入文件    │ targetType │\n├────────────┼────────────┤\n│ 目标.xlsx   │ TARIFF     │\n└────────────┴────────────┘'
        const html = renderMarkdown(md)
        expect(html).toContain('<pre>')
        expect(html).toContain('│ 导入文件    │ targetType │')
        expect(html).toContain('│ 目标.xlsx   │ TARIFF     │')
        // 不落入普通段落（<p> 会折叠连续空格导致列对齐丢失）
        expect(html).not.toContain('<p>│')
    })
})

describe('renderMarkdown 下划线强调（词内规则）', () => {
    it('标识符内的下划线原样保留，不被吞成斜体', () => {
        const html = renderMarkdown('| 字段 | 列名 |\n| --- | --- |\n| 1 | OVERALL_INCOME_STATUS |')
        expect(html).toMatch(/<td\b[^>]*>OVERALL_INCOME_STATUS<\/td>/)
        expect(html).not.toContain('<em>')

        expect(renderMarkdown('A_B_C_D')).toContain('A_B_C_D')
        expect(renderMarkdown('2026_09_29')).toContain('2026_09_29')
    })

    it('两侧有边界的下划线强调正常渲染', () => {
        const html = renderMarkdown('普通 _斜体_ 文字与 __粗体__ 文字')
        expect(html).toContain('<em>斜体</em>')
        expect(html).toContain('<strong>粗体</strong>')
    })

    it('行首行尾、中文标点与标签边界上仍识别强调', () => {
        expect(renderMarkdown('_斜体_')).toContain('<em>斜体</em>')
        expect(renderMarkdown('（_斜体_）')).toContain('<em>斜体</em>')
        expect(renderMarkdown('**_粗斜体_**')).toContain('<em>粗斜体</em>')
    })

    it('真实数据字典表格：列名标识符与转义竖线都正确渲染', () => {
        const md = [
            '| 序号 | 字段 | 数据库列 | 说明 |',
            '| --- | --- | --- | --- |',
            '| 1 | 政企累计收入 | OVERALL_INCOME_STATUS | 静态导入 a \\| b |'
        ].join('\n')
        const html = renderMarkdown(md)
        expect(html).toMatch(/<td\b[^>]*>OVERALL_INCOME_STATUS<\/td>/)
        expect(html).toMatch(/<td\b[^>]*>静态导入 a \| b<\/td>/)
        expect(html).not.toContain('<em>')
    })

    it('词内的双下划线不构成粗体', () => {
        const html = renderMarkdown('foo__bar__baz')
        expect(html).toContain('foo__bar__baz')
        expect(html).not.toContain('<strong>')
    })
})

describe('renderMarkdown 原始 HTML 表格', () => {
    const docxTable =
        '<table><tbody><tr><td><p>序号</p></td><td><p>调整内容</p></td><td><p>调整类型</p></td><td><p>是否影响其它模块</p></td></tr><tr><td></td><td></td><td></td><td></td></tr><tr><td><p><em>...</em></p></td><td></td><td></td><td></td></tr><tr><td></td><td></td><td></td><td></td></tr></tbody></table>'

    it('渲染为可展示的表格，并提升首行为表头', () => {
        const html = renderMarkdown(docxTable)
        expect(html).toContain('<table>')
        expect(html).toContain('<thead>')
        expect(html).toMatch(/<th\b[^>]*>序号<\/th>/)
        expect(html).toMatch(/<th\b[^>]*>是否影响其它模块<\/th>/)
        expect(html).toContain('<tbody>')
        expect(html).toContain('<em>...</em>')
        // 原始标签不应以 <td><p> 旧包裹形式泄漏（首行应提升为 <th>）
        expect(html).not.toContain('<p>')
        expect(html).not.toContain('<td><p>')
        expect(html).not.toMatch(/<td\b[^>]*>序号<\/td>/)
    })

    it('保留单元格内的粗体与斜体', () => {
        const html = renderMarkdown(
            '<table><tr><td><p><strong>重点</strong> / <em>提示</em></p></td></tr></table>'
        )
        expect(html).toContain('<strong>重点</strong>')
        expect(html).toContain('<em>提示</em>')
    })
})

describe('renderMarkdown 内嵌图片', () => {
    const dataSrc =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

    it('渲染 data:image base64 图片为 <img>', () => {
        const html = renderMarkdown(`![示例图](${dataSrc})`)
        expect(html).toContain(`<img src="${dataSrc}"`)
        expect(html).toContain('alt="示例图" loading="lazy"')
    })

    it('渲染 http(s) 图片，不被链接正则拆成 "!<a>"', () => {
        const html = renderMarkdown('![封面](https://example.com/a.png)')
        expect(html).toContain('<img src="https://example.com/a.png"')
        expect(html).toContain('alt="封面"')
        expect(html).not.toContain('!<a')
        expect(html).not.toContain('<a ')
    })

    it('无 alt 文本的图片语法（![](src)）也渲染', () => {
        const html = renderMarkdown(`![](${dataSrc})`)
        expect(html).toContain('<img src="')
        expect(html).toContain('alt=""')
    })

    it('非法图片来源保留为原文（javascript / svg / 本地文件协议）', () => {
        expect(renderMarkdown('![x](javascript:alert(1))')).not.toContain('<img')
        expect(renderMarkdown('![x](data:image/svg+xml;base64,PHN2Zz4=)')).not.toContain('<img')
        expect(renderMarkdown('![x](file:///C:/a.png)')).not.toContain('<img')
    })

    it('Windows 本地绝对路径图片（docx 转换产物）转 corex-file 协议渲染', () => {
        const html = renderMarkdown('![示例](C:/Users/x/data/images/报告_ab12cd34ef56.png)')
        expect(html).toContain(
            '<img src="corex-file://local/C:/Users/x/data/images/%E6%8A%A5%E5%91%8A_ab12cd34ef56.png"'
        )
        expect(html).toContain('alt="示例"')
        // 反斜杠路径同样归一
        const backslash = renderMarkdown('![](C:\\Users\\x\\a.png)')
        expect(backslash).toContain('src="corex-file://local/C:/Users/x/a.png"')
    })

    it('尖括号图片地址保留 Windows 用户目录中的空格和括号', () => {
        const html = renderMarkdown('![](<C:/Users/Test User (Team)/data/images/report.png>)')
        expect(html).toContain(
            '<img src="corex-file://local/C:/Users/Test%20User%20(Team)/data/images/report.png"'
        )
        expect(renderMarkdown('![](<javascript:alert(1)>)')).not.toContain('<img')
        expect(renderMarkdown('![](<../private image.png>)')).not.toContain('<img')
    })

    it('HTML 表格图片复用来源白名单并丢弃事件属性', () => {
        const html = renderMarkdown(
            '<table><tr><td><img src="C:/Users/Test User/image.png" onerror="alert(1)"></td></tr></table>'
        )
        expect(html).toContain('<img src="corex-file://local/C:/Users/Test%20User/image.png"')
        expect(html).not.toContain('onerror')
        expect(
            renderMarkdown('<table><tr><td><img src="javascript:alert(1)"></td></tr></table>')
        ).not.toContain('<img')
    })

    it('HTML 表格图片属性的命名与数字实体仅解码一次', () => {
        const html = renderMarkdown(
            '<table><tr><td><img src="C:/A &amp; B/a&quot;&#39;&#35;&#x3F;.png" alt="&quot;&amp;&#x4E2D;&#25991;"></td></tr></table>'
        )
        expect(html).toContain('<img src="corex-file://local/C:/A%20&amp;%20B/a%22\'%23%3F.png"')
        expect(html).toContain('alt="&quot;&amp;中文"')
        expect(html).not.toContain('&amp;amp;')
        const literalEntity = renderMarkdown(
            '<table><tr><td><img src="C:/A&amp;amp;B/a.png"></td></tr></table>'
        )
        expect(literalEntity).toContain('src="corex-file://local/C:/A&amp;amp;B/a.png"')
    })

    it('实体编码的图片属性不能注入事件或绕过协议白名单', () => {
        const html = renderMarkdown(
            '<table><tr><td><img src="C:/images/&quot; onerror=&quot;alert(1).png" alt="&quot; onerror=&quot;alert(2)"></td></tr></table>'
        )
        expect(html).toContain('src="corex-file://local/C:/images/%22%20onerror=%22alert(1).png"')
        expect(html).toContain('alt="&quot; onerror=&quot;alert(2)"')
        expect(html).not.toContain(' onerror="')
        expect(
            renderMarkdown('<table><tr><td><img src="jav&#x61;script:alert(1)"></td></tr></table>')
        ).not.toContain('<img')
    })

    it('本地路径中的 # 与 ? 编码防 URL 截断', () => {
        const html = renderMarkdown('![x](C:/dir/a#1.png)')
        expect(html).toContain('src="corex-file://local/C:/dir/a%231.png"')
    })

    it('相对路径与盘符截断形态仍不渲染（白名单仅绝对路径）', () => {
        expect(renderMarkdown('![x](../images/a.png)')).not.toContain('<img')
        expect(renderMarkdown('![x](C:/a b.png)')).not.toContain('<img')
    })

    it('图片所在段落仍处理其它行内语法；行内代码中的图片不被解析', () => {
        const html = renderMarkdown(`![图](${dataSrc})\n**重点**`)
        expect(html).toContain('<img')
        expect(html).toContain('<strong>重点</strong>')
        expect(renderMarkdown('`![x](https://a.com/i.png)`')).not.toContain('<img')
    })
})

describe('renderMarkdown XSS 防护', () => {
    it('剥离 script / img 等危险标签（文本转义，不执行）', () => {
        const html = renderMarkdown(
            '<table><tr><td><script>alert(1)</script><img src=x onerror=alert(1)>文本</td></tr></table>'
        )
        expect(html).not.toContain('<script>')
        expect(html).not.toContain('<img')
        expect(html).not.toContain('onerror')
        expect(html).toContain('alert(1)')
        expect(html).toContain('文本')
    })

    it('丢弃 javascript 链接', () => {
        const html = renderMarkdown(
            '<table><tr><td><a href="javascript:alert(1)">点击</a></td></tr></table>'
        )
        expect(html).not.toContain('href=')
        expect(html).not.toContain('javascript:')
        expect(html).toContain('点击')
    })
})
