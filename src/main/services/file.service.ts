/**
 * 文件管理业务服务
 *
 * 覆盖文件管理根目录内的文件浏览、文本文件读写与系统打开。
 * 安全约束：所有操作限定在文件管理根目录（设置页可配置，默认 data/corex）内，
 * 防止路径穿越访问任意文件。
 */

import { execFile } from 'node:child_process'
import {
    access,
    cp,
    lstat,
    mkdir,
    readdir,
    readFile,
    realpath,
    rename,
    rm,
    stat,
    writeFile
} from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { clipboard, dialog, shell } from 'electron'
import { getAppDataPath } from '../utils/app-data-path'
import { logger } from '../utils/logger'
import { decodeFileText, encodeFileText, type FileTextContent } from './file-encoding'
import { getFileRoot, getSettings } from './settings.service'
import { MAX_EDITABLE_FILE_SIZE, TASK_WORKDIR_MARKER } from '@shared/constants'
import type {
    ConflictMode,
    FileConflictInfo,
    FileDeleteResult,
    FileEntry,
    FileMoveResult,
    FileProbe,
    SaveAsResult
} from '@shared/types'

/** 可编辑文本文件扩展名（统一小写，不含点号） */
const TEXT_EXTENSIONS = [
    'md',
    'markdown',
    'txt',
    'text',
    'json',
    'yml',
    'yaml',
    'xml',
    'csv',
    'tsv',
    'log',
    'ini',
    'conf',
    'cfg',
    'env',
    'gitignore',
    'js',
    'mjs',
    'cjs',
    'ts',
    'mts',
    'cts',
    'jsx',
    'tsx',
    'vue',
    'svelte',
    'css',
    'scss',
    'less',
    'html',
    'htm',
    'sql',
    'java',
    'py',
    'rb',
    'go',
    'rs',
    'c',
    'h',
    'cpp',
    'hpp',
    'cs',
    'php',
    'sh',
    'bat',
    'ps1',
    'properties',
    'toml'
]

/** 搜索最大返回条数（防止大目录拖垮前端） */
const SEARCH_MAX_RESULTS = 200

/** 搜索最大递归深度（防御异常深目录） */
const SEARCH_MAX_DEPTH = 32

/** 临时文件缓存目录名（位于程序数据目录 data/ 下，缓存未保存的临时文件） */
export const TEMP_DIR_NAME = '临时文件'

/** 临时文件基础名（不含扩展名，多个时递增后缀：临时文件.md、临时文件1.md…） */
const TEMP_BASE_NAME = '临时文件'
let nextTempFileIndex = 0

/** Windows DROPFILES 结构头长度（前 20 字节：文件列表偏移 + 坐标 + Unicode 标志） */
const DROPFILES_HEADER_LEN = 20

/** 本会话内经「另存为」选定或临时文件缓存、位于文件管理根目录外的路径集合（允许读写） */
const approvedExternalPaths = new Set<string>()

/** 同一路径的写入队列，保证应用内基线核对与写入按请求顺序执行。 */
const fileWriteQueues = new Map<string, Promise<boolean>>()

/** 保留两者模式的目标序号上限（防止极端情况下死循环） */
const UNIQUE_NAME_MAX_INDEX = 10000

/**
 * 提取异常信息文本
 *
 * @param error 异常
 * @returns 异常信息字符串
 */
function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

/**
 * 计算不冲突的目标路径（保留两者：名称后追加递增序号，如 报告 (1).md）
 *
 * @param dir 目标目录绝对路径
 * @param name 期望名称（含扩展名）
 * @returns 不冲突的绝对路径
 */
async function uniqueTargetPath(dir: string, name: string): Promise<string> {
    const ext = extname(name)
    const base = ext ? name.slice(0, name.length - ext.length) : name
    for (let index = 1; index <= UNIQUE_NAME_MAX_INDEX; index++) {
        const candidate = join(dir, `${base} (${index})${ext}`)
        try {
            await access(candidate)
            // 已存在，继续尝试下一个序号
        } catch {
            return candidate
        }
    }
    return join(dir, `${base} (${UNIQUE_NAME_MAX_INDEX})${ext}`)
}

/**
 * 按扩展名判断是否为可编辑文本文件
 *
 * @param name 文件名（可含路径）
 * @returns 是否为文本文件
 */
export function isTextFile(name: string): boolean {
    const ext = extname(name).slice(1).toLowerCase()
    return ext !== '' && TEXT_EXTENSIONS.includes(ext)
}

/**
 * 判断是否为 Office 打开文档时产生的临时 / 锁文件（~$ 开头，Word / Excel / PPT 通用）
 *
 * 如 ~$需求方案.docx、~$数据.xlsx、~$演示.pptx——文档开着时由 Office 生成，
 * 不是真实文档，不应参与转换 / 展示。
 *
 * @param name 文件名（可含路径，取 basename 后判断）
 * @returns 是否 Office 临时文件
 */
export function isOfficeTempFile(name: string): boolean {
    const base = name.slice(Math.max(name.lastIndexOf('\\'), name.lastIndexOf('/')) + 1)
    return base.startsWith('~$')
}

