/**
 * 知识库业务服务
 *
 * 覆盖「文件管理根目录下文本文件」的向量化闭环：
 * 扫描文本文件 → 手动为指定文件向量化（分块 + 本地 ONNX 嵌入）→ 相似文件推荐
 * → 清空索引 → 统计概览。
 *
 * 检索（searchKb，五步流水线）与段落感知分块（splitChunks）的实现已独立到
 * RAG 包（src/main/rag/），本服务仅 re-export 供 api 层 / 测试保持原有引用路径；
 * 向量化 / 清空索引成功后联动清空检索结果缓存（索引变更后旧结果必然失真）。
 *
 * 存储约定（拆表 + 双索引）：
 * - kb_vectors：仅存归一化向量 BLOB（Float32Array 字节），检索用 sqlite-vec 的
 *   vec_distance_cosine 在 SQL 层做余弦排序，不把全量向量拉进 JS
 * - kb_chunks：文本块内容（与 kb_vectors 按 file_path + chunk_index 一一对应）
 * - kb_fts：FTS5 trigram 全文索引，关键词路 BM25 打分
 */

import { eq, inArray, sql } from 'drizzle-orm'
import { open, readdir, readFile, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { db, getNativeDatabase } from '../database/drizzle'
import { kbChunks, kbDocLinks, kbFiles, kbSections, kbVectors } from '../database/drizzle/schema'
import { KB_LIST_PAGE_SIZE } from '@shared/constants'
import { getFileRoot } from './settings.service'
import { isTextFile } from './file.service'
import { batchEmbed, getModelInfo } from './kb-embedder'
import { KB_PROFILE_CONFIG, planKbIndex, type KbIndexPlan } from './kb-profile'
import { detectSystemicFailure, markVectorizeFailures } from './kb-skip.service'
import { logger } from '../utils/logger'
import {
    clearSearchCache,
    getKbRetrievalConfig,
    getRerankModelDir,
    getRewriteModelDir,
    isRerankModelReady,
    isRewriteModelReady,
    RERANK_MODEL_NAME,
    REWRITE_MODEL_NAME,
    searchKb,
    searchKeywordFiles,
    splitChunks
} from '../rag'
import type {
    KbFile,
    KbFileStatus,
    KbIndexMode,
    KbOverview,
    KbRebuildResult,
    KbSimilarResult,
    KbStats,
    KbVectorizeItem,
    KbVectorizeResult
} from '@shared/types'

/** 递归扫描最大深度 */
const MAX_SCAN_DEPTH = 32
/** 文件元信息锚定块的固定块序号（-1，独立于正文块 0..n-1） */
const META_CHUNK_INDEX = -1
/** 嵌入模型上下文窗口（bge-small-zh-v1.5 为 512 token；中文 1 字符 ≈ 1 token 取字符近似） */
const EMBED_WINDOW = 512
/** 列表分页单页上限（防止渲染层一次性要到全量） */
const KB_PAGE_MAX = 500
/**
 * 目录扫描结果短时缓存有效期（毫秒）
 *
 * 滚动分页连续翻页时共用同一次目录遍历（几千个文件的 stat 不重复做），
 * 刷新按钮通过 refresh 参数绕过缓存；向量化 / 清空等写操作后立即失效。
 */
const SCAN_CACHE_TTL_MS = 2000

/** 扫描到的文本文件条目 */
interface ScannedFile {
    path: string
    name: string
    size: number
    mtime: string
}

/**
 * 递归扫描文件管理根目录下所有文本文件（跳过以 . 开头的隐藏条目）
 *
 * @returns 文本文件列表（按路径升序）
 */
async function scanTextFiles(): Promise<ScannedFile[]> {
    const root = resolve(getFileRoot())
    const results: ScannedFile[] = []

    /**
     * 递归遍历目录
     *
     * @param dir 当前目录
     * @param depth 当前深度
     */
    const walk = async (dir: string, depth: number): Promise<void> => {
        if (depth > MAX_SCAN_DEPTH) return
        let dirents
        try {
            dirents = await readdir(dir, { withFileTypes: true })
        } catch {
            // 个别目录读取失败（权限等）跳过，不阻塞整体扫描
            return
        }
        for (const dirent of dirents) {
            if (dirent.name.startsWith('.')) continue
            const path = join(dir, dirent.name)
            if (dirent.isDirectory()) {
                await walk(path, depth + 1)
            } else if (dirent.isFile() && isTextFile(dirent.name)) {
                try {
                    const info = await stat(path)
                    results.push({
                        path,
                        name: dirent.name,
                        size: info.size,
                        mtime: info.mtime.toISOString()
                    })
                } catch {
                    // 个别文件 stat 失败跳过
                }
            }
        }
    }

    await walk(root, 0)
    return results.sort((a, b) => a.path.localeCompare(b.path))
}

/**
 * 扫描文件并合并各文件向量化状态（列表展示用）
 *
 * 状态判定：kb_files 无记录 → not_indexed；有记录且 mtime 与当前一致 → 沿用记录状态
 * （indexed 已索引 / skipped 已跳过，跳过原因一并带回）；有记录但 mtime 不同（文件被改）
 * → stale（需重新评估，已跳过的文件缩小后也能回到待处理）。
 *
 * 全量扫描，供统计 / 维护 / 全量列表使用；界面列表走 getKbOverview（分页 + 独立排序）。
 *
 * @returns 带向量化状态的文件列表（按路径升序）
 */
export async function scanKb(): Promise<KbFile[]> {
    return buildFileList(await scanTextFiles())
}

/** 扫描缓存：文件根 + 扫描时间 + 结果（滚动分页连续翻页共用一次目录遍历） */
let scanCache: { root: string; at: number; files: ScannedFile[] } | null = null

/**
 * 清空目录扫描缓存
 *
 * 向量化 / 清空索引等写操作后调用，避免紧接着的分页请求读到旧状态。
 */
export function invalidateKbScanCache(): void {
    scanCache = null
}

/**
 * 取目录扫描结果（带短时缓存，供分页连续请求复用）
 *
 * @param refresh 是否强制重新扫描（跳过缓存，刷新按钮用）
 * @returns 扫描到的文本文件列表
 */
async function getScannedFiles(refresh = false): Promise<ScannedFile[]> {
    const root = resolve(getFileRoot())
    const cached = scanCache
    const usable = !!cached && cached.root === root && Date.now() - cached.at < SCAN_CACHE_TTL_MS
    if (!refresh && usable) {
        return cached.files
    }
    const files = await scanTextFiles()
    scanCache = { root, at: Date.now(), files }
    return files
}

/**
 * 把扫描结果合并进各文件的索引状态（无 IO，纯内存合并）
 *
 * @param files 扫描到的文本文件
 * @returns 带向量化状态的文件列表（按路径升序）
 */
function buildFileList(files: ScannedFile[]): KbFile[] {
    const indexed = db.select().from(kbFiles).all()
    const byPath = new Map(indexed.map((row) => [row.file_path, row]))
    return files.map((file) => {
        const record = byPath.get(file.path)
        let status: KbFileStatus = 'not_indexed'
        let skipReason = ''
        if (record) {
            if (record.mtime === file.mtime) {
                status = record.status === 'skipped' ? 'skipped' : 'indexed'
                skipReason = record.status === 'skipped' ? (record.skip_reason ?? '') : ''
            } else {
                status = 'stale'
            }
        }
        // 索引范围：老记录没有该列时按全文索引处理（默认值即为 full）
        const indexMode: KbIndexMode = record?.index_mode === 'meta' ? 'meta' : 'full'
        return {
            name: file.name,
            path: file.path,
            size: file.size,
            mtime: file.mtime,
            status,
            chunk_count:
                status === 'not_indexed' || status === 'skipped' ? 0 : (record?.chunk_count ?? 0),
            index_mode: indexMode,
            ...(skipReason ? { skip_reason: skipReason } : {})
        }
    })
}

/**
 * 文件列表展示排序：已索引排到最后，其余（未索引 / 过期 / 已跳过）在前
 *
 * 同组内按路径升序，便于聚焦「待处理」文件；分页在排序后的序列上切页，
 * 保证滚动加载出来的顺序稳定。
 *
 * @param files 文件列表
 * @returns 排序后的副本
 */
export function sortKbFileList(files: KbFile[]): KbFile[] {
    return [...files].sort((a, b) => {
        const aIndexed = a.status === 'indexed' ? 1 : 0
        const bIndexed = b.status === 'indexed' ? 1 : 0
        if (aIndexed !== bIndexed) return aIndexed - bIndexed
        return a.path.localeCompare(b.path)
    })
}

/**
 * 归一化分页偏移
 *
 * @param offset 请求偏移
 * @returns 合法偏移（≥0）
 */
function normalizeOffset(offset?: number): number {
    if (!Number.isFinite(offset ?? NaN)) return 0
    return Math.max(0, Math.floor(offset as number))
}

/**
 * 归一化分页条数
 *
 * @param limit 请求条数
 * @returns 合法条数（1 ~ KB_PAGE_MAX，缺省 KB_LIST_PAGE_SIZE）
 */
function normalizeLimit(limit?: number): number {
    if (!Number.isFinite(limit ?? NaN)) return KB_LIST_PAGE_SIZE
    return Math.max(1, Math.min(KB_PAGE_MAX, Math.floor(limit as number)))
}

/**
 * 知识库概览：分页文件列表 + 统计概览
 *
 * 一次目录扫描同时产出「本页文件」与「统计数字」，避免列表与统计各扫一遍目录；
 * 另附全部待处理文件路径，供界面「全选」在分页下保持原有语义（选全部而非仅本页）。
 *
 * **已跳过（无法向量化）的文件不进列表**——它们由「跳过文件」页单独展示与管理，
 * 但仍计入统计数字（`stats.skipped`），避免「跳过一批后文件凭空少了」的困惑。
 *
 * @param options 分页与刷新选项
 * @param options.offset 起始偏移（默认 0）
 * @param options.limit 本页条数（默认 50）
 * @param options.refresh 是否强制重新扫描目录
 * @returns 概览数据
 */
export async function getKbOverview(
    options: { offset?: number; limit?: number; refresh?: boolean } = {}
): Promise<KbOverview> {
    const files = buildFileList(await getScannedFiles(options.refresh === true))
    // 跳过文件走独立页面，列表与分页总数只统计「能参与检索 / 待处理」的文件
    const visible = sortKbFileList(files).filter((file) => file.status !== 'skipped')
    const offset = normalizeOffset(options.offset)
    const limit = normalizeLimit(options.limit)
    return {
        items: visible.slice(offset, offset + limit),
        total: visible.length,
        actionable_paths: visible
            .filter((file) => file.status !== 'indexed')
            .map((file) => file.path),
        stats: buildKbStats(files)
    }
}

/**
 * 向量化串行闸门
 *
 * 同一时刻只允许一轮向量化：自动维护与手动「向量化所选」不再并行，
 * 避免两批几千块同时进入嵌入子进程导致内存翻倍。
 */
let vectorizeGate: Promise<unknown> = Promise.resolve()

/**
 * 串行执行向量化任务（前一轮结束后才轮到下一轮）
 *
 * @param task 向量化任务
 * @returns 任务结果
 */
function withVectorizeLock<T>(task: () => Promise<T>): Promise<T> {
    const run = vectorizeGate.then(task, task)
    // 前一轮失败不影响后续排队任务
    vectorizeGate = run.then(
        () => undefined,
        () => undefined
    )
    return run
}

/**
 * 单批嵌入的总字符上限（控制嵌入子进程单次推理的激活内存）
 */
const EMBED_BATCH_MAX_CHARS = 16000
/** 单批嵌入的条数上限 */
const EMBED_BATCH_MAX_ITEMS = 32

/**
 * 按字符数与条数切分嵌入批次
 *
 * 单个大文件几千块一次性送进 ONNX 会让激活张量随批大小线性膨胀；
 * 分批后峰值只与单批大小有关，与文件大小无关。
 *
 * @param inputs 嵌入输入文本
 * @returns 批次列表（顺序与输入一致）
 */
export function buildEmbedBatches(inputs: string[]): string[][] {
    const batches: string[][] = []
    let current: string[] = []
    let chars = 0
    for (const input of inputs) {
        const itemsFull = current.length >= EMBED_BATCH_MAX_ITEMS
        const charsFull = chars + input.length > EMBED_BATCH_MAX_CHARS
        // 单条文本本身超阈值时独占一批（本块必须完整送入，不能截断语义）
        if (current.length > 0 && (itemsFull || charsFull)) {
            batches.push(current)
            current = []
            chars = 0
        }
        current.push(input)
        chars += input.length
    }
    if (current.length > 0) {
        batches.push(current)
    }
    return batches
}

/**
 * 分批嵌入并把结果就地转成可落库的向量 Buffer
 *
 * 每批算完立刻转 Float32 → Buffer，丢弃 number[][]，
 * 避免整个文件的向量以 JS 数组形式常驻内存。
 *
 * @param inputs 嵌入输入文本
 * @returns 与输入一一对应的向量 Buffer
 * @throws 嵌入结果数量与输入不一致时抛出
 */
async function embedInBatches(inputs: string[]): Promise<Buffer[]> {
    const buffers: Buffer[] = []
    for (const batch of buildEmbedBatches(inputs)) {
        const embeddings = await batchEmbed(batch)
        if (embeddings.length !== batch.length) {
            throw new Error('嵌入结果数量与输入数量不一致')
        }
        for (const vector of embeddings) {
            buffers.push(float32ToBuffer(Float32Array.from(vector)))
        }
    }
    return buffers
}

/**
 * 读取「转换产物 md → 源扩展名」映射（判定 Excel 产物是否为表格数据）
 *
 * @returns 产物路径到源扩展名的映射
 */
function loadDocSourceExts(): Map<string, string> {
    const rows = db
        .select({ md_path: kbDocLinks.md_path, source_ext: kbDocLinks.source_ext })
        .from(kbDocLinks)
        .all()
    return new Map(rows.map((row) => [row.md_path, row.source_ext]))
}

/**
 * 构造某个文件的全部嵌入输入（元信息块 + 正文块，正文块带相邻上下文）
 *
 * @param plan 切分计划
 * @returns 与落库块顺序一致的嵌入输入
 */
function buildEmbedInputs(plan: KbIndexPlan): string[] {
    const body = plan.chunks.map((_, index) => buildContextInput(plan.chunks, index))
    return [plan.metaChunk, ...body]
}

/**
 * 读取参与索引的文件内容
 *
 * 小文件读全文（走全文切分）；大文件只读头部固定字节数——元信息与结构摘要
 * 只需要开头部分，内存占用与文件大小无关，几 GB 的文件也不会撑爆内存。
 *
 * @param absPath 文件绝对路径
 * @param size 文件字节数
 * @returns 内容与「是否只读取了头部」
 */
async function readFileForIndex(
    absPath: string,
    size: number
): Promise<{ content: string; truncated: boolean }> {
    if (size <= KB_PROFILE_CONFIG.metaOnlySize) {
        return { content: await readFile(absPath, 'utf-8'), truncated: false }
    }
    const handle = await open(absPath, 'r')
    try {
        const buffer = Buffer.alloc(KB_PROFILE_CONFIG.metaReadBytes)
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
        // 截断可能切断多字节字符：非法尾部会被替换为占位符，只影响摘要末尾
        return { content: buffer.subarray(0, bytesRead).toString('utf-8'), truncated: true }
    } finally {
        await handle.close()
    }
}

/**
 * 把单个文件的切分计划与向量写入索引（事务内清旧写新）
 *
 * @param absPath 文件绝对路径
 * @param file 扫描到的文件信息
 * @param plan 切分计划
 * @param vectors 与块一一对应的向量
 */
function writeFileIndex(
    absPath: string,
    file: ScannedFile,
    plan: KbIndexPlan,
    vectors: Buffer[]
): void {
    const texts = [plan.metaChunk, ...plan.chunks.map((chunk) => chunk.text)]
    // 元信息块不属于任何父段（index = -1），正文 / 摘要块带各自的父段映射
    const sectionField = (index: number): { section_index?: number } => {
        if (index === 0) return {}
        const sectionIndex = plan.chunks[index - 1]?.sectionIndex
        return sectionIndex === null || sectionIndex === undefined
            ? {}
            : { section_index: sectionIndex }
    }
    db.transaction(() => {
        const native = getNativeDatabase()
        db.delete(kbVectors).where(eq(kbVectors.file_path, absPath)).run()
        db.delete(kbChunks).where(eq(kbChunks.file_path, absPath)).run()
        db.delete(kbSections).where(eq(kbSections.file_path, absPath)).run()
        native.prepare('DELETE FROM kb_fts WHERE file_path = ?').run(absPath)
        db.delete(kbFiles).where(eq(kbFiles.file_path, absPath)).run()
        // 父段（parent）落库：返回 / 组装单位（Small-to-Big）；仅全文索引模式有父段
        if (plan.sections.length > 0) {
            db.insert(kbSections)
                .values(
                    plan.sections.map((section) => ({
                        file_path: absPath,
                        section_index: section.index,
                        ...(section.title ? { section_title: section.title } : {}),
                        section_text: section.text
                    }))
                )
                .run()
        }
        // 向量与文本分别写入两张表（元信息块 index = -1，正文块 0..n-1 一一对应）
        db.insert(kbVectors)
            .values(
                texts.map((_, index) => ({
                    file_path: absPath,
                    chunk_index: index + META_CHUNK_INDEX,
                    embedding: vectors[index],
                    ...sectionField(index)
                }))
            )
            .run()
        db.insert(kbChunks)
            .values(
                texts.map((chunk, index) => ({
                    file_path: absPath,
                    chunk_index: index + META_CHUNK_INDEX,
                    chunk_text: chunk,
                    ...sectionField(index)
                }))
            )
            .run()
        // FTS5 关键词索引（trigram 分词），与向量块一一对应
        const insertFts = native.prepare(
            'INSERT INTO kb_fts (file_path, chunk_index, chunk_text) VALUES (?, ?, ?)'
        )
        texts.forEach((chunk, index) => {
            insertFts.run(absPath, index + META_CHUNK_INDEX, chunk)
        })
        db.insert(kbFiles)
            .values({
                file_path: absPath,
                file_name: file.name,
                file_size: file.size,
                mtime: file.mtime,
                chunk_count: plan.chunks.length,
                status: 'indexed',
                index_mode: plan.mode,
                vectorized_at: sql`(datetime('now','localtime'))`
            })
            .run()
    })
}

/**
 * 为指定文件手动向量化（分类 → 分块 → 分批嵌入 → 覆盖写入索引）
 *
 * 全局串行：同一时刻只有一轮向量化在跑，内存峰值不随并发轮次叠加。
 * 表格数据与超大文件只索引元信息与结构摘要（见 kb-profile），
 * 正文逐块嵌入前先按字符 / 条数切批，峰值只与单批大小有关。
 *
 * @param paths 待向量化的文件绝对路径
 * @param onProgress 逐文件进度回调（已完成数 / 总数 / 当前文件路径，供维护进度展示）
 * @returns 批量向量化结果
 */
export function vectorizeFiles(
    paths: string[],
    onProgress?: (done: number, total: number, current: string) => void
): Promise<KbVectorizeResult> {
    return withVectorizeLock(() => runVectorizeFiles(paths, onProgress))
}

/**
 * 执行一轮向量化（调用方需已持有向量化闸门）
 *
 * @param paths 待向量化的文件绝对路径
 * @param onProgress 逐文件进度回调
 * @returns 批量向量化结果
 */
async function runVectorizeFiles(
    paths: string[],
    onProgress?: (done: number, total: number, current: string) => void
): Promise<KbVectorizeResult> {
    const files = await scanTextFiles()
    const currentByPath = new Map(files.map((file) => [file.path, file]))
    // 转换产物 → 源扩展名：Excel 产物一律按表格数据处理（只索引元信息与表结构）
    const sourceExtByPath = loadDocSourceExts()
    const items: KbVectorizeItem[] = []
    // 处理异常的文件：循环结束后统一标记跳过（需先判定是否系统性失败）
    const failures: Array<{ file: ScannedFile; error: string }> = []
    const total = paths.length

    for (let index = 0; index < total; index++) {
        const rawPath = paths[index]
        if (onProgress) {
            onProgress(index, total, rawPath)
        }
        const absPath = resolve(rawPath)
        const current = currentByPath.get(absPath)
        if (!current) {
            logger.warn(`[知识库向量化] 跳过：${absPath} 不存在或不是文本文件`)
            items.push({ path: absPath, ok: false, error: '文件不存在或不是文本文件' })
            continue
        }
        try {
            // 大文件只读头部（元信息与摘要够用），内存占用与文件大小无关
            const { content, truncated } = await readFileForIndex(absPath, current.size)
            // 分类与切分：普通文本走全文索引，表格数据 / 超大文件只留元信息与结构摘要
            const plan = planKbIndex({
                path: absPath,
                size: current.size,
                mtime: current.mtime,
                content,
                sourceExt: sourceExtByPath.get(absPath) ?? '',
                truncated
            })
            // 分批嵌入：单批 ≤ 32 条 / 16k 字符，每批算完立即转 Buffer，不保留整份向量数组
            const vectors = await embedInBatches(buildEmbedInputs(plan))
            writeFileIndex(absPath, current, plan, vectors)
            items.push({ path: absPath, ok: true, chunks: plan.chunks.length })
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error)
            // 逐条落日志：失败文件与原因必须可查（此前只有计数，排查全靠猜）
            logger.warn(`[知识库向量化] 失败：${current.name}（${absPath}）— ${message}`)
            items.push({ path: absPath, ok: false, error: message })
            failures.push({ file: current, error: message })
        }
    }

    // 失败文件标记「已跳过」：下次自动维护与手动处理都不再重复尝试，
    // 由「跳过文件」页统一查看原因并重试；系统性失败（模型缺失 / 推理进程崩溃，
    // 表现为本轮全部失败且原因一致）只报错不标记，避免整库文件被误标
    const systemic = detectSystemicFailure(
        failures.map((item) => ({ ok: false, error: item.error }))
    )
    if (failures.length > 0 && !systemic) {
        markVectorizeFailures(
            failures.map((item) => item.file),
            failures[0].error
        )
    }
    if (systemic) {
        logger.error(
            `[知识库向量化] 疑似系统性失败（${failures.length} 个文件同一原因），已跳过跳过标记以免误标：${systemic}`
        )
    }

    // 索引变更后旧检索结果必然失真，联动清空结果缓存；文件状态已变，扫描缓存同步失效
    if (items.some((item) => item.ok)) {
        clearSearchCache(getNativeDatabase())
    }
    // 状态可能已变化（索引完成 / 标记跳过），分页缓存必须失效，否则列表读到旧状态
    invalidateKbScanCache()
    const ok = items.filter((item) => item.ok).length
    // 汇总落日志：成功 / 失败 / 元信息模式文件数一眼可见
    logger.info(
        `[知识库向量化] 完成：成功 ${ok} / 共 ${items.length}${failures.length > 0 ? `，失败 ${failures.length}` : ''}`
    )
    return { total: items.length, ok, failed: items.length - ok, items }
}

