/**
 * 知识库自动维护服务
 *
 * 自动维护「文档转换 + 向量化」闭环：
 * - 订阅文件管理根目录变化（复用 file-watcher 的防抖推送），变化不会立即维护，
 *   而是合并到下一轮定时维护（默认 10 分钟），避免每次编辑保存都触发重负载
 * - 一轮维护：可转换文档（.doc/.docx/.xls/.xlsx，未转换或源文档被修改的）→ 转 Markdown；
 *   文本文件（未索引 / 已过期的）→ 向量化；并清理已删除文件残留的索引
 * - 全程通过进度事件总线广播（阶段 / 进度 / 汇总），由 IPC 与 HTTP SSE 推送给渲染层
 * - 由设置开关控制（kbAutoMaintain）：开启后文件变化合并到下一轮定时维护；关闭仅取消维护轮次，
 *   但「转换一致性修复」（源删联动删产物等）始终随文件变化执行，不依赖开关
 */

import { eq } from 'drizzle-orm'
import { existsSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { db } from '../database/drizzle'
import { kbFiles, kbVectors } from '../database/drizzle/schema'
import { getFileRoot, getSettings } from './settings.service'
import { scanKb, vectorizeFiles } from './kb.service'
import {
    convertDocs,
    rebuildStaleConversions,
    reconcileDocLinks,
    scanDocs
} from './doc-convert.service'
import { subscribeFileChanges } from './file-watcher'
import { logger } from '../utils/logger'
import { KB_MAINTAIN_INTERVAL_MIN } from '@shared/constants'
import type { KbConvertFile, KbFile, KbMaintainEvent, KbMaintainResult } from '@shared/types'

/**
 * 文件变化触发维护的合并窗口（毫秒）
 *
 * 从首次变更开始计时，窗口内的后续变化合并到同一轮，窗口结束后统一扫描；
 * 持续编辑时按固定节奏维护，不会因为反复保存而无限推迟，也不会每改一次就跑一轮。
 */
const MAINTAIN_INTERVAL_MS = KB_MAINTAIN_INTERVAL_MIN * 60 * 1000

/** 自动维护开关（内存态，由 init / set 与设置文件同步） */
let autoEnabled = false
/** 是否正在执行一轮维护 */
let running = false
/** 维护期间再次请求维护时标记，本轮结束后立即再跑一轮 */
let rerunQueued = false
/** 变更合并定时器（窗口内的多次变化只保留一个，到点统一维护） */
let changeTimer: ReturnType<typeof setTimeout> | null = null
/** 文件变化监听取消订阅函数 */
let unsubscribeChanges: (() => void) | null = null
/** 进度事件订阅者集合 */
const listeners = new Set<(event: KbMaintainEvent) => void>()

/**
 * 订阅知识库自动维护进度事件
 *
 * @param listener 进度回调（阶段 / 进度 / 汇总）
 * @returns 取消订阅函数
 */
export function subscribeKbMaintenance(listener: (event: KbMaintainEvent) => void): () => void {
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
    }
}

/**
 * 广播进度事件给全部订阅者
 *
 * 手动向量化 / 手动转换也复用该事件流（携带各自的 title），
 * 渲染层统一经浮动进度条展示。
 *
 * @param event 进度事件
 */
export function publish(event: KbMaintainEvent): void {
    for (const listener of [...listeners]) {
        try {
            listener(event)
        } catch (error) {
            logger.error('知识库维护进度推送失败', error)
        }
    }
}

/**
 * 初始化自动维护：读取设置开关并订阅文件变化
 *
 * 启动时无条件先做一次转换一致性修复（覆盖应用关闭期间外部删除 / 改名遗留的
 * 不一致，不依赖自动维护开关）；手动模式下源文档被修改的产物也一并重建。
 * 开关开启时再立即执行一轮初始维护，处理历史遗留的未转换 / 未索引文件。
 */
