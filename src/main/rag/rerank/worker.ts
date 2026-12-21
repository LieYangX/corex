/**
 * RAG 重排子进程（utilityProcess 独立入口）
 *
 * 由主进程编排层（rerank/child.ts）fork 加载，承载 bge-reranker-base 的
 * 成对打分推理，避免主进程被 279MB 模型加载与逐对打分冻结窗口
 * （与改写 worker 相同设计）。
 *
 * 消息协议（主进程 → 子进程）：
 *   { id, modelDir, query, texts }
 * 响应（子进程 → 主进程）：
 *   { id, ok: true, scores: number[], logits: number[] } | { id, ok: false, error: string }
 *   scores = sigmoid(logits)（0~1，UI 展示用）；logits = 线性原始分（分带 / 排序主键用，
 *   分布接近线性，避免 sigmoid 顶端压缩导致语义带失效——见 D7 修复）。
 *
 * 模型目录经消息随请求传入（不依赖 app.getAppPath()，开发 / 打包路径均兼容）；
 * 完全离线：allowRemoteModels = false，模型缺失时直接报错由主进程降级。
 *
 * 注意：不使用 text-classification pipeline —— 其 _call 只接受单文本入参、
 * 不支持 text_pair（传 [[query, doc], ...] 会在 tokenize 阶段抛
 * text.replace is not a function），且单标签模型走 softmax 恒 = 1 无法区分
 * 相关性。因此直接 AutoTokenizer + AutoModelForSequenceClassification 成对
 * 编码（text_pair 数组）后对 logits 做 sigmoid（0~1 越大越相关）。
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { AutoModelForSequenceClassification, AutoTokenizer, env } from '@huggingface/transformers'

/** 加载完成的 tokenizer 与分类器（结构类型，避免强依赖库类型细节） */
interface ModelPair {
    tokenizer: (
        texts: string[],
        options: { text_pair: string[]; padding: boolean; truncation: boolean }
    ) => { input_ids: unknown }
    model: (inputs: unknown) => Promise<{ logits: { dims: number[]; data: Float32Array } }>
}

/** 模型对（懒加载 + 并发共享，加载失败不缓存失败以免永久降级） */
let modelPromise: Promise<ModelPair> | null = null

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
    throw new Error('重排子进程必须在 utilityProcess 环境下运行')
}

/**
 * 校验本地重排模型文件是否齐备（ONNX 文件位于 onnx/ 子目录）
 *
 * tokenizer_config.json 是 transformers v4 AutoTokenizer 加载必需（缺失时
 * pipeline 判定无 tokenizer 而静默降级），因此一并检查。
 *
 * @param modelDir 模型目录
 * @returns 是否就绪
 */
function isModelReady(modelDir: string): boolean {
    return (
        existsSync(join(modelDir, 'onnx', 'model_quantized.onnx')) &&
        existsSync(join(modelDir, 'tokenizer.json')) &&
        existsSync(join(modelDir, 'tokenizer_config.json')) &&
        existsSync(join(modelDir, 'config.json'))
    )
}

/**
 * 获取模型对（懒加载，并发共享）
 *
 * @param modelDir 模型目录
 * @returns 模型对
 * @throws 模型缺失或加载失败时抛出友好异常
 */
function getModels(modelDir: string): Promise<ModelPair> {
    if (!modelPromise) {
        modelPromise = loadModels(modelDir)
    }
    return modelPromise
}

/**
 * 加载模型（完全离线）
 *
 * @param modelDir 模型目录
 * @returns 模型对（tokenizer + 分类器）
 */
async function loadModels(modelDir: string): Promise<ModelPair> {
    if (!isModelReady(modelDir)) {
        throw new Error(`知识库重排模型缺失，请检查 ${modelDir} 是否包含模型文件`)
    }
    // 关闭远程模型下载，保证完全离线（模型已固化在资源目录）
    env.allowRemoteModels = false
    const tokenizer = await AutoTokenizer.from_pretrained(modelDir)
    const model = await AutoModelForSequenceClassification.from_pretrained(modelDir, {
        // dtype q8 对应 onnx/model_quantized.onnx（量化版，体积最小档）
        dtype: 'q8'
    })
    return { tokenizer, model }
}

/**
 * 批量打分：查询 × 文档对 → sigmoid 分 + 原始 logits
 *
 * 文本为空时仍先完成模型加载（预热请求复用本入口，加载成功即返回空结果）。
 *
 * @param modelDir 模型目录
 * @param query 查询文本
 * @param texts 候选文本列表
 * @returns 各候选的 { scores: sigmoid 分, logits: 原始线性分 }（越大越相关）
 * @throws 模型缺失或推理失败时抛出
 */
async function scorePairs(
    modelDir: string,
    query: string,
    texts: string[]
): Promise<{ scores: number[]; logits: number[] }> {
    const { tokenizer, model } = await getModels(modelDir)
    if (texts.length === 0) {
        return { scores: [], logits: [] }
    }
    // text_pair 批量成对编码：pairs = [[query, doc], ...]，与 texts 等长
    const inputs = tokenizer(texts, {
        text_pair: texts.map(() => query),
        padding: true,
        truncation: true
    })
    const outputs = await model(inputs)
    return splitLogits(outputs.logits)
}

/**
 * 把分类器 logits 拆分为 sigmoid 分与原始线性分（单标签 bge-reranker 口径）
 *
 * sigmoid 分（0~1）直观但对顶端压缩——高分候选差距不足 0.05 是常态，
 * 语义分带必须用线性空间的 logits（min-max 展开后分布接近均匀）。
 *
 * @param logits 模型输出 logits（[batch, num_labels] 或 [batch]）
 * @returns { scores: sigmoid 分, logits: 原始线性分 }
 */
function splitLogits(logits: { dims: number[]; data: Float32Array }): {
    scores: number[]
    logits: number[]
} {
    const dims = logits.dims
    if (dims.length === 1) {
        // 单维输出：每个样本一个 logit
        return {
            logits: Array.from(logits.data),
            scores: Array.from(logits.data, (value) => 1 / (1 + Math.exp(-value)))
        }
    }
    const step = dims[1] ?? 1
    const raw: number[] = []
    const scores: number[] = []
    for (let index = 0; index < (dims[0] ?? 0); index++) {
        const logit = logits.data[index * step]
        raw.push(logit)
        scores.push(1 / (1 + Math.exp(-logit)))
    }
    return { scores, logits: raw }
}

/** 重排请求载荷 */
interface ScorePayload {
    id: number
    modelDir: string
    query: string
    texts: string[]
}

/**
 * 处理一条重排请求
 *
 * @param payload 请求载荷
 * @returns 响应载荷（scores = sigmoid 展示分，logits = 线性分带分）
 */
async function handleRequest(payload: ScorePayload): Promise<{
    id: number
    ok: boolean
    scores?: number[]
    logits?: number[]
    error?: string
}> {
    const { id, modelDir, query, texts } = payload
    try {
        const result = await scorePairs(modelDir, query, texts)
        return { id, ok: true, scores: result.scores, logits: result.logits }
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error)
        return { id, ok: false, error: message }
    }
}

// 监听主进程消息并逐条响应（子进程串行处理，队列由主进程维护）
port.on('message', (event: { data: unknown }) => {
    const payload = event.data as ScorePayload
    void handleRequest(payload).then((response) => {
        port.postMessage(response)
    })
})