/**
 * 重建知识库索引
 *
 * 清空全部向量索引后，按当前规则重新向量化全部可处理文件——用于规则升级后
 * 修复历史数据（例如早期按全文索引的表格文件降级为「仅元信息」）。
 * 全程持有向量化闸门，避免与自动维护轮次交错。
 *
 * @param options 阶段进度回调（清空阶段 / 向量化阶段）
 * @returns 重建结果（清空数 + 重新处理统计）
 */
export function rebuildKb(options: {
    onClear?: (done: number, total: number, current: string) => void
    onVectorize?: (done: number, total: number, current: string) => void
}): Promise<KbRebuildResult> {
    return withVectorizeLock(async () => {
        const cleared = await clearKb(undefined, options.onClear)
        // 清空后全部文件回到未索引，重新分类向量化（超限文件会被重新标记跳过）
        const paths = (await scanKb()).map((file) => file.path)
        const result = await runVectorizeFiles(paths, options.onVectorize)
        return { cleared, total: result.total, ok: result.ok, failed: result.failed }
    })
}

/**
 * 构造上下文增强嵌入输入：块两侧拼接相邻块片段（Late Chunking 轻量近似）
 *
 * 嵌入输入 = [前邻块尾部 half] + [本块] + [后邻块头部 half]，总长控制在
 * 嵌入模型窗口（512 token）内；本块全保留，邻块各取 (512 - 本块长) / 2 字符。
 * 首块 / 尾块无邻接时省略对应侧。
 *
 * @param chunks 全部正文块（按序）
 * @param index 当前块序号（0..n-1）
 * @returns 嵌入输入文本
 */
