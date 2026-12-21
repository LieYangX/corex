/**
 * 任务工作现场：工作台仍使用全局文件标签，按任务记录可恢复的文件位置。
 * @author xiangwei
 */
import { shallowRef } from 'vue'
import type { Task } from '@shared/types'

/** 工作现场存储键 */
const STORAGE_KEY = 'corex-task-workspaces-v1'
/** 每个任务最多保存的文件数量 */
const MAX_TABS = 20
/** 最多保留的任务现场数量 */
const MAX_WORKSPACES = 50

/** 任务工作台上下文 */
export interface TaskWorkspaceContext {
    taskId: number
    title: string
    root: string
    directory: string
    requestId: number
    restore: boolean
}

/** 已保存的任务文件 */
export interface TaskWorkspaceTab {
    path: string
    mode: 'edit' | 'preview'
    scrollTop: number
    external?: boolean
}

/** 已保存的任务工作现场 */
export interface TaskWorkspaceSnapshot {
    version: 1
    taskId: number
    title: string
    root: string
    directory: string
    tabs: TaskWorkspaceTab[]
    activePath: string | null
    savedAt: number
}

/** 当前工作台关联的任务 */
export const taskWorkspace = shallowRef<TaskWorkspaceContext | null>(null)

let requestId = 0

/**
 * 判断文件是否位于指定目录下。
 *
 * @param path 文件路径
 * @param directory 目录路径
 * @param includeDirectory 是否包含目录自身
 * @returns 是否属于目录
 * @author xiangwei
 */
export function isWithinDirectory(
    path: string,
    directory: string,
    includeDirectory = false
): boolean {
    const normalize = (value: string): string => {
        const replaced = value.replace(/\\/g, '/')
        const windowsPath = /^[a-z]:\//i.test(replaced) || replaced.startsWith('//')
        const parts: string[] = []
        for (const part of replaced.split('/')) {
            if (!part || part === '.') continue
            if (part === '..') {
                if (parts.length && !/^[a-z]:$/i.test(parts[parts.length - 1])) parts.pop()
            } else {
                parts.push(part)
            }
        }
        const result = `${replaced.startsWith('/') ? '/' : ''}${parts.join('/')}`
        return windowsPath ? result.toLowerCase() : result
    }
    const base = normalize(directory)
    const normalizedPath = normalize(path)
    return (
        base.length > 0 &&
        (normalizedPath === base
            ? includeDirectory
            : normalizedPath.startsWith(base.endsWith('/') ? base : `${base}/`))
    )
}

/**
 * 设置任务工作台上下文，并通知工作台处理一次进入请求。
 *
 * @param task 目标任务
 * @param root 文件根目录
 * @param restore 是否恢复上次文件现场
 * @returns 工作目录绝对路径
 * @author xiangwei
 */
export function enterTaskWorkspace(
    task: Pick<Task, 'id' | 'title' | 'workdir'>,
    root: string,
    restore = true
): string | null {
    const directory = taskWorkspaceDirectory(task, root)
    if (!directory) return null
    taskWorkspace.value = {
        taskId: task.id,
        title: task.title,
        root,
        directory,
        requestId: ++requestId,
        restore
    }
    return directory
}

/** 解析当前任务目录，不允许已失效的路径跳出文件根目录。 */
export function taskWorkspaceDirectory(task: Pick<Task, 'workdir'>, root: string): string | null {
    if (!task.workdir || !root) return null
    const separator = root.includes('\\') ? '\\' : '/'
    const directory = `${root.replace(/[\\/]+$/, '')}${separator}${task.workdir.replace(/[\\/]+/g, separator)}`
    return isWithinDirectory(directory, root) ? directory : null
}

/** 选择最近仍在进行、且根目录和任务目录均未变化的工作现场。 */
export function latestActiveTaskWorkspace(
    tasks: Task[],
    root: string
): { task: Task; snapshot: TaskWorkspaceSnapshot } | null {
    const byId = new Map(tasks.map((task) => [task.id, task]))
    for (const snapshot of readTaskWorkspaces()) {
        const task = byId.get(snapshot.taskId)
        if (
            task &&
            (task.status === 'pending' || task.status === 'running') &&
            snapshot.root === root &&
            taskWorkspaceDirectory(task, root) === snapshot.directory
        ) {
            return { task, snapshot }
        }
    }
    return null
}

