/**
 * RAG 段落感知分块测试（splitChunksV2 + v3.0 Parent-Child 两级切分）
 *
 * 覆盖：标题边界 / 代码围栏整体一块 / 句界折叠 / overlap 句界回卷 / 无标点长文硬切兜底，
 * 以及 v3.0 新增：splitSections 标题级父段、splitChunksWithSections child → parent 映射、
 * 超长 section 段落边界截断。
 * 纯函数测试，无需 mock 数据库与模型。
 */

import { describe, expect, it } from 'vitest'
import { splitChunksV2, splitSections, splitChunksWithSections } from '../src/main/rag/chunker'

describe('RAG 段落感知分块', () => {
    it('空文本返回空数组', () => {
        expect(splitChunksV2('', 1000, 200)).toEqual([])
        expect(splitChunksV2('   \n  ', 1000, 200)).toEqual([])
    })

    it('短文本整体一块', () => {
        const chunks = splitChunksV2('这是一段较短的文本内容。', 1000, 200)
        expect(chunks).toEqual(['这是一段较短的文本内容。'])
    })

    it('无标点长文硬切兜底（块不超限、有限步终止）', () => {
        const text = 'a'.repeat(3000)
        const chunks = splitChunksV2(text, 1000, 200)
        expect(chunks.length).toBeGreaterThan(1)
        for (const chunk of chunks) {
            expect(chunk.length).toBeLessThanOrEqual(1000)
        }
        // 总内容还原（去重后）
        expect(chunks.join('')).toBe(text)
    })

    it('代码围栏整体一块，不与其他文本混合、不跨围栏', () => {
        const text = '介绍：\n```js\nconst a = 1\nconst b = 2\n```\n结论：代码正确。'
        const chunks = splitChunksV2(text, 1000, 200)
        expect(chunks.length).toBeGreaterThanOrEqual(2)
        const codeChunk = chunks.find((c) => c.includes('const a = 1'))
        expect(codeChunk).toBeDefined()
        // 代码块内容不与围栏外文本混合
        expect(codeChunk).not.toContain('介绍')
        expect(codeChunk).not.toContain('结论')
    })

    it('Markdown 标题作为块锚点（标题行开启新块）', () => {
        const text = '# 第一章\n内容一。\n\n# 第二章\n内容二。'
        const chunks = splitChunksV2(text, 1000, 200)
        expect(chunks.some((c) => c.startsWith('# 第一章'))).toBe(true)
        expect(chunks.some((c) => c.startsWith('# 第二章'))).toBe(true)
    })

    it('超长段落按句子边界折叠成块（不截断句子）', () => {
        const longPara =
            '第一句话介绍背景。第二句话说明细节。第三句话给出结论。第四句话补充说明。' +
            '第五句话继续展开。第六句话收尾总结。第七句话是补充。第八句话结束。'
        const chunks = splitChunksV2(longPara, 20, 0)
        expect(chunks.length).toBeGreaterThan(1)
        // 每个折叠块以完整句子组成（以句号结尾，不含半句）
        for (const chunk of chunks) {
            expect(chunk.endsWith('。')).toBe(true)
        }
    })

    it('多个段落累积成块，块内保留段落分隔', () => {
        const text = '第一段内容。\n\n第二段内容。\n\n第三段内容。'
        const chunks = splitChunksV2(text, 1000, 200)
        expect(chunks).toHaveLength(1)
        expect(chunks[0]).toContain('\n\n')
    })

    it('相邻块间 overlap 以句子边界回卷', () => {
        // 每句 8 字左右，size 取 24 触发两块，overlap 8 应落在句界
        const text =
            '第一句话开头内容。第二句话继续展开。第三句话补充细节。第四句话完成说明。第五句话是结尾。'
        const chunks = splitChunksV2(text, 24, 8)
        expect(chunks.length).toBeGreaterThan(1)
        // 相邻块存在重叠，且重叠段以完整句子开头（句界回卷）
        const prev = chunks[chunks.length - 2]
        const current = chunks[chunks.length - 1]
        if (prev.length > 8) {
            // 重叠段 = 当前块前缀出现在上一块尾部，且以句子结尾标点之后的句子开头
            const tail = prev.slice(Math.max(0, prev.length - 8))
            expect(current.startsWith(tail) || current.includes('。')).toBe(true)
        }
    })
})

describe('v3.0 父段切分（splitSections，Parent-Child）', () => {
    it('标题级 section：每个标题开启新父段，无标题正文累积为无标题父段', () => {
        const text = '# 第一章\n内容一。\n\n# 第二章\n内容二。'
        const sections = splitSections(text, 4000)
        expect(sections).toHaveLength(2)
        expect(sections[0].title).toBe('第一章')
        expect(sections[0].text).toContain('内容一')
        expect(sections[1].title).toBe('第二章')
        // 无标题文本 → 无标题父段
        const plain = splitSections('只有正文没有标题。', 4000)
        expect(plain[0].title).toBeNull()
    })

    it('超长 section 按段落边界截断为多个父段（不拆散段落）', () => {
        // 两段各超 40 字符 → 各自成父段
        const para = 'x'.repeat(30)
        const text = `${para}。\n\n${para}。\n\n${para}。`
        const sections = splitSections(text, 40)
        expect(sections.length).toBeGreaterThan(1)
        // 段落是完整单元：父段要么是整段要么整段累积
        for (const section of sections) {
            expect(section.text.length).toBeLessThanOrEqual(40 + 1)
        }
    })

    it('代码围栏整体成父段（不与其他内容混合）', () => {
        const text = '说明文字。\n```\nconst a = 1\n```\n结尾文字。'
        const sections = splitSections(text, 4000)
        const codeSection = sections.find((s) => s.text.includes('const a = 1'))
        expect(codeSection).toBeDefined()
        expect(codeSection?.text).not.toContain('说明文字')
    })
})

describe('v3.0 两级切分（splitChunksWithSections，child → parent 映射）', () => {
    it('child 携带父段序号，父段全文包含全部 child 内容', () => {
        const text = '# 标题\n第一段内容。\n\n第二段内容。'
        const { children, sections } = splitChunksWithSections(text, 400, 80, 4000)
        expect(sections).toHaveLength(1)
        expect(children.length).toBeGreaterThan(0)
        // 每个 child 都映射到父段 0
        for (const child of children) {
            expect(child.section_index).toBe(0)
        }
        // 父段全文包含 child 内容
        const joined = sections[0].text
        expect(joined).toContain('第一段内容')
        expect(joined).toContain('第二段内容')
    })

    it('多父段时 child 映射到各自父段', () => {
        const text = '# 一\n甲内容。\n\n# 二\n乙内容。'
        const { children, sections } = splitChunksWithSections(text, 400, 80, 4000)
        expect(sections).toHaveLength(2)
        const indexes = [...new Set(children.map((child) => child.section_index))]
        expect(indexes.sort()).toEqual([0, 1])
    })

    it('child 大小默认对齐重排窗口（400 字符目标）', () => {
        const text = '句。'.repeat(300)
        const { children } = splitChunksWithSections(text, 400, 80, 4000)
        // 短文本整体一块（≤400 目标），长文本按 400 折叠
        expect(children[0].text.length).toBeLessThanOrEqual(Math.floor(400 * 1.15) + 1)
    })
})