function buildContextInput(chunks: Array<{ text: string }>, index: number): string {
    const chunk = chunks[index].text
    // 上下文半宽 = 窗口剩余空间的一半（保本块完整，邻块只取头尾）
    const half = Math.max(16, Math.floor((EMBED_WINDOW - chunk.length) / 2))
    const prev = index > 0 ? chunks[index - 1].text.slice(-half) : ''
    const next = index < chunks.length - 1 ? chunks[index + 1].text.slice(0, half) : ''
    return `${prev}${chunk}${next}`
}

/**
 * 清理原文件已不存在的索引，返回清理的文件路径数。
 */
export function cleanOrphanedKb(): Promise<number> {
    return withVectorizeLock(async () => {
        if (!(await stat(getFileRoot())).isDirectory()) {
            throw new Error('工作空间目录不可用，已停止清理索引')
        }

        const native = getNativeDatabase()
        const rows = native
            .prepare(
                `SELECT file_path FROM kb_files
                 UNION SELECT file_path FROM kb_vectors
                 UNION SELECT file_path FROM kb_chunks
                 UNION SELECT file_path FROM kb_sections
                 UNION SELECT file_path FROM kb_fts`
            )
            .all() as { file_path: string }[]
        const paths: string[] = []
        for (const { file_path: path } of rows) {
            if (!isAbsolute(path)) continue
            try {
                if (!(await stat(path)).isFile()) paths.push(path)
            } catch (error) {
                const code = (error as NodeJS.ErrnoException).code
                if (code === 'ENOENT' || code === 'ENOTDIR') paths.push(path)
            }
        }

        if (paths.length > 0) {
            deleteKbPaths(paths)
            clearSearchCache(native)
            invalidateKbScanCache()
            logger.info(`知识库已清理 ${paths.length} 个失效文件索引`)
        }
        return paths.length
    })
}

