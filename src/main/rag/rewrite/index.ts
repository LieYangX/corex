/**
 * RAG 查询改写编排（主进程）
 *
 * 五步流水线 Step 1：触发门控 → 缓存命中 → 模型（utilityProcess 子进程）→
 * 规则词典兜底 → 改写相关性校验。降级链永不阻塞：模型缺失 / 超时 / 输出废话
 * → 规则 → 原始查询。
 *
 * 两道闸门兜底小模型的中文生成短板：
 * - 触发门控（gating.ts）：只放行口语 / 长查询，短词零开销
 * - 相关性校验：改写查询与原查询语义相似度不足（< rewriteSimilarityMin）即弃用，
 *   全部弃用则按原查询检索，绝不带病检索
 */

import { app, utilityProcess } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { UtilityProcess } from 'electron'
import { REWRITE_MODEL_DIR_NAME, resolveModelDir } from '../model-paths'
import { IdleUnload } from '../idle-unload'
import { embed } from '../../services/kb-embedder'
import { getKbIdleUnloadMin } from '../../services/settings.service'
import { logger } from '../../utils/logger'
import { normalizeQuery, oralScore, shouldRewrite } from './gating'
import { getCachedRewrite, setCachedRewrite, type RewriteSource } from './cache'
import { rewriteByRules } from './rules'
import type { KbRetrievalConfig } from '@shared/types'

/** 改写模型名（对照 resources/kb-rewrite-model 固化目录） */
export const REWRITE_MODEL_NAME = 'Xenova/flan-t5-small'

/** 生成的改写候选上限（模型 / 规则产出约束一致） */
const MAX_QUERIES = 3

/** 改写 worker 队列长度上限（超限直接降级，保护子进程不积压） */
const QUEUE_LIMIT = 8

/** 改写结果 */
export interface RewriteOutcome {
    /** 参与检索的查询列表（q0 恒为原查询，q1.. 为通过校验的改写） */
    queries: string[]
    /** 改写来源：model 模型 / rules 规则词典 / raw 未改写（未触发或全部弃用） */
    source: 'model' | 'rules' | 'raw'
    /** 改写模型名（模型来源时有值） */
    model: string | null
    /** 改写耗时（毫秒） */
    took_ms: number
    /** 是否执行了相关性校验 */
    validated: boolean
    /** 被相关性校验弃用的改写查询数 */
    dropped: number
    /** 查询 → 嵌入向量缓存（相关性校验已嵌入，向量路直接复用，零额外推理） */
    vectors: Map<string, Float32Array>
}

/**
 * 获取本地改写模型目录（用户安装 data/models 优先，其次随包资源）
 *
 * @returns 模型目录绝对路径
 */
export function getRewriteModelDir(): string {
    return resolveModelDir(REWRITE_MODEL_DIR_NAME)
}

/**
 * 本地改写模型是否就绪（encoder / decoder / tokenizer / config 均存在）
 *
 * flan-t5 仓库的 ONNX 文件位于 onnx/ 子目录（q8 量化版同处）。
 * tokenizer_config.json 是 transformers v4 AutoTokenizer 加载必需（缺失会导致
 * pipeline 判定无 tokenizer，生成阶段报错而静默降级），因此一并检查。
 * 容错：资源目录不可达（非 Electron 环境等）时按缺失处理，不抛异常。
 *
 * @returns 是否就绪
 */
export function isRewriteModelReady(): boolean {
    try {
        const dir = getRewriteModelDir()
        return (
            existsSync(join(dir, 'onnx', 'encoder_model_quantized.onnx')) &&
            existsSync(join(dir, 'onnx', 'decoder_model_merged_quantized.onnx')) &&
            existsSync(join(dir, 'config.json')) &&
            existsSync(join(dir, 'tokenizer.json')) &&
            existsSync(join(dir, 'tokenizer_config.json'))
        )
    } catch {
        return false
    }
}

/** 改写查询重排权重（跨查询融合时使用，q0 为 1.0） */
export const REWRITE_QUERY_WEIGHTS = [1.0, 0.85, 0.7] as const

