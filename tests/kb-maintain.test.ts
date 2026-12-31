/**
 * 知识库自动维护服务单元测试
 *
 * 覆盖：未索引文本自动向量化 / 已索引未修改不重复处理 / 文件修改后重建索引 /
 * 文档自动转换（xlsx → md）与产物同轮自动向量化 / 源文档修改后重新转换 /
 * 已删除文件残留索引与转换关联清理 / 进度事件推送。
 * 嵌入引擎与设置均 mock，隔离模型推理与真实设置文件。
 */

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    renameSync,
    rmSync,
    utimesSync,
    writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import * as XLSX from 'xlsx'
import {
    closeDatabaseConnection,
    getNativeDatabase,
    initializeDatabaseConnection
} from '../src/main/database/drizzle'
import { runMigrations } from '../src/main/database/drizzle/migrations'
import { runKbMaintenance, subscribeKbMaintenance } from '../src/main/services/kb-maintain.service'
import {
    cleanOrphanedKb,
    getKbStats,
    scanKb,
    searchKb,
    vectorizeFiles
} from '../src/main/services/kb.service'
import { listDocLinks } from '../src/main/services/doc-convert.service'
import type { KbMaintainEvent } from '../src/shared/types'

/** 临时文件根目录（文件管理根）—— beforeEach 时创建，供 mock 运行时读取 */
const hoisted = vi.hoisted(() => ({ root: '' }))

/** mock 设置服务：文件根指向临时目录，自动维护开关恒为开启 */
vi.mock('../src/main/services/settings.service', () => ({
    getFileRoot: () => hoisted.root,
    getSettings: () => ({ kbAutoMaintain: true })
}))

/** mock 嵌入引擎：返回 4 维固定向量，隔离真实 ONNX 模型 */
vi.mock('../src/main/services/kb-embedder', () => ({
    embed: async (_text: string) => new Float32Array([0.62, 0.5, 0.5, 0.31]),
    // 批量嵌入（v3.0 向量化走子进程路径，mock 逐条返回同向量）
    batchEmbed: async (_texts: string[]) =>
        Array.from({ length: _texts.length }, () => new Float32Array([0.62, 0.5, 0.5, 0.31])),
    getModelInfo: () => ({
        model_name: 'mock-bge',
        dimension: 4,
        ready: true,
        model_path: hoisted.root
    })
}))

/** 迁移 SQL 目录 */
const migrationsDir = join(__dirname, '../src/main/database/drizzle/migrations')

/**
 * 写一个测试文本文件
 *
 * @param rel 相对路径
 * @param content 文件内容
 * @returns 文件绝对路径
 */
function writeFile(rel: string, content: string): string {
    const abs = join(hoisted.root, rel)
    mkdirSync(join(abs, '..'), { recursive: true })
    writeFileSync(abs, content, 'utf-8')
    return abs
}

/**
 * 写一个测试 xlsx 文件（用 xlsx 库真实生成，走完整转换链路）
 *
 * @param rel 相对路径
 * @param rows 二维数组（首行表头）
 * @returns 文件绝对路径
 */
function writeXlsx(rel: string, rows: unknown[][]): string {
    const abs = join(hoisted.root, rel)
    mkdirSync(join(abs, '..'), { recursive: true })
    const ws = XLSX.utils.aoa_to_sheet(rows)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1')
    XLSX.writeFile(wb, abs)
    return abs
}

/**
 * 把文件修改时间拨到过去，确保 mtime 与写入时不同（触发过期 / 需重新转换）
 *
 * @param path 文件绝对路径
 */
function ageFile(path: string): void {
    const past = new Date(Date.now() - 5000)
    utimesSync(path, past, past)
}

beforeEach(() => {
    hoisted.root = mkdtempSync(join(tmpdir(), 'corex-kb-auto-test-'))
    initializeDatabaseConnection(':memory:')
    runMigrations(getNativeDatabase(), migrationsDir)
})

afterEach(() => {
    closeDatabaseConnection()
    if (hoisted.root) {
        rmSync(hoisted.root, { recursive: true, force: true })
        hoisted.root = ''
    }
})