/**
 * 按库内原始路径批量删除各类索引，返回删除的文件状态记录数。
 */
function deleteKbPaths(paths: string[]): number {
    const native = getNativeDatabase()
    const batchSize = 100
    return db.transaction(() => {
        let cleared = 0
        for (let index = 0; index < paths.length; index += batchSize) {
            const batch = paths.slice(index, index + batchSize)
            db.delete(kbVectors).where(inArray(kbVectors.file_path, batch)).run()
            db.delete(kbChunks).where(inArray(kbChunks.file_path, batch)).run()
            db.delete(kbSections).where(inArray(kbSections.file_path, batch)).run()
            const placeholders = batch.map(() => '?').join(', ')
            native.prepare(`DELETE FROM kb_fts WHERE file_path IN (${placeholders})`).run(...batch)
            cleared += db.delete(kbFiles).where(inArray(kbFiles.file_path, batch)).run().changes
        }
        return cleared
    })
}

/**
 * 清空向量索引
 *
 * 传 paths 只清除指定文件的向量与记录；不传清除全部。
 * 清空成功后联动清空检索结果缓存（索引变更后旧结果必然失真）。
 *
 * @param paths 待清除的文件路径列表（可空，空表示全部）
 * @returns 清除的文件数
 */
export async function clearKb(
    paths?: string[],
    onProgress?: (done: number, total: number, current: string) => void
): Promise<number> {
    const native = getNativeDatabase()

    // 指定文件：文件数量有限，单事务一次性删除
    if (paths && paths.length > 0) {
        const cleared = deleteKbPaths(paths.map((path) => resolve(path)))
        clearSearchCache(native)
        invalidateKbScanCache()
        return cleared
    }

    // 全量清空：按文件分批删除，逐批让出事件循环并回报进度，避免界面卡顿
    const files = db
        .select({ file_path: kbVectors.file_path })
        .from(kbVectors)
        .groupBy(kbVectors.file_path)
        .all()
    const total = files.length
    if (total === 0) {
        // 无向量时直接清空文本与状态表
        db.delete(kbChunks).run()
        db.delete(kbSections).run()
        native.prepare('DELETE FROM kb_fts').run()
        db.delete(kbFiles).run()
        clearSearchCache(native)
        invalidateKbScanCache()
        return 0
    }
    const batchSize = 100
    let done = 0
    for (let index = 0; index < total; index += batchSize) {
        const batch = files.slice(index, index + batchSize).map((row) => row.file_path)
        // 每批三张表删除放入单个事务一次提交：避免逐条 autocommit（大量 fsync）拖垮主进程
        db.transaction(() => {
            db.delete(kbVectors).where(inArray(kbVectors.file_path, batch)).run()
            db.delete(kbChunks).where(inArray(kbChunks.file_path, batch)).run()
            db.delete(kbSections).where(inArray(kbSections.file_path, batch)).run()
            // FTS5 关键词索引批量删除（IN 一次匹配，避免逐文件倒排更新）
            const placeholders = batch.map(() => '?').join(', ')
            native.prepare(`DELETE FROM kb_fts WHERE file_path IN (${placeholders})`).run(...batch)
        })
        done = Math.min(index + batchSize, total)
        if (onProgress) {
            onProgress(done, total, batch[batch.length - 1] ?? '')
        }
        // 让出主进程事件循环（macrotask）：保证窗口消息处理与进度事件持续推送
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 0))
    }
    // 收尾：删除文件状态记录（含无向量的已跳过记录）
    db.delete(kbFiles).run()
    clearSearchCache(native)
    invalidateKbScanCache()
    return total
}

