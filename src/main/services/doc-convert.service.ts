/**
 * 文档转换服务
 *
 * 支持 Word(.doc / .docx) 与 Excel(.xls / .xlsx) 转为 Markdown(.md)：
 * - 输出到原始文件所在目录，同名仅后缀不同（foo.docx → foo.md）
 * - 在 kb_doc_links 表记录「原始文档 ↔ 产物 md」的关联，产物可作为知识库向量化文件
 *
 * 转换库：mammoth（docx→html）+ turndown（html→md，GFM 表格）+ word-extractor
 * （老版 doc→文本）+ xlsx（excel/xls→md）。
 */

import { createHash } from 'node:crypto'
import { existsSync, rmSync } from 'node:fs'
import { readdir, rename, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import mammoth from 'mammoth'
import TurndownService from 'turndown'
import { gfm } from 'turndown-plugin-gfm'
import WordExtractor from 'word-extractor'
import * as XLSX from 'xlsx'
import { eq, sql } from 'drizzle-orm'
import { db, getNativeDatabase } from '../database/drizzle'
import {
    kbChunks,
    kbConvertFailures,
    kbDocLinks,
    kbFiles,
    kbVectors
} from '../database/drizzle/schema'
import { getImagesDir } from '../utils/app-data-path'
import { logger } from '../utils/logger'
import { getFileRoot } from './settings.service'
import { isOfficeTempFile } from './file.service'
import { clearKb, invalidateKbScanCache } from './kb.service'
import { KB_LIST_PAGE_SIZE } from '@shared/constants'
import type {
    KbConvertFile,
    KbConvertItem,
    KbConvertPage,
    KbConvertResult,
    KbDocLink
} from '@shared/types'

/** 支持转换的原始文档扩展名（小写，含点号） */
const CONVERTIBLE_EXTENSIONS = ['.doc', '.docx', '.xls', '.xlsx'] as const
/** 递归扫描最大深度（与知识库文件扫描一致） */
const MAX_SCAN_DEPTH = 32
/** 文档列表分页单页上限 */
const DOC_PAGE_MAX = 500
/**
 * 单个工作表最多转换的行数
 *
 * 十几万行的明细表逐行转成 Markdown 会产生几十 MB 产物（既慢又占内存），
 * 而这类内容在知识库里只索引元信息与表结构——因此只转前 N 行并在产物里注明截断。
 */
const SHEET_MAX_ROWS = 20000
/** 转换失败原因落库的最大长度 */
const CONVERT_ERROR_MAX = 300

/** turndown 实例：ATX 标题（#）+ GFM 表格 / 任务列表 / 围栏代码 */
const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced' })
turndown.use(gfm)
// GFM 插件默认直接访问第一行，Word 的零行表格必须在插件规则之前处理。
turndown.addRule('emptyTable', {
    filter: (node) => node.nodeName === 'TABLE' && (node as HTMLTableElement).rows.length === 0,
    replacement: (content) => (content.trim() ? `\n\n${content.trim()}\n\n` : '')
})
// 含空格 / 括号的本地路径使用 CommonMark 尖括号地址，避免 Windows 用户目录截断图片。
turndown.addRule('localImage', {
    filter: 'img',
    replacement: (_content, node) => {
        const image = node as HTMLElement
        const src = image.getAttribute('src') ?? ''
        if (!src) return ''
        const alt = (image.getAttribute('alt') ?? '')
            .replace(/[\r\n]/g, ' ')
            .replace(/\[/g, '\\[')
            .replace(/\]/g, '\\]')
        const destination = /[\s()]/.test(src) ? `<${src}>` : src
        return `![${alt}](${destination})`
    }
})

/** 图片 contentType → 文件扩展名映射（主进程 MCP 资源 mimeOf 与之对应） */
const IMAGE_EXT_BY_MIME: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/bmp': 'bmp',
    'image/svg+xml': 'svg',
    'image/tiff': 'tiff'
}

/** DOCX 转换结果；图片清理必须等 Markdown 与关联记录落地后再执行。 */
interface ConvertedDocx {
    /** 转换后的 Markdown 文本。 */
    markdown: string
    /** 本次实际引用的图片绝对路径。 */
    referencedImages: Set<string>
}

/** 扫描到的可转换文档条目 */
interface ConvertibleDoc {
    path: string
    name: string
    size: number
    mtime: string
    ext: string
}

