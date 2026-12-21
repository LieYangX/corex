/**
 * 知识库文件画像与切分策略单元测试
 *
 * 覆盖：表格数据判定（csv / tsv / Excel 产物 / 表格行占比）/ 超大文件降级 /
 * 普通文本全文切分 / 元信息块与结构摘要内容 / 索引范围标记。
 * 纯函数模块，无需数据库与模型。
 */

import { describe, expect, it } from 'vitest'
import {
    classifyKbFile,
    KB_PROFILE_CONFIG,
    planKbIndex,
    type KbProfileInput
} from '../src/main/services/kb-profile'

/**
 * 构造画像输入
 *
 * @param path 文件绝对路径
 * @param content 文件内容
 * @param overrides 覆盖字段（size / sourceExt）
 * @returns 画像输入
 */
function input(
    path: string,
    content: string,
    overrides: Partial<KbProfileInput> = {}
): KbProfileInput {
    return {
        path: `C:\\kb\\${path}`,
        size: Buffer.byteLength(content, 'utf-8'),
        mtime: '2026-01-01T00:00:00.000Z',
        content,
        sourceExt: '',
        ...overrides
    }
}

/**
 * 生成 Markdown 表格文本
 *
 * @param rows 数据行数
 * @param columns 列数
 * @returns Markdown 表格
 */
function mdTable(rows: number, columns = 3): string {
    const header = `| ${Array.from({ length: columns }, (_, i) => `列${i + 1}`).join(' | ')} |`
    const divider = `| ${Array.from({ length: columns }, () => '---').join(' | ')} |`
    const body = Array.from({ length: rows }, (_, row) => {
        const cells = Array.from({ length: columns }, (_, col) => `值${row}-${col}`)
        return `| ${cells.join(' | ')} |`
    })
    return [header, divider, ...body].join('\n')
}

describe('知识库文件画像：表格数据判定', () => {
    it('csv / tsv 直接判定为表格数据（只索引元信息）', () => {
        const csv = classifyKbFile(input('data.csv', '姓名,金额\n甲,1\n乙,2'))
        expect(csv.mode).toBe('meta')
        expect(csv.kind).toBe('tabular')
        const tsv = classifyKbFile(input('data.tsv', '姓名\t金额\n甲\t1'))
        expect(tsv.kind).toBe('tabular')
    })

    it('Excel 转换产物按来源扩展名判定为表格数据', () => {
        const profile = classifyKbFile(
            input('报表.md', '## Sheet1\n\n' + mdTable(3), { sourceExt: '.xlsx' })
        )
        expect(profile.kind).toBe('tabular')
        expect(profile.mode).toBe('meta')
        expect(profile.reason).toContain('Excel')
    })

    it('表格行占比高的 Markdown 判定为表格数据，正文为主的文档不误判', () => {
        const tabular = classifyKbFile(input('table.md', `# 报表\n\n${mdTable(20)}`))
        expect(tabular.kind).toBe('tabular')
        const prose = classifyKbFile(
            input('note.md', '# 说明\n\n这是一段普通正文，讲流程引擎与任务系统。\n\n' + mdTable(3))
        )
        expect(prose.kind).toBe('text')
        expect(prose.mode).toBe('full')
    })

    it('代码围栏里的竖线不参与表格判定', () => {
        const code = ['# 代码笔记', '```sql', 'select a | b from t;', 'x | y | z', '```'].join('\n')
        expect(classifyKbFile(input('note.md', code)).kind).toBe('text')
    })
})

describe('知识库文件画像：超大文件降级', () => {
    it('超过大小阈值只索引元信息与章节大纲', () => {
        const body = Array.from({ length: 30 }, (_, i) => `## 第 ${i + 1} 章\n\n正文内容。`).join(
            '\n\n'
        )
        const inputData = input('big.md', body, { size: KB_PROFILE_CONFIG.metaOnlySize + 1 })
        const plan = planKbIndex(inputData)
        expect(plan.mode).toBe('meta')
        expect(plan.kind).toBe('huge')
        // 只留元信息块 + 一份大纲摘要，不逐段切块
        expect(plan.chunks.length).toBe(1)
        expect(plan.chunks[0].text).toContain('第 1 章')
        expect(plan.sections).toEqual([])
    })

    it('预估块数超阈值同样降级（大小未超也不全文入库）', () => {
        const content = '很长的段落。'.repeat(3000)
        const plan = planKbIndex(input('long.md', content), {
            ...KB_PROFILE_CONFIG,
            metaOnlyChunks: 10
        })
        expect(plan.mode).toBe('meta')
        expect(plan.kind).toBe('huge')
    })
})

describe('知识库文件画像：切分计划', () => {
    it('普通文本走全文索引：父段 + 正文块 + 元信息块', () => {
        const plan = planKbIndex(
            input('doc.md', '# 标题\n\n正文第一段。\n\n## 小节\n\n正文第二段。')
        )
        expect(plan.mode).toBe('full')
        expect(plan.kind).toBe('text')
        expect(plan.sections.length).toBeGreaterThan(0)
        expect(plan.chunks.length).toBeGreaterThan(0)
        expect(plan.chunks.every((chunk) => chunk.sectionIndex !== null)).toBe(true)
        expect(plan.metaChunk).toContain('index_mode: full')
    })

    it('表格摘要包含列名与行数（按字段名仍可检索）', () => {
        const plan = planKbIndex(input('data.csv', '姓名,金额,备注\n甲,100,测试\n乙,200,复核'))
        expect(plan.mode).toBe('meta')
        const summary = plan.chunks[0].text
        expect(summary).toContain('姓名')
        expect(summary).toContain('金额')
        expect(summary).toContain('2 行')
        // 摘要块不属于任何父段
        expect(plan.chunks[0].sectionIndex).toBeNull()
    })

    it('元信息块标注索引范围，说明正文未入库', () => {
        const plan = planKbIndex(input('data.csv', 'a,b\n1,2'))
        expect(plan.metaChunk).toContain('index_mode: meta')
        expect(plan.metaChunk).toContain('仅元信息与结构摘要')
        expect(plan.metaChunk).toContain('data.csv')
    })
})