/**
 * 查询知识库统计概览（全量扫描口径，供 MCP / 独立统计请求使用）
 *
 * @returns 统计信息（文件总数 / 已索引 / 过期 / 未索引 / 向量块数 / 三模型状态）
 */
export async function getKbStats(): Promise<KbStats> {
    return buildKbStats(await scanKb())
}

/**
 * 由已扫描的文件列表计算统计概览（无 IO，供概览接口复用同一次扫描结果）
 *
 * @param scanned 带向量化状态的文件列表
 * @returns 统计信息
 */
function buildKbStats(scanned: KbFile[]): KbStats {
    const vectorCount =
        db
            .select({ c: sql<number>`count(*)` })
            .from(kbVectors)
            .get()?.c ?? 0
    const smartEnabled = getKbRetrievalConfig().smartRetrievalEnabled
    const rewriteReady = isRewriteModelReady()
    const rerankReady = isRerankModelReady()
    const hint = buildRetrievalHint(smartEnabled, rewriteReady, rerankReady)
    return {
        ...getModelInfo(),
        // RAG 三模型状态：嵌入（如上）+ 改写 + 重排
        // 改写 / 重排受「智能检索」开关控制：关闭时模型不加载（省内存），enabled=false 透出停用态
        rewrite_model: {
            name: REWRITE_MODEL_NAME,
            ready: rewriteReady,
            enabled: smartEnabled && rewriteReady,
            model_path: safeModelDir(getRewriteModelDir)
        },
        rerank_model: {
            name: RERANK_MODEL_NAME,
            ready: rerankReady,
            enabled: smartEnabled && rerankReady,
            model_path: safeModelDir(getRerankModelDir)
        },
        // 根目录随统计透出：AI 拿到 file_path 后可据此判断能否 fs_read（同一棵目录树）
        file_root: resolve(getFileRoot()),
        ...(hint ? { retrieval_hint: hint } : {}),
        file_total: scanned.length,
        indexed: scanned.filter((f) => f.status === 'indexed').length,
        stale: scanned.filter((f) => f.status === 'stale').length,
        not_indexed: scanned.filter((f) => f.status === 'not_indexed').length,
        skipped: scanned.filter((f) => f.status === 'skipped').length,
        meta_only: scanned.filter((f) => f.status === 'indexed' && f.index_mode === 'meta').length,
        vector_total: vectorCount,
        ...readIndexBytes(),
        source_bytes: scanned.reduce((sum, file) => sum + file.size, 0)
    }
}