/**
 * 把请求路径锚定在文件管理根目录内
 *
 * 相对路径按根目录解析；绝对路径校验必须在根目录内，
 * 防止 ../ 或盘符穿越。
 *
 * @param target 请求的文件 / 目录路径
 * @returns 规范化的绝对路径
 * @throws 越出根目录时抛出异常
 */
export function resolveSafe(target: string): string {
    const root = resolve(getFileRoot())
    const fullPath = resolve(isAbsolute(target) ? target : join(root, target))
    const isInside = fullPath === root || fullPath.startsWith(root + sep)
    if (!isInside) {
        throw new Error('路径超出文件管理根目录，拒绝访问')
    }
    return fullPath
}

/**
 * 列出目录下的条目（目录在前，按名称升序排序）
 *
 * @param dir 目录路径（缺省为文件管理根目录）
 * @returns 目录条目列表
 */
export async function listDirectory(dir?: string): Promise<FileEntry[]> {
    const target = resolveSafe(dir ?? '')
    const dirents = await readdir(target, { withFileTypes: true })
    // 未开启显示隐藏文件时，过滤以 . 开头的条目（.git / .env 等）；
    // 任务工作目录标记（.corex-task）为内部文件、Office 临时锁文件（~$ 开头）也强制隐藏
    const showHidden = getSettings().showHiddenFiles
    const visible = dirents.filter(
        (d) =>
            !isOfficeTempFile(d.name) &&
            d.name !== TASK_WORKDIR_MARKER &&
            (showHidden || !d.name.startsWith('.'))
    )
    const entries = await Promise.all(
        visible.map(async (dirent) => {
            const path = join(target, dirent.name)
            const isDir = dirent.isDirectory()
            try {
                const info = await stat(path)
                return {
                    ...toEntry(dirent.name, path, isDir, isDir ? 0 : info.size),
                    ...entryTimes(info)
                }
            } catch {
                // 单个条目失联不阻塞目录列表，保留文件类型但不显示时间。
                return toEntry(dirent.name, path, isDir)
            }
        })
    )
    // 目录在前，同类型按名称升序（localeCompare 兼容中文）
    return entries.sort(
        (a, b) => Number(b.is_dir) - Number(a.is_dir) || a.name.localeCompare(b.name)
    )
}

/**
 * 深度优先遍历文件根内条目（按文件页可见性规则过滤）
 *
 * 与目录列表 / 文件名搜索同一套规则：任务标记文件与 Office 锁文件强制排除，
 * 隐藏文件按 showHidden 决定；个别目录读取失败（权限等）跳过，不阻塞整体遍历。
 *
 * @param dir 当前目录
 * @param showHidden 是否包含隐藏文件
 * @param depth 当前深度（根目录为 0）
 */
async function* walkVisibleEntries(
    dir: string,
    showHidden: boolean,
    depth = 0
): AsyncGenerator<{ path: string; name: string; isDir: boolean; depth: number }> {
    // 防御异常深目录
    if (depth > SEARCH_MAX_DEPTH) {
        return
    }
    let dirents
    try {
        dirents = await readdir(dir, { withFileTypes: true })
    } catch {
        return
    }
    for (const dirent of dirents) {
        // 任务工作目录标记为内部文件、Office 临时锁文件均不参与搜索
        if (dirent.name === TASK_WORKDIR_MARKER || isOfficeTempFile(dirent.name)) {
            continue
        }
        if (!showHidden && dirent.name.startsWith('.')) {
            continue
        }
        const path = join(dir, dirent.name)
        if (dirent.isDirectory()) {
            yield { path, name: dirent.name, isDir: true, depth }
            yield* walkVisibleEntries(path, showHidden, depth + 1)
        } else if (dirent.isFile()) {
            yield { path, name: dirent.name, isDir: false, depth }
        }
    }
}

/**
 * 在文件管理根目录内按名称关键字搜索条目（递归，不区分大小写）
 *
 * 目录命中后仍继续向下搜索（其内部文件可能同样命中）；达到条数上限后提前停止。
 * 个别目录读取失败（权限等）跳过，不阻塞整体搜索。
 *
 * @param keyword 名称关键字（空白时返回空数组）
 * @returns 命中的条目列表（目录在前，同类型按名称升序）
 */
export async function searchFiles(keyword: string): Promise<FileEntry[]> {
    const root = resolve(getFileRoot())
    const keywordLower = keyword.trim().toLowerCase()
    if (!keywordLower) {
        return []
    }
    const results: FileEntry[] = []
    // 未开启显示隐藏文件时，隐藏条目不参与搜索（不命中也不向下递归）
    const showHidden = getSettings().showHiddenFiles

    for await (const entry of walkVisibleEntries(root, showHidden)) {
        if (results.length >= SEARCH_MAX_RESULTS) {
            break
        }
        if (!entry.name.toLowerCase().includes(keywordLower)) {
            continue
        }
        if (entry.isDir) {
            results.push(toEntry(entry.name, entry.path, true))
            continue
        }
        try {
            const info = await stat(entry.path)
            results.push(
                toEntry(entry.name, entry.path, false, info.size, info.mtime.toISOString())
            )
        } catch {
            // 个别文件 stat 失败降级为 0 大小
            results.push(toEntry(entry.name, entry.path, false, 0, ''))
        }
    }
    // 目录在前，同类型按名称升序（与目录列表一致）
    return results.sort(
        (a, b) => Number(b.is_dir) - Number(a.is_dir) || a.name.localeCompare(b.name)
    )
}

