/**
 * RAG 嵌入子进程（utilityProcess 独立入口，D5 修复）
 *
 * 由主进程编排层（embed/child.ts）fork 加载，承载 bge-small-zh 的批量
 * 嵌入推理——向量化（数百次推理）全部在子进程完成，主进程零阻塞，
 * 窗口 / UI 不卡顿（与改写 / 重排 worker 相同设计）。
 *
 * 消息协议（主进程 → 子进程）：
 *   { id, modelDir, texts }
 * 响应（子进程 → 主进程）：
 *   { id, ok: true, embeddings: number[][] } | { id, ok: false, error: string }
 *
 * 模型目录经消息随请求传入（不依赖 app.getAppPath()，开发 / 打包路径均兼容）；
 * 完全离线：allowRemoteModels = false，模型缺失时直接报错由主进程降级。
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { env, pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers'

/** 特征提取管道（懒加载 + 并发共享，加载失败不缓存失败以免永久降级） */
let extractorPromise: Promise<FeatureExtractionPipeline> | null = null

/**
 * 单次前向的批大小
 *
 * 调用方已按「总字符 / 条数」切批，这里再限制 ONNX 内部一次前向的样本数：
 * 批越大激活张量越大（batch × seq × hidden × 层数），是向量化内存峰值的主因。
 */
const ONNX_BATCH_SIZE = 8

/** utilityProcess 子进程的父端口（Electron 注入，仅子进程环境存在） */
const port = (
    process as unknown as {
        parentPort?: {
            on: (ev: string, fn: (e: { data: unknown }) => void) => void
            postMessage: (msg: unknown) => void
        }
    }
).parentPort

if (!port) {
    throw new Error('嵌入子进程必须在 utilityProcess 环境下运行')
}

/**
 * 校验本地嵌入模型文件是否齐备（ONNX 文件位于 onnx/ 子目录）
 *
 * @param modelDir 模型目录
 * @returns 是否就绪
 */
function isModelReady(modelDir: string): boolean {
    return (
        existsSync(join(modelDir, 'onnx', 'model_quantized.onnx')) &&
        existsSync(join(modelDir, 'tokenizer.json')) &&
        existsSync(join(modelDir, 'config.json'))
    )
}

/**
 * 获取特征提取管道（懒加载，并发共享）
 *
 * @param modelDir 模型目录
 * @returns 特征提取管道
 * @throws 模型缺失或加载失败时抛出友好异常
 */
function getExtractor(modelDir: string): Promise<FeatureExtractionPipeline> {
    if (!extractorPromise) {
        extractorPromise = loadExtractor(modelDir)
    }
    return extractorPromise
}

/**
 * 加载模型管道（完全离线）
 *
 * @param modelDir 模型目录
 * @returns 特征提取管道
 */
async function loadExtractor(modelDir: string): Promise<FeatureExtractionPipeline> {
    if (!isModelReady(modelDir)) {
        throw new Error(`知识库嵌入模型缺失，请检查 ${modelDir} 是否包含模型文件`)
    }
    // 关闭远程模型下载，保证完全离线（模型已固化在资源目录）
    env.allowRemoteModels = false
    const instance: FeatureExtractionPipeline = (await pipeline('feature-extraction', modelDir, {
        // dtype q8 对应 onnx/model_quantized.onnx（量化版，体积小）
        dtype: 'q8'
    })) as unknown as FeatureExtractionPipeline
    return instance
}

/**
 * 批量嵌入：文本列表 → 归一化向量列表（平均池化 + L2 归一化）
 *
 * 一次前向传播处理整批（比逐条推理吞吐高数倍）；文本为空时仍先完成
 * 模型加载（预热请求复用本入口，加载成功即返回空结果）。
 *
 * @param modelDir 模型目录
 * @param texts 待嵌入文本列表
 * @returns 各文本的归一化向量（维度与模型一致）
 * @throws 模型缺失或推理失败时抛出
 */
async function embedTexts(modelDir: string, texts: string[]): Promise<number[][]> {
    const run = await getExtractor(modelDir)
    if (texts.length === 0) {
        return []
    }
    // batch_size 限制 ONNX 单次前向的样本数（主进程已切批，这里再兜一层内存峰值）
    const options = {
        pooling: 'mean',
        normalize: true,
        batch_size: ONNX_BATCH_SIZE
    } as const
    const output = await run(texts, options)
    // 批量输出：data 为 batch×dim 拼接，dims 末位为向量维度
    const dims = (output as unknown as { dims: number[] }).dims
    const data = output.data as Float32Array
    const dim = dims.length > 0 ? (dims[dims.length - 1] ?? 0) : 0
    if (dim <= 0) {
        throw new Error('嵌入模型输出维度非法')
    }
    const batch = Math.floor(data.length / dim)
    const embeddings: number[][] = []
    for (let index = 0; index < batch; index++) {
        embeddings.push(Array.from(data.slice(index * dim, (index + 1) * dim)))
    }
    return embeddings
}

/** 嵌入请求载荷 */
interface EmbedPayload {
    id: number
    modelDir: string
    texts: string[]
}

/**
 * 处理一条嵌入请求
 *
 * @param payload 请求载荷
 * @returns 响应载荷
 */
async function handleRequest(payload: EmbedPayload): Promise<{
    id: number
    ok: boolean
    embeddings?: number[][]
    error?: string
}> {
    const { id, modelDir, texts } = payload
    try {
        const embeddings = await embedTexts(modelDir, texts)
        return { id, ok: true, embeddings }
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error)
        return { id, ok: false, error: message }
    }
}

// 监听主进程消息并逐条响应（子进程串行处理，队列由主进程维护）
port.on('message', (event: { data: unknown }) => {
    const payload = event.data as EmbedPayload
    void handleRequest(payload).then((response) => {
        port.postMessage(response)
    })
})
