/**
 * RAG 重排子进程客户端（utilityProcess.fork + 串行队列 + 超时）
 *
 * 与改写子进程同模式：懒启动（首次打分才 fork）、同时至多处理 1 条、
 * 每条带超时、子进程异常退出时拒绝在途请求并允许下次重建。主进程自身
 * 零推理（打分全部发生在子进程），保证检索期间 UI 不卡顿。
 */

import { join } from 'node:path'
import { app, utilityProcess, type UtilityProcess } from 'electron'
import { getKbIdleUnloadMin } from '../../services/settings.service'
import { logger } from '../../utils/logger'
import { IdleUnload } from '../idle-unload'

/** worker 产物文件名（electron.vite 多入口构建，位于 out/main/） */
const WORKER_FILE = 'rag-rerank-worker.js'
/** 队列上限（超限直接降级不拖垮主进程） */
const QUEUE_LIMIT = 8
/** 预热超时（279MB 模型加载放宽至 15s，不计入打分预算） */
const WARMUP_TIMEOUT_MS = 15000

/** 打分结果（scores = sigmoid 展示分，logits = 线性分带分） */
export interface ScoreResult {
    scores: number[]
    logits: number[]
}

/** 子进程响应（id 配对） */
interface ScoreResponse {
    id: number
    ok: boolean
    scores?: number[]
    logits?: number[]
    error?: string
}

/** 排队中的打分请求 */
interface QueuedScore {
    id: number
    modelDir: string
    query: string
    texts: string[]
    resolve: (result: ScoreResult) => void
    reject: (error: Error) => void
    timer: ReturnType<typeof setTimeout>
}

/**
 * 重排子进程客户端
 *
 * 懒启动：首次需要打分时才 fork；同时至多处理 1 条，队列长 8（超限直接降级）；
 * 每条请求带超时（含排队）；子进程异常退出时拒绝在途请求并允许下次重建。
 */
class RerankWorkerClient {
    /** 子进程实例（null 表示未启动 / 已退出） */
    private worker: UtilityProcess | null = null
    /** 子进程启动中标记（避免并发 fork） */
    private starting = false
    /** 是否正在处理一条打分 */
    private busy = false
    /** 待处理队列 */
    private queue: QueuedScore[] = []
    /** 在途请求（id → 回调，不含定时器） */
    private pending = new Map<number, Omit<QueuedScore, 'timer'>>()
    /** 请求自增 id */
    private nextId = 1
    /** 是否已预热完成（子进程就绪且模型已加载） */
    private warmed = false
    /** 空闲卸载调度（子进程存活且空闲超过设置时长即终止，下次打分再 fork） */
    private readonly idle = new IdleUnload({
        label: '知识库重排子进程',
        // 惰性读取设置：模块加载时不触碰设置服务（测试可整体 mock 设置模块）
        getIdleMinutes: () => getKbIdleUnloadMin(),
        isAlive: () => this.worker !== null,
        isBusy: () => this.busy || this.starting || this.queue.length > 0,
        unload: () => this.kill('空闲卸载')
    })

    /**
     * 预热：确保子进程已 fork 且模型已加载（超时不计入打分预算）
     *
     * @param modelDir 模型目录
     * @throws 模型缺失 / 加载超时 / 子进程异常时抛出
     */
    async warmup(modelDir: string): Promise<void> {
        if (this.warmed) {
            return
        }
        // 空文本请求：worker 端仍先加载模型，加载成功即返回空分数
        await this.submit(modelDir, '', [], WARMUP_TIMEOUT_MS)
        this.warmed = true
    }

    /**
     * 批量打分（入队 + 派发，带超时）
     *
     * @param modelDir 模型目录
     * @param query 查询文本
     * @param texts 候选文本列表
     * @param timeoutMs 超时（含排队）
     * @returns 各候选的 { scores, logits }（scores 展示用，logits 分带用）
     * @throws 队列满 / 超时 / 子进程异常时抛出
     */
    score(
        modelDir: string,
        query: string,
        texts: string[],
        timeoutMs: number
    ): Promise<ScoreResult> {
        return this.submit(modelDir, query, texts, timeoutMs)
    }

    /**
     * 提交一次打分请求（内部统一入口：预热与打分共用）
     *
     * @param modelDir 模型目录
     * @param query 查询文本
     * @param texts 候选文本列表
     * @param timeoutMs 超时（含排队）
     * @returns 打分结果（scores + logits）
     * @throws 队列满 / 超时 / 子进程异常时抛出
     */
    private submit(
        modelDir: string,
        query: string,
        texts: string[],
        timeoutMs: number
    ): Promise<ScoreResult> {
        return new Promise<ScoreResult>((resolve, reject) => {
            if (this.queue.length >= QUEUE_LIMIT) {
                reject(new Error('重排队列已满'))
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
                reject(new Error('重排打分超时'))
            }, timeoutMs)
            this.queue.push({ id, modelDir, query, texts, resolve, reject, timer })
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
                query: request.query,
                texts: request.texts,
                resolve: request.resolve,
                reject: request.reject
            })
            worker.postMessage({
                id: request.id,
                modelDir: request.modelDir,
                query: request.query,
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
            throw new Error('重排子进程正在启动')
        }
        this.starting = true
        try {
            const worker = utilityProcess.fork(join(__dirname, WORKER_FILE), [], {
                serviceName: 'rag-rerank-worker',
                stdio: 'ignore'
            })
            worker.on('message', (message: ScoreResponse) => {
                this.handleResponse(message)
            })
            worker.on('exit', () => {
                // 主动卸载后重建时，旧实例的退出事件不能波及新实例
                if (this.worker !== worker) {
                    return
                }
                this.worker = null
                this.warmed = false
                this.rejectAll(new Error('重排子进程已退出'))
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
    private handleResponse(message: ScoreResponse): void {
        const pending = this.pending.get(message.id)
        if (pending) {
            this.pending.delete(message.id)
            if (message.ok) {
                pending.resolve({
                    scores: message.scores ?? [],
                    logits: message.logits ?? []
                })
            } else {
                pending.reject(new Error(message.error ?? '重排打分失败'))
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
        this.rejectAll(new Error('重排服务已关闭'))
        if (this.worker) {
            this.worker.kill()
            this.worker = null
            // 子进程已主动终止：预热标记同步失效，下次打分重新加载
            this.warmed = false
            logger.info(`[知识库重排] 子进程已停止（${reason}）`)
        }
    }
}

/** 重排子进程客户端单例 */
export const rerankWorkerClient = new RerankWorkerClient()

/** 是否已注册应用退出钩子（惰性注册一次，避免测试环境下 app 不可用） */
let exitHookRegistered = false

/**
 * 应用退出时终止重排子进程（避免残留进程）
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
            rerankWorkerClient.kill()
        })
    } catch {
        // 非 Electron 环境（单元测试）忽略退出钩子
    }
}
