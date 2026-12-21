/**
 * 知识库「文件内容匹配」服务，直接扫描原文，不经过向量索引。
 *
 * 字面子串走 indexOf；用户正则在可超时终止的工作线程内逐行执行。
 * 单文件上限 4MB、累计上限 512MB，结果与扫描达到上限时标记 truncated。
 *
 * @author xiangwei
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { decodeFileText } from './file-encoding'
import { isTextFile } from './file.service'
import { getFileRoot } from './settings.service'
import { createGrepTextMatcher } from './kb-grep.match'
import { createGrepRegexMatcher } from './kb-grep-worker-client'
import type { GrepTextMatch } from './kb-grep.match'
import type { KbGrepFile, KbGrepLine, KbGrepOptions, KbGrepResult } from '@shared/types'

/** 递归扫描最大深度，与知识库扫描一致。 */
const GREP_MAX_DEPTH = 32
/** 单文件读取上限。 */
const GREP_MAX_FILE_BYTES = 4 * 1024 * 1024
/** 本轮累计读取上限。 */
const GREP_MAX_SCAN_BYTES = 512 * 1024 * 1024
/** 本轮最多检查的文件数。 */
const GREP_MAX_SCAN_FILES = 5000
/** 最多返回的命中文件数。 */
const GREP_MAX_FILES = 200
/** 跨文件合计命中行数上限。 */
const GREP_MAX_MATCHES = 1000

/** 字面搜索可同步返回，正则搜索异步等待工作线程。 */
type TextMatcher = (text: string) => GrepTextMatch | Promise<GrepTextMatch>

/** 遍历到的文本文件。 */
interface GrepEntry {
    /** 文件绝对路径。 */
    path: string
    /** 文件名。 */
    name: string
    /** 相对根目录的路径，统一使用正斜杠。 */
    relative: string
}

/**
 * 递归收集文本文件，跳过隐藏条目并按路径稳定排序。
 *
 * @param root 根目录绝对路径
 * @returns 文本文件条目
 * @author xiangwei
 */
async function collectTextFiles(root: string): Promise<GrepEntry[]> {
    const results: GrepEntry[] = []

    /**
     * 递归遍历目录。
     *
     * @param dir 当前目录
     * @param depth 当前深度
     * @author xiangwei
     */
    const walk = async (dir: string, depth: number): Promise<void> => {
        if (depth > GREP_MAX_DEPTH) return
        let dirents
        try {
            dirents = await readdir(dir, { withFileTypes: true })
        } catch {
            // 个别目录读取失败时跳过，不阻塞整体搜索。
            return
        }
        for (const dirent of dirents) {
            if (dirent.name.startsWith('.')) continue
            const path = join(dir, dirent.name)
            if (dirent.isDirectory()) {
                await walk(path, depth + 1)
            } else if (dirent.isFile() && isTextFile(dirent.name)) {
                results.push({
                    path,
                    name: dirent.name,
                    relative: relative(root, path).replace(/\\/g, '/')
                })
            }
        }
    }

    await walk(root, 0)
    return results.sort((a, b) => a.path.localeCompare(b.path))
}

/**
 * 组装单文件命中结果，避免重复 stat。
 *
 * @param entry 文件条目
 * @param info 文件信息
 * @param lines 命中行
 * @param total 实际命中行数
 * @param truncated 是否超过单文件展示上限
 * @returns 命中文件
 * @author xiangwei
 */
function toGrepFile(
    entry: GrepEntry,
    info: { size: number; mtime: Date },
    lines: KbGrepLine[],
    total: number,
    truncated: boolean
): KbGrepFile {
    return {
        name: entry.name,
        path: entry.path,
        relative: entry.relative,
        size: info.size,
        mtime: info.mtime.toISOString(),
        matches: lines,
        match_count: total,
        truncated
    }
}

/**
 * 匹配相对路径，不读取文件内容。
 *
 * @param entry 文件条目
 * @param match 文本匹配器
 * @returns 命中文件，未命中或已删除时返回 null
 * @author xiangwei
 */
