/**
 * 知识库工具文本输出（format）测试
 *
 * 针对「kb_search 只给文件名不给路径」「display=file 只有文件名没有内容」两个问题的修复：
 * 每条命中必须带绝对路径与定位信息（块序号 / 父段标题），file 粒度必须带代表块片段；
 * 智能检索未生效时必须显式说明「相关度只是候选集内归一化分」。
 */

import { describe, expect, it } from 'vitest'
import { kbGrep, kbSearch, kbStats } from '../src/main/tools/kb'

/** 构造一条命中的文本输出（format 只吃结构，不跑检索） */
function contentHit(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        file_path: 'C:\\Users\\me\\AppData\\Roaming\\CoreX\\data\\corex\\开发内容\\JdbcUtil.java',
        file_name: 'JdbcUtil.java',
        chunk_index: 3,
        section_title: '直连开发库',
        chunk_text: 'Class.forName("oracle.jdbc.OracleDriver")',
        score: 0.8,
        ...overrides
    }
}

describe('kb_search 文本输出', () => {
    it('每条命中带绝对路径 + 块序号 + 父段标题（AI 可直接 fs_read）', () => {
        const text = kbSearch.format?.({
            display: 'content',
            rerank: { enabled: true },
            hits: [contentHit({ relevance: 0.72 })]
        }) as string
        expect(text).toContain(
            'C:\\Users\\me\\AppData\\Roaming\\CoreX\\data\\corex\\开发内容\\JdbcUtil.java'
        )
        expect(text).toContain('块 #3')
        expect(text).toContain('§直连开发库')
        expect(text).toContain('相关度 0.80')
        expect(text).toContain('绝对置信 0.72')
        expect(text).toContain('oracle.jdbc.OracleDriver')
    })

    it('低绝对置信标注「可能误召回」', () => {
        const text = kbSearch.format?.({
            display: 'content',
            rerank: { enabled: true },
            hits: [contentHit({ relevance: 0.12 })]
        }) as string
        expect(text).toContain('低置信')
    })

    it('未使用智能检索时说明相关度只是候选集内归一化分', () => {
        const text = kbSearch.format?.({
            display: 'content',
            rerank: { enabled: false },
            hits: [contentHit()]
        }) as string
        expect(text).toContain('未使用智能检索')
        expect(text).toContain('只用于排序')
        // 降级时没有绝对置信分
        expect(text).not.toContain('绝对置信')
    })

    it('display=file 展示代表块片段（不再是只有文件名的空内容）', () => {
        const text = kbSearch.format?.({
            display: 'file',
            rerank: { enabled: true },
            hits: [
                {
                    file_path: '/root/README.md',
                    file_name: 'README.md',
                    chunk_index: 0,
                    preview: '用法：复制命令直接跑，改 SQL 就能用。',
                    score: 0.91,
                    relevance: 0.66
                }
            ]
        }) as string
        expect(text).toContain('/root/README.md')
        expect(text).toContain('文件级')
        expect(text).toContain('用法：复制命令直接跑')
    })

    it('返回条数超过 5 时全部输出（不再硬截断到 5 条）', () => {
        const hits = Array.from({ length: 8 }, (_, index) =>
            contentHit({ file_path: `/root/f${index}.md`, file_name: `f${index}.md` })
        )
        const text = kbSearch.format?.({ display: 'content', hits }) as string
        expect(text).toContain('/root/f0.md')
        expect(text).toContain('/root/f7.md')
    })

    it('长片段截断时提示用 file:// 读原文', () => {
        const text = kbSearch.format?.({
            display: 'content',
            hits: [contentHit({ chunk_text: 'x'.repeat(2000) })]
        }) as string
        expect(text).toContain('已截断')
        expect(text).toContain('file://')
    })

    it('无命中给出明确文案', () => {
        expect(kbSearch.format?.({ display: 'content', hits: [] })).toBe('知识库无相关命中')
    })
})

describe('kb_stats 文本输出', () => {
    it('透出知识库根目录 + 模型状态 + 可执行的恢复提示', () => {
        const text = kbStats.format?.({
            model_name: 'bge-small-zh-v1.5',
            dimension: 512,
            ready: true,
            file_root: 'C:\\Users\\me\\AppData\\Roaming\\CoreX\\data\\corex',
            file_total: 182,
            indexed: 180,
            stale: 1,
            not_indexed: 1,
            skipped: 0,
            vector_total: 4210,
            rewrite_model: { ready: true, enabled: false },
            rerank_model: { ready: true, enabled: false },
            retrieval_hint: '本地模型已就绪但「智能检索」开关处于关闭状态'
        }) as string
        expect(text).toContain('知识库根目录：C:\\Users\\me\\AppData\\Roaming\\CoreX\\data\\corex')
        expect(text).toContain('文件 182')
        expect(text).toContain('就绪但未启用')
        expect(text).toContain('提示：本地模型已就绪但')
    })

    it('透出索引占用与原文体积（两个口径分开）', () => {
        const text = kbStats.format?.({
            file_total: 3,
            index_bytes: 24 * 1024 * 1024,
            vector_bytes: 20 * 1024 * 1024,
            text_bytes: 4 * 1024 * 1024,
            source_bytes: 2 * 1024 * 1024 * 1024
        }) as string
        expect(text).toContain('索引占用 24.0 MB（向量 20.0 MB + 文本 4.0 MB）')
        expect(text).toContain('原文体积 2.00 GB')
    })
})

describe('kb_grep 文本输出', () => {
    it('命中带绝对路径 + 行号 + 行内容，并给出扫描统计', () => {
        const text = kbGrep.format?.({
            query: 'better_sqlite3',
            file_count: 1,
            match_count: 2,
            scanned_files: 12,
            took_ms: 34,
            files: [
                {
                    file_path: '/root/CLAUDE.md',
                    match_count: 2,
                    lines: [
                        { line: 7, text: 'better_sqlite3 是原生模块，必须按运行时 ABI 编译' },
                        { line: 42, text: '打包前必须 npm run rebuild:electron' }
                    ]
                }
            ]
        }) as string
        expect(text).toContain('原文命中 2 处 / 1 个文件')
        expect(text).toContain('扫描 12 文件')
        expect(text).toContain('/root/CLAUDE.md（2 处命中）')
        expect(text).toContain('7: better_sqlite3 是原生模块')
        expect(text).toContain('42: 打包前必须')
    })

    it('单文件命中行过多时只列前 3 行并提示剩余数量', () => {
        const lines = Array.from({ length: 9 }, (_, index) => ({
            line: index + 1,
            text: 'hit'
        }))
        const text = kbGrep.format?.({
            query: 'hit',
            file_count: 1,
            match_count: 9,
            files: [{ file_path: '/root/a.md', match_count: 9, lines }]
        }) as string
        expect(text).toContain('1: hit')
        expect(text).toContain('3: hit')
        expect(text).not.toContain('4: hit')
        expect(text).toContain('另有 6 行命中')
    })

    it('无命中时给出明确文案并说明超限文件', () => {
        const text = kbGrep.format?.({
            query: '不存在的词',
            files: [],
            skipped_large: 2
        }) as string
        expect(text).toContain('未找到包含「不存在的词」的原文')
        expect(text).toContain('2 个超 4MB 文件未参与匹配')
    })

    it('结果被截断时提示缩小范围', () => {
        const text = kbGrep.format?.({
            query: 'a',
            file_count: 300,
            match_count: 900,
            truncated: true,
            files: [{ file_path: '/root/a.md', match_count: 3, lines: [] }]
        }) as string
        expect(text).toContain('结果已达上限')
    })
})