/** 改写依赖注入（测试可覆盖模型就绪 / 生成 / 嵌入，默认走真实实现） */
export interface RewriteDeps {
    /** 嵌入函数（默认 kb-embedder，相关性校验用） */
    embedFn?: (text: string) => Promise<Float32Array>
    /** 改写模型就绪判定（默认读本地资源目录） */
    modelReady?: () => boolean
    /** 模型生成函数（默认走子进程 worker，测试可模拟超时 / 输出） */
    generateFn?: (normalized: string, timeoutMs: number) => Promise<string[]>
}

/**
 * 查询改写编排：门控 → 缓存 → 模型 / 规则 → 相关性校验
 *
 * @param query 原始查询
 * @param config 检索参数配置
 * @param deps 依赖注入（测试用，缺省走真实实现）
 * @returns 改写结果
 */
export async function rewriteQuery(
    query: string,
    config: KbRetrievalConfig,
    deps: RewriteDeps = {}
): Promise<RewriteOutcome> {
    const startedAt = Date.now()
    const normalized = normalizeQuery(query)
    const embedFn = deps.embedFn ?? embed
    // 智能检索关闭：跳过改写（改写模型不 fork 加载，省内存；查询原样走召回）
    if (config.smartRetrievalEnabled === false) {
        return {
            queries: [normalized || query.trim()],
            source: 'raw',
            model: null,
            took_ms: Date.now() - startedAt,
            validated: false,
            dropped: 0,
            vectors: new Map()
        }
    }
    // 空查询 / 未触发门控：直接走原查询，零模型调用（模型就绪判定惰性求值，避免无谓开销）
    if (!normalized || !shouldRewrite(normalized, config)) {
        return {
            queries: [normalized || query.trim()],
            source: 'raw',
            model: null,
            took_ms: Date.now() - startedAt,
            validated: false,
            dropped: 0,
            vectors: new Map()
        }
    }
    const modelReady = deps.modelReady ? deps.modelReady() : isRewriteModelReady()
    const generateFn = deps.generateFn ?? generateByModel
    const source: RewriteSource = modelReady ? 'model' : 'rules'
    // 缓存命中（按来源分槽，模型可用性切换不互相污染；缓存存已通过校验的结果）
    const cached = getCachedRewrite(normalized, source)
    if (cached) {
        return buildOutcome(normalized, cached, source, modelReady, startedAt, 0, new Map())
    }

    // 生成候选：模型优先，失败降级规则词典（实际来源随产出切换）
    let actualSource: RewriteSource = source
    let candidates: string[] = []
    if (modelReady) {
        try {
            candidates = await generateFn(normalized, config.rewriteTimeoutMs)
        } catch (error: unknown) {
            // 模型缺失 / 超时 / 队列满 / 解析失败 → 规则词典兜底（错误落日志，便于排查）
            logger.warn(
                `[知识库改写] 模型生成失败，降级规则词典：${
                    error instanceof Error ? error.message : String(error)
                }`
            )
            candidates = []
        }
    }
    if (candidates.length === 0) {
        candidates = rewriteByRules(normalized)
        actualSource = 'rules'
    }

    // 相关性校验：改写候选与原查询语义相似度不足即弃用
    const validated = await validateCandidates(normalized, candidates, config, embedFn)
    // 模型参与情况落日志（可复盘：模型产出 / 校验通过 / 弃用 / 最终来源）
    logger.info(
        `[知识库改写] query="${normalized}" 模型产出 ${candidates.length} 条，` +
            `校验通过 ${validated.candidates.length} 条，弃用 ${validated.dropped} 条，来源 ${actualSource}`
    )

    // 缓存通过校验的结果（含空候选 → 下次直接按原查询检索）
    setCachedRewrite(normalized, actualSource, validated.candidates)
    return buildOutcome(
        normalized,
        validated.candidates,
        actualSource,
        modelReady,
        startedAt,
        validated.dropped,
        validated.vectors
    )
}

/**
 * 相关性校验：改写候选必须与原查询语义相近，否则弃用
 *
 * 校验向量来自检索管线本身（候选查询反正要嵌入一次），不增加额外推理耗时；
 * 校验产生的向量随结果返回，向量路检索直接复用。
 *
 * @param original 原查询（归一化）
 * @param candidates 改写候选
 * @param config 检索参数配置
 * @param embedFn 嵌入函数
 * @returns 通过校验的候选 / 丢弃数 / 查询向量缓存
 */