/**
 * 读取索引占用字节数（向量 BLOB + 分块文本 + 父段文本）
 *
 * SQLite 的 LENGTH 对 TEXT 返回字符数，故用 CAST(... AS BLOB) 取 UTF-8 字节数；
 * 这是知识库在数据库中真正写入的数据量，不含索引 B 树与 FTS 影子表的额外开销。
 *
 * @returns 索引占用（index_bytes 合计 / 向量 / 文本）
 */
function readIndexBytes(): { index_bytes: number; vector_bytes: number; text_bytes: number } {
    const vectorBytes =
        db
            .select({ c: sql<number>`COALESCE(SUM(LENGTH(${kbVectors.embedding})), 0)` })
            .from(kbVectors)
            .get()?.c ?? 0
    const chunkBytes =
        db
            .select({
                c: sql<number>`COALESCE(SUM(LENGTH(CAST(${kbChunks.chunk_text} AS BLOB))), 0)`
            })
            .from(kbChunks)
            .get()?.c ?? 0
    const sectionBytes =
        db
            .select({
                c: sql<number>`COALESCE(SUM(LENGTH(CAST(${kbSections.section_text} AS BLOB))), 0)`
            })
            .from(kbSections)
            .get()?.c ?? 0
    const textBytes = chunkBytes + sectionBytes
    return {
        index_bytes: vectorBytes + textBytes,
        vector_bytes: vectorBytes,
        text_bytes: textBytes
    }
}