describe('知识库自动维护：向量化', () => {
    it('未索引文本文件被自动向量化', async () => {
        writeFile('note.md', '这是一篇用于自动维护的测试文档。')
        writeFile('readme.txt', 'hello world')
        await runKbMaintenance()
        const files = await scanKb()
        expect(files.every((file) => file.status === 'indexed')).toBe(true)
        const stats = await getKbStats()
        expect(stats.indexed).toBe(2)
        expect(stats.not_indexed).toBe(0)
    })

    it('已索引且未修改的文件不重复向量化，且无任务时静默不弹进度', async () => {
        writeFile('a.md', '内容 A')
        await runKbMaintenance()
        const events: KbMaintainEvent[] = []
        const unsub = subscribeKbMaintenance((event) => events.push(event))
        await runKbMaintenance()
        unsub()
        // 无事可做时整轮静默：不广播任何进度事件（避免每次启动都弹右下角进度条）
        expect(events).toEqual([])
    })

    it('文件被修改后自动重建索引', async () => {
        const path = writeFile('b.md', '第一版内容')
        await runKbMaintenance()
        // 修改内容并把 mtime 拨到过去，模拟文件被改动
        writeFileSync(path, '第二版内容，包含新增的语义。', 'utf-8')
        ageFile(path)
        const files = await scanKb()
        expect(files.find((file) => file.path === path)?.status).toBe('stale')
        await runKbMaintenance()
        const after = await scanKb()
        expect(after.find((file) => file.path === path)?.status).toBe('indexed')
    })

    it('超大文件只索引元信息（读头部生成摘要），不再标记跳过', async () => {
        // 超过「仅元信息」阈值（512KB）的 md：只建元信息 + 章节大纲，正文不入库
        const body = Array.from(
            { length: 40 },
            (_, i) => `## 第 ${i + 1} 章\n\n${'正文。'.repeat(2000)}`
        )
        const path = writeFile('big.md', body.join('\n\n'))
        await runKbMaintenance()
        const files = await scanKb()
        const big = files.find((file) => file.path === path)
        expect(big?.status).toBe('indexed')
        expect(big?.index_mode).toBe('meta')
        // 元信息块 + 1 份大纲摘要（不逐段切块）
        expect(big?.chunk_count).toBeLessThanOrEqual(1)
        // 没有文件被标成跳过
        expect((await getKbStats()).skipped).toBe(0)
        // 下次维护视为已处理（与已索引文件一样）：静默无进度事件
        const events: KbMaintainEvent[] = []
        const unsub = subscribeKbMaintenance((event) => events.push(event))
        await runKbMaintenance()
        unsub()
        expect(events).toEqual([])
    })

    it('超大文件被改写后按当前规则重新向量化（仍为仅元信息）', async () => {
        const body = Array.from(
            { length: 40 },
            (_, i) => `## 章节 ${i + 1}\n\n${'内容。'.repeat(2000)}`
        )
        const path = writeFile('resize.md', body.join('\n\n'))
        await runKbMaintenance()
        expect((await scanKb()).find((file) => file.path === path)?.index_mode).toBe('meta')
        // 改写为小文件并拨旧 mtime，模拟文件被重写
        writeFileSync(path, '缩小后的正文内容，可正常全文向量化。', 'utf-8')
        ageFile(path)
        await runKbMaintenance()
        const after = await scanKb()
        expect(after.find((file) => file.path === path)?.status).toBe('indexed')
        expect(after.find((file) => file.path === path)?.index_mode).toBe('full')
    })
})

