import { describe, expect, it } from 'vitest'
import { renderMarkdownBlocks } from '../src/renderer/src/utils/markdown'
import { renderFlowchart } from '../src/renderer/src/utils/markdown-flowchart'

const diagram = String.raw`flowchart LR
    A[前端代码\n订阅关系\n后端处理器\n指标定义] --> B[证据梳理]
    B --> C[前端展示证据表\n后端计算证据表]
    C --> D[指标状态计算]
    D --> E[关系异常预览]
    E --> F{确认}
    F -->|通过| G[幂等 SQL\n状态回填\n关系失效]
    F -->|待确认| H[保留原数据\n生成待确认项]
    G --> I[接口和数据库复核]
    H --> I
    I --> J[快照\n报告\n回退信息]
    J --> K[定期复核或治理接口]
    K --> B`

describe('Markdown 流程图', () => {
    it.each(['```mermaid', '```', '~~~mermaid'])('识别 %s 围栏并保留源码范围', (fence) => {
        const closing = fence.slice(0, 3)
        const source = `# 流程\n\n${fence}\n${diagram}\n${closing}\n\n结束`
        const blocks = renderMarkdownBlocks(source)
        expect(blocks).toHaveLength(3)
        expect(blocks[1]).toMatchObject({
            startLine: 2,
            endLine: 4 + diagram.split('\n').length,
            flowchart: diagram
        })
        expect(blocks[1].html).toContain('--&gt;')
        expect(blocks[2].html).toBe('<p>结束</p>')
    })

    it('不把注明其他语言的代码或普通围栏识别成流程图', () => {
        expect(renderMarkdownBlocks(`\`\`\`txt\n${diagram}\n\`\`\``)[0].flowchart).toBeUndefined()
        expect(renderMarkdownBlocks('```\nflowchart example\n```')[0].flowchart).toBeUndefined()
    })

    it('把截图中的中文多行标签、分支与回路实际渲染成 SVG', async () => {
        const svg = await renderFlowchart(diagram, 'dark')
        expect(svg).toMatch(/^<svg .*aria-roledescription="flowchart"/)
        expect(svg).toMatch(/>前端代码<\/tspan><tspan[^>]+>订阅关系<\/tspan>/)
        expect(svg).toContain('>通过<')
        expect(svg).toContain('>待确认<')
        expect(svg).toContain('data-id="L_K_B_0"')
    })

    it('无效语法回报错误，预览仍可显示原文', async () => {
        const source = 'flowchart LR\nA[未闭合'
        const [block] = renderMarkdownBlocks(`\`\`\`mermaid\n${source}\n\`\`\``)
        await expect(renderFlowchart(block.flowchart!, 'light')).rejects.toThrow()
        expect(block.html).toContain('A[未闭合')
    })
})