/**
 * 在指定目录下新建文件或目录（不允许重名）
 *
 * 文件名仅允许纯名称，不允许路径分隔符；目录根不可作为创建目标。
 *
 * @param dir 父目录路径（缺省为文件管理根目录）
 * @param name 新建条目名称（含扩展名）
 * @param isDir 是否为目录
 * @param content 新建文件的初始 UTF-8 文本
 * @returns 新建的目录条目
 * @throws 名称无效、目标已存在或越出根目录时抛出异常
 */
export async function createEntry(
    dir: string | undefined,
    name: string,
    isDir: boolean,
    content?: string
): Promise<FileEntry> {
    const targetDir = resolveSafe(dir ?? '')
    const trimmed = name.trim()
    if (!trimmed || trimmed === '.' || trimmed === '..') {
        throw new Error('名称无效')
    }
    if (trimmed.includes('/') || trimmed.includes('\\')) {
        throw new Error('名称不能包含路径分隔符')
    }
    const target = resolveSafe(join(targetDir, trimmed))
    // 目标已存在时拒绝创建，避免覆盖
    let targetExists = false
    try {
        await stat(target)
        targetExists = true
    } catch {
        // 目标不存在，允许创建
    }
    if (targetExists) {
        throw new Error('同名文件或目录已存在')
    }
    if (isDir) {
        if (content !== undefined) throw new Error('目录不能包含初始内容')
        await mkdir(target, { recursive: false })
        return toEntry(trimmed, target, true)
    }
    const text = content ?? ''
    if (content !== undefined) await assertRealParentInsideRoot(target)
    await writeFile(target, text, { flag: 'wx' })
    return toEntry(trimmed, target, false, Buffer.byteLength(text), new Date().toISOString())
}

/**
 * 读取文本文件内容（自动检测编码）
 *
 * 按 BOM / 内容推断编码并解码（UTF-8 优先，中文回退 GB18030），
 * 编码与 BOM 信息随内容返回，供状态栏展示与保存时原样写回。
 *
 * @param path 文件绝对路径
 * @returns 文本内容与编码信息
 * @throws 非文本文件或超大文件时抛出异常
 */
export async function readTextFile(path: string): Promise<FileTextContent> {
    const root = resolve(getFileRoot())
    const full = resolve(path)
    // 根目录外路径仅允许会话内经「另存为」选定或临时文件缓存的路径
    const inside = full === root || full.startsWith(root + sep)
    if (!inside && !approvedExternalPaths.has(full)) {
        throw new Error('路径超出文件管理根目录，拒绝访问')
    }
    const target = inside ? resolveSafe(full) : full
    if (!isTextFile(target)) {
        throw new Error('该文件不是可编辑文本文件')
    }
    const info = await stat(target)
    if (info.isDirectory()) {
        throw new Error('目录不能作为文件读取')
    }
    if (info.size > MAX_EDITABLE_FILE_SIZE) {
        throw new Error('文件超过 10MB，无法在编辑器中打开（可用系统应用处理）')
    }
    return decodeFileText(await readFile(target))
}

/**
 * 检查文件及父目录身份，父目录不可用时不推断文件已删除。
 *
 * @param path 文件路径
 * @returns 文件状态，父目录无法确认时为 null
 * @author xiangwei
 */
export async function probeFile(path: string): Promise<FileProbe | null> {
    const root = resolve(getFileRoot())
    const full = resolve(path)
    const inside = full === root || full.startsWith(root + sep)
    if (!inside && !approvedExternalPaths.has(full)) {
        throw new Error('路径超出文件管理根目录，拒绝访问')
    }
    const target = inside ? resolveSafe(full) : full
    let parent
    try {
        parent = await stat(dirname(target), { bigint: true })
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
    }
    if (!parent.isDirectory()) return null
    const parentId = parent.ino ? `${parent.dev}:${parent.ino}` : null
    try {
        const info = await lstat(target)
        return { present: true, parentId, ...entryTimes(info) }
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return { present: false, parentId }
        }
        throw error
    }
}

/**
 * 写入文本文件内容（按原编码写回，还原 BOM），同一路径的请求串行执行。
 *
 * 可选 expected 为调用方最后确认的磁盘基线；缺省时保留直接写入的旧契约。
 *
 * @param path 文件绝对路径
 * @param content 文本内容
 * @param encoding 目标编码（缺省 utf-8）
 * @param bom 是否前置 BOM（缺省 false）
 * @param expected 预期的磁盘文本、编码与 BOM
 * @returns 写入成功为 true；磁盘不匹配预期基线为 false
 * @throws 路径、编码或文件读写失败时抛出异常
 * @author xiangwei
 */
