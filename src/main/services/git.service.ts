/**
 * 文件版本控制服务（git）
 *
 * 用系统 git 管理文件管理根目录：初始化版本库、提交更改、查看版本历史、回退到指定版本。
 * 所有 git 命令经 execFile 参数数组执行（不经 shell，规避注入）；
 * git 操作串行化（同一时间只允许一个 git 进程），避免并发读写冲突。
 * 根目录由调用方传入（api 层取当前文件管理根目录），本服务不依赖设置服务。
 */

import { execFile } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { GitStatus, GitVersion } from '@shared/types'

/** git 命令超时时间（毫秒，防止进程卡死） */
const GIT_TIMEOUT = 60_000

/** 单个 git 命令最大输出缓冲（字节，版本历史较大时仍可承载） */
const GIT_MAX_BUFFER = 16 * 1024 * 1024

/** 本地提交身份（仅写入当前版本库，不影响全局 git 配置） */
const LOCAL_USER_NAME = 'CoreX'
const LOCAL_USER_EMAIL = 'corex@local'

/** 首次开启时的初始提交说明 */
const INITIAL_COMMIT_MESSAGE = '初始化版本库'

const execFileAsync = promisify(execFile)

/** git 操作串行队列（前一任务完成后才执行下一个） */
let chain: Promise<unknown> = Promise.resolve()

/**
 * 串行执行 git 操作
 *
 * 所有对外异步方法都必须经此排队，保证同一版本库同时只有一个 git 进程。
 *
 * @param task 待执行的操作
 * @returns 操作结果
 */
function runExclusive<T>(task: () => Promise<T>): Promise<T> {
    const result = chain.then(task)
    chain = result.catch(() => undefined)
    return result
}

/**
 * 执行 git 命令并返回标准输出
 *
 * 失败时抛带 git 报错信息的异常（优先 stderr，其次 stdout）。
 *
 * @param root 文件管理根目录（git 工作区）
 * @param args 命令参数数组
 * @returns 标准输出（UTF-8 文本）
 * @throws git 命令失败或超时时抛出异常
 */
async function runGit(root: string, args: string[]): Promise<string> {
    try {
        // 关闭路径引号转义：core.quotePath 默认开启，会把中文等非 ASCII 路径
        // 输出成 \346\226\207 形式八进制转义，导致界面显示不出真实文件名
        const { stdout } = await execFileAsync('git', ['-c', 'core.quotePath=false', ...args], {
            cwd: root,
            timeout: GIT_TIMEOUT,
            maxBuffer: GIT_MAX_BUFFER,
            windowsHide: true,
            encoding: 'utf-8'
        })
        return stdout
    } catch (error) {
        const detail = (
            error as { stderr?: string; stdout?: string; message?: string }
        ).stderr?.trim()
        throw new Error(detail || 'git 命令执行失败')
    }
}

/**
 * 读取目录当前 git 分支名（工作区分支展示用，只读）
 *
 * 非 git 仓库 / git 未安装 / 命令失败时返回 null（不抛错）。
 *
 * @param root 任意目录（绝对路径，不限于文件管理根）
 * @returns 当前分支名（非仓库返回 null）
 */
export function getBranchName(root: string): Promise<string | null> {
    return runExclusive(async () => {
        try {
            const stdout = await runGit(root, ['rev-parse', '--abbrev-ref', 'HEAD'])
            return stdout.trim() || null
        } catch {
            // 非 git 仓库 / git 不可用：无分支
            return null
        }
    })
}

/**
 * 判断根目录是否已初始化版本库
 *
 * @param root 文件管理根目录
 * @returns 是否存在 .git 目录
 */
function hasDotGit(root: string): boolean {
    return existsSync(join(root, '.git'))
}

/**
 * 读取版本控制状态（内部实现，不排队，供排队方法内部复用）
 *
 * @param root 文件管理根目录
 * @returns 版本控制状态
 */
async function readStatus(root: string): Promise<GitStatus> {
    const empty: GitStatus = {
        initialized: false,
        dirty: false,
        changes: [],
        commitCount: 0,
        headHash: ''
    }
    if (!hasDotGit(root)) {
        return empty
    }
    try {
        // 不能对整个输出 trim：工作区修改行的首列状态是空格（" M"），
        // 剥掉首行前导空格会导致列错位，前端按 2 状态码 + 1 空格切路径会丢首个字符
        const statusOut = await runGit(root, ['status', '--porcelain'])
        const changes = statusOut.split(/\r?\n/).filter(Boolean)
        const countOut = (await runGit(root, ['rev-list', '--count', 'HEAD'])).trim()
        const commitCount = countOut ? Number(countOut) : 0
        let headHash = ''
        if (commitCount > 0) {
            headHash = (await runGit(root, ['rev-parse', '--short', 'HEAD'])).trim()
        }
        return { initialized: true, dirty: changes.length > 0, changes, commitCount, headHash }
    } catch {
        // 版本库异常（损坏 / git 不可用）：按未初始化处理，不阻断文件操作
        return empty
    }
}