async function validateCandidates(
    original: string,
    candidates: string[],
    config: KbRetrievalConfig,
    embedFn: (text: string) => Promise<Float32Array>
): Promise<{
    candidates: string[]
    dropped: number
    vectors: Map<string, Float32Array>
}> {
    const kept: string[] = []
    let dropped = 0
    const vectors = new Map<string, Float32Array>()
    const originalVec = await embedFn(original)
    vectors.set(original, originalVec)
    for (const candidate of candidates) {
        const candidateText = normalizeQuery(candidate)
        if (!candidateText || candidateText === original) {
            continue
        }
        const vec = await embedFn(candidateText)
        // 余弦相似度（向量已归一化，点积即余弦）
        if (cosine(originalVec, vec) >= config.rewriteSimilarityMin) {
            kept.push(candidateText)
            vectors.set(candidateText, vec)
        } else {
            dropped++
        }
    }
    return { candidates: kept, dropped, vectors }
}

/**
 * 组装改写结果（queries = 原查询 + 通过校验的改写）
 *
 * @param original 原查询（归一化）
 * @param candidates 通过校验的改写候选
 * @param source 改写来源
 * @param modelReady 模型是否就绪（决定 model 字段）
 * @param startedAt 开始时间戳
 * @param dropped 被相关性校验弃用的候选数
 * @param vectors 查询向量缓存（本次校验产生，可空）
 * @returns 改写结果
 */
function buildOutcome(
    original: string,
    candidates: string[],
    source: RewriteSource,
    modelReady: boolean,
    startedAt: number,
    dropped: number,
    vectors: Map<string, Float32Array>
): RewriteOutcome {
    const queries = [original, ...candidates.slice(0, MAX_QUERIES - 1)]
    return {
        queries,
        source: queries.length > 1 ? source : 'raw',
        model: source === 'model' && modelReady ? REWRITE_MODEL_NAME : null,
        took_ms: Date.now() - startedAt,
        validated: true,
        dropped,
        vectors
    }
}

/**
 * 计算两个向量的余弦相似度（向量已归一化，点积即余弦）
 *
 * @param a 向量 A
 * @param b 向量 B
 * @returns 余弦相似度
 */
function cosine(a: Float32Array, b: Float32Array): number {
    const len = Math.min(a.length, b.length)
    let sum = 0
    for (let index = 0; index < len; index++) {
        sum += a[index] * b[index]
    }
    return sum
}

/**
 * 通过改写子进程生成改写候选
 *
 * @param normalized 归一化后的原查询
 * @param timeoutMs 超时（含排队）
 * @returns 改写候选列表
 * @throws 模型缺失 / 超时 / 队列满 / 子进程异常时抛出
 */
async function generateByModel(normalized: string, timeoutMs: number): Promise<string[]> {
    const outputs = await workerClient.generate(normalized, getRewriteModelDir(), timeoutMs)
    return outputs.slice(0, MAX_QUERIES - 1)
}

// ---------------------------------------------------------------------------
// 改写子进程客户端（utilityProcess + 串行队列 + 超时 + 空闲卸载）
// ---------------------------------------------------------------------------

/** 子进程响应（id 配对） */
interface WorkerResponse {
    id: number
    ok: boolean
    outputs?: string[]
    error?: string
}

/** 排队中的生成请求 */
interface QueuedRequest {
    id: number
    prompt: string
    modelDir: string
    resolve: (outputs: string[]) => void
    reject: (error: Error) => void
    timer: ReturnType<typeof setTimeout>
}

/**
 * 改写子进程客户端
 *
 * 懒启动：首次需要生成时才 fork；同时至多处理 1 条，队列长 8（超限直接降级）；
 * 每条请求带超时（含排队）；子进程异常退出时拒绝在途请求并允许下次重建。
 */
