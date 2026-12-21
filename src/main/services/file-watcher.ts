/**
 * 文件管理根目录监听服务
 *
 * 用 fs.watch 递归监听文件管理根目录，变化事件防抖合并后推送给订阅者，
 * 供文件页签自动刷新目录树、自动重载已打开标签内容。
 * 过滤 .git 内部变化（版本控制提交会产生大量噪音事件）。
 */

import { watch, type FSWatcher } from 'node:fs'
import { join, sep } from 'node:path'
import { logger } from '../utils/logger'

/** 变化事件防抖窗口（毫秒，合并一批高频变化后一次性推送） */
const DEBOUNCE_MS = 250

/** 当前监听器实例（null 表示未启动） */
let watcher: FSWatcher | null = null
/** 当前监听的根目录（用于拼接完整路径） */
let currentRoot = ''
/** 订阅者集合（变化事件接收方：IPC 推送桥 / HTTP SSE） */
const listeners = new Set<(paths: string[]) => void>()
/** 防抖窗口内累积的已变化路径 */
const pendingPaths = new Set<string>()
/** 防抖刷新定时器 */
let flushTimer: ReturnType<typeof setTimeout> | null = null

/**
 * 判断路径是否应被忽略（.git 版本库内部变化不推送，避免噪音）
 *
 * @param path 绝对路径
 * @returns 是否忽略
 */
function isIgnored(path: string): boolean {
    return path.split(sep).some((segment) => segment === '.git')
}

/**
 * fs.watch 变化回调：累积变化路径并防抖推送
 *
 * @param _eventType 事件类型（rename / change，Windows 上二者均可能触发）
 * @param filename 变化的相对路径（个别场景可能为 null）
 */
function onFsChange(_eventType: string, filename: string | null): void {
    // filename 为空时视为根目录整体变化，直接以根目录为变化路径
    const changed = filename ? join(currentRoot, filename) : currentRoot
    if (!isIgnored(changed)) {
        pendingPaths.add(changed)
    }
    if (flushTimer) {
        clearTimeout(flushTimer)
    }
    flushTimer = setTimeout(flushPending, DEBOUNCE_MS)
}

/**
 * 推送防抖窗口内累积的变化路径给全部订阅者
 */
function flushPending(): void {
    flushTimer = null
    if (!pendingPaths.size) return
    const paths = [...pendingPaths]
    pendingPaths.clear()
    for (const listener of [...listeners]) {
        listener(paths)
    }
}

/**
 * 启动文件管理根目录监听（重复启动会先停止旧监听）
 *
 * 失败不抛错：监听缺失时目录树仍可用手动刷新兜底，避免拖垮启动。
 *
 * @param root 文件管理根目录绝对路径
 */
export function startFileWatcher(root: string): void {
    stopFileWatcher()
    currentRoot = root
    try {
        watcher = watch(root, { recursive: true, persistent: true }, onFsChange)
        watcher.on('error', (error) => {
            logger.error('文件监听器异常', error)
        })
        logger.info('文件监听器已启动：', root)
    } catch (error) {
        logger.error('文件监听器启动失败', error)
        watcher = null
    }
}

/**
 * 停止文件监听并清理待推送状态
 */
export function stopFileWatcher(): void {
    if (flushTimer) {
        clearTimeout(flushTimer)
        flushTimer = null
    }
    pendingPaths.clear()
    watcher?.close()
    watcher = null
    currentRoot = ''
}

/**
 * 订阅文件管理根目录内变化事件（防抖后的变化路径数组）
 *
 * @param listener 变化回调（参数为变化条目的绝对路径数组）
 * @returns 取消订阅函数
 */
export function subscribeFileChanges(listener: (paths: string[]) => void): () => void {
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
    }
}