export async function writeTextFile(
    path: string,
    content: string,
    encoding = 'utf-8',
    bom = false,
    expected?: FileTextContent
): Promise<boolean> {
    const full = resolve(path)
    const key = process.platform === 'win32' ? full.toLowerCase() : full
    const baseline = expected ? { ...expected } : undefined
    const previous = fileWriteQueues.get(key) ?? Promise.resolve(false)
    const task = previous
        .catch(() => false)
        .then(() => persistTextFile(full, content, encoding, bom, baseline))
    fileWriteQueues.set(key, task)
    try {
        return await task
    } finally {
        if (fileWriteQueues.get(key) === task) fileWriteQueues.delete(key)
    }
}

/**
 * 在路径队列内检查访问边界和磁盘基线，然后异步写入。
 *
 * 此处没有操作系统文件锁，外部进程仍可能在读取与写入两个系统调用之间修改文件。
 *
 * @param full 已规范化的绝对路径
 * @param content 待写入文本
 * @param encoding 目标编码
 * @param bom 是否写入 BOM
 * @param expected 入队时的预期基线快照
 * @returns 是否写入；基线不一致时不写入并返回 false
 * @author xiangwei
 */
async function persistTextFile(
    full: string,
    content: string,
    encoding: string,
    bom: boolean,
    expected?: FileTextContent
): Promise<boolean> {
    const bytes = encodeFileText(content, encoding, bom)
    const root = resolve(getFileRoot())
    const inside = full === root || full.startsWith(root + sep)
    // 根目录外路径仅允许本会话内经「另存为」或临时文件登记的目标。
    if (!inside && !approvedExternalPaths.has(full)) {
        throw new Error('路径超出文件管理根目录，拒绝访问')
    }
    const target = inside ? resolveSafe(full) : full
    if (inside && !isTextFile(target)) {
        throw new Error('该文件不是可编辑文本文件')
    }
    if (expected) {
        const current = decodeFileText(await readFile(target))
        if (
            current.text !== expected.text ||
            current.encoding !== expected.encoding ||
            current.bom !== expected.bom
        ) {
            return false
        }
    }
    await writeFile(target, bytes)
    return true
}

/**
 * 重命名文件或目录
 *
 * 仅允许在同一目录内改名（新名称不含路径分隔符），不允许跨目录移动。
 *
 * @param path 文件 / 目录绝对路径
 * @param newName 新名称（含扩展名，不含路径）
 * @returns 是否重命名成功
 * @throws 名称无效、目标已存在或越出根目录时抛出异常
 */
export async function renamePath(path: string, newName: string): Promise<boolean> {
    const root = resolve(getFileRoot())
    const full = resolve(path)
    const inside = full === root || full.startsWith(root + sep)
    // 根目录外路径仅允许会话内登记的临时文件缓存 / 另存为目标（与读写 / 删除同一白名单）
    if (!inside && !approvedExternalPaths.has(full)) {
        throw new Error('路径超出文件管理根目录，拒绝访问')
    }
    const target = inside ? resolveSafe(full) : full
    if (target === root) {
        throw new Error('不能重命名文件管理根目录')
    }
    const name = newName.trim()
    if (!name || name === '.' || name === '..') {
        throw new Error('名称无效')
    }
    if (name.includes('/') || name.includes('\\')) {
        throw new Error('名称不能包含路径分隔符')
    }
    // 名称已校验不含分隔符：根内路径仍走锚定校验，根外路径与原文件同目录
    const newPath = inside ? resolveSafe(join(dirname(target), name)) : join(dirname(target), name)
    // 目标已存在时拒绝覆盖
    let targetExists = false
    try {
        await stat(newPath)
        targetExists = true
    } catch {
        // 目标不存在，允许重命名
    }
    if (targetExists) {
        throw new Error('同名文件或目录已存在')
    }
    await rename(target, newPath)
    // 白名单随路径迁移（临时文件改名后仍可读写，关闭标签时能清理缓存）
    if (approvedExternalPaths.delete(target)) {
        approvedExternalPaths.add(newPath)
    }
    return true
}

/**
 * 删除文件或目录（目录递归删除）
 *
 * 仅限文件管理根目录内，根目录本身不可删除。
 *
 * @param path 文件 / 目录绝对路径
 * @returns 是否删除成功
 * @throws 目标不存在或越出根目录时抛出异常
 */
export async function deletePath(path: string): Promise<boolean> {
    const root = resolve(getFileRoot())
    const full = resolve(path)
    // 根目录外路径仅允许删除会话内登记的临时文件缓存 / 另存为目标
    if (full !== root && !full.startsWith(root + sep)) {
        if (!approvedExternalPaths.has(full)) {
            throw new Error('路径超出文件管理根目录，拒绝访问')
        }
        await rm(full, { recursive: true, force: false })
        approvedExternalPaths.delete(full)
        return true
    }
    const target = resolveSafe(full)
    if (target === root) {
        throw new Error('不能删除文件管理根目录')
    }
    await rm(target, { recursive: true, force: false })
    return true
}