/**
 * 生成智能检索可用性提示（模型就绪与否 × 开关状态组合，供 AI / UI 给出可执行下一步）
 *
 * @param smartEnabled 智能检索开关
 * @param rewriteReady 改写模型是否就绪
 * @param rerankReady 重排模型是否就绪
 * @returns 提示文案（无需提示时返回空串）
 */
function buildRetrievalHint(
    smartEnabled: boolean,
    rewriteReady: boolean,
    rerankReady: boolean
): string {
    const modelsReady = rewriteReady && rerankReady
    if (smartEnabled && modelsReady) {
        return ''
    }
    if (!smartEnabled && (rewriteReady || rerankReady)) {
        return '本地模型已就绪但「智能检索」开关处于关闭状态：相关度分值只是候选集内归一化（仅用于排序），误召回偏高。请在 设置 → 知识库 → 智能检索 中开启。'
    }
    if (smartEnabled && !modelsReady) {
        return '「智能检索」已开启但改写 / 重排模型缺失：检索降级为 RRF 融合排序（无查询改写、无模型重排）。请在 设置 → 知识库 → 智能检索 中重新安装模型。'
    }
    return '改写 / 重排模型均缺失且智能检索关闭：检索为关键词 + 向量双路 RRF 融合（无改写、无模型重排）。可在 设置 → 知识库 → 智能检索 中安装并开启。'
}

