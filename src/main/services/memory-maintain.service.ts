/**
 * AI 记忆自动维护（P2：仿 kb-maintain 的开关 + 定时模式）
 *
 * 定时清理：过期记忆软删 + LRU 冷落淘汰 + 相似合并去重 + 失效链接校正，
 * 防止记忆长期运行膨胀；开关联动（开启立即执行一轮，关闭停表）。
 */

import { getSettings, setMemorySettings } from './settings.service'
import { memoryService } from '../memory'
import { logger } from '../utils/logger'

/** 自动维护间隔（小时） */
const MAINTAIN_INTERVAL_HOURS = 6

/** 自动维护间隔毫秒数 */
const MAINTAIN_INTERVAL_MS = MAINTAIN_INTERVAL_HOURS * 3_600_000

/** 定时器句柄 */
let maintainTimer: ReturnType<typeof setInterval> | null = null

/** 维护开关状态 */
let autoEnabled = false

/**
 * 初始化记忆自动维护（读取设置开关，开启时启动定时器并立即执行一轮）
 */
export function initMemoryAutoMaintain(): void {
    autoEnabled = getSettings().memoryAutoMaintain
    if (autoEnabled) {
        startTimer()
        void runMemoryMaintenance()
    }
    logger.info('记忆自动维护初始化完成，开关：', autoEnabled)
}

/**
 * 设置开关联动
 *
 * 开启：立即执行一轮并启动定时器；关闭：停表（进行中的一轮自然收尾）。
 *
 * @param enabled 是否开启
 */
export function setMemoryAutoMaintain(enabled: boolean): void {
    // 持久化开关（settings.json），再联动调度器
    setMemorySettings({ autoMaintain: enabled })
    autoEnabled = enabled
    if (enabled) {
        startTimer()
        void runMemoryMaintenance()
    } else {
        stopTimer()
    }
}

/**
 * 启动定时器
 */
function startTimer(): void {
    if (maintainTimer) {
        return
    }
    maintainTimer = setInterval(() => {
        void runMemoryMaintenance()
    }, MAINTAIN_INTERVAL_MS)
}

/**
 * 停止定时器
 */
function stopTimer(): void {
    if (maintainTimer) {
        clearInterval(maintainTimer)
        maintainTimer = null
    }
}

/**
 * 执行一轮记忆维护：清理过期 / LRU 冷落 → 相似合并 → 失效链接校正
 */
async function runMemoryMaintenance(): Promise<void> {
    try {
        if (!getSettings().aiMemoryEnabled) {
            return
        }
        const cleanup = memoryService.cleanup()
        const merge = await memoryService.merge()
        const reconciled = memoryService.reconcileLinks()
        logger.info(
            `记忆自动维护完成：过期 ${cleanup.expired} · 冷落 ${cleanup.lru} · 保留 ${cleanup.kept} · 合并 ${merge.merged} · 链接校正 ${reconciled}`
        )
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error)
        logger.error(`记忆自动维护失败：${message}`)
    }
}