describe('知识库自动维护：文档转换', () => {
    it('可转换文档自动转为 Markdown 并同轮向量化产物', async () => {
        const xlsxPath = writeXlsx('report.xlsx', [
            ['姓名', '部门', '绩效'],
            ['张三', '研发', '优秀'],
            ['李四', '市场', '良好']
        ])
        await runKbMaintenance()
        // 产物 md 已生成且包含表格内容
        const mdPath = xlsxPath.replace(/\.xlsx$/, '.md')
        expect(existsSync(mdPath)).toBe(true)
        const mdContent = readFileSync(mdPath, 'utf-8')
        expect(mdContent).toContain('姓名')
        expect(mdContent).toContain('张三')
        // 关联记录已写入并记录源文档修改时间
        const links = await listDocLinks()
        expect(links.length).toBe(1)
        expect(links[0].source_path).toBe(xlsxPath)
        expect(links[0].source_mtime).not.toBe('')
        // 产物 md 在当轮被自动向量化
        const files = await scanKb()
        expect(files.find((file) => file.path === mdPath)?.status).toBe('indexed')
    })

    it('源文档被修改后自动重新转换', async () => {
        const xlsxPath = writeXlsx('report2.xlsx', [
            ['标题', '数值'],
            ['第一版', 1]
        ])
        await runKbMaintenance()
        const mdPath = xlsxPath.replace(/\.xlsx$/, '.md')
        const firstMd = readFileSync(mdPath, 'utf-8')
        // 改写源文档（内容 + mtime），模拟文档被重新编辑
        writeXlsx('report2.xlsx', [
            ['标题', '数值'],
            ['第二版', 2]
        ])
        ageFile(xlsxPath)
        await runKbMaintenance()
        const secondMd = readFileSync(mdPath, 'utf-8')
        expect(secondMd).toContain('第二版')
        expect(secondMd).not.toBe(firstMd)
    })

    it('已转换且未修改的文档不重复转换，且无任务时静默不弹进度', async () => {
        writeXlsx('stable.xlsx', [
            ['标题', '数值'],
            ['稳定版', 1]
        ])
        await runKbMaintenance()
        const linksAfterFirst = await listDocLinks()
        expect(linksAfterFirst.length).toBe(1)
        const events: KbMaintainEvent[] = []
        const unsub = subscribeKbMaintenance((event) => events.push(event))
        await runKbMaintenance()
        unsub()
        // 无事可做时整轮静默：不广播任何进度事件
        expect(events).toEqual([])
        const linksAfterSecond = await listDocLinks()
        expect(linksAfterSecond.length).toBe(1)
    })
})

describe('知识库自动维护：清理孤儿记录', () => {
    it('删除文件后自动清理残留向量索引', async () => {
        const path = writeFile('gone.md', '将被删除的文档')
        await runKbMaintenance()
        expect((await scanKb()).find((file) => file.path === path)?.status).toBe('indexed')
        rmSync(path)
        await runKbMaintenance()
        const stats = await getKbStats()
        expect(stats.vector_total).toBe(0)
        expect(stats.file_total).toBe(0)
        expect(getNativeDatabase().prepare('SELECT * FROM kb_fts').all()).toHaveLength(0)
    })

    it('删除源文档后自动清理转换关联，并联动删除产物 md', async () => {
        const xlsxPath = writeXlsx('link.xlsx', [
            ['a', 'b'],
            [1, 2]
        ])
        await runKbMaintenance()
        const mdPath = xlsxPath.replace(/\.xlsx$/, '.md')
        expect((await listDocLinks()).length).toBe(1)
        expect(existsSync(mdPath)).toBe(true)
        rmSync(xlsxPath)
        await runKbMaintenance()
        expect((await listDocLinks()).length).toBe(0)
        expect(existsSync(mdPath)).toBe(false)
    })

    it('产物 md 被删除后自动重新转换', async () => {
        const xlsxPath = writeXlsx('md-gone.xlsx', [
            ['a', 'b'],
            [1, 2]
        ])
        await runKbMaintenance()
        const mdPath = xlsxPath.replace(/\.xlsx$/, '.md')
        expect((await listDocLinks()).length).toBe(1)
        // 删除产物 md：源文档应标记为需重新转换，下一轮维护自动重建产物
        rmSync(mdPath)
        expect(existsSync(mdPath)).toBe(false)
        await runKbMaintenance()
        expect((await listDocLinks()).length).toBe(1)
        expect(existsSync(mdPath)).toBe(true)
    })

    it('源文档重命名后产物跟随改名', async () => {
        const xlsxPath = writeXlsx('rename-a.xlsx', [
            ['a', 'b'],
            [1, 2]
        ])
        await runKbMaintenance()
        const oldMd = xlsxPath.replace(/\.xlsx$/, '.md')
        expect(existsSync(oldMd)).toBe(true)
        // 真重命名（保留内容与 mtime），下一轮维护跟随改名
        const newXlsx = xlsxPath.replace('rename-a', 'rename-b')
        renameSync(xlsxPath, newXlsx)
        await runKbMaintenance()
        const newMd = newXlsx.replace(/\.xlsx$/, '.md')
        expect(existsSync(oldMd)).toBe(false)
        expect(existsSync(newMd)).toBe(true)
        const links = await listDocLinks()
        expect(links[0].source_path).toBe(newXlsx)
        expect(links[0].md_path).toBe(newMd)
    })
})