/**
 * 安全获取模型目录（非 Electron 环境等不可达时返回空串，不抛异常）
 *
 * @param dirFn 目录获取函数
 * @returns 模型目录绝对路径（不可达时为空串）
 */
function safeModelDir(dirFn: () => string): string {
    try {
        return dirFn()
    } catch {
        return ''
    }
}

/**
 * 相似文件推荐：给定文件，找出语义最相近的其他文件
 *
 * 将目标文件的块向量求平均作为该文件语义向量，再与其他文件
 * 的平均向量比较，返回 Top-N。
 *
 * @param path 目标文件绝对路径
 * @param top 返回条数（默认 5，上限 50）
 * @returns 相似文件列表
 * @throws 目标文件未向量化时抛出异常
 */
export async function similarFiles(path: string, top = 5): Promise<KbSimilarResult[]> {
    const target = resolve(path)
    const limit = clampTop(top)
    const native = getNativeDatabase()
    const targetRows = native
        .prepare('SELECT embedding FROM kb_vectors WHERE file_path = ?')
        .all(target) as { embedding: Buffer }[]
    if (targetRows.length === 0) {
        throw new Error('该文件尚未向量化')
    }
    const targetVec = averageVectors(targetRows.map((row) => bufferToFloat32(row.embedding)))

    // 按文件分组（排除目标文件自身），求每个文件的平均向量后比较
    const rows = native.prepare('SELECT file_path, embedding FROM kb_vectors').all() as {
        file_path: string
        embedding: Buffer
    }[]
    const groups = new Map<string, Float32Array[]>()
    for (const row of rows) {
        if (row.file_path === target) continue
        const list = groups.get(row.file_path)
        if (list) {
            list.push(bufferToFloat32(row.embedding))
        } else {
            groups.set(row.file_path, [bufferToFloat32(row.embedding)])
        }
    }

    const results: KbSimilarResult[] = []
    for (const [filePath, vectors] of groups.entries()) {
        results.push({
            path: filePath,
            file_name: basename(filePath),
            score: dot(targetVec, averageVectors(vectors))
        })
    }
    results.sort((a, b) => b.score - a.score)
    return results.slice(0, limit)
}

/**
 * 计算两个等长向量的点积（向量已归一化，即余弦相似度）
 *
 * @param a 向量 A
 * @param b 向量 B
 * @returns 点积
 */
function dot(a: Float32Array, b: Float32Array): number {
    const len = Math.min(a.length, b.length)
    let sum = 0
    for (let i = 0; i < len; i++) {
        sum += a[i] * b[i]
    }
    return sum
}

/**
 * 求多个向量按位平均（表示一组向量的中心语义）
 *
 * @param vectors 向量数组
 * @returns 平均向量
 */
function averageVectors(vectors: Float32Array[]): Float32Array {
    if (vectors.length === 0) {
        return new Float32Array(0)
    }
    const dim = vectors[0].length
    const avg = new Float32Array(dim)
    for (const vec of vectors) {
        for (let i = 0; i < dim; i++) {
            avg[i] += vec[i]
        }
    }
    for (let i = 0; i < dim; i++) {
        avg[i] /= vectors.length
    }
    return avg
}

/**
 * 把归一化向量序列化为 Buffer（存 BLOB）
 *
 * @param vec 向量
 * @returns 字节 Buffer
 */
function float32ToBuffer(vec: Float32Array): Buffer {
    return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength)
}

/**
 * 从 Buffer 还原为 Float32Array（读向量）
 *
 * @param buf 字节 Buffer
 * @returns 向量
 */
function bufferToFloat32(buf: Buffer): Float32Array {
    return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4))
}

/**
 * 归一化返回条数到合法区间
 *
 * @param top 请求条数
 * @returns 限制后的条数
 */
function clampTop(top: number): number {
    if (!Number.isFinite(top)) return 5
    return Math.max(1, Math.min(50, Math.floor(top)))
}

// ---------------------------------------------------------------------------
// 检索与分块（实现位于 RAG 包，此处 re-export 保持 api 层 / 测试引用路径稳定）
// ---------------------------------------------------------------------------

export { searchKb, searchKeywordFiles, splitChunks }
