/**
 * 知识库文件内容匹配（类 IDE Find in Files）单元测试
 *
 * 覆盖：子串匹配 / 大小写 / 正则 / 全词 / 仅文件名 / 命中区间 / 单文件截断 /
 * 超大文件跳过 / 非文本过滤 / 参数校验。文件根目录 mock 到临时目录，零外部依赖。
 */

import { describe, expect, it, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { Worker } from 'node:worker_threads'
import type { WorkerOptions } from 'node:worker_threads'
import { build } from 'vite'
import { grepKbFiles } from '../src/main/services/kb-grep.service'
import { encodeFileText } from '../src/main/services/file-encoding'

/** 临时目录与真实工作线程，避免访问用户文件和原生数据库。 */
const hoisted = vi.hoisted(() => ({ root: '', workerPath: '', workers: [] as Worker[] }))

/** Vitest 不处理 electron-vite 的导入查询，仅替换入口定位，仍启动真实工作线程。 */
vi.mock('../src/main/services/kb-grep.worker?nodeWorker', () => ({
    default: (options: WorkerOptions): Worker => {
        const worker = new Worker(hoisted.workerPath, options)
        hoisted.workers.push(worker)
        return worker
    }
}))

let workerDir = ''

beforeAll(async () => {
    workerDir = mkdtempSync(join(tmpdir(), 'corex-grep-worker-'))
    hoisted.workerPath = join(workerDir, 'kb-grep-worker.cjs')
    await build({
        configFile: false,
        logLevel: 'silent',
        build: {
            outDir: workerDir,
            emptyOutDir: false,
            rollupOptions: {
                input: resolve('src/main/services/kb-grep.worker.ts'),
                external: ['node:worker_threads'],
                output: { format: 'cjs', entryFileNames: 'kb-grep-worker.cjs' }
            }
        }
    })
})

afterAll(() => {
    rmSync(workerDir, { recursive: true, force: true })
})

/** mock 文件根目录：指向临时目录 */
vi.mock('../src/main/services/settings.service', () => ({
    getFileRoot: () => hoisted.root
}))

describe('grepKbFiles 文件内容匹配', () => {
    let root = ''

    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), 'corex-grep-'))
        hoisted.root = root
    })

    afterEach(async () => {
        const workers = hoisted.workers.splice(0)
        const threadIds = workers.map((worker) => worker.threadId)
        // 即使断言失败也回收线程，避免回归测试本身留下一颗占满 CPU 的正则。
        await Promise.all(workers.map((worker) => worker.terminate()))
        rmSync(root, { recursive: true, force: true })
        hoisted.root = ''
        expect(threadIds.every((id) => id === -1)).toBe(true)
    })

    it('子串匹配忽略大小写，返回行号与命中区间', async () => {
        writeFileSync(join(root, 'a.md'), '# 标题\n\nVector 检索很好用\n第二行没有\n')
        const result = await grepKbFiles({ query: 'vector' })
        expect(result.file_count).toBe(1)
        expect(result.match_count).toBe(1)
        const file = result.files[0]
        expect(file.name).toBe('a.md')
        expect(file.matches[0].line).toBe(3)
        expect(file.matches[0].text).toBe('Vector 检索很好用')
        expect(file.matches[0].spans).toEqual([{ start: 0, end: 6 }])
        expect(result.scanned_bytes).toBeGreaterThan(0)
    })

    it('区分大小写时只命中大小写一致的文本', async () => {
        writeFileSync(join(root, 'a.md'), 'Vector\nvector\n')
        const insensitive = await grepKbFiles({ query: 'vector' })
        expect(insensitive.match_count).toBe(2)
        const sensitive = await grepKbFiles({ query: 'vector', caseSensitive: true })
        expect(sensitive.match_count).toBe(1)
        expect(sensitive.files[0].matches[0].line).toBe(2)
    })

    it('正则模式按表达式匹配', async () => {
        writeFileSync(join(root, 'a.txt'), '订单号 Q1058\n订单号 ABC\n')
        const result = await grepKbFiles({ query: 'Q\\d{4}', useRegex: true })
        expect(result.match_count).toBe(1)
        const line = result.files[0].matches[0]
        expect(line.line).toBe(1)
        expect(line.text.slice(line.spans[0].start, line.spans[0].end)).toBe('Q1058')
    })

    it('正则非法时抛出可读错误', async () => {
        writeFileSync(join(root, 'a.txt'), 'x')
        await expect(grepKbFiles({ query: '(', useRegex: true })).rejects.toThrow('正则表达式无效')
    })

    it('全词模式不命中单词内部片段', async () => {
        writeFileSync(join(root, 'a.ts'), 'const foobar = 1\nconst foo = 2\n')
        const substring = await grepKbFiles({ query: 'foo' })
        expect(substring.match_count).toBe(2)
        const wholeWord = await grepKbFiles({ query: 'foo', wholeWord: true })
        expect(wholeWord.match_count).toBe(1)
        expect(wholeWord.files[0].matches[0].line).toBe(2)
    })

    it('仅文件名模式只匹配路径，不读文件内容', async () => {
        writeFileSync(join(root, 'report.md'), 'needle 在正文里\n')
        const byContent = await grepKbFiles({ query: 'needle' })
        expect(byContent.file_count).toBe(1)
        const byName = await grepKbFiles({ query: 'needle', fileNameOnly: true })
        expect(byName.file_count).toBe(0)
        const nameHit = await grepKbFiles({ query: 'report', fileNameOnly: true })
        expect(nameHit.file_count).toBe(1)
        expect(nameHit.files[0].matches).toEqual([])
        expect(nameHit.files[0].match_count).toBe(1)
        expect(nameHit.files[0].truncated).toBe(false)
    })

    it('单文件命中行超过上限时截断并标记', async () => {
        const lines = Array.from({ length: 40 }, (_, index) => `第${index + 1}行 hit`)
        writeFileSync(join(root, 'many.md'), lines.join('\n'))
        const result = await grepKbFiles({ query: 'hit' })
        expect(result.match_count).toBe(40)
        const file = result.files[0]
        expect(file.matches.length).toBe(30)
        expect(file.truncated).toBe(true)
    })

    it('超过单文件大小上限的文件被跳过并计数', async () => {
        writeFileSync(join(root, 'big.md'), Buffer.alloc(4 * 1024 * 1024 + 1, 0x61))
        writeFileSync(join(root, 'small.md'), 'hit\n')
        const result = await grepKbFiles({ query: 'hit' })
        expect(result.skipped_large).toBe(1)
        expect(result.file_count).toBe(1)
        expect(result.files[0].name).toBe('small.md')
    })

    it('递归子目录并返回正斜杠相对路径，非文本文件不参与', async () => {
        mkdirSync(join(root, '子目录'))
        writeFileSync(join(root, '子目录', 'deep.md'), '关键字 deep\n')
        writeFileSync(join(root, 'table.xlsx'), '关键字 deep\n')
        const result = await grepKbFiles({ query: '关键字' })
        expect(result.file_count).toBe(1)
        expect(result.files[0].relative).toBe('子目录/deep.md')
    })

    it.each([
        ['^needle', [2, 4]],
        ['needle$', [3, 4]],
        ['^needle$', [4]],
        ['(?<![\\s\\S])needle', [2, 4]],
        ['needle(?![\\s\\S])', [3, 4]]
    ])('正则 %s 按每行边界匹配，兼容 CRLF', async (query, expected) => {
        writeFileSync(
            join(root, 'anchors.md'),
            'header\r\nneedle first\r\nmiddle needle\r\nneedle\r\nfooter'
        )
        const result = await grepKbFiles({ query, useRegex: true })
        expect(result.files[0].matches.map((line) => line.line)).toEqual(expected)
        for (const line of result.files[0].matches) {
            expect(line.text.slice(line.spans[0].start, line.spans[0].end)).toBe('needle')
        }
    })

    it.each(['first\\nsecond', 'first\\s+second', 'first[\\s\\S]+second'])(
        '正则 %s 不跨行匹配',
        async (query) => {
            writeFileSync(join(root, 'lines.md'), 'first\nsecond')
            const result = await grepKbFiles({ query, useRegex: true })
            expect(result.files).toEqual([])
            expect(result.match_count).toBe(0)
        }
    )

    it('emoji 上的零宽正则及时结束，零宽与普通匹配混合时仍能找全', async () => {
        writeFileSync(join(root, 'emoji.md'), '😀😀needle\nneedle😀')
        const zero = await grepKbFiles({ query: '(?=.)', useRegex: true })
        expect(zero.match_count).toBe(0)
        const mixed = await grepKbFiles({ query: '(?=😀)|needle', useRegex: true })
        expect(mixed.files[0].matches.map((line) => line.spans)).toEqual([
            [{ start: 4, end: 10 }],
            [{ start: 0, end: 6 }]
        ])
        const emoji = await grepKbFiles({ query: '😀', useRegex: true })
        expect(emoji.files[0].matches[0].spans).toEqual([
            { start: 0, end: 2 },
            { start: 2, end: 4 }
        ])
    })

    it('灾难性回溯可终止，主线程仍响应且后续字面和正则请求可用', async () => {
        writeFileSync(join(root, 'backtrack.txt'), `${'a'.repeat(100000)}!`)
        let ticks = 0
        const heartbeat = setInterval(() => ticks++, 20)
        const startedAt = Date.now()
        try {
            await expect(grepKbFiles({ query: '^(a+)+$', useRegex: true })).rejects.toThrow(
                '正则匹配超时'
            )
        } finally {
            clearInterval(heartbeat)
        }
        expect(Date.now() - startedAt).toBeLessThan(6000)
        expect(ticks).toBeGreaterThan(2)
        expect(hoisted.workers.at(-1)?.threadId).toBe(-1)
        expect((await grepKbFiles({ query: '!' })).match_count).toBe(1)
        expect((await grepKbFiles({ query: '!$', useRegex: true })).match_count).toBe(1)
    }, 10000)

    it('文件名正则同样受超时保护，下一次文件名查询可用', async () => {
        writeFileSync(join(root, `${'a'.repeat(100)}!.md`), '正文不读取')
        await expect(
            grepKbFiles({ query: '^(a+)+$', useRegex: true, fileNameOnly: true })
        ).rejects.toThrow('正则匹配超时')
        const result = await grepKbFiles({ query: '\\.md$', useRegex: true, fileNameOnly: true })
        expect(result.file_count).toBe(1)
        expect(result.scanned_bytes).toBe(0)
        expect(result.files[0].matches).toEqual([])
    }, 10000)

    it('空目录中的非法正则也立即报错并回收线程', async () => {
        await expect(grepKbFiles({ query: '[', useRegex: true })).rejects.toThrow('正则表达式无效')
    })

    it('字面及全词查询不创建工作线程，并正确转义正则元字符', async () => {
        writeFileSync(join(root, 'literal.md'), 'prefixa+b\na+b\n(a+)+$')
        expect((await grepKbFiles({ query: '(a+)+$' })).match_count).toBe(1)
        const result = await grepKbFiles({ query: 'a+b', wholeWord: true })
        expect(result.files[0].matches.map((line) => line.line)).toEqual([2])
        expect(hoisted.workers).toHaveLength(0)
    })

    it.each([false, true])(
        '长行首个命中可见且 span 与展示文本对齐，正则模式=%s',
        async (useRegex) => {
            writeFileSync(join(root, 'long.md'), `${'x'.repeat(1200)}needle${'y'.repeat(500)}`)
            const result = await grepKbFiles({ query: 'needle', useRegex })
            const line = result.files[0].matches[0]
            expect(line.text.length).toBeLessThanOrEqual(400)
            expect(line.text.startsWith('…')).toBe(true)
            expect(line.text.endsWith('…')).toBe(true)
            expect(line.text.slice(line.spans[0].start, line.spans[0].end)).toBe('needle')
        }
    )

    it('单行重复命中只展示前十段，行数统计不随 span 数增长', async () => {
        writeFileSync(join(root, 'spans.md'), 'hit '.repeat(20))
        for (const useRegex of [false, true]) {
            const result = await grepKbFiles({ query: 'hit', useRegex })
            expect(result.match_count).toBe(1)
            expect(result.files[0].matches[0].spans).toHaveLength(10)
        }
    })

    it('正则结果保留实际命中行数与单文件展示截断标记', async () => {
        writeFileSync(join(root, 'many.md'), 'hit\n'.repeat(40))
        const result = await grepKbFiles({ query: '^hit$', useRegex: true })
        expect(result.match_count).toBe(40)
        expect(result.files[0].matches).toHaveLength(30)
        expect(result.files[0].truncated).toBe(true)
    })

    it('隐藏目录不参与，嵌套中文路径与多文件结果排序保持稳定', async () => {
        mkdirSync(join(root, '.hidden'))
        mkdirSync(join(root, '资料'))
        writeFileSync(join(root, '.hidden', 'hidden.md'), '命中')
        writeFileSync(join(root, '.corex-task'), '命中')
        writeFileSync(join(root, 'z.md'), '首行\n命中')
        writeFileSync(join(root, 'a.md'), '命中')
        writeFileSync(join(root, '资料', '笔记.md'), '首行\n命中')
        const result = await grepKbFiles({ query: '命中' })
        const paths = result.files.map((file) => file.path)
        expect(paths).toEqual([...paths].sort((a, b) => a.localeCompare(b)))
        expect(result.file_count).toBe(3)
        expect(result.files.find((file) => file.relative === '资料/笔记.md')?.matches[0].line).toBe(
            2
        )
    })

    it.each([
        ['gb18030', false],
        ['utf-16le', true],
        ['utf-8', true]
    ] as const)('复用原编码解码：%s，BOM=%s', async (encoding, bom) => {
        writeFileSync(
            join(root, 'encoding.md'),
            encodeFileText('标题\r\n中文关键字', encoding, bom)
        )
        const result = await grepKbFiles({ query: '^中文', useRegex: true })
        expect(result.files[0].matches[0]).toEqual({
            line: 2,
            text: '中文关键字',
            spans: [{ start: 0, end: 2 }]
        })
    })

    it('达到命中文件上限时标记结果截断', async () => {
        for (let index = 0; index < 201; index++) {
            writeFileSync(join(root, `${String(index).padStart(3, '0')}.md`), 'hit')
        }
        const result = await grepKbFiles({ query: 'hit' })
        expect(result.file_count).toBe(200)
        expect(result.scanned_files).toBe(200)
        expect(result.truncated).toBe(true)
    })

    it('空查询抛出可读错误', async () => {
        await expect(grepKbFiles({ query: '   ' })).rejects.toThrow('请输入要匹配的关键字')
    })
})