/**
 * 检测系统是否安装了 git
 *
 * @returns 是否可用
 */
export async function isGitAvailable(): Promise<boolean> {
    try {
        const { stdout, stderr } = await execFileAsync('git', ['--version'], {
            timeout: 10_000,
            windowsHide: true,
            encoding: 'utf-8'
        })
        return stdout.trim().length > 0 || stderr.trim().length > 0
    } catch {
        return false
    }
}

/**
 * 确保根目录已初始化版本库
 *
 * 未初始化时执行 git init 并设置本地提交身份；版本库无任何提交时
 * 建立初始版本（允许空提交），保证版本历史非空、可回退。
 *
 * @param root 文件管理根目录
 * @returns 初始化后的版本控制状态
 * @throws git 不可用或初始化失败时抛出异常
 */
export function ensureRepo(root: string): Promise<GitStatus> {
    return runExclusive(async () => {
        if (!hasDotGit(root)) {
            await runGit(root, ['init'])
            await runGit(root, ['config', 'user.name', LOCAL_USER_NAME])
            await runGit(root, ['config', 'user.email', LOCAL_USER_EMAIL])
        }
        const status = await readStatus(root)
        if (status.commitCount === 0) {
            await runGit(root, ['add', '-A'])
            await runGit(root, ['commit', '-m', INITIAL_COMMIT_MESSAGE, '--allow-empty'])
        }
        return readStatus(root)
    })
}

/**
 * 移除根目录的版本控制（删除 .git）
 *
 * Windows 上进程句柄释放存在延迟，删除失败或残留时重试几次（删后必须校验，force 不抛错也可能残留）。
 *
 * @param root 文件管理根目录
 */
export async function removeRepo(root: string): Promise<void> {
    const gitDir = join(root, '.git')
    if (!existsSync(gitDir)) {
        return
    }
    for (let attempt = 0; attempt < 10; attempt++) {
        try {
            rmSync(gitDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
        } catch {
            // 句柄未释放：等待后重试
        }
        if (!existsSync(gitDir)) {
            return
        }
        await new Promise((resolve) => setTimeout(resolve, 250))
    }
}

/**
 * 查询版本控制状态
 *
 * @param root 文件管理根目录
 * @returns 版本控制状态（未初始化时返回未初始化状态）
 */
export function getGitStatus(root: string): Promise<GitStatus> {
    return runExclusive(() => readStatus(root))
}

/**
 * 提交文件根目录内的全部更改（git add -A + git commit）
 *
 * @param root 文件管理根目录
 * @param message 提交说明
 * @returns 提交后的版本控制状态
 * @throws 版本控制未初始化或无更改可提交时抛出异常
 */
export function commitChanges(root: string, message: string): Promise<GitStatus> {
    return runExclusive(async () => {
        if (!hasDotGit(root)) {
            throw new Error('版本控制未初始化，请先在设置中开启')
        }
        const before = (await runGit(root, ['status', '--porcelain'])).trim()
        if (!before) {
            throw new Error('没有可提交的更改')
        }
        await runGit(root, ['add', '-A'])
        await runGit(root, ['commit', '-m', message])
        return readStatus(root)
    })
}

/**
 * 查看版本历史（新 → 旧）
 *
 * @param root 文件管理根目录
 * @returns 版本记录列表（无版本库时为空数组）
 */
export function listVersions(root: string): Promise<GitVersion[]> {
    return runExclusive(async () => {
        if (!hasDotGit(root)) {
            return []
        }
        // -z 让 git 用 NUL 分隔记录（普通 format 用换行分隔，会污染字段），
        // 格式尾部不追加 %x00，保证 split 后 4 字段对齐
        const out = await runGit(root, ['log', '-z', '--pretty=format:%H%x00%h%x00%ct%x00%s'])
        if (!out) {
            return []
        }
        const fields = out.split('\0')
        const versions: GitVersion[] = []
        // 每条记录 4 个字段，按步长 4 解析
        for (let i = 0; i + 3 < fields.length; i += 4) {
            const [hash, shortHash, ct, subject] = fields.slice(i, i + 4)
            versions.push({
                hash,
                shortHash,
                subject,
                timestamp: new Date(Number(ct) * 1000).toISOString(),
                isHead: i === 0
            })
        }
        return versions
    })
}

/**
 * 回退到指定版本（git reset --hard）
 *
 * 工作区与后续提交一并重置为该版本内容，目标版本不存在时报错。
 *
 * @param root 文件管理根目录
 * @param hash 目标版本哈希（完整或短哈希）
 * @returns 回退后的版本控制状态
 * @throws 版本控制未初始化或目标版本不存在时抛出异常
 */
export function rollbackTo(root: string, hash: string): Promise<GitStatus> {
    return runExclusive(async () => {
        if (!hasDotGit(root)) {
            throw new Error('版本控制未初始化，请先在设置中开启')
        }
        // 先校验目标版本存在，避免 reset 报出晦涩错误
        await runGit(root, ['rev-parse', '--verify', `${hash}^{commit}`])
        await runGit(root, ['reset', '--hard', hash])
        return readStatus(root)
    })
}
