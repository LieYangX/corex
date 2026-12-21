/**
 * 本地模型空闲卸载调度（RAG 三个本地模型共用）
 *
 * 与 Laya 推理进程同策略：模型按需懒加载，一段时间没有任何请求后自动卸载，
 * 把内存还给系统；下次使用时由各客户端重新加载。三个模型（嵌入 / 改写 / 重排）
 * 各自持有一个实例，互不影响。
 *
 * 关键约定：
 * - 每次模型活动（请求开始 / 请求完成）调用 touch() 重置计时；
 * - 计时到期时若仍有在途或排队请求（isBusy），本轮不卸载并重新计时，
 *   绝不在推理中途杀进程 / 释放管道；
 * - 空闲分钟数每次活动时重新读取设置，改设置后下一次活动即生效；
 *   若计时期间设置被调大，到期时会按新时长补足剩余时间再卸载；
 * - 定时器 unref，不阻碍应用退出。
 */

import { logger } from '../utils/logger'

/** 空闲卸载调度参数 */
export interface IdleUnloadOptions {
    /** 日志标签（如「知识库嵌入模型」） */
    label: string
    /** 读取空闲分钟数（0 或非正数 = 常驻不卸载） */
    getIdleMinutes: () => number
    /** 是否仍有在途 / 排队请求（true 表示本轮不卸载） */
    isBusy: () => boolean
    /** 资源是否已加载（未加载无需卸载） */
    isAlive: () => boolean
    /** 执行卸载（杀死子进程 / 释放推理管道） */
    unload: () => void
}

/**
 * 空闲卸载调度器
 *
 * 只负责计时与触发时机，具体的加载 / 卸载动作由各模型客户端提供。
 */
export class IdleUnload {
    /** 空闲计时器 */
    private timer: NodeJS.Timeout | null = null

    /** 最近一次模型活动时间戳（毫秒；计时期间改设置时用于重算剩余时间） */
    private lastActivityAt = 0

    /**
     * @param options 调度参数（读取空闲时长 / 忙闲判定 / 卸载动作）
     */
    constructor(private readonly options: IdleUnloadOptions) {}

    /**
     * 记录一次模型活动：重置空闲计时
     *
     * 资源未加载时只记录活动时间，不挂计时器（避免为「从未加载」的模型空转）。
     */
    touch(): void {
        this.cancel()
        this.lastActivityAt = Date.now()
        if (!this.options.isAlive()) {
            return
        }
        const minutes = this.resolveMinutes()
        if (minutes <= 0) {
            return
        }
        this.arm(minutes)
    }

    /** 取消计时（主动卸载 / 应用退出时调用） */
    cancel(): void {
        if (this.timer) {
            clearTimeout(this.timer)
            this.timer = null
        }
    }

    /**
     * 计时到期处理：忙则重新计时，设置改大则补足剩余时间，否则卸载
     */
    private fire(): void {
        if (!this.options.isAlive()) {
            return
        }
        if (this.options.isBusy()) {
            // 推理 / 加载仍在进行：本轮不卸载，重新计时
            this.touch()
            return
        }
        const minutes = this.resolveMinutes()
        if (minutes <= 0) {
            // 计时期间被改为「常驻」：取消本次卸载
            return
        }
        // 设置可能被调大：按「最近一次活动 + 新时长」补足剩余时间
        const remainingMs = this.lastActivityAt + minutes * 60_000 - Date.now()
        if (remainingMs > 0) {
            this.arm(remainingMs)
            return
        }
        try {
            this.options.unload()
            logger.info(`[${this.options.label}] 空闲卸载完成`)
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error)
            logger.warn(`[${this.options.label}] 空闲卸载失败：${message}`)
        }
    }

    /**
     * 挂一次性计时器（unref，不阻碍退出）
     *
     * @param delayMs 延迟毫秒
     */
    private arm(delayMs: number): void {
        this.cancel()
        this.timer = setTimeout(() => {
            this.timer = null
            this.fire()
        }, delayMs)
        this.timer.unref?.()
    }

    /**
     * 读取空闲分钟数（非数字按常驻处理）
     *
     * @returns 空闲分钟数（<= 0 表示常驻）
     */
    private resolveMinutes(): number {
        const value = this.options.getIdleMinutes()
        return typeof value === 'number' && Number.isFinite(value) ? value : 0
    }
}