export function initKbAutoMaintain(): void {
    autoEnabled = getSettings().kbAutoMaintain
    unsubscribeChanges?.()
    unsubscribeChanges = subscribeFileChanges(onFileChanges)
    // 启动即修复：应用关闭期间外部删除 / 改名 / 修改的遗留不一致
    void reconcileDocLinks()
    if (!autoEnabled) {
        void rebuildStaleConversions()
    }
    logger.info('知识库自动维护初始化完成，开关：', autoEnabled)
    if (autoEnabled) {
        void runKbMaintenance()
    }
}

/**
 * 设置开关联动
 *
 * 开启立即执行一轮维护；关闭取消排队中的维护（进行中的一轮会自然收尾）。
 *
 * @param enabled 是否开启
 */
export function setKbAutoMaintain(enabled: boolean): void {
    autoEnabled = enabled
    if (changeTimer) {
        clearTimeout(changeTimer)
        changeTimer = null
    }
    if (enabled) {
        void runKbMaintenance()
    }
}

/**
 * 文件管理根目录变化回调：先做转换一致性修复，再视开关合并到下一轮维护
 *
 * 一致性修复（源删联动删产物 / 产物删清关联与索引 / 重命名跟随）不依赖
 * 自动维护开关；手动模式下源文档被修改还会立即重建产物（旧产物不保留），
 * 保证「转换文件 ↔ 产物」始终一致；自动模式不立即维护，变更合并到窗口结束后的下一轮转换。
 *
 * @param _paths 变化条目绝对路径（维护重新全量扫描，无需精确到文件）
 */
function onFileChanges(_paths: string[]): void {
    // 无论开关状态，文件变动先修复转换关联与磁盘的一致性（轻量操作，幂等）
    void reconcileDocLinks()
    if (!autoEnabled) {
        // 手动模式：源文档被修改后立即重建产物（旧产物删除，不保留）
        void rebuildStaleConversions()
        return
    }
    // 已有排队中的维护则直接合并，不重置计时——保证持续编辑时也能按固定节奏执行
    if (changeTimer) {
        return
    }
    changeTimer = setTimeout(() => {
        changeTimer = null
        void runKbMaintenance()
    }, MAINTAIN_INTERVAL_MS)
    logger.info(`知识库变更已合并，将在 ${KB_MAINTAIN_INTERVAL_MIN} 分钟后执行自动维护`)
}

/**
 * 立即执行一轮自动维护（转换 + 向量化 + 清理）
 *
 * 先扫描确定本轮是否有实际工作：有才广播进度并执行，无事时静默完成（
 * 仅静默清理孤儿记录，不弹进度条）——避免每次启动都触发一轮空维护弹窗。
 * 进行中再次调用会合并为结束后再跑一轮；不受设置开关限制（供测试 / 手动触发）。
 */
export async function runKbMaintenance(): Promise<void> {
    if (running) {
        rerunQueued = true
        return
    }
    running = true
    const result: KbMaintainResult = { converted: 0, vectorized: 0, skipped: 0, failed: 0 }
    // 本轮是否有实际处理任务（有才广播进度事件）
    let started = false
    try {
        // 1. 文档转换：未转换 / 已过期（源文档被修改或产物 md 丢失）的重新转换；
        //    scanDocs 内部已做一致性修复（源文档被删联动删除产物 md 与关联）。
        //    「转换失败」的文档不自动重试（源文件改动后失败记录自动失效，届时会重新尝试）
        const docs = (await scanDocs()).filter(
            (doc) => doc.status !== 'converted' && doc.status !== 'failed'
        )
        if (docs.length > 0) {
            started = true
            publish({ running: true })
            await runConvertPhase(docs, result)
        }

        // 2. 文本向量化：未索引 / 已过期的文件（已索引 / 已跳过的不再重复评估；
        //    在转换之后扫描，产物 md 同轮即可向量化）。
        //    不再按大小预筛：大文件只读头部生成元信息与摘要，内存与文件大小无关
        const files = (await scanKb()).filter(
            (file) => file.status !== 'indexed' && file.status !== 'skipped'
        )
        if (files.length > 0) {
            if (!started) {
                started = true
                publish({ running: true })
            }
            await runVectorizePhase(files, result)
        }

        // 3. 清理已删除文件残留的索引与转换关联（快速静默，不进进度条）
        purgeOrphans()
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        result.failed = Math.max(result.failed, 1)
        result.error = result.error ?? message
        logger.error('知识库自动维护失败', error)
    } finally {
        running = false
        if (started) {
            // 汇总落日志：之后排查「某轮到底处理了哪些文件」不必再靠猜
            logger.info(
                `知识库自动维护完成：转换 ${result.converted} · 向量化 ${result.vectorized} · 跳过 ${result.skipped} · 失败 ${result.failed}`
            )
            publish({ running: false, result })
        }
        // 维护期间又有新变化，立即再跑一轮（转换产物 md 也在此轮被向量化）
        if (rerunQueued) {
            rerunQueued = false
            void runKbMaintenance()
        }
    }
}