/**
 * 用系统默认应用打开文件或目录
 *
 * Word / PPT / Excel / PDF 等二进制文件调用系统关联程序打开。
 *
 * @param path 文件或目录绝对路径
 * @param reveal 是否在文件管理器中定位文件；目录仍直接打开
 * @returns 是否成功拉起系统应用
 * @throws 系统未注册关联应用时抛出异常
 */
export async function openWithSystem(path: string, reveal = false): Promise<boolean> {
    const target = resolveSafe(path)
    if (reveal && !(await stat(target)).isDirectory()) {
        shell.showItemInFolder(target)
        return true
    }
    const error = await shell.openPath(target)
    if (error) {
        throw new Error(`系统未能打开文件：${error}`)
    }
    return true
}

/**
 * 创建下一个可用临时文件（临时文件.md、临时文件1.md、临时文件2.md…）
 *
 * 临时文件缓存在程序数据目录的「临时文件」目录下（data/临时文件，不进入文件管理根目录），
 * 不自动保存；用户保存时经「另存为」选择目标位置（默认落在文件管理根目录）。
 *
 * @returns 新建的临时文件条目
 */
export async function createTempFile(): Promise<FileEntry> {
    const tempDir = getAppDataPath(TEMP_DIR_NAME)
    await mkdir(tempDir, { recursive: true })
    for (;;) {
        const index = nextTempFileIndex++
        const name = index === 0 ? `${TEMP_BASE_NAME}.md` : `${TEMP_BASE_NAME}${index}.md`
        const target = join(tempDir, name)
        try {
            // 原子占用缓存路径；旧缓存与其他进程占用的名字直接跳过。
            await writeFile(target, '', { flag: 'wx' })
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
            throw error
        }
        approvedExternalPaths.add(resolve(target))
        return toEntry(name, target, false, 0, new Date().toISOString())
    }
}

/**
 * 另存为：弹出系统保存对话框并把内容写入用户选择的位置
 *
 * 目标位置由用户选择（可位于文件管理根目录之外），默认目录为文件管理根目录。
 *
 * @param path 源文件路径（用于默认文件名）
 * @param content 要写入的文本内容
 * @param defaultDir 默认保存目录（缺省为文件管理根目录）
 * @param suggestedName 临时文件识别格式后用于保存对话框的默认文件名
 * @returns 保存结果（用户取消时 saved 为 false）
 */
