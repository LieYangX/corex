/**
 * 运行上下文（单次运行的数据袋）
 *
 * 跨节点共享数据，结束时随 flow_runs.context 持久化。
 * 带大小 / 键数上限校验，防止插件写入导致数据袋无限膨胀。
 */

import type { RunAccess } from '../plugins/types'

/** 运行日志条目 */
export interface RunLogEntry {
    level: 'info' | 'warn' | 'error'
    message: string
    pluginKey?: string
    nodeRunId: number | null
}

/** 运行上下文大小上限（字节） */
const MAX_CONTEXT_SIZE = 1024 * 1024
/** 运行上下文键数上限 */
const MAX_CONTEXT_KEYS = 500

/**
 * 运行上下文
 */
export class RunContext implements RunAccess {
    private readonly data: Record<string, unknown> = {}
    private currentNodeRunId: number | null = null
    private readonly abortSignal: AbortSignal
    readonly instanceId: number
    readonly input: Record<string, unknown>

    /**
     * 构造运行上下文
     *
     * @param options 构造参数
     */
    constructor(options: {
        instanceId: number
        input: Record<string, unknown>
        abortSignal: AbortSignal
        writeLog: (entry: RunLogEntry) => void
    }) {
        this.instanceId = options.instanceId
        this.input = options.input
        this.abortSignal = options.abortSignal
        this.writeLog = options.writeLog
    }

    /** 是否已请求停止 */
    get aborted(): boolean {
        return this.abortSignal.aborted
    }

    /**
     * 读取上下文中的值
     *
     * @param key 键名
     * @returns 存储的值
     */
    get(key: string): unknown {
        return this.data[key]
    }

    /**
     * 写入上下文（带上限校验，超限回滚并抛错）
     *
     * @param key 键名
     * @param value 值
     */
    set(key: string, value: unknown): void {
        const existed = key in this.data
        if (!existed && Object.keys(this.data).length >= MAX_CONTEXT_KEYS) {
            throw new Error(`运行上下文键数超限：${MAX_CONTEXT_KEYS}`)
        }
        const previous = this.data[key]
        this.data[key] = value
        if (JSON.stringify(this.data).length > MAX_CONTEXT_SIZE) {
            if (existed) {
                this.data[key] = previous
            } else {
                delete this.data[key]
            }
            throw new Error(`运行上下文大小超限：${MAX_CONTEXT_SIZE} 字节`)
        }
    }

    /**
     * 删除上下文中的键
     *
     * @param key 键名
     */
    remove(key: string): void {
        delete this.data[key]
    }

    /**
     * 写入运行日志
     *
     * @param level 日志级别
     * @param message 日志内容
     * @param pluginKey 来源插件
     */
    log(level: 'info' | 'warn' | 'error', message: string, pluginKey?: string): void {
        this.writeLog({
            level,
            message,
            pluginKey,
            nodeRunId: this.currentNodeRunId
        })
    }

    /**
     * 更新当前节点执行记录（引擎推进时调用）
     *
     * @param nodeRunId 节点执行记录 ID
     */
    setNodeRunId(nodeRunId: number | null): void {
        this.currentNodeRunId = nodeRunId
    }

    /**
     * 取当前节点执行记录 ID
     *
     * @returns 节点执行记录 ID
     */
    getNodeRunId(): number | null {
        return this.currentNodeRunId
    }

    /**
     * 导出数据袋快照
     *
     * @returns 数据袋副本
     */
    snapshot(): Record<string, unknown> {
        return { ...this.data }
    }

    /**
     * 恢复数据袋（续跑等场景预留）
     *
     * @param data 数据袋
     */
    restore(data: Record<string, unknown>): void {
        for (const [key, value] of Object.entries(data)) {
            this.data[key] = value
        }
    }

    private readonly writeLog: (entry: RunLogEntry) => void
}