/**
 * 执行文档转换阶段并汇总结果
 *
 * @param docs 待转换文档列表（已按需转换条件过滤）
 * @param result 维护汇总（就地累加）
 */
async function runConvertPhase(docs: KbConvertFile[], result: KbMaintainResult): Promise<void> {
    const total = docs.length
    const paths = docs.map((doc) => doc.path)
    // 逐文件上报进度：done 为「已开始处理」的文件数（转换前触发）
    const batch = await convertDocs(paths, (done) => {
        publish({ running: true, phase: 'convert', done, total, current: basename(paths[done]) })
    })
    // 阶段结束补发一条 100% 进度，再进入向量化阶段
    publish({ running: true, phase: 'convert', done: total, total, current: '' })
    for (const item of batch.items) {
        if (item.ok) {
            result.converted += 1
        } else {
            result.failed += 1
            result.error = result.error ?? item.error
        }
    }
}

/**
 * 执行向量化阶段并汇总结果
 *
 * @param files 待向量化文件列表（已按未索引 / 过期过滤）
 * @param result 维护汇总（就地累加）
 */
async function runVectorizePhase(files: KbFile[], result: KbMaintainResult): Promise<void> {
    const total = files.length
    const paths = files.map((file) => file.path)
    const batch = await vectorizeFiles(paths, (done) => {
        publish({ running: true, phase: 'vectorize', done, total, current: basename(paths[done]) })
    })
    publish({ running: true, phase: 'vectorize', done: total, total, current: '' })
    for (const item of batch.items) {
        if (item.ok) {
            result.vectorized += 1
        } else {
            result.failed += 1
            result.error = result.error ?? item.error
        }
    }
}

/**
 * 清理已删除文件残留的向量索引
 *
 * 文件从磁盘消失后，其向量与文件状态记录失去意义，一并清除，
 * 避免索引无限膨胀与统计虚高。
 * 转换关联的孤儿清理（含产物 md 联动删除）由 doc-convert 的
 * reconcileDocLinks 负责（scanDocs 每轮维护都会触发）。
 */
function purgeOrphans(): void {
    const root = resolve(getFileRoot())
    // 路径已不在文件根目录内或磁盘上不存在时视为孤儿
    const isOrphan = (path: string): boolean => {
        const abs = resolve(path)
        return !abs.startsWith(root) || !existsSync(abs)
    }

    const vectorPaths = db
        .select({ file_path: kbVectors.file_path })
        .from(kbVectors)
        .all()
        .map((row) => row.file_path)
        .filter((path, index, arr) => arr.indexOf(path) === index && isOrphan(path))
    for (const path of vectorPaths) {
        db.delete(kbVectors).where(eq(kbVectors.file_path, path)).run()
        db.delete(kbFiles).where(eq(kbFiles.file_path, path)).run()
    }

    if (vectorPaths.length > 0) {
        logger.info(`知识库清理孤儿记录：向量索引 ${vectorPaths.length} 个文件`)
    }
}