/** 清除当前任务上下文。 @author xiangwei */
export function leaveTaskWorkspace(): void {
    taskWorkspace.value = null
}

/**
 * 读取已保存的现场，忽略损坏的数据。
 *
 * @returns 合法现场列表
 * @author xiangwei
 */
export function readTaskWorkspaces(): TaskWorkspaceSnapshot[] {
    try {
        const raw = localStorage.getItem(STORAGE_KEY)
        if (!raw) return []
        const parsed: unknown = JSON.parse(raw)
        if (!Array.isArray(parsed)) return []
        return parsed.filter(isSnapshot).slice(0, MAX_WORKSPACES)
    } catch {
        return []
    }
}

/**
 * 判断存储数据是否为可使用的现场。
 *
 * @param value 待读取的数据
 * @returns 是否为合法现场
 * @author xiangwei
 */
function isSnapshot(value: unknown): value is TaskWorkspaceSnapshot {
    if (!value || typeof value !== 'object') return false
    const item = value as Partial<TaskWorkspaceSnapshot>
    return (
        item.version === 1 &&
        Number.isSafeInteger(item.taskId) &&
        typeof item.title === 'string' &&
        typeof item.root === 'string' &&
        typeof item.directory === 'string' &&
        typeof item.savedAt === 'number' &&
        Number.isFinite(item.savedAt) &&
        (item.activePath === null || typeof item.activePath === 'string') &&
        Array.isArray(item.tabs) &&
        item.tabs.every(
            (tab) =>
                tab &&
                typeof tab.path === 'string' &&
                (tab.mode === 'edit' || tab.mode === 'preview') &&
                typeof tab.scrollTop === 'number' &&
                Number.isFinite(tab.scrollTop) &&
                (tab.external === undefined || typeof tab.external === 'boolean')
        )
    )
}

/**
 * 按任务保存现场。失败时返回 false，调用方可提示用户。
 *
 * @param context 当前任务上下文
 * @param tabs 任务目录下的已打开文件
 * @param activePath 当前文件
 * @returns 是否写入成功
 * @author xiangwei
 */
export function saveTaskWorkspace(
    context: TaskWorkspaceContext,
    tabs: TaskWorkspaceTab[],
    activePath: string | null
): boolean {
    const items = tabs
        .filter((tab) => isWithinDirectory(tab.path, context.directory))
        .slice(0, MAX_TABS)
    const workspaces = readTaskWorkspaces()
    const previous = workspaces.find(
        (item) =>
            item.taskId === context.taskId &&
            item.root === context.root &&
            item.directory === context.directory
    )
    const lastActive = items.some((tab) => tab.path === activePath)
        ? activePath
        : (previous?.activePath ?? null)
    const snapshot: TaskWorkspaceSnapshot = {
        version: 1,
        taskId: context.taskId,
        title: context.title,
        root: context.root,
        directory: context.directory,
        tabs: items,
        activePath: items.some((tab) => tab.path === lastActive) ? lastActive : null,
        savedAt: Date.now()
    }
    const others = workspaces.filter((item) => item.taskId !== context.taskId)
    try {
        localStorage.setItem(
            STORAGE_KEY,
            JSON.stringify([snapshot, ...others].slice(0, MAX_WORKSPACES))
        )
        return true
    } catch {
        return false
    }
}

/**
 * 获取指定任务和当前目录匹配的现场。
 *
 * @param context 当前任务上下文
 * @returns 可恢复的现场
 * @author xiangwei
 */
export function findTaskWorkspace(context: TaskWorkspaceContext): TaskWorkspaceSnapshot | null {
    return (
        readTaskWorkspaces().find(
            (item) =>
                item.taskId === context.taskId &&
                item.root === context.root &&
                item.directory === context.directory
        ) ?? null
    )
}