/**
 * 递归扫描文件管理根目录下所有可转换文档（.doc / .docx / .xls / .xlsx）
 *
 * @returns 可转换文档列表（按路径升序）
 */
async function scanConvertDocs(): Promise<ConvertibleDoc[]> {
    const root = resolve(getFileRoot())
    const results: ConvertibleDoc[] = []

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
            // 隐藏条目与 Office 临时 / 锁文件（~$ 开头）不参与转换
            if (dirent.name.startsWith('.') || isOfficeTempFile(dirent.name)) continue
            const path = resolve(dir, dirent.name)
            if (dirent.isDirectory()) {
                await walk(path, depth + 1)
            } else if (dirent.isFile()) {
                const ext = extname(dirent.name).toLowerCase()
                if (
                    !CONVERTIBLE_EXTENSIONS.includes(ext as (typeof CONVERTIBLE_EXTENSIONS)[number])
                ) {
                    continue
                }
                try {
                    const info = await stat(path)
                    results.push({
                        path,
                        name: dirent.name,
                        size: info.size,
                        mtime: info.mtime.toISOString(),
                        ext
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
 * 转换一致性修复：同步「原始文档 ↔ 产物 md」关联与磁盘真实状态
 *
 * 无论是否开启自动维护，每次扫描转换列表 / 关联列表时执行，保证：
 * - 原始文档被删除（且非重命名）：删除其转换产物 md（并清理该 md 的向量索引）与关联记录
 * - 原始文档被重命名：产物 md 跟随改名为新名（见 tryFollowRename）
 * - 产物 md 被删除：清除关联记录与产物向量索引，源文档回到「未转换」状态可重新转换
 * 未被转换关联覆盖的文件（未转换过的文档 / 普通文本文件）不在处理之列。
 *
 * @returns 本次修复的关联数（供日志 / 测试断言）
 */
export async function reconcileDocLinks(): Promise<number> {
    const root = resolve(getFileRoot())
    const links = db.select().from(kbDocLinks).all()
    let fixed = 0
    for (const link of links) {
        const sourceAbs = resolve(link.source_path)
        const mdAbs = resolve(link.md_path)
        // 原始文档已不存在：优先按重命名跟随，否则按删除处理
        if (!existsSync(sourceAbs)) {
            if (await tryFollowRename(link)) {
                fixed += 1
                continue
            }
            // 删除处理：产物 md、转换图片与关联一并清除（若产物曾被向量化，索引同步清理）
            if (mdAbs.startsWith(root) && existsSync(mdAbs)) {
                try {
                    rmSync(mdAbs, { force: true })
                } catch {
                    // 产物被占用等删除失败：保留文件，关联与索引照常清理（下次扫描重试）
                }
            }
            await cleanupDocImages(link.source_path)
            await clearKb([mdAbs])
            db.delete(kbDocLinks).where(eq(kbDocLinks.source_path, link.source_path)).run()
            fixed += 1
        } else if (!existsSync(mdAbs)) {
            // 产物 md 被删除：清关联与产物向量索引，源文档回到未转换可重新转换
            await clearKb([mdAbs])
            db.delete(kbDocLinks).where(eq(kbDocLinks.source_path, link.source_path)).run()
            fixed += 1
        }
    }
    // 失败记录同样需要跟随删除：源文档已不存在的失败记录不再有意义
    const failures = db
        .select({ source_path: kbConvertFailures.source_path })
        .from(kbConvertFailures)
        .all()
    for (const row of failures) {
        if (!existsSync(resolve(row.source_path))) {
            db.delete(kbConvertFailures)
                .where(eq(kbConvertFailures.source_path, row.source_path))
                .run()
        }
    }
    return fixed
}

/**
 * 尝试把「源文档已消失」的转换关联按重命名跟随到新的同扩展名文档
 *
 * 重命名（应用内或外部）会让旧源路径失效，但产物 md 内容仍然有效。
 * 全目录恰好存在一个「同扩展名、未转换、产物目标可用」的候选文档时视为重命名：
 * 旧产物 md 改名为新名，关联指向新源 / 新产物，产物向量索引一并迁移；
 * 否则返回 false，由调用方按删除处理。
 * 保留旧 source_mtime：真重命名不改变内容与 mtime（仍显示已转换）；
 * 「复制 + 删除」式改名内容已变时 mtime 不匹配，自动落入源修改重建链路自愈。
 *
 * @param link 源已消失的转换关联
 * @returns 是否已跟随改名
 */
async function tryFollowRename(link: KbDocLink): Promise<boolean> {
    const oldMdAbs = resolve(link.md_path)
    // 旧产物已不在，无可跟随
    if (!existsSync(oldMdAbs)) return false
    const docs = await scanConvertDocs()
    const linkedSources = new Set(
        db
            .select({ source_path: kbDocLinks.source_path })
            .from(kbDocLinks)
            .all()
            .map((row) => row.source_path)
    )
    const candidates: Array<{ path: string; md: string }> = []
    for (const doc of docs) {
        // 同扩展名、未转换、产物目标与旧产物不同且尚未存在 → 重命名候选
        if (doc.ext !== link.source_ext) continue
        if (linkedSources.has(doc.path)) continue
        const newMd = doc.path.slice(0, doc.path.length - doc.ext.length) + '.md'
        if (newMd === oldMdAbs || existsSync(newMd)) continue
        candidates.push({ path: doc.path, md: newMd })
    }
    if (candidates.length !== 1) return false
    const { path: newSourceAbs, md: newMdAbs } = candidates[0]
    try {
        // 旧产物改名 + 关联指向新源 / 新产物（source_mtime 保留，见函数说明）
        await rename(oldMdAbs, newMdAbs)
        db.update(kbDocLinks)
            .set({ source_path: newSourceAbs, md_path: newMdAbs })
            .where(eq(kbDocLinks.source_path, link.source_path))
            .run()
        // 产物向量索引跟随改名（若曾被向量化）；冲突时清理旧索引待重建
        try {
            db.update(kbVectors)
                .set({ file_path: newMdAbs })
                .where(eq(kbVectors.file_path, oldMdAbs))
                .run()
            db.update(kbChunks)
                .set({ file_path: newMdAbs })
                .where(eq(kbChunks.file_path, oldMdAbs))
                .run()
            getNativeDatabase()
                .prepare('UPDATE kb_fts SET file_path = ? WHERE file_path = ?')
                .run(newMdAbs, oldMdAbs)
            db.update(kbFiles)
                .set({ file_path: newMdAbs })
                .where(eq(kbFiles.file_path, oldMdAbs))
                .run()
        } catch {
            // 新路径已有索引记录等冲突：清理旧索引，由后续向量化重建
            await clearKb([oldMdAbs])
        }
        return true
    } catch {
        // 改名 / 更新失败：回退为删除处理（调用方清理关联与索引）
        return false
    }
}

/**
 * 重建「源文档已被修改」的转换产物（不依赖自动维护开关）
 *
 * 源文档 mtime 与关联记录不一致时，旧产物 md 直接作废删除（不保留过期内容，
 * 其向量索引一并清理），并自动重新转换为 Markdown，保证产物始终反映源文档
 * 最新内容；删除类不一致（源 / 产物缺失）由 reconcileDocLinks 处理。
 * 自动维护模式下由维护轮次统一转换，本函数仅供手动模式 / 启动兜底调用。
 *
 * @returns 重建成功的文档数
 */
export async function rebuildStaleConversions(): Promise<number> {
    const links = db.select().from(kbDocLinks).all()
    const toRebuild: string[] = []
    for (const link of links) {
        // 源或产物缺失的删除类不一致由 reconcileDocLinks 处理，此处只处理「源被修改」
        if (!existsSync(link.source_path) || !existsSync(link.md_path)) continue
        let mtime = ''
        try {
            mtime = (await stat(link.source_path)).mtime.toISOString()
        } catch {
            continue
        }
        if (mtime !== link.source_mtime) {
            toRebuild.push(link.source_path)
        }
    }
    if (toRebuild.length === 0) return 0
    // 旧产物不保留：先删除过期 md 并清理其向量索引，再重新转换生成新产物
    for (const path of toRebuild) {
        const link = links.find((item) => item.source_path === path)
        if (!link) continue
        try {
            rmSync(link.md_path, { force: true })
        } catch {
            // 删除失败（占用等）不阻断重建，转换写入会覆盖
        }
        await clearKb([link.md_path])
    }
    const batch = await convertDocs(toRebuild)
    return batch.ok
}

/**
 * 记录文档转换失败（自动维护下一轮不再重复尝试）
 *
 * 记录源文档当时的 mtime：文件被修改后记录自动失效，下一轮重新尝试转换；
 * 手动点「转换」不受记录影响（始终强制重试，成功后自动清除）。
 *
 * @param sourcePath 源文档绝对路径
 * @param fileName 源文档文件名
 * @param sourceMtime 失败时的源文档修改时间（ISO 字符串）
 * @param error 失败原因
 */
export function recordConvertFailure(
    sourcePath: string,
    fileName: string,
    sourceMtime: string,
    error: string
): void {
    const message = error.trim() || '未知原因'
    const trimmed =
        message.length > CONVERT_ERROR_MAX ? `${message.slice(0, CONVERT_ERROR_MAX)}…` : message
    db.insert(kbConvertFailures)
        .values({
            source_path: sourcePath,
            file_name: fileName,
            source_mtime: sourceMtime,
            error: trimmed
        })
        .onConflictDoUpdate({
            target: kbConvertFailures.source_path,
            set: {
                file_name: fileName,
                source_mtime: sourceMtime,
                error: trimmed,
                failed_at: sql`(datetime('now','localtime'))`
            }
        })
        .run()
}

/**
 * 清除文档转换失败记录（转换成功后调用）
 *
 * @param sourcePath 源文档绝对路径
 */
export function clearConvertFailure(sourcePath: string): void {
    db.delete(kbConvertFailures).where(eq(kbConvertFailures.source_path, sourcePath)).run()
}

/**
 * 读取全部转换失败记录（按源路径索引）
 *
 * @returns 失败记录映射
 */
function loadConvertFailures(): Map<string, { source_mtime: string; error: string }> {
    const rows = db.select().from(kbConvertFailures).all()
    return new Map(
        rows.map((row) => [row.source_path, { source_mtime: row.source_mtime, error: row.error }])
    )
}

/**
 * 清理失效的转换失败记录
 *
 * 三类失效：源文档已删除、源文档已被修改（需重新评估）、已完成转换（有产物）。
 *
 * @param failures 失败记录映射
 * @param docs 当前扫描到的文档（路径 → 当前 mtime）
 * @param convertedPaths 已成功转换的源路径集合
 * @returns 清理条数
 */
function pruneConvertFailures(
    failures: Map<string, { source_mtime: string; error: string }>,
    docs: Map<string, string>,
    convertedPaths: Set<string>
): number {
    const stale: string[] = []
    for (const [sourcePath, failure] of failures) {
        const currentMtime = docs.get(sourcePath)
        const staleByMtime = currentMtime === undefined || currentMtime !== failure.source_mtime
        if (staleByMtime || convertedPaths.has(sourcePath)) {
            stale.push(sourcePath)
        }
    }
    for (const sourcePath of stale) {
        db.delete(kbConvertFailures).where(eq(kbConvertFailures.source_path, sourcePath)).run()
    }
    return stale.length
}

/**
 * 扫描可转换文档并合并各文件的转换状态（列表展示用）
 *
 * 先做一致性修复（见 reconcileDocLinks），再合并关联状态：
 * - 有关联且源文档未被修改 → 已转换
 * - 有关联但源文档被修改（mtime 变化）→ 已过期（需重新转换）
 * - 有失败记录且源文档未被修改 → 转换失败（自动维护不再重试，手动可重试）
 * - 无关联且无失败记录 → 未转换
 *
 * @returns 带转换状态的可转换文档列表
 */
export async function scanDocs(): Promise<KbConvertFile[]> {
    // 先修复「源文档被删 / 产物被删」的不一致，再合并状态，保证列表反映磁盘真实状态
    await reconcileDocLinks()
    const docs = await scanConvertDocs()
    const links = db.select().from(kbDocLinks).all()
    const bySource = new Map(links.map((row) => [row.source_path, row]))
    const failures = loadConvertFailures()
    const mtimeByPath = new Map(docs.map((doc) => [doc.path, doc.mtime]))
    // 已成功转换的路径（失败记录随之失效，避免「转换成功还显示失败」）
    const convertedPaths = new Set(
        docs
            .filter((doc) => {
                const link = bySource.get(doc.path)
                return !!link && link.source_mtime === doc.mtime && existsSync(link.md_path)
            })
            .map((doc) => doc.path)
    )
    pruneConvertFailures(failures, mtimeByPath, convertedPaths)
    return docs.map((doc) => {
        const link = bySource.get(doc.path)
        // 产物 md 在盘且源文档未被修改 → 已转换；否则（源被改 / 产物丢失）→ 需重新转换
        const converted = !!link && link.source_mtime === doc.mtime && existsSync(link.md_path)
        const failure = converted ? undefined : failures.get(doc.path)
        // 失败记录仅在源文档未被修改时有效（文件改过则回到未转换，重新评估）
        const failed = !!failure && failure.source_mtime === doc.mtime
        let status: KbConvertFile['status'] = 'not_converted'
        if (converted) {
            status = 'converted'
        } else if (failed) {
            status = 'failed'
        } else if (link) {
            status = 'stale'
        }
        return {
            name: doc.name,
            path: doc.path,
            size: doc.size,
            mtime: doc.mtime,
            source_ext: doc.ext,
            status,
            md_path: link?.md_path ?? '',
            source_mtime: link?.source_mtime ?? '',
            ...(failed ? { error: failure?.error ?? '' } : {})
        }
    })
}

/**
 * 文档列表展示排序：未转换 / 需重新转换在前，转换失败次之，已转换排最后，同组按路径升序
 *
 * 分页在排序后的序列上切页，保证滚动加载出来的顺序稳定。
 *
 * @param docs 可转换文档列表
 * @returns 排序后的副本
 */
export function sortConvertList(docs: KbConvertFile[]): KbConvertFile[] {
    return [...docs].sort((a, b) => {
        const rank = (status: KbConvertFile['status']): number => {
            if (status === 'converted') return 3
            if (status === 'failed') return 2
            if (status === 'stale') return 1
            return 0
        }
        const diff = rank(a.status) - rank(b.status)
        return diff !== 0 ? diff : a.path.localeCompare(b.path)
    })
}

/**
 * 归一化分页参数
 *
 * @param value 请求值
 * @param fallback 缺省值
 * @param max 上限（0 表示不限）
 * @returns 合法值
 */
function normalizePageValue(value: number | undefined, fallback: number, max: number): number {
    if (!Number.isFinite(value ?? NaN)) return fallback
    const floored = Math.max(0, Math.floor(value as number))
    return max > 0 ? Math.min(floored, max) : floored
}

/**
 * 分页扫描可转换文档（列表滚动分页）
 *
 * 排序后切页：列表顺序与全量一致，界面只需按页追加即可；
 * 同时返回全部待转换路径，供「全选」在分页下保持原有语义。
 *
 * @param options 分页选项
 * @param options.offset 起始偏移（默认 0）
 * @param options.limit 本页条数（默认 50，上限 500）
 * @returns 分页结果
 */
export async function scanDocsPage(
    options: { offset?: number; limit?: number } = {}
): Promise<KbConvertPage> {
    const sorted = sortConvertList(await scanDocs())
    const offset = normalizePageValue(options.offset, 0, 0)
    const limit =
        normalizePageValue(options.limit, KB_LIST_PAGE_SIZE, DOC_PAGE_MAX) || KB_LIST_PAGE_SIZE
    return {
        items: sorted.slice(offset, offset + limit),
        total: sorted.length,
        actionable_paths: sorted.filter((doc) => doc.status !== 'converted').map((doc) => doc.path)
    }
}

/**
 * 列出全部「原始文档 ↔ 产物 md」转换关联（文件目录过滤源文档 / 标记产物用）
 *
 * 同样先做一致性修复，保证文件页对产物的标记与实际一致（源文档被删后产物同步删除）。
 *
 * @returns 转换关联列表（含原始扩展名与转换时间）
 */
export async function listDocLinks(): Promise<KbDocLink[]> {
    await reconcileDocLinks()
    return db.select().from(kbDocLinks).all()
}

/**
 * 保存转换图片到 data/images（文件名 = 文档基名_源路径哈希_内容哈希.扩展名）
 *
 * 同一源文档的相同图片多处引用 / 重复转换时复用同一文件；不同源文档独立清理。
 * 文件名清洗为无空格、无 markdown 元字符，数据目录中的空格由尖括号地址保留。
 * 图片仅从 docx 转换生成，落盘到 data/images 统一由 MCP 与预览协议锚定。
 * 未知 mime 类型按 contentType 提取兜底扩展名（mammoth 要求始终返回 src）。
 *
 * @param sourcePath 源文档绝对路径
 * @param contentType 图片 mime 类型
 * @param buffer 图片字节
 * @returns 落盘绝对路径（正斜杠）
 */
async function saveDocImage(
    sourcePath: string,
    contentType: string,
    buffer: Buffer
): Promise<string> {
    const ext =
        IMAGE_EXT_BY_MIME[contentType] ??
        contentType.split('/')[1]?.replace(/[^a-z0-9]/gi, '') ??
        'img'
    const hash = createHash('sha1').update(buffer).digest('hex').slice(0, 12)
    const name = `${docImagePrefix(sourcePath)}${hash}.${ext}`
    const target = join(getImagesDir(), name)
    const exists = await stat(target).catch(() => null)
    if (!exists) {
        await writeFile(target, buffer)
    }
    return target.replace(/\\/g, '/')
}

/**
 * 图片文件名清洗：空格 → 下划线，去掉 markdown 链接破坏字符
 *
 * md 图片语法 ![](src) 的 src 不允许空白，文件名清洗后用户预览 / AI 读取
 * 均无需额外转义。
 *
 * @param name 原始名称
 * @returns 清洗后的名称
 */
function sanitizeImageName(name: string): string {
    return name
        .trim()
        .replace(/\s+/g, '_')
        .replace(/[()[\]]/g, '')
}

/** 按源文档绝对路径隔离图片，防止不同目录同名或清洗后同名的文档互删图片。 */
function docImagePrefix(sourcePath: string): string {
    const name = basename(sourcePath, extname(sourcePath))
    const sourceHash = createHash('sha1').update(resolve(sourcePath)).digest('hex').slice(0, 12)
    return `${sanitizeImageName(name)}_${sourceHash}_`
}

/**
 * 清理指定文档的孤儿转换图片（源路径命名空间内、未被本次引用集合覆盖的）
 *
 * 「重新转换同一文档」是整档重建：旧 md 引用的图片不在本次引用集合即视为孤儿；
 * 也作为源文档删除 / 产物失效时清理残留的兜底入口。
 *
 * @param sourcePath 源文档绝对路径
 * @param referenced 本次转换引用的图片绝对路径集合（正斜杠；空集合 = 全删）
 */
async function cleanupUnreferencedImages(
    sourcePath: string,
    referenced: Set<string>
): Promise<void> {
    const prefix = docImagePrefix(sourcePath)
    let entries: string[]
    try {
        entries = await readdir(getImagesDir())
    } catch {
        // 目录读取失败（不存在等）无需清理
        return
    }
    for (const name of entries) {
        if (!name.startsWith(prefix)) {
            continue
        }
        const abs = join(getImagesDir(), name)
        if (referenced.has(abs.replace(/\\/g, '/'))) {
            continue
        }
        try {
            rmSync(abs, { force: true })
        } catch {
            // 图片被占用等删除失败：跳过，下次清理重试
        }
    }
}

/**
 * 清理指定源文档的全部转换图片（源文档删除 / 产物失效时调用）
 *
 * 按源路径隔离清理，其他目录中的同名文档不受影响。
 *
 * @param sourcePath 源文档绝对路径
 */
export async function cleanupDocImages(sourcePath: string): Promise<void> {
    await cleanupUnreferencedImages(sourcePath, new Set())
}

/**
 * 把 Word(.docx) 转成 Markdown
 *
 * 内嵌图片经 mammoth convertImage 落盘 data/images（唯一命名），md 中以内嵌
 * 绝对路径引用（AI 可直接读取 / MCP file:// 资源获取 / 用户预览经 corex-file
 * 协议渲染）；返回引用集合，由调用方在产物落地后清理未引用图片。
 *
 * @param path 原始 docx 文件绝对路径
 * @returns Markdown 文本与本次图片引用
 * @author xiangwei
 */
async function convertDocx(path: string): Promise<ConvertedDocx> {
    // 本次转换引用的图片（正斜杠绝对路径），用于清理旧转换的孤儿图
    const referenced = new Set<string>()
    const result = await mammoth.convertToHtml(
        { path },
        {
            convertImage: mammoth.images.imgElement(async (image) => {
                const buffer = Buffer.from(await image.readAsBase64String(), 'base64')
                const src = await saveDocImage(path, image.contentType, buffer)
                referenced.add(src)
                return { src }
            })
        }
    )
    return { markdown: turndown.turndown(result.value), referencedImages: referenced }
}

/**
 * 把老版 Word(.doc) 转成 Markdown：提取正文段落，按空行分隔为段落
 *
 * .doc 为 OLE 二进制格式，mammoth 不支持，改用 word-extractor 纯 JS 提取文本；
 * 文本用于知识库向量化，保留段落结构即可，不做表格还原。
 *
 * @param path 原始 doc 文件绝对路径
 * @returns Markdown 文本
 */
async function convertDoc(path: string): Promise<string> {
    const extractor = new WordExtractor()
    const doc = await extractor.extract(path)
    // getBody 老版 .doc 返回段落数组，新版 .docx 返回字符串，统一规整为按段分隔
    const body = doc.getBody() as string | string[] | undefined
    const text = Array.isArray(body)
        ? body
              .map((para) => String(para).trim())
              .filter((para) => para !== '')
              .join('\n\n')
        : String(body ?? '')
    return text.trim()
}

/**
 * 把 Excel(.xls / .xlsx) 转成 Markdown：每个工作表一个二级标题 + 表格，按顺序拼接
 *
 * 单个工作表最多转换前 SHEET_MAX_ROWS 行：十几万行的明细表转成几十 MB 的 Markdown
 * 既慢又占内存，而这些内容在知识库里只索引元信息与表结构，截断不影响检索。
 *
 * @param path 原始 xls / xlsx 文件绝对路径
 * @returns Markdown 文本
 */
async function convertXlsx(path: string): Promise<string> {
    const workbook = XLSX.readFile(path, { cellDates: false })
    const parts: string[] = []
    for (const sheetName of workbook.SheetNames) {
        const sheet = workbook.Sheets[sheetName]
        // 行范围按需截断：只让 sheet_to_json 处理前 N 行，避免整表读进二维数组
        const limitedRange = sheetRangeWithin(sheet, SHEET_MAX_ROWS)
        // header:1 返回二维数组；raw:false 按显示格式转字符串；defval 填充空单元格
        const aoa = XLSX.utils.sheet_to_json(sheet, {
            header: 1,
            defval: '',
            raw: false,
            blankrows: false,
            ...(limitedRange ? { range: limitedRange } : {})
        }) as unknown[][]
        if (aoa.length === 0) continue
        parts.push(`## ${sheetName}`)
        if (limitedRange) {
            parts.push(`> 工作表超过 ${SHEET_MAX_ROWS} 行，仅转换前 ${SHEET_MAX_ROWS} 行。`)
        }
        parts.push(aoaToMdTable(aoa))
    }
    return parts.join('\n\n').trim()
}

/**
 * 计算「前 N 行」的工作表范围（行数未超限时返回 null，走全表转换）
 *
 * @param sheet 工作表
 * @param maxRows 最大行数（含表头）
 * @returns A1 范围字符串或 null
 */
function sheetRangeWithin(sheet: XLSX.WorkSheet, maxRows: number): string | null {
    const ref = sheet['!ref']
    if (!ref) return null
    const range = XLSX.utils.decode_range(ref)
    const rowCount = range.e.r - range.s.r + 1
    if (rowCount <= maxRows) return null
    const start = XLSX.utils.encode_cell({ r: range.s.r, c: range.s.c })
    const end = XLSX.utils.encode_cell({ r: range.s.r + maxRows - 1, c: range.e.c })
    return `${start}:${end}`
}

/**
 * 把二维数组（首行为表头）转成 Markdown 表格
 *
 * @param aoa 单元格二维数组
 * @returns Markdown 表格文本
 */
function aoaToMdTable(aoa: unknown[][]): string {
    const rows = aoa.filter((row) => row.some((cell) => String(cell ?? '').trim() !== ''))
    if (rows.length === 0) return ''
    const cols = Math.max(...rows.map((row) => row.length))
    const normalize = (cell: unknown): string =>
        String(cell ?? '')
            .replace(/\|/g, '\\|')
            .replace(/\r?\n/g, ' ')

    const header = rows[0].slice(0, cols).map(normalize)
    const body = rows.slice(1).map((row) => row.slice(0, cols).map(normalize))
    const lines = [
        `| ${header.join(' | ')} |`,
        `| ${Array(cols).fill('---').join(' | ')} |`,
        ...body.map((row) => `| ${row.join(' | ')} |`)
    ]
    return lines.join('\n')
}

/**
 * 把原始文档转换为 Markdown，输出到同目录同名 .md，并写入数据库关联
 *
 * 单个文件转换：读取 → 转 md → 写文件 → upsert 关联记录。
 *
 * @param path 原始文档绝对路径
 * @returns 单个文件的转换结果
 */
async function convertOne(path: string): Promise<KbConvertItem> {
    const absPath = resolve(path)
    const ext = extname(absPath).toLowerCase()
    const name = basename(absPath)
    if (!CONVERTIBLE_EXTENSIONS.includes(ext as (typeof CONVERTIBLE_EXTENSIONS)[number])) {
        return {
            path: absPath,
            ok: false,
            error: '不支持的文档格式（仅支持 .doc / .docx / .xls / .xlsx）'
        }
    }
    // 源文档 mtime：失败记录据此判断「文件改过没有」（stat 成功前不写失败标记）
    let sourceMtime = ''
    try {
        // 记录源文档当前修改时间，供后续自动维护检测「源文档被修改需重新转换」
        const info = await stat(absPath)
        sourceMtime = info.mtime.toISOString()
        const mdTarget = absPath.slice(0, absPath.length - ext.length) + '.md'
        const docx = ext === '.docx' ? await convertDocx(absPath) : undefined
        const mdText =
            docx?.markdown ??
            (ext === '.doc' ? await convertDoc(absPath) : await convertXlsx(absPath))
        await writeFile(mdTarget, mdText, 'utf-8')
        // upsert 关联：重复转换覆盖原有记录与产物
        db.insert(kbDocLinks)
            .values({
                source_path: absPath,
                md_path: mdTarget,
                source_ext: ext,
                source_mtime: sourceMtime,
                converted_at: sql`(datetime('now','localtime'))`
            })
            .onConflictDoUpdate({
                target: kbDocLinks.source_path,
                set: {
                    md_path: mdTarget,
                    source_ext: ext,
                    source_mtime: sourceMtime,
                    converted_at: sql`(datetime('now','localtime'))`
                }
            })
            .run()
        // 产物与关联成功落地后才删除旧图片，失败重试不能破坏上一版的图片引用。
        if (docx) await cleanupUnreferencedImages(absPath, docx.referencedImages)
        // 转换成功：清除该文件的历史失败记录
        clearConvertFailure(absPath)
        logger.info(`[文档转换] 成功：${name}（产物 ${(mdText.length / 1024).toFixed(0)}KB）`)
        return { path: absPath, ok: true, md_path: mdTarget }
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error)
        // 源文档 stat 都失败（多半已被删除）时不写失败标记，避免残留脏记录
        if (sourceMtime) {
            recordConvertFailure(absPath, name, sourceMtime, message)
        }
        logger.warn(`[文档转换] 失败：${name}（${absPath}）— ${message}`)
        return { path: absPath, ok: false, error: message }
    }
}

/**
 * 批量转换指定文档
 *
 * @param paths 待转换的文档绝对路径列表
 * @param onProgress 逐文件进度回调（已完成数 / 总数 / 当前文件路径，供自动维护进度展示）
 * @returns 批量转换结果
 */
export async function convertDocs(
    paths: string[],
    onProgress?: (done: number, total: number, current: string) => void
): Promise<KbConvertResult> {
    const items: KbConvertItem[] = []
    const total = paths.length
    for (let index = 0; index < total; index++) {
        if (onProgress) {
            onProgress(index, total, paths[index])
        }
        items.push(await convertOne(paths[index]))
    }
    const ok = items.filter((item) => item.ok).length
    const failed = items.length - ok
    // 失败明细已逐条 warn，这里补一条汇总，便于在日志里一眼看到本轮结果
    logger.info(
        `[文档转换] 批量完成：成功 ${ok} / 共 ${items.length}${failed > 0 ? `，失败 ${failed}` : ''}`
    )
    // 新产物 .md 已落盘：知识库文件扫描结果随之变化，分页缓存立即失效
    if (ok > 0) {
        invalidateKbScanCache()
    }
    return { total: items.length, ok, failed, items }
}
