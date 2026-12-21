/**
 * 知识库服务单元测试
 *
 * 覆盖：文本扫描（过滤非文本）/ 分块 / 手动向量化（mock 嵌入引擎）/
 * 语义检索 / 相似文件 / 清空 / 统计。嵌入引擎与文件根目录均 mock，隔离模型推理。
 */

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import {
    existsSync,
    mkdtempSync,
    mkdirSync,
    readFileSync,
    renameSync,
    rmSync,
    statSync,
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
import {
    clearKb,
    getKbOverview,
    getKbStats,
    rebuildKb,
    scanKb,
    searchKb,
    similarFiles,
    splitChunks,
    vectorizeFiles
} from '../src/main/services/kb.service'
import {
    detectSystemicFailure,
    listSkippedFiles,
    markVectorizeFailures,
    unskipFiles
} from '../src/main/services/kb-skip.service'
import {
    convertDocs,
    listDocLinks,
    rebuildStaleConversions,
    scanDocs,
    scanDocsPage
} from '../src/main/services/doc-convert.service'

/** 临时文件根目录（文件管理根）—— beforeEach 时创建，供 mock 运行时读取 */
const hoisted = vi.hoisted(() => ({
    root: '',
    embedError: '',
    /** 每次 batchEmbed 收到的批次（用于断言分批大小） */
    embedBatches: [] as string[][]
}))

/** mock 文件根目录：指向临时目录 */
vi.mock('../src/main/services/settings.service', () => ({
    getFileRoot: () => hoisted.root
}))

/** mock 嵌入引擎：返回 4 维固定向量，隔离真实 ONNX 模型（embedError 非空时模拟推理失败） */
vi.mock('../src/main/services/kb-embedder', () => ({
    embed: async (_text: string) => new Float32Array([0.62, 0.5, 0.5, 0.31]),
    // 批量嵌入（v3.0 向量化走子进程路径，mock 逐条返回同向量）
    batchEmbed: async (texts: string[]) => {
        if (hoisted.embedError) {
            throw new Error(hoisted.embedError)
        }
        hoisted.embedBatches.push(texts)
        return Array.from({ length: texts.length }, () => new Float32Array([0.62, 0.5, 0.5, 0.31]))
    },
    getModelInfo: () => ({
        model_name: 'mock-bge',
        dimension: 4,
        ready: true,
        model_path: hoisted.root
    })
}))

/** mock RAG 检索参数配置：返回默认值，隔离真实 settings.json 与 Electron 环境 */
vi.mock('../src/main/rag/config', () => {
    const DEFAULT = {
        rewriteTriggerLen: 10,
        rewriteOralThreshold: 25,
        rewriteSimilarityMin: 0.55,
        vectorSimilarityMin: 0.5,
        rrfK: 60,
        rrfTopN: 50,
        halfLifeDays: 30,
        weights: { model: 0.7, time: 0.2, click: 0.1 },
        clickCap: 0.8,
        rerankCandidates: 20,
        rerankTimeoutMs: 3000,
        relBand: 0.05,
        bandCap: 0.15,
        smartRetrievalEnabled: true,
        rewriteTimeoutMs: 3000,
        chunkSize: 400,
        chunkOverlap: 80,
        parentMaxLen: 4000,
        keywordQualityGate: 2,
        keywordBM25Quantile: 0.25,
        fuseWeights: { vector: 1.0, keyword: 0.85 },
        rewriteLazyThreshold: 10,
        timeFloor: 0.25,
        clickHalfLifeDays: 90,
        dwellPositiveMs: 10000,
        semanticCacheThreshold: 0.95,
        semanticCacheMax: 200,
        kwQueryStyle: 'both',
        cache: { ttlSeconds: 900, maxEntries: 2000 }
    }
    return {
        DEFAULT_KB_RETRIEVAL_CONFIG: DEFAULT,
        getKbRetrievalConfig: () => ({ ...DEFAULT }),
        setKbRetrievalConfig: (config: unknown) => config,
        fingerprintKbRetrievalConfig: () => 'test-fingerprint'
    }
})

/** mock 查询改写编排：不触发改写，直接按原查询检索 */
vi.mock('../src/main/rag/rewrite', () => ({
    rewriteQuery: async (query: string) => ({
        queries: [query],
        source: 'raw',
        model: null,
        took_ms: 0,
        validated: false,
        dropped: 0,
        vectors: new Map()
    }),
    isRewriteModelReady: () => false,
    getRewriteModelDir: () => '',
    REWRITE_MODEL_NAME: 'mock-rewrite',
    REWRITE_QUERY_WEIGHTS: [1.0, 0.85, 0.7]
}))

/** mock 重排模型：不可用（相关度因子降级为 RRF 分归一化兜底） */
vi.mock('../src/main/rag/rerank/model', () => ({
    isRerankModelReady: () => false,
    getRerankModelDir: () => '',
    RERANK_MODEL_NAME: 'mock-rerank',
    scorePairs: async () => []
}))

/** 迁移 SQL 目录 */
const migrationsDir = join(__dirname, '../src/main/database/drizzle/migrations')

/**
 * 写一个测试文本文件
 *
 * @param rel 相对路径
 * @param content 文件内容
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

/**
 * 读取文件当前修改时间（ISO 字符串，与扫描 / 跳过标记口径一致）
 *
 * @param path 文件绝对路径
 * @returns ISO 时间串
 */
function mtimeOf(path: string): string {
    return statSync(path).mtime.toISOString()
}

beforeEach(() => {
    hoisted.root = mkdtempSync(join(tmpdir(), 'corex-kb-test-'))
    hoisted.embedError = ''
    hoisted.embedBatches = []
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

describe('知识库分块', () => {
    it('按字符切分并保留重叠', () => {
        const text = 'a'.repeat(3000)
        const chunks = splitChunks(text, 1000, 200)
        expect(chunks.length).toBeGreaterThan(1)
        // 每块长度不超过目标大小
        for (const chunk of chunks) {
            expect(chunk.length).toBeLessThanOrEqual(1000)
        }
    })

    it('空文本返回空数组', () => {
        expect(splitChunks('')).toEqual([])
        expect(splitChunks('   \n  ')).toEqual([])
    })
})

describe('知识库扫描', () => {
    it('只返回文本文件，状态为未索引', async () => {
        writeFile('note.md', '这是一篇文档，用于测试向量化扫描。')
        writeFile('readme.txt', 'hello world')
        writeFile('image.png', 'not text')
        const files = await scanKb()
        expect(files.map((f) => f.name).sort()).toEqual(['note.md', 'readme.txt'])
        expect(files.every((f) => f.status === 'not_indexed')).toBe(true)
    })
})

describe('知识库向量化与检索', () => {
    it('向量化后状态变为已索引并产生向量块', async () => {
        const path = writeFile('doc.md', '流程引擎的节点与事件绑定。\n补充一段说明文字。')
        const result = await vectorizeFiles([path])
        expect(result.ok).toBe(1)
        expect(result.items[0].chunks).toBeGreaterThan(0)
        const after = await scanKb()
        expect(after.find((f) => f.path === path)?.status).toBe('indexed')
    })

    it('向量化后可语义检索命中该文件的片段', async () => {
        const path = writeFile('kb.md', '知识库存储向量与余弦相似度计算。')
        await vectorizeFiles([path])
        const result = await searchKb('向量检索', 5, 'semantic', 'content')
        expect(result.hits.length).toBeGreaterThan(0)
        expect(result.hits[0].file_path).toBe(path)
        // 命中集中至少一个正文块含关键词（元信息块可能并列返回）
        expect(
            result.hits.some((h) => (h as { chunk_text: string }).chunk_text.includes('向量'))
        ).toBe(true)
    })

    it('未向量化的文件相似检索抛出异常', async () => {
        const path = writeFile('other.md', '未向量化文件')
        await expect(similarFiles(path)).rejects.toThrow('尚未向量化')
    })

    it('文件级显示：语义检索按文件聚合返回文件级命中', async () => {
        const path = writeFile('semantic.md', '向量检索与语义相似度计算。')
        await vectorizeFiles([path])
        const result = await searchKb('向量语义', 5, 'semantic', 'file')
        expect(result.display).toBe('file')
        expect(result.hits.length).toBeGreaterThan(0)
        const first = result.hits[0] as { file_path: string; score: number }
        expect(first.file_path).toBe(path)
        expect(first.score).toBeGreaterThan(0)
    })

    it('混合检索返回带来源标记的命中（关键词路命中原文）', async () => {
        const path = writeFile('hybrid.md', 'SQLite 全文搜索 FTS5 支持中文分词与 BM25 打分。')
        await vectorizeFiles([path])
        // 查询含原文精确词 FTS5：关键词路命中正文块（rank 1），
        // 正文块融合分高于仅向量路命中的元信息块，必然排在首位
        const result = await searchKb('FTS5', 5, 'hybrid', 'content')
        expect(result.mode).toBe('hybrid')
        expect(result.hits.length).toBeGreaterThan(0)
        const first = result.hits[0] as {
            file_path: string
            chunk_text: string
            match_type?: string
        }
        expect(first.file_path).toBe(path)
        expect(first.chunk_text).toContain('FTS5')
        expect(first.match_type).toBeDefined()
    })

    it('关键词检索按原文精确命中内容片段', async () => {
        const path = writeFile('kw.md', 'SQLite FTS5 支持中文全文搜索与 BM25 打分。')
        await vectorizeFiles([path])
        // 纯关键词模式不依赖嵌入模型，命中原文含 FTS5 的块
        const result = await searchKb('FTS5', 5, 'keyword', 'content')
        expect(result.mode).toBe('keyword')
        expect(result.hits.length).toBeGreaterThan(0)
        const first = result.hits[0] as { file_path: string; chunk_text: string }
        expect(first.file_path).toBe(path)
        expect(first.chunk_text).toContain('FTS5')
    })

    it('关键词检索文件级显示按文件聚合', async () => {
        const path = writeFile('kwf.md', '关键词全文索引 FTS5 中文支持。')
        await vectorizeFiles([path])
        const result = await searchKb('FTS5', 5, 'keyword', 'file')
        expect(result.display).toBe('file')
        expect(result.hits.length).toBeGreaterThan(0)
        const first = result.hits[0] as { file_path: string }
        expect(first.file_path).toBe(path)
    })

    it('中文短关键词（2 字）可命中：trigram 回退 LIKE 扫描', async () => {
        const path = writeFile('zh-short.md', '今天天气很好，这是一个测试文档。')
        await vectorizeFiles([path])
        // trigram 对少于 3 字符的查询无法匹配，中文双字词需回退 LIKE 子串扫描
        const result = await searchKb('天气', 5, 'keyword', 'content')
        expect(result.hits.length).toBeGreaterThan(0)
        const first = result.hits[0] as { file_path: string; chunk_text: string }
        expect(first.file_path).toBe(path)
        expect(first.chunk_text).toContain('天气')
    })

    it('中文单字关键词可命中', async () => {
        const path = writeFile('zh-one.md', '项目管理的文档内容。')
        await vectorizeFiles([path])
        const result = await searchKb('项', 5, 'keyword', 'content')
        expect(result.hits.length).toBeGreaterThan(0)
        const first = result.hits[0] as { file_path: string; chunk_text: string }
        expect(first.file_path).toBe(path)
        expect(first.chunk_text).toContain('项')
    })

    it('中文短关键词文件级显示按文件聚合', async () => {
        const path = writeFile('zh-file.md', '项目管理计划文档。')
        await vectorizeFiles([path])
        const result = await searchKb('管理', 5, 'keyword', 'file')
        expect(result.display).toBe('file')
        expect(result.hits.length).toBeGreaterThan(0)
        const first = result.hits[0] as { file_path: string }
        expect(first.file_path).toBe(path)
    })

    it('混合检索中文短关键词可命中（关键词路回退 LIKE）', async () => {
        const path = writeFile('hybrid-zh.md', '这是一个测试文档，包含关键词检索逻辑。')
        await vectorizeFiles([path])
        const result = await searchKb('测试', 5, 'hybrid', 'content')
        expect(result.hits.length).toBeGreaterThan(0)
        const first = result.hits[0] as { file_path: string; chunk_text: string }
        expect(first.file_path).toBe(path)
        expect(first.chunk_text).toContain('测试')
    })

    it('中文短关键词经元信息锚点召回时返回正文块', async () => {
        const path = writeFile('客户资料.md', '正文内容。')
        await vectorizeFiles([path])
        // 2 字文件名「客户」只存在于元信息块，LIKE 回退命中后应替换为正文块展示
        const result = await searchKb('客户', 5, 'keyword', 'content')
        expect(result.hits.length).toBeGreaterThan(0)
        const first = result.hits[0] as {
            file_path: string
            chunk_index: number
            chunk_text: string
            meta_hit?: boolean
        }
        expect(first.file_path).toBe(path)
        expect(first.chunk_index).toBeGreaterThanOrEqual(0)
        expect(first.chunk_text).toContain('正文')
        expect(first.meta_hit).toBe(true)
    })

    it('LIKE 通配符按字面匹配：搜索百分号不命中普通内容', async () => {
        const path = writeFile('wild.md', '普通文档内容，没有特殊符号。')
        await vectorizeFiles([path])
        // 查询含 LIKE 通配符（%），必须转义为字面量，不得全表误匹配
        const result = await searchKb('%', 5, 'keyword', 'content')
        expect(result.hits.length).toBe(0)
        const other = await searchKb('符', 5, 'keyword', 'content')
        expect(other.hits.some((h) => (h as { file_path: string }).file_path === path)).toBe(true)
    })

    it('元信息块仅作检索锚点：按文件名关键词召回文件，结果返回正文块', async () => {
        const path = writeFile('recall-meta.md', '正文内容。')
        await vectorizeFiles([path])
        // 文件名 recall-meta 只存在于元信息 YAML 块中：关键词检索经元信息锚点召回该文件，
        // 但结果展示的是正文块（元信息不作为结果内容返回）
        const result = await searchKb('recall-meta', 5, 'keyword', 'content')
        expect(result.hits.length).toBeGreaterThan(0)
        const first = result.hits[0] as {
            file_path: string
            chunk_index: number
            chunk_text: string
            meta_hit?: boolean
        }
        expect(first.file_path).toBe(path)
        expect(first.chunk_index).toBeGreaterThanOrEqual(0)
        expect(first.chunk_text).toContain('正文')
        // 元信息锚点召回应带标记，便于前端展示来源
        expect(first.meta_hit).toBe(true)
    })

    it('文件级显示标记元信息召回来源', async () => {
        const path = writeFile('recall-file.md', '正文。')
        await vectorizeFiles([path])
        const result = await searchKb('recall-file', 5, 'keyword', 'file')
        expect(result.hits.length).toBeGreaterThan(0)
        const first = result.hits[0] as { file_path: string; meta_hit?: boolean }
        expect(first.file_path).toBe(path)
        expect(first.meta_hit).toBe(true)
    })
})

describe('知识库跳过标记', () => {
    it('跳过标记写入原因且重复标记幂等', async () => {
        const path = writeFile('big.md', '内容')
        markVectorizeFailures([{ path, name: 'big.md', size: 1024, mtime: '' }], '读取失败')
        const row = getNativeDatabase()
            .prepare('select status, skip_reason from kb_files where file_path = ?')
            .get(path) as { status: string; skip_reason: string }
        expect(row.status).toBe('skipped')
        expect(row.skip_reason).toContain('读取失败')
        // 重复标记幂等（覆盖更新而非报错）
        markVectorizeFailures([{ path, name: 'big.md', size: 2048, mtime: '' }], '再次失败')
        const again = getNativeDatabase()
            .prepare('select skip_reason from kb_files where file_path = ?')
            .get(path) as { skip_reason: string }
        expect(again.skip_reason).toContain('再次失败')
    })

    it('向量化失败的文件被标记为跳过，下次扫描不再待处理', async () => {
        const path = writeFile('bad.md', '这篇文档的嵌入会失败。')
        hoisted.embedError = '嵌入推理失败'
        const result = await vectorizeFiles([path])
        expect(result.failed).toBe(1)
        expect(result.items[0].ok).toBe(false)
        hoisted.embedError = ''
        // 状态标记为已跳过（自动维护据此不再重复处理），原因带回具体错误
        const skipped = await listSkippedFiles()
        expect(skipped.length).toBe(1)
        expect(skipped[0].reason).toContain('向量化失败')
        expect(skipped[0].reason).toContain('嵌入推理失败')
        const files = await scanKb()
        expect(files[0].status).toBe('skipped')
    })

    it('批量全部失败且原因一致时只报错不标记（系统性失败）', async () => {
        const paths = ['s1.md', 's2.md', 's3.md'].map((name) => writeFile(name, '内容'))
        hoisted.embedError = '嵌入模型缺失'
        const result = await vectorizeFiles(paths)
        expect(result.failed).toBe(3)
        hoisted.embedError = ''
        // 系统性故障不标记：模型修好后无需逐个恢复
        expect(await listSkippedFiles()).toEqual([])
        expect((await scanKb()).every((file) => file.status === 'not_indexed')).toBe(true)
    })

    it('取消跳过标记：指定文件只清该文件，不传清全部', async () => {
        const a = writeFile('uk-a.md', '内容 A')
        const b = writeFile('uk-b.md', '内容 B')
        markVectorizeFailures(
            [
                { path: a, name: 'uk-a.md', size: 10, mtime: mtimeOf(a) },
                { path: b, name: 'uk-b.md', size: 10, mtime: mtimeOf(b) }
            ],
            '测试失败'
        )
        expect(await unskipFiles([a])).toBe(1)
        expect((await listSkippedFiles()).length).toBe(1)
        expect(await unskipFiles()).toBe(1)
        expect(await listSkippedFiles()).toEqual([])
    })

    it('跳过标记随文件被修改自动失效（回到待处理重新评估）', async () => {
        const path = writeFile('stale-skip.md', '内容')
        markVectorizeFailures([{ path, name: 'stale-skip.md', size: 10, mtime: '' }], '失败')
        // 记录的是空 mtime，与磁盘不符 → 标记失效并删除
        expect(await listSkippedFiles()).toEqual([])
        const files = await scanKb()
        expect(files[0].status).toBe('not_indexed')
    })

    it('已跳过的文件不出现在概览列表，但仍计入统计', async () => {
        const good = writeFile('good.md', '正常文件内容。')
        const bad = writeFile('bad-one.md', '无法向量化的文件内容。')
        await vectorizeFiles([good])
        markVectorizeFailures(
            [{ path: bad, name: 'bad-one.md', size: 10, mtime: mtimeOf(bad) }],
            '读取失败'
        )
        const page = await getKbOverview({ offset: 0, limit: 10, refresh: true })
        // 列表与分页总数只含可参与检索 / 待处理的文件
        expect(page.total).toBe(1)
        expect(page.items.map((file) => file.path)).toEqual([good])
        expect(page.actionable_paths).toEqual([])
        // 统计仍如实反映跳过数量（否则会「跳过一批后文件凭空少了」）
        expect(page.stats.skipped).toBe(1)
        expect(page.stats.file_total).toBe(2)
    })

    it('系统性失败判定：数量不足 / 有成功 / 原因不一致均不判定', () => {
        const fail = (error: string): { ok: boolean; error: string } => ({ ok: false, error })
        expect(detectSystemicFailure([])).toBe('')
        // 少量失败按个别文件处理（照常标记跳过）
        expect(detectSystemicFailure([fail('x'), fail('x')])).toBe('')
        // 有成功文件说明不是系统性问题
        expect(detectSystemicFailure([fail('x'), fail('x'), { ok: true }])).toBe('')
        // 原因不一致说明是单文件问题
        expect(detectSystemicFailure([fail('a'), fail('b'), fail('a')])).toBe('')
        // 一批全部失败且原因一致 → 系统性失败
        expect(detectSystemicFailure([fail('a'), fail('a'), fail('a')])).toBe('a')
    })
})

describe('知识库概览分页', () => {
    it('按页返回文件并带回总数与全部待处理路径', async () => {
        writeFile('p1.md', '内容 1')
        writeFile('p2.md', '内容 2')
        writeFile('p3.md', '内容 3')
        const first = await getKbOverview({ offset: 0, limit: 2, refresh: true })
        expect(first.total).toBe(3)
        expect(first.items.length).toBe(2)
        expect(first.actionable_paths.length).toBe(3)
        expect(first.stats.file_total).toBe(3)
        expect(first.stats.not_indexed).toBe(3)
        // 第二页接着取剩余一条
        const second = await getKbOverview({ offset: 2, limit: 2 })
        expect(second.items.length).toBe(1)
        expect(second.items[0].path).toBe(join(hoisted.root, 'p3.md'))
    })

    it('已索引文件排在列表末尾（分页顺序与全量排序一致）', async () => {
        const indexed = writeFile('z-indexed.md', '已索引文件内容')
        writeFile('a-pending.md', '待处理文件内容')
        await vectorizeFiles([indexed])
        const page = await getKbOverview({ offset: 0, limit: 10, refresh: true })
        expect(page.items[0].path).toBe(join(hoisted.root, 'a-pending.md'))
        expect(page.items[1].path).toBe(indexed)
        // 已索引文件不参与「全选」
        expect(page.actionable_paths).toEqual([join(hoisted.root, 'a-pending.md')])
    })
})

describe('文档转换列表分页', () => {
    it('按页返回文档、待转换在前并带回全部待转换路径', async () => {
        const converted = writeXlsx('c1.xlsx', [['a'], [1]])
        writeXlsx('c2.xlsx', [['a'], [2]])
        await convertDocs([converted])
        const page = await scanDocsPage({ offset: 0, limit: 1 })
        expect(page.total).toBe(2)
        expect(page.items.length).toBe(1)
        // 未转换文档排在已转换之前
        expect(page.items[0].path).toBe(join(hoisted.root, 'c2.xlsx'))
        expect(page.actionable_paths).toEqual([join(hoisted.root, 'c2.xlsx')])
    })
})

describe('知识库向量化：分批嵌入与仅元信息', () => {
    it('表格数据只索引元信息与表结构摘要（正文不入库，按列名仍可检索）', async () => {
        const rows = Array.from({ length: 30 }, (_, index) => `甲${index},${index * 10}`)
        const path = writeFile('data.csv', ['姓名,金额', ...rows].join('\n'))
        const result = await vectorizeFiles([path])
        expect(result.ok).toBe(1)
        // 正文 30 行不再逐行切块，只留一份表结构摘要
        expect(result.items[0].chunks).toBe(1)
        const stats = await getKbStats()
        expect(stats.indexed).toBe(1)
        expect(stats.meta_only).toBe(1)
        // 元信息块 + 摘要块（全文索引下会是几十块）
        expect(stats.vector_total).toBeLessThanOrEqual(2)
        // 列名仍在索引里：按「金额」能召回该文件
        const hits = await searchKb('金额', 5, 'keyword', 'file')
        expect(hits.hits.length).toBeGreaterThan(0)
    })

    it('统计透出索引占用与原文体积（两个口径互不混淆）', async () => {
        const content = '这是一段用于校验索引占用统计的正文内容。'.repeat(40)
        const path = writeFile('size.md', content)
        const before = await getKbStats()
        // 未向量化：索引占用为 0，原文体积仍计入（原文体积是文件本身的大小）
        expect(before.index_bytes).toBe(0)
        expect(before.source_bytes).toBe(Buffer.byteLength(content, 'utf-8'))
        await vectorizeFiles([path])
        const after = await getKbStats()
        // 向量 BLOB 与分块文本都落库，索引占用大于 0 且等于两项之和
        expect(after.vector_bytes).toBeGreaterThan(0)
        expect(after.text_bytes).toBeGreaterThan(0)
        expect(after.index_bytes).toBe(after.vector_bytes + after.text_bytes)
    })

    it('大文件分批嵌入：单批不超过 32 条 / 16000 字符', async () => {
        const content = '这是一段用于测试分批嵌入的正文句子。'.repeat(1500)
        const path = writeFile('long.md', content)
        const result = await vectorizeFiles([path])
        expect(result.ok).toBe(1)
        expect(result.items[0].chunks).toBeGreaterThan(32)
        const sizes = hoisted.embedBatches.map((batch) => batch.length)
        expect(sizes.length).toBeGreaterThan(1)
        expect(Math.max(...sizes)).toBeLessThanOrEqual(32)
        const chars = hoisted.embedBatches.map((batch) =>
            batch.reduce((sum, text) => sum + text.length, 0)
        )
        expect(Math.max(...chars)).toBeLessThanOrEqual(16000)
    })

    it('超过 4MB 的大文件也能索引：只读头部生成元信息，不再跳过', async () => {
        // 旧规则下 4MB 以上直接跳过；现在只读头部生成元信息 + 摘要
        const body = Array.from(
            { length: 60 },
            (_, i) => `## 大章节 ${i + 1}\n\n${'数据行内容。'.repeat(4000)}`
        )
        const path = writeFile('huge.md', body.join('\n\n'))
        expect(statSync(path).size).toBeGreaterThan(4 * 1024 * 1024)
        const result = await vectorizeFiles([path])
        expect(result.ok).toBe(1)
        // 元信息块 + 1 份大纲摘要，不逐段切块
        expect(result.items[0].chunks).toBeLessThanOrEqual(1)
        const files = await scanKb()
        expect(files[0].status).toBe('indexed')
        expect(files[0].index_mode).toBe('meta')
        // 元信息块标注「只读取了头部」，检索侧可据此解释
        const row = getNativeDatabase()
            .prepare('select chunk_text from kb_chunks where file_path = ? and chunk_index = -1')
            .get(path) as { chunk_text: string }
        expect(row.chunk_text).toContain('content_scope')
    })

    it('重建索引：清空后按当前规则重新向量化（表格文件降级为仅元信息）', async () => {
        const doc = writeFile('rebuild.md', '普通文档内容，用于重建索引测试。')
        const rows = Array.from({ length: 30 }, (_, index) => `甲${index},${index}`)
        const csv = writeFile('rebuild.csv', ['名称,数值', ...rows].join('\n'))
        await vectorizeFiles([doc, csv])
        expect((await getKbStats()).meta_only).toBe(1)
        const result = await rebuildKb({})
        expect(result.cleared).toBe(2)
        expect(result.ok).toBe(2)
        const after = await getKbStats()
        expect(after.indexed).toBe(2)
        expect(after.meta_only).toBe(1)
    })
})

describe('文档转换：失败标记', () => {
    /**
     * 写一个损坏的 xlsx（ZIP 头损坏，xlsx 库解析必然抛错）
     *
     * @param rel 相对路径
     * @returns 文件绝对路径
     */
    function writeBrokenXlsx(rel: string): string {
        const abs = join(hoisted.root, rel)
        mkdirSync(join(abs, '..'), { recursive: true })
        writeFileSync(abs, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0xfe, 0x00]))
        return abs
    }

    /**
     * 读失败记录条数
     *
     * @param path 源文档绝对路径
     * @returns 记录条数
     */
    function failureRows(path: string): number {
        return (
            getNativeDatabase()
                .prepare('select count(*) as c from kb_convert_failures where source_path = ?')
                .get(path) as { c: number }
        ).c
    }

    it('转换失败被记录：状态为转换失败并带原因，自动维护不再重试', async () => {
        const broken = writeBrokenXlsx('broken.xlsx')
        const result = await convertDocs([broken])
        expect(result.failed).toBe(1)
        expect(failureRows(broken)).toBe(1)
        const docs = await scanDocs()
        const doc = docs.find((item) => item.path === broken)
        expect(doc?.status).toBe('failed')
        expect(doc?.error).toBeTruthy()
        // 自动维护只处理「未转换 / 过期」，失败项被排除
        const retryable = docs.filter(
            (item) => item.status !== 'converted' && item.status !== 'failed'
        )
        expect(retryable.some((item) => item.path === broken)).toBe(false)
    })

    it('失败记录随源文件修改自动失效（改过后重新评估）', async () => {
        const path = writeBrokenXlsx('broken2.xlsx')
        await convertDocs([path])
        expect((await scanDocs()).find((item) => item.path === path)?.status).toBe('failed')
        // 覆盖成合法 xlsx 并拨旧 mtime：失败记录失效，回到未转换
        writeXlsx('broken2.xlsx', [['a'], [1]])
        ageFile(path)
        expect((await scanDocs()).find((item) => item.path === path)?.status).toBe('not_converted')
        expect(failureRows(path)).toBe(0)
    })

    it('手动重试成功后清除失败记录', async () => {
        const path = writeBrokenXlsx('retry.xlsx')
        await convertDocs([path])
        expect((await scanDocs()).find((item) => item.path === path)?.status).toBe('failed')
        // 修好文件后手动重试
        writeXlsx('retry.xlsx', [['姓名'], ['张三']])
        await convertDocs([path])
        const doc = (await scanDocs()).find((item) => item.path === path)
        expect(doc?.status).toBe('converted')
        expect(doc?.error).toBeUndefined()
        expect(failureRows(path)).toBe(0)
    })
})

describe('知识库统计与清理', () => {
    it('统计概览区分已索引与未索引', async () => {
        const a = writeFile('a.md', '文件 A 内容')
        writeFile('b.md', '文件 B 内容')
        await vectorizeFiles([a])
        const stats = await getKbStats()
        expect(stats.file_total).toBe(2)
        expect(stats.indexed).toBe(1)
        expect(stats.not_indexed).toBe(1)
        expect(stats.vector_total).toBeGreaterThan(0)
        expect(stats.dimension).toBe(4)
    })

    it('清空指定文件后索引消失', async () => {
        const a = writeFile('x.md', '待清理文件')
        await vectorizeFiles([a])
        const cleared = await clearKb([a])
        expect(cleared).toBe(1)
        const stats = await getKbStats()
        expect(stats.vector_total).toBe(0)
    })

    it('全量清空按文件分批删除并回报进度', async () => {
        writeFile('a.md', '内容 A')
        writeFile('b.md', '内容 B')
        await vectorizeFiles([join(hoisted.root, 'a.md'), join(hoisted.root, 'b.md')])
        const progress: number[] = []
        const cleared = await clearKb(undefined, (done, total) => {
            progress.push(done)
            expect(total).toBe(2)
        })
        expect(cleared).toBe(2)
        expect(progress.length).toBeGreaterThan(0)
        expect(progress[progress.length - 1]).toBe(2)
        const stats = await getKbStats()
        expect(stats.vector_total).toBe(0)
    })
})

describe('知识库文档转换：一致性（不依赖自动维护开关）', () => {
    it('Office 临时锁文件（~$ 开头，Word / Excel / PPT 通用）不参与扫描与转换', async () => {
        // 正常文档：正常进入扫描列表
        const real = writeXlsx('真实文档.xlsx', [
            ['a', 'b'],
            [1, 2]
        ])
        // Office 打开文档时产生的临时 / 锁文件：不应出现在扫描列表
        const tempDocx = writeFile('~$真实文档.docx', '')
        const tempXlsx = writeFile('~$真实文档.xlsx', '')
        const tempPptx = writeFile('~$演示.pptx', '')

        const files = await scanDocs()

        expect(files.some((f) => f.path === real)).toBe(true)
        expect(files.some((f) => f.path === tempDocx)).toBe(false)
        expect(files.some((f) => f.path === tempXlsx)).toBe(false)
        expect(files.some((f) => f.path === tempPptx)).toBe(false)
    })

    it('源文档被删除后，产物 md 与转换关联一并清除（扫描列表触发）', async () => {
        const xlsxPath = writeXlsx('del.xlsx', [
            ['a', 'b'],
            [1, 2]
        ])
        await convertDocs([xlsxPath])
        const mdPath = xlsxPath.replace(/\.xlsx$/, '.md')
        expect(existsSync(mdPath)).toBe(true)
        expect((await listDocLinks()).length).toBe(1)
        rmSync(xlsxPath)
        // 扫描转换列表触发一致性修复：产物 md 与关联一并清除，列表不再展示该文档
        const files = await scanDocs()
        expect(files).toEqual([])
        expect(existsSync(mdPath)).toBe(false)
        expect((await listDocLinks()).length).toBe(0)
    })

    it('产物 md 被删除后，关联清除且源文档回到未转换', async () => {
        const xlsxPath = writeXlsx('md-gone.xlsx', [
            ['a', 'b'],
            [1, 2]
        ])
        await convertDocs([xlsxPath])
        const mdPath = xlsxPath.replace(/\.xlsx$/, '.md')
        expect((await listDocLinks()).length).toBe(1)
        rmSync(mdPath)
        const files = await scanDocs()
        expect(files.length).toBe(1)
        expect(files[0].status).toBe('not_converted')
        expect((await listDocLinks()).length).toBe(0)
    })

    it('产物 md 被删除后，其向量索引一并清理（手动模式）', async () => {
        const xlsxPath = writeXlsx('vec-gone.xlsx', [
            ['标题', '数值'],
            ['向量化产物', 1]
        ])
        await convertDocs([xlsxPath])
        const mdPath = xlsxPath.replace(/\.xlsx$/, '.md')
        // 产物 md 已向量化（检索可命中）
        const result = await vectorizeFiles([mdPath])
        expect(result.ok).toBe(1)
        expect((await getKbStats()).indexed).toBe(1)
        // 删除产物 md：扫描列表后关联与向量索引一并清除，检索不再命中已删除文件
        rmSync(mdPath)
        await scanDocs()
        const after = await getKbStats()
        expect(after.indexed).toBe(0)
        expect(after.vector_total).toBe(0)
        expect((await listDocLinks()).length).toBe(0)
        const hits = await searchKb('向量化产物', 5, 'keyword', 'content')
        expect(hits.hits.length).toBe(0)
    })

    it('源文档被修改后列表标记为需重新转换，重新转换后恢复已转换', async () => {
        const xlsxPath = writeXlsx('change.xlsx', [
            ['标题', '数值'],
            ['第一版', 1]
        ])
        await convertDocs([xlsxPath])
        expect((await scanDocs())[0].status).toBe('converted')
        // 改写源文档（内容 + mtime），模拟文档被重新编辑
        writeXlsx('change.xlsx', [
            ['标题', '数值'],
            ['第二版', 2]
        ])
        ageFile(xlsxPath)
        expect((await scanDocs())[0].status).toBe('stale')
        // 重新转换后恢复已转换，产物内容同步更新
        await convertDocs([xlsxPath])
        expect((await scanDocs())[0].status).toBe('converted')
        const mdContent = readFileSync(xlsxPath.replace(/\.xlsx$/, '.md'), 'utf-8')
        expect(mdContent).toContain('第二版')
    })

    it('未被转换过的文档不受一致性修复影响', async () => {
        const xlsxPath = writeXlsx('raw.xlsx', [
            ['a', 'b'],
            [1, 2]
        ])
        // 从未转换过：无关联记录，删除源文档不产生任何副作用
        expect((await scanDocs())[0].status).toBe('not_converted')
        rmSync(xlsxPath)
        await scanDocs()
        expect((await listDocLinks()).length).toBe(0)
        expect(existsSync(xlsxPath.replace(/\.xlsx$/, '.md'))).toBe(false)
    })
})

describe('知识库文档转换：源修改自动重建 + 重命名跟随（手动模式）', () => {
    it('源文档被修改后产物自动重建（旧产物不保留）', async () => {
        const xlsxPath = writeXlsx('auto-rebuild.xlsx', [
            ['标题', '数值'],
            ['第一版', 1]
        ])
        await convertDocs([xlsxPath])
        const mdPath = xlsxPath.replace(/\.xlsx$/, '.md')
        const firstMd = readFileSync(mdPath, 'utf-8')
        // 改写源文档（内容 + mtime），模拟文档被重新编辑
        writeXlsx('auto-rebuild.xlsx', [
            ['标题', '数值'],
            ['第二版', 2]
        ])
        ageFile(xlsxPath)
        // 手动模式自动重建：旧产物被新内容覆盖，不保留旧版
        const rebuilt = await rebuildStaleConversions()
        expect(rebuilt).toBe(1)
        const secondMd = readFileSync(mdPath, 'utf-8')
        expect(secondMd).toContain('第二版')
        expect(secondMd).not.toBe(firstMd)
        // 重建后恢复已转换状态
        expect((await scanDocs())[0].status).toBe('converted')
    })

    it('源文档重命名后产物跟随改名', async () => {
        const xlsxPath = writeXlsx('rename-a.xlsx', [
            ['标题', '数值'],
            ['重命名前', 1]
        ])
        await convertDocs([xlsxPath])
        const oldMd = xlsxPath.replace(/\.xlsx$/, '.md')
        expect(existsSync(oldMd)).toBe(true)
        // 真重命名（保留内容与 mtime）
        const newXlsx = xlsxPath.replace('rename-a', 'rename-b')
        renameSync(xlsxPath, newXlsx)
        await scanDocs()
        const newMd = newXlsx.replace(/\.xlsx$/, '.md')
        // 旧产物已跟随改名，关联指向新源
        expect(existsSync(oldMd)).toBe(false)
        expect(existsSync(newMd)).toBe(true)
        expect(readFileSync(newMd, 'utf-8')).toContain('重命名前')
        const files = await scanDocs()
        expect(files.length).toBe(1)
        expect(files[0].path).toBe(newXlsx)
        expect(files[0].status).toBe('converted')
        const links = await listDocLinks()
        expect(links[0].source_path).toBe(newXlsx)
        expect(links[0].md_path).toBe(newMd)
    })

    it('复制 + 删除式改名同样跟随，且内容自动重建', async () => {
        const xlsxPath = writeXlsx('copy-del.xlsx', [
            ['标题', '数值'],
            ['内容A', 1]
        ])
        await convertDocs([xlsxPath])
        const oldMd = xlsxPath.replace(/\.xlsx$/, '.md')
        // 模拟「复制 + 删除原文件」的改名：新文件内容与 mtime 均不同
        const newXlsx = xlsxPath.replace('copy-del', 'copy-new')
        writeXlsx('copy-new.xlsx', [
            ['标题', '数值'],
            ['内容B', 2]
        ])
        rmSync(xlsxPath)
        await scanDocs()
        // 跟随改名：旧产物内容迁到新名
        const newMd = newXlsx.replace(/\.xlsx$/, '.md')
        expect(existsSync(newMd)).toBe(true)
        expect(existsSync(oldMd)).toBe(false)
        // 新源 mtime 与记录不一致 → 需重新转换 → 自动重建出正确内容
        expect((await scanDocs())[0].status).toBe('stale')
        const rebuilt = await rebuildStaleConversions()
        expect(rebuilt).toBe(1)
        expect(readFileSync(newMd, 'utf-8')).toContain('内容B')
        expect((await scanDocs())[0].status).toBe('converted')
    })
})