export async function saveTextAs(
    path: string,
    content: string,
    defaultDir?: string,
    suggestedName?: string
): Promise<SaveAsResult> {
    const name = suggestedName?.trim()
    if (
        name !== undefined &&
        (!name || name === '.' || name === '..' || /[/\\:*?"<>|]/.test(name) || name.includes('\0'))
    ) {
        throw new Error('另存为文件名无效')
    }
    const fallbackDir = defaultDir?.trim() || getFileRoot()
    const result = await dialog.showSaveDialog({
        title: '保存文件',
        defaultPath: join(fallbackDir, name ?? basename(path))
    })
    if (result.canceled || !result.filePath) {
        return { saved: false, path: '' }
    }
    await writeFile(result.filePath, content, 'utf-8')
    // 目标在根目录外时登记为允许继续写入的路径（后续 Ctrl+S 直接写回该位置）
    const full = resolve(result.filePath)
    const root = resolve(getFileRoot())
    if (full !== root && !full.startsWith(root + sep)) {
        approvedExternalPaths.add(full)
    }
    return { saved: true, path: result.filePath }
}

/**
 * 移动文件或目录到目标目录（目标已存在时拒绝覆盖）
 *
 * rename 跨盘 / 被占用失败时回退为「复制 + 删除源」，保证移动不丢数据。
 *
 * @param from 源文件 / 目录绝对路径
 * @param toDir 目标目录绝对路径（须为根目录内目录）
 * @returns 是否移动成功
 * @throws 源不存在、目标已存在、移动到自身 / 子目录内或越出根目录时抛出异常
 */
export async function movePath(
    from: string,
    toDir: string,
    opts?: { onConflict?: ConflictMode }
): Promise<string> {
    const source = resolveSafe(from)
    if (source === resolve(getFileRoot())) {
        throw new Error('不能移动文件管理根目录')
    }
    const targetDir = resolveSafe(toDir)
    const mode = opts?.onConflict ?? 'skip'
    // 目录不能移动到自身或其子目录内（目标会落在源内部，导致删除连带删除目标）
    const initialTarget = join(targetDir, basename(source))
    if (initialTarget.startsWith(source + sep)) {
        throw new Error('不能把目录移动到自身或其子目录内')
    }
    // 目标与原位置相同（移动到自身所在目录的同名位置）：无操作，绝不做覆盖删除
    if (resolve(source) === resolve(initialTarget)) {
        return initialTarget
    }
    // 目标已存在：按冲突处理方式决定覆盖 / 保留两者 / 失败
    let target = initialTarget
    let targetExists = false
    try {
        await access(target)
        targetExists = true
    } catch {
        // 目标不存在，允许移动
    }
    if (targetExists) {
        if (mode === 'skip') {
            throw new Error(`目标位置已存在同名条目：${basename(source)}`)
        }
        if (mode === 'rename') {
            target = await uniqueTargetPath(targetDir, basename(source))
        } else {
            // overwrite：先移除旧目标再移动（避免静默丢数据，覆盖前已由前端弹窗确认）
            await rm(target, { recursive: true, force: true })
        }
    }
    try {
        await rename(source, target)
    } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code
        // 跨盘 / 被其他程序占用（杀软、云同步）时回退为「复制 + 删除源」
        if (code === 'EXDEV' || code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
            await cp(source, target, { recursive: true })
            await rm(source, { recursive: true, force: true })
        } else {
            throw error
        }
    }
    return target
}

/**
 * 批量移动文件 / 目录到目标目录（多选移动 / 剪切粘贴共用）
 *
 * 逐个调用 movePath，单个条目失败（移入自身、越界等）不阻断其余条目，
 * 失败原因一并返回，由调用方决定提示与重试。
 *
 * @param paths 源路径列表
 * @param toDir 目标目录绝对路径（空串表示文件管理根目录）
 * @param opts 冲突处理选项（同名条目：skip 跳过 / overwrite 覆盖 / rename 保留两者）
 * @returns 批量移动结果（成功条目含源 → 目标路径，失败条目含原因）
 */
export async function moveMany(
    paths: string[],
    toDir: string,
    opts?: { onConflict?: ConflictMode }
): Promise<FileMoveResult> {
    // 目标目录合法性前置校验：非法目标整体失败（避免逐条重复报错）
    resolveSafe(toDir)
    const moved: FileMoveResult['moved'] = []
    const failed: FileMoveResult['failed'] = []
    for (const from of paths) {
        if (!from || !from.trim()) {
            failed.push({ path: from, reason: '路径为空' })
            continue
        }
        try {
            const to = await movePath(from, toDir, opts)
            moved.push({ from, to })
        } catch (error) {
            // 单个条目移动失败不阻断其余条目，原因随结果返回
            failed.push({ path: from, reason: errorMessage(error) })
        }
    }
    return { moved, failed }
}

/**
 * 把文件路径列表写入系统剪贴板（CF_HDROP）
 *
 * 现代 Chromium 的 clipboard.writeBuffer('FileNameW') 只会注册同名自定义格式，
 * 资源管理器只认标准 CF_HDROP（格式 15），因此写入经 PowerShell 的
 * SetFileDropList（COM 剪贴板，真正的 CF_HDROP），外部程序可直接粘贴复制。
 * 非 Windows 平台退回 Electron 原生写入（尽力而为）。
 *
 * @param paths 文件绝对路径列表
 * @returns 是否写入成功
 */
export async function writeFilesToClipboard(paths: string[]): Promise<boolean> {
    const list = paths.filter((p) => p && p.trim())
    if (!list.length) {
        return false
    }
    if (process.platform === 'win32') {
        try {
            await runPowerShell(buildWriteClipboardScript(list))
            return true
        } catch (error) {
            // 失败原因落主进程日志（含 PowerShell stderr），便于排查剪贴板写入失败根因
            const message = error instanceof Error ? error.message : String(error)
            logger.error(`写入文件列表到剪贴板失败（${list.length} 个条目）：${message}`, error)
            return false
        }
    }
    const header = Buffer.alloc(DROPFILES_HEADER_LEN)
    // pFiles：文件列表相对结构起始的偏移；fWide：文件名使用 Unicode
    header.writeUInt32LE(DROPFILES_HEADER_LEN, 0)
    header.writeUInt32LE(1, 16)
    const text = list.map((p) => `${p}\0`).join('') + '\0'
    clipboard.writeBuffer('FileNameW', Buffer.concat([header, Buffer.from(text, 'utf16le')]))
    return true
}

/**
 * 读取系统剪贴板中的文件路径列表（CF_HDROP）
 *
 * Windows 优先读取完整 CF_HDROP 列表，避免 FileNameW 别名只返回首个文件；
 * 其余情况读取 FileNameW，兼容带 / 不带 DROPFILES 头的两种写入。
 *
 * @returns 文件绝对路径列表（剪贴板无文件时为空数组）
 */
export async function readFilesFromClipboard(): Promise<string[]> {
    if (process.platform === 'win32') {
        const paths = await runPowerShellReadFiles()
        if (paths.length) return paths
    }
    const buffer = clipboard.readBuffer('FileNameW')
    if (buffer && buffer.length > 0) {
        const offset =
            buffer.length >= DROPFILES_HEADER_LEN && buffer.readUInt32LE(0) === DROPFILES_HEADER_LEN
                ? DROPFILES_HEADER_LEN
                : 0
        const paths = buffer
            .slice(offset)
            .toString('utf16le')
            .split('\0')
            .map((p) => p.trim())
            .filter(Boolean)
        if (paths.length) {
            return paths
        }
    }
    return []
}

/**
 * 构造 PowerShell 写入文件列表脚本（路径经 JSON 注入，单引号转义避免注入）
 *
 * @param paths 文件绝对路径列表
 * @returns PowerShell 脚本
 */
function buildWriteClipboardScript(paths: string[]): string {
    const json = JSON.stringify(paths).replace(/'/g, "''")
    return [
        "$ErrorActionPreference = 'Stop'",
        'Add-Type -AssemblyName System.Windows.Forms',
        `$paths = ConvertFrom-Json '${json}'`,
        '$list = New-Object System.Collections.Specialized.StringCollection',
        'foreach ($p in $paths) { [void]$list.Add([string]$p) }',
        '[System.Windows.Forms.Clipboard]::SetFileDropList($list)'
    ].join('\n')
}

/**
 * 执行一次 PowerShell 脚本
 *
 * -EncodedCommand（Base64 UTF-16LE）规避引号转义；-STA 满足剪贴板 COM 单线程要求；
 * windowsHide 避免 GUI 程序弹出控制台窗口。
 *
 * @param script PowerShell 脚本
 * @returns 脚本成功执行时 resolve
 */
function runPowerShell(script: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const encoded = Buffer.from(script, 'utf16le').toString('base64')
        execFile(
            'powershell.exe',
            ['-NoProfile', '-STA', '-EncodedCommand', encoded],
            { windowsHide: true, timeout: 15000 },
            (error, _stdout, stderr) => {
                if (error) {
                    // 把 PowerShell 的 stderr 一并带上，确保日志能定位真实原因
                    const detail = String(stderr ?? '').trim()
                    reject(new Error(detail ? `${error.message}：${detail}` : error.message))
                } else {
                    resolve()
                }
            }
        )
    })
}