class RewriteWorkerClient {
    /** 子进程实例（null 表示未启动 / 已退出） */
    private worker: UtilityProcess | null = null
    /** 子进程启动中标记（避免并发 fork） */
    private starting = false
    /** 是否正在处理一条生成 */
    private busy = false
    /** 待处理队列 */
    private queue: QueuedRequest[] = []
    /** 在途请求（id → 回调） */
    private pending = new Map<number, Omit<QueuedRequest, 'timer'>>()
    /** 请求自增 id */
    private nextId = 1
    /** 空闲卸载调度（子进程存活且空闲超过设置时长即终止，下次改写再 fork） */
    private readonly idle = new IdleUnload({
        label: '知识库改写子进程',
        // 惰性读取设置：模块加载时不触碰设置服务（测试可整体 mock 设置模块）
        getIdleMinutes: () => getKbIdleUnloadMin(),
        isAlive: () => this.worker !== null,
        isBusy: () => this.busy || this.starting || this.queue.length > 0,
        unload: () => this.kill('空闲卸载')
    })

    /**
     * 生成改写候选（入队 + 派发，带超时）
     *
     * @param prompt 归一化查询（worker 内拼 FLAN 任务前缀）
     * @param modelDir 模型目录
     * @param timeoutMs 超时（含排队）
     * @returns 生成的候选列表
     * @throws 队列满 / 超时 / 子进程异常时抛出
     */
    generate(prompt: string, modelDir: string, timeoutMs: number): Promise<string[]> {
        return new Promise<string[]>((resolve, reject) => {
            if (this.queue.length >= QUEUE_LIMIT) {
                reject(new Error('改写队列已满'))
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
                reject(new Error('改写生成超时'))
            }, timeoutMs)
            this.queue.push({ id, prompt, modelDir, resolve, reject, timer })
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
                prompt: request.prompt,
                modelDir: request.modelDir,
                resolve: request.resolve,
                reject: request.reject
            })
            worker.postMessage({
                id: request.id,
                modelDir: request.modelDir,
                prompt: request.prompt,
                maxNewTokens: 64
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
            throw new Error('改写子进程正在启动')
        }
        this.starting = true
        try {
            const worker = utilityProcess.fork(join(__dirname, 'rag-rewrite-worker.js'), [], {
                serviceName: 'rag-rewrite-worker',
                stdio: 'ignore'
            })
            worker.on('message', (message: WorkerResponse) => {
                this.handleResponse(message)
            })
            worker.on('exit', () => {
                // 主动卸载后重建时，旧实例的退出事件不能波及新实例
                if (this.worker !== worker) {
                    return
                }
                this.worker = null
                this.rejectAll(new Error('改写子进程已退出'))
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
    private handleResponse(message: WorkerResponse): void {
        const pending = this.pending.get(message.id)
        if (pending) {
            this.pending.delete(message.id)
            if (message.ok) {
                pending.resolve(message.outputs ?? [])
            } else {
                pending.reject(new Error(message.error ?? '改写生成失败'))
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
        this.rejectAll(new Error('改写服务已关闭'))
        if (this.worker) {
            this.worker.kill()
            this.worker = null
            logger.info(`[知识库改写] 子进程已停止（${reason}）`)
        }
    }
}

/** 改写子进程客户端单例 */
const workerClient = new RewriteWorkerClient()

/**
 * 停止改写子进程（模型安装 / 卸载后强制重载，或应用退出）
 *
 * @param reason 停止原因（日志用）
 */
export function stopRewriteWorker(reason = '应用退出'): void {
    workerClient.kill(reason)
}

/**
 * 改写推理进程运行状态（首页「本地模型」卡片用）
 *
 * @returns 是否存活 + 进程号（未启动为 null）
 */
export function getRewriteRuntimeStats(): { running: boolean; pid: number | null } {
    return workerClient.getRuntimeStatus()
}

/** 是否已注册应用退出钩子（惰性注册一次，避免测试环境下 app 不可用） */
let exitHookRegistered = false

/**
 * 应用退出时终止改写子进程（避免残留进程）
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
            workerClient.kill()
        })
    } catch {
        // 非 Electron 环境（单元测试）忽略退出钩子
    }
}

/**
 * 暴露口语化评分（测试 / 调试观察用）
 *
 * @param query 查询文本
 * @returns 口语化评分
 */
export function getOralScore(query: string): number {
    return oralScore(normalizeQuery(query))
}