async function matchByFileName(entry: GrepEntry, match: TextMatcher): Promise<KbGrepFile | null> {
    if ((await match(entry.relative)).total === 0) return null
    try {
        return toGrepFile(entry, await stat(entry.path), [], 1, false)
    } catch {
        return null
    }
}

/**
 * 文件内容匹配入口，查询结束或失败后均回收正则工作线程。
 *
 * @param options 查询选项
 * @returns 命中结果与扫描统计
 * @throws 查询为空、正则非法或匹配超时时抛出可读错误
 * @author xiangwei
 */
export async function grepKbFiles(options: KbGrepOptions): Promise<KbGrepResult> {
    const startedAt = Date.now()
    const query = options.query.trim()
    if (!query) throw new Error('请输入要匹配的关键字')
    const normalized = { ...options, query }
    const regex = options.useRegex ? await createGrepRegexMatcher(normalized) : undefined
    try {
        const match = regex?.match ?? createGrepTextMatcher(normalized)
        return await scanFiles(normalized, match, startedAt)
    } finally {
        await regex?.dispose()
    }
}

/**
 * 扫描文件并累计统计，匹配器负责同步字面搜索或异步正则搜索。
 *
 * @param options 已清洗的查询选项
 * @param match 文本匹配器
 * @param startedAt 本轮开始时间
 * @returns 命中结果与扫描统计
 * @author xiangwei
 */
async function scanFiles(
    options: KbGrepOptions,
    match: TextMatcher,
    startedAt: number
): Promise<KbGrepResult> {
    const entries = await collectTextFiles(resolve(getFileRoot()))
    const files: KbGrepFile[] = []
    let scannedFiles = 0
    let scannedBytes = 0
    let skippedLarge = 0
    let matchCount = 0
    let truncated = false

    for (const entry of entries) {
        if (scannedFiles >= GREP_MAX_SCAN_FILES || scannedBytes >= GREP_MAX_SCAN_BYTES) {
            truncated = true
            break
        }
        if (files.length >= GREP_MAX_FILES || matchCount >= GREP_MAX_MATCHES) {
            truncated = true
            break
        }
        scannedFiles += 1
        const hit = options.fileNameOnly
            ? await matchByFileName(entry, match)
            : await matchByContent(
                  entry,
                  match,
                  (bytes) => {
                      scannedBytes += bytes
                  },
                  () => {
                      skippedLarge += 1
                  }
              )
        if (!hit) continue
        files.push(hit)
        matchCount += hit.match_count
    }

    return {
        query: options.query,
        files,
        file_count: files.length,
        match_count: matchCount,
        scanned_files: scannedFiles,
        scanned_bytes: scannedBytes,
        skipped_large: skippedLarge,
        truncated,
        took_ms: Date.now() - startedAt
    }
}

/**
 * 读取、解码并匹配单个文件，磁盘读取失败可跳过，匹配失败必须向上抛出。
 *
 * @param entry 文件条目
 * @param match 文本匹配器
 * @param addBytes 累计读取字节数回调
 * @param countSkipped 超大文件计数回调
 * @returns 命中文件，未命中时返回 null
 * @author xiangwei
 */
async function matchByContent(
    entry: GrepEntry,
    match: TextMatcher,
    addBytes: (bytes: number) => void,
    countSkipped: () => void
): Promise<KbGrepFile | null> {
    let info
    try {
        info = await stat(entry.path)
    } catch {
        return null
    }
    if (info.size > GREP_MAX_FILE_BYTES) {
        countSkipped()
        return null
    }
    let text: string
    try {
        const buffer = await readFile(entry.path)
        addBytes(buffer.length)
        text = decodeFileText(buffer).text
    } catch {
        // 单个文件读取失败时跳过，不阻塞整体搜索。
        return null
    }
    const { lines, total } = await match(text)
    if (total === 0) return null
    return toGrepFile(entry, info, lines, total, total > lines.length)
}