/**
 * 经 PowerShell 读取剪贴板文件列表（CF_HDROP）
 *
 * @returns 文件绝对路径列表（无文件时为空数组）
 */
async function runPowerShellReadFiles(): Promise<string[]> {
    const script = [
        "$ErrorActionPreference = 'Stop'",
        '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false',
        'Add-Type -AssemblyName System.Windows.Forms',
        '$list = [System.Windows.Forms.Clipboard]::GetFileDropList()',
        'if ($list) { foreach ($f in $list) { [Console]::WriteLine($f) } }'
    ].join('\n')
    return new Promise((resolve, reject) => {
        const encoded = Buffer.from(script, 'utf16le').toString('base64')
        execFile(
            'powershell.exe',
            ['-NoProfile', '-STA', '-EncodedCommand', encoded],
            { windowsHide: true, timeout: 15000 },
            (error, stdout) => {
                if (error) {
                    reject(error)
                    return
                }
                resolve(
                    stdout
                        .split(/\r?\n/)
                        .map((p) => p.trim())
                        .filter(Boolean)
                )
            }
        )
    })
}

/**
 * 递归删除目录内全部任务工作目录标记（复制出的目录不是任务目录）
 *
 * 复制 / 粘贴含标记的任务目录时,副本若保留标记会声称同一任务,造成重复认领;
 * 复制后统一递归剥离,副本成为普通目录。
 *
 * @param dir 目录绝对路径（文件复制时同样调用,内部自动跳过）
 */
async function stripWorkdirMarkers(dir: string): Promise<void> {
    let entries
    try {
        entries = await readdir(dir, { withFileTypes: true })
    } catch {
        // 目录不可读（文件条目 / 已删除）:无需剥离
        return
    }
    for (const entry of entries) {
        const child = join(dir, entry.name)
        if (entry.isDirectory()) {
            await stripWorkdirMarkers(child)
        } else if (entry.name === TASK_WORKDIR_MARKER) {
            await rm(child, { force: true }).catch(() => undefined)
        }
    }
}

/**
 * 把系统剪贴板中的文件（或显式传入的源列表）复制到目标目录
 *
 * 源可来自任意位置（资源管理器复制 / 外部程序拖入等），目标必须位于文件管理根目录内；
 * 目标已存在同名条目时按冲突处理方式决定跳过 / 覆盖 / 保留两者，个别源复制失败不阻断其余条目；
 * 复制出的目录剥离任务标记（副本不是任务目录）。
 *
 * @param toDir 目标目录绝对路径（缺省为文件管理根目录）
 * @param sources 显式源路径列表（缺省时读取系统剪贴板）
 * @param opts 冲突处理选项（同名条目：skip 跳过 / overwrite 覆盖 / rename 保留两者）
 * @returns 实际复制的条目列表
 */
