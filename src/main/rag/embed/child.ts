/**
 * RAG 嵌入子进程客户端（utilityProcess.fork + 串行队列 + 超时，D5 修复）
 *
 * 与改写 / 重排子进程同模式：懒启动（首次批量嵌入才 fork）、同时至多处理 1 条、
 * 每条带超时、子进程异常退出时拒绝在途请求并允许下次重建。向量化（数百次
 * 推理）全部发生在子进程，主进程零阻塞，窗口 / UI 不卡顿。
 *
 * 注意：检索侧的单次查询嵌入（embed）仍走主进程（毫秒级，可接受）；
 * 子进程仅承载向量化的批量嵌入。
 */

import { join } from 'node:path'
import { app, utilityProcess, type UtilityProcess } from 'electron'
import { getKbIdleUnloadMin } from '../../services/settings.service'
import { logger } from '../../utils/logger'
import { IdleUnload } from '../idle-unload'

/** worker 产物文件名（electron.vite 多入口构建，位于 out/main/） */
const WORKER_FILE = 'rag-embed-worker.js'
/**
 * 队列上限
 *
 * 向量化本身已由主进程串行闸门约束，这里只留少量余量；
 * 队列越长意味着越多待处理文本常驻内存，内存峰值越高。
 */
const QUEUE_LIMIT = 3
/** 批量嵌入默认超时（含排队，几百次推理放宽） */
const EMBED_TIMEOUT_MS = 60000

/** 子进程响应（id 配对） */
interface EmbedResponse {
    id: number
    ok: boolean
    embeddings?: number[][]
    error?: string
}

/** 排队中的嵌入请求 */
interface QueuedEmbed {
    id: number
    modelDir: string
    texts: string[]
    resolve: (embeddings: number[][]) => void
    reject: (error: Error) => void
    timer: ReturnType<typeof setTimeout>
}

/**
 * 嵌入子进程客户端
 *
 * 懒启动：首次需要批量嵌入时才 fork；同时至多处理 1 条，队列长 8；
 * 每条请求带超时（含排队）；子进程异常退出时拒绝在途请求并允许下次重建。
 */
class EmbedWorkerClient {
    /** 子进程实例（null 表示未启动 / 已退出） */
    private worker: UtilityProcess | null = null
    /** 子进程启动中标记（避免并发 fork） */
    private starting = false
    /** 是否正在处理一条嵌入 */
    private busy = false
    /** 待处理队列 */
    private queue: QueuedEmbed[] = []
    /** 在途请求（id → 回调，不含定时器） */
    private pending = new Map<number, Omit<QueuedEmbed, 'timer'>>()
    /** 请求自增 id */
    private nextId = 1
    /** 空闲卸载调度（子进程存活且空闲超过设置时长即终止，下次批量嵌入再 fork） */
    private readonly idle = new IdleUnload({
        label: '知识库批量嵌入子进程',
        // 惰性读取设置：模块加载时不触碰设置服务（测试可整体 mock 设置模块）
        getIdleMinutes: () => getKbIdleUnloadMin(),
        isAlive: () => this.worker !== null,
        isBusy: () => this.busy || this.starting || this.queue.length > 0,
        unload: () => this.kill('空闲卸载')
    })

    /**
     * 批量嵌入（入队 + 派发，带超时）
     *
     * @param modelDir 模型目录
     * @param texts 待嵌入文本列表
     * @returns 各文本的归一化向量
     * @throws 队列满 / 超时 / 子进程异常时抛出
     */
    embed(modelDir: string, texts: string[]): Promise<number[][]> {
        return this.submit(modelDir, texts, EMBED_TIMEOUT_MS)
    }

    /**
     * 提交一次嵌入请求（入队 + 派发，带超时）
     *
     * @param modelDir 模型目录
     * @param texts 待嵌入文本列表
     * @param timeoutMs 超时（含排队）
     * @returns 向量列表
     * @throws 队列满 / 超时 / 子进程异常时抛出
     */
    private submit(modelDir: string, texts: string[], timeoutMs: number): Promise<number[][]> {
        return new Promise<number[][]>((resolve, reject) => {
            if (this.queue.length >= QUEUE_LIMIT) {
                reject(new Error('嵌入队列已满'))
                return
            }
            const id = this.nextId++
            const timer = setTimeout(() => {
                // 超时：从队列 / 在途移除并拒绝
                this.queue = this.queue.filter((item) => item.id !== id)
                const pending = this.pending.get(id)
                if (pending) {
                    this.pending.delete(id)
                    this.busy = false
                }
                reject(new Error('批量嵌入超时'))
            }, timeoutMs)
            this.queue.push({ id, modelDir, texts, resolve, reject, timer })
            // 有新请求：重置空闲卸载计时（子进程若已卸载则随后懒 fork）
            this.idle.touch()
            void this.pump()
        })
    }

