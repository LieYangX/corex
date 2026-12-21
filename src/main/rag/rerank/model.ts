/**
 * RAG 三因子重排：本地交叉编码器（bge-reranker-base q8）
 *
 * 推理全部在 rag-rerank-worker 子进程（utilityProcess）内完成，主进程只转发
 * 请求（与改写 worker 同模式），保证 279MB 模型加载与逐对打分不冻结主进程
 * 窗口 / UI。模型目录 resources/kb-rerank-model 固化、完全离线
 * （allowRemoteModels = false）；模型缺失 / 超时 / 推理失败由编排层降级为
 * RRF 分兜底。
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { RERANK_MODEL_DIR_NAME, resolveModelDir } from '../model-paths'
import { rerankWorkerClient } from './child'

/** 重排模型名（对照 resources/kb-rerank-model 固化目录） */
export const RERANK_MODEL_NAME = 'Xenova/bge-reranker-base'

/**
 * 获取本地重排模型目录（用户安装 data/models 优先，其次随包资源）
 *
 * @returns 模型目录绝对路径
 */
export function getRerankModelDir(): string {
    return resolveModelDir(RERANK_MODEL_DIR_NAME)
}

/**
 * 本地重排模型是否就绪（onnx / tokenizer / config 均存在）
 *
 * tokenizer_config.json 是 transformers v4 AutoTokenizer 加载必需（缺失时
 * 子进程 pipeline 判定无 tokenizer 而静默降级），因此一并检查。
 * 容错：资源目录不可达（非 Electron 环境等）时按缺失处理，不抛异常。
 *
 * @returns 是否就绪
 */
export function isRerankModelReady(): boolean {
    try {
        const dir = getRerankModelDir()
        return (
            existsSync(join(dir, 'onnx', 'model_quantized.onnx')) &&
            existsSync(join(dir, 'tokenizer.json')) &&
            existsSync(join(dir, 'tokenizer_config.json')) &&
            existsSync(join(dir, 'config.json'))
        )
    } catch {
        return false
    }
}

/**
 * 预热重排子进程（fork + 加载模型，超时不计入打分预算）
 *
 * 编排层在打分前调用：加载失败立即抛错（由降级链兜底），加载成功后
 * 后续打分仅剩子进程内推理，主进程不被模型加载阻塞。
 *
 * @throws 模型缺失或加载失败时抛出
 */
export async function ensureRerankModel(): Promise<void> {
    await rerankWorkerClient.warmup(getRerankModelDir())
}

/**
 * 停止重排子进程（模型安装 / 卸载后强制重载，或应用退出）
 *
 * @param reason 停止原因（日志用）
 */
export function stopRerankWorker(reason = '应用退出'): void {
    rerankWorkerClient.kill(reason)
}

/**
 * 重排推理进程运行状态（首页「本地模型」卡片用）
 *
 * @returns 是否存活 + 进程号（未启动为 null）
 */
export function getRerankRuntimeStats(): { running: boolean; pid: number | null } {
    return rerankWorkerClient.getRuntimeStatus()
}

/**
 * 批量打分：查询 × 文档对 → sigmoid 展示分 + 原始 logits
 *
 * 打分在子进程内完成（主进程仅转发）；模型缺失 / 加载失败 / 超时抛错，
 * 由编排层降级为 RRF 分归一化兜底。
 *
 * @param query 查询文本
 * @param texts 候选文本列表
 * @param timeoutMs 超时（含排队，默认 3s）
 * @returns 各候选的 { scores: sigmoid 分（展示）, logits: 线性分（分带 / 排序主键） }
 * @throws 模型缺失或推理失败时抛出
 */
export async function scorePairs(
    query: string,
    texts: string[],
    timeoutMs = 3000
): Promise<{ scores: number[]; logits: number[] }> {
    if (texts.length === 0) {
        return { scores: [], logits: [] }
    }
    return rerankWorkerClient.score(getRerankModelDir(), query, texts, timeoutMs)
}