export async function pasteEntries(
    toDir?: string,
    sources?: string[],
    opts?: { onConflict?: ConflictMode }
): Promise<FileEntry[]> {
    const targetDir = resolveSafe(toDir ?? '')
    const mode = opts?.onConflict ?? 'skip'
    const paths = sources && sources.length ? sources : await readFilesFromClipboard()
    if (!paths.length) {
        return []
    }
    const copied: FileEntry[] = []
    for (const source of paths) {
        const name = basename(source)
        let target = join(targetDir, name)
        // 源与目标相同（同目录同名的自我粘贴）：自动保留两者生成副本，
        // 绝不走覆盖（覆盖会删除源文件本身）
        if (resolve(source) === resolve(target)) {
            target = await uniqueTargetPath(targetDir, name)
        }
        // 目标已存在：按冲突处理方式决定跳过 / 覆盖 / 保留两者
        let targetExists = false
        try {
            await access(target)
            targetExists = true
        } catch {
            // 目标不存在，允许复制
        }
        if (targetExists && mode === 'skip') {
            continue
        }
        try {
            if (targetExists && mode === 'rename') {
                target = await uniqueTargetPath(targetDir, name)
            } else if (targetExists && mode === 'overwrite') {
                // 先移除旧目标再复制（目标被占用 / 权限不足等失败不阻断其余条目）
                await rm(target, { recursive: true, force: true })
            }
            await cp(source, target, { recursive: true })
            // 复制出的目录剥离任务标记（副本不是任务目录，避免重复认领同一任务）
            await stripWorkdirMarkers(target)
            const info = await stat(target)
            copied.push(
                toEntry(
                    basename(target),
                    target,
                    info.isDirectory(),
                    info.isDirectory() ? 0 : info.size,
                    info.mtime.toISOString()
                )
            )
        } catch (error) {
            logger.warn(`粘贴失败：${source} → ${target}：${errorMessage(error)}`)
        }
    }
    return copied
}

/**
 * 预检一批路径移动到目标目录时的同名冲突（移动 / 粘贴前弹窗选择处理方式）
 *
 * 目标目录必须位于文件管理根目录内；源路径仅取 basename 拼目标，不做源合法性校验
 * （剪贴板源可能来自根目录外）。
 *
 * @param paths 源路径列表
 * @param toDir 目标目录绝对路径（空串表示文件管理根目录）
 * @returns 存在同名冲突的条目列表
 */
export async function checkConflicts(paths: string[], toDir: string): Promise<FileConflictInfo[]> {
    const targetDir = resolveSafe(toDir)
    const conflicts: FileConflictInfo[] = []
    for (const source of paths) {
        if (!source || !source.trim()) {
            continue
        }
        const target = join(targetDir, basename(source))
        // 源与目标相同（同目录同名的自我粘贴 / 移动）：自身不是冲突
        if (resolve(source) === resolve(target)) {
            continue
        }
        try {
            const info = await stat(target)
            conflicts.push({ path: source, name: basename(source), isDir: info.isDirectory() })
        } catch {
            // 目标不存在，无冲突
        }
    }
    return conflicts
}

/**
 * 批量删除文件 / 目录（目录递归删除）
 *
 * 逐个调用 deletePath，单个条目失败（越界 / 不存在等）不阻断其余条目。
 *
 * @param paths 文件 / 目录绝对路径列表
 * @returns 批量删除结果（成功与失败条目）
 */
export async function deleteMany(paths: string[]): Promise<FileDeleteResult> {
    return removeMany(paths, deletePath)
}

/** 批量移入系统回收站；系统拒绝时保留原条目，不执行永久删除。 */
export async function trashMany(paths: string[]): Promise<FileDeleteResult> {
    const result = await removeMany(paths, async (path) => {
        const target = resolveSafe(path)
        const root = resolve(getFileRoot())
        if (target === root) throw new Error('不能将文件管理根目录移到回收站')
        await assertRealParentInsideRoot(target)
        await shell.trashItem(target)
    })
    for (const { path, reason } of result.failed) {
        logger.warn(`移到回收站失败：${path}：${reason}`)
    }
    return result
}

/** 检查父目录的实际位置，避免通过目录链接写入或移除根目录外的文件。 */
async function assertRealParentInsideRoot(target: string): Promise<void> {
    const parent = relative(await realpath(getFileRoot()), await realpath(dirname(target)))
    if (isAbsolute(parent) || parent === '..' || parent.startsWith('..' + sep)) {
        throw new Error('路径超出文件管理根目录，拒绝访问')
    }
}

/** 逐个执行指定的移除操作，汇总成功与失败条目。 */
async function removeMany(
    paths: string[],
    remove: (path: string) => Promise<unknown>
): Promise<FileDeleteResult> {
    const deleted: string[] = []
    const failed: { path: string; reason: string }[] = []
    for (const path of paths) {
        if (!path || !path.trim()) {
            failed.push({ path, reason: '路径为空' })
            continue
        }
        try {
            await remove(path)
            deleted.push(path)
        } catch (error) {
            failed.push({ path, reason: errorMessage(error) })
        }
    }
    return { deleted, failed }
}

/**
 * 构造目录条目
 *
 * @param name 条目名称
 * @param path 绝对路径
 * @param isDir 是否为目录
 * @param size 文件大小
 * @param mtime 修改时间
 * @returns 目录条目
 */
function toEntry(name: string, path: string, isDir: boolean, size = 0, mtime = ''): FileEntry {
    return {
        name,
        path,
        is_dir: isDir,
        is_text: !isDir && isTextFile(basename(path)),
        size,
        mtime
    }
}

/** 不用状态变更时间代替文件系统未知的创建时间。 */
function entryTimes(
    info: Awaited<ReturnType<typeof stat>>
): Pick<FileEntry, 'mtime' | 'birthtime'> {
    return {
        mtime: info.mtime.toISOString(),
        birthtime: info.birthtimeMs > 0 ? info.birthtime.toISOString() : undefined
    }
}