    /**
     * 派发队列：空闲时从队列取一条发给子进程
     */
    private async pump(): Promise<void> {
        if (this.busy || this.starting || this.queue.length === 0) {
            return
        }
        const request = this.queue.shift()
        if (!request) {
            return
        }
        this.busy = true
        try {
            const worker = await this.ensureWorker()
            this.pending.set(request.id, {
                id: request.id,
                modelDir: request.modelDir,
                texts: request.texts,
                resolve: request.resolve,
                reject: request.reject
            })
            worker.postMessage({
                id: request.id,
                modelDir: request.modelDir,
                texts: request.texts
            })
        } catch (error: unknown) {
            clearTimeout(request.timer)
            request.reject(error instanceof Error ? error : new Error(String(error)))
            this.busy = false
            void this.pump()
        }
    }

    /**
     * 确保子进程已启动（懒 fork，失败时抛错由调用方降级）
     *
     * @returns 子进程实例
     */
    private async ensureWorker(): Promise<UtilityProcess> {
        if (this.worker) {
            return this.worker
        }
        if (this.starting) {
            throw new Error('嵌入子进程正在启动')
        }
        this.starting = true
        try {
            const worker = utilityProcess.fork(join(__dirname, WORKER_FILE), [], {
                serviceName: 'rag-embed-worker',
                stdio: 'ignore'
            })
            worker.on('message', (message: EmbedResponse) => {
                this.handleResponse(message)
            })
            worker.on('exit', () => {
                // 主动卸载后重建时，旧实例的退出事件不能波及新实例
                if (this.worker !== worker) {
                    return
                }
                this.worker = null
                this.rejectAll(new Error('嵌入子进程已退出'))
            })
            this.worker = worker
            this.idle.touch()
            registerExitHook()
            return worker
        } finally {
            this.starting = false
        }
    }

    /**
     * 处理子进程响应（id 配对，完成后派发下一条）
     *
     * @param message 响应消息
     */
    private handleResponse(message: EmbedResponse): void {
        const pending = this.pending.get(message.id)
        if (pending) {
            this.pending.delete(message.id)
            if (message.ok) {
                pending.resolve(message.embeddings ?? [])
            } else {
                pending.reject(new Error(message.error ?? '批量嵌入失败'))
            }
        }
        this.busy = false
        // 一次请求完成：从此刻开始重新计算空闲时间（空闲到期即卸载子进程）
        this.idle.touch()
        void this.pump()
    }

    /**
     * 拒绝全部在途与排队请求（子进程异常退出时）
     *
     * @param error 拒绝原因
     */
    private rejectAll(error: Error): void {
        for (const pending of this.pending.values()) {
            pending.reject(error)
        }
        this.pending.clear()
        for (const request of this.queue) {
            clearTimeout(request.timer)
            request.reject(error)
        }
        this.queue = []
        this.busy = false
    }

    /**
     * 子进程运行状态（首页「本地模型」卡片用）
     *
     * @returns 是否存活 + 进程号（未启动为 null）
     */
    getRuntimeStatus(): { running: boolean; pid: number | null } {
        return { running: this.worker !== null, pid: this.worker?.pid ?? null }
    }

    /**
     * 终止子进程（空闲卸载 / 应用退出时调用）
     *
     * @param reason 终止原因（日志用）
     */
    kill(reason = '应用退出'): void {
        this.idle.cancel()
        this.rejectAll(new Error('嵌入服务已关闭'))
        if (this.worker) {
            this.worker.kill()
            this.worker = null
            logger.info(`[知识库批量嵌入] 子进程已停止（${reason}）`)
        }
    }
}

/** 嵌入子进程客户端单例 */
export const embedWorkerClient = new EmbedWorkerClient()

/** 是否已注册应用退出钩子（惰性注册一次，避免测试环境下 app 不可用） */
let exitHookRegistered = false

/**
 * 应用退出时终止嵌入子进程（避免残留进程）
 *
 * 惰性注册：仅在首次成功 fork 子进程后注册；包 try/catch 兼容非 Electron 环境（测试）。
 */
function registerExitHook(): void {
    if (exitHookRegistered) {
        return
    }
    exitHookRegistered = true
    try {
        app.once('will-quit', () => {
            embedWorkerClient.kill()
        })
    } catch {
        // 非 Electron 环境（单元测试）忽略退出钩子
    }
}