describe('知识库手动清理失效索引', () => {
    it('清除缺失路径的各类索引及缓存，保留其他目录中同名的原文和索引', async () => {
        const removed = writeFile('removed/审批.md', '# 审批\n\n合同审批流程。')
        const retained = writeFile('retained/审批.md', '# 审批\n\n合同审批指南。')
        const residual = join(hoisted.root, '只剩全文索引.md')
        const native = getNativeDatabase()
        await vectorizeFiles([removed, retained])
        native
            .prepare('INSERT INTO kb_fts (file_path, chunk_index, chunk_text) VALUES (?, 0, ?)')
            .run(residual, '已删除文件残留的合同审批全文索引')
        native
            .prepare('INSERT INTO kb_files (file_path, file_name, status) VALUES (?, ?, ?)')
            .run(join(hoisted.root, '只剩状态.md'), '只剩状态.md', 'skipped')

        const tables = ['kb_files', 'kb_vectors', 'kb_chunks', 'kb_sections', 'kb_fts']
        const count = (table: string, path: string): number =>
            (
                native
                    .prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE file_path = ?`)
                    .get(path) as { total: number }
            ).total
        const retainedCounts = tables.map((table) => count(table, retained))
        expect(tables.every((table) => count(table, removed) > 0)).toBe(true)
        expect(retainedCounts.every((total) => total > 0)).toBe(true)
        const search = (): ReturnType<typeof searchKb> =>
            searchKb('合同审批', 10, 'hybrid', 'file', { rewrite: false, rerank: false })
        expect((await search()).hits.map((hit) => hit.file_path)).toContain(removed)
        expect((await search()).cache?.hit).toBe(true)
        expect(native.prepare('SELECT cache_key FROM kb_semantic_cache').all()).not.toHaveLength(0)

        rmSync(removed)
        expect(await cleanOrphanedKb()).toBe(3)

        for (const [index, table] of tables.entries()) {
            expect(count(table, removed)).toBe(0)
            expect(count(table, retained)).toBe(retainedCounts[index])
        }
        expect(count('kb_fts', residual)).toBe(0)
        expect(count('kb_files', join(hoisted.root, '只剩状态.md'))).toBe(0)
        expect(native.prepare('SELECT cache_key FROM kb_search_cache').all()).toHaveLength(0)
        expect(native.prepare('SELECT cache_key FROM kb_semantic_cache').all()).toHaveLength(0)
        expect((await search()).hits.map((hit) => hit.file_path)).toEqual([retained])
        expect(readFileSync(retained, 'utf-8')).toContain('合同审批指南')
        expect(await cleanOrphanedKb()).toBe(0)
    })

    it('工作空间无法访问时停止清理并保留索引', async () => {
        const path = writeFile('保留.md', '# 文档\n\n索引需要保留。')
        await vectorizeFiles([path])
        const native = getNativeDatabase()
        const getIndexed = (): unknown[] => native.prepare('SELECT * FROM kb_files').all()
        const indexed = getIndexed()
        expect(indexed).toHaveLength(1)
        rmSync(hoisted.root, { recursive: true })

        await expect(cleanOrphanedKb()).rejects.toMatchObject({ code: 'ENOENT' })
        expect(getIndexed()).toEqual(indexed)
    })
})

describe('知识库自动维护：进度事件', () => {
    it('维护过程推送阶段进度与结束汇总事件', async () => {
        writeXlsx('progress1.xlsx', [
            ['x', 'y'],
            [1, 2]
        ])
        writeFile('progress2.md', '进度测试文档内容')
        const events: KbMaintainEvent[] = []
        const unsub = subscribeKbMaintenance((event) => events.push(event))
        await runKbMaintenance()
        unsub()
        // 开头为 running=true，结尾为 running=false 汇总
        expect(events.length).toBeGreaterThan(0)
        expect(events[0]?.running).toBe(true)
        const end = events[events.length - 1]
        expect(end?.running).toBe(false)
        expect(end?.result?.converted).toBe(1)
        expect(end?.result?.vectorized).toBeGreaterThan(0)
        // 中途存在 convert / vectorize 两个阶段的进度事件
        const phases = new Set(
            events.filter((event) => event.running && event.phase).map((event) => event.phase)
        )
        expect(phases.has('convert')).toBe(true)
        expect(phases.has('vectorize')).toBe(true)
    })
})
