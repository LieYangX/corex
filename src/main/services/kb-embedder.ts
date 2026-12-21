/**
 * 知识库嵌入引擎
 *
 * 基于 @huggingface/transformers 加载本地 ONNX 嵌入模型（bge-small-zh-v1.5 量化版），
 * 生产环境完全离线：模型固化在 resources/kb-model 目录，打包后从资源目录读取，
 * 运行时不再联网下载（env.allowRemoteModels = false）。
 *
 * 采用懒加载：首次向量化 / 检索时才加载模型，避免拖慢应用启动。
 */

import { app } from 'electron'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { env, pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers'
import { getEmbedCache, setEmbedCache } from '../rag/cache/embed-cache'
import { embedWorkerClient } from '../rag/embed/child'
import { IdleUnload } from '../rag/idle-unload'
import { getKbIdleUnloadMin } from './settings.service'
import { logger } from '../utils/logger'

/** 嵌入模型名（对照 resources/kb-model 固化目录） */
const MODEL_NAME = 'Xenova/bge-small-zh-v1.5'

/** 知识库模型资源目录名（位于打包资源根或项目 resources 下） */
const MODEL_DIR_NAME = 'kb-model'

/** 模型输出向量维度（bge-small-zh-v1.5 为 512，供校验 / 展示） */
const DEFAULT_DIMENSION = 512

/** 特征提取管道实例（懒加载 + 缓存） */
let extractor: FeatureExtractionPipeline | null = null

/** 模型加载 Promise（并发调用共享同一加载过程） */
let extractorPromise: Promise<FeatureExtractionPipeline> | null = null

/** 在途嵌入计数（空闲卸载时避免释放正在推理的管道） */
let embedInFlight = 0

/** 嵌入管道估算内存（加载前后 RSS 增量；释放后清空） */
let extractorMemoryBytes: number | null = null

/** 空闲卸载调度（与 Laya 同策略：闲置一段时间释放管道，下次使用再懒加载） */
const extractorIdle = new IdleUnload({
    label: '知识库嵌入模型',
    // 惰性读取设置：模块加载时不触碰设置服务（测试可整体 mock 设置模块）
    getIdleMinutes: () => getKbIdleUnloadMin(),
    isAlive: () => extractor !== null || extractorPromise !== null,
    isBusy: () => embedInFlight > 0,
    unload: () => releaseExtractor()
})

/**
 * 获取本地模型资源目录
 *
 * 打包后模型位于过程资源目录（process.resourcesPath/kb-model），
 * 开发环境位于项目根 resources/kb-model。
 *
 * @returns 模型目录绝对路径
 */
export function getKbModelDir(): string {
    return app.isPackaged
        ? join(process.resourcesPath, MODEL_DIR_NAME)
        : join(app.getAppPath(), 'resources', MODEL_DIR_NAME)
}

/**
 * 本地模型是否就绪（模型文件与 tokenizer 均存在）
 *
 * @returns 是否就绪
 */
export function isKbModelReady(): boolean {
    const dir = getKbModelDir()
    return (
        existsSync(join(dir, 'onnx', 'model_quantized.onnx')) &&
        existsSync(join(dir, 'tokenizer.json')) &&
        existsSync(join(dir, 'config.json'))
    )
}

/**
 * 计算文本归一化向量
 *
 * 使用量化（q8）模型做平均池化 + L2 归一化，产出可直接参与余弦
 * 相似度计算的向量（归一化后点积即余弦）。
 *
 * v3.0（D1 修复）：经嵌入缓存（内存 LRU 2000 条）——改写校验向量、路由判定
 * 向量、向量路查询向量、语义缓存判定向量共用一次推理，多次复用；
 * 改写缓存命中路径不再重复嵌入。
 *
 * @param text 文本内容
 * @returns 归一化向量（Float32Array，长度与嵌入维度一致）
 * @throws 模型未就绪或推理失败时抛出异常
 */
export async function embed(text: string): Promise<Float32Array> {
    const cached = getEmbedCache(text)
    if (cached) {
        return cached
    }
    embedInFlight++
    try {
        const run = await getExtractor()
        const output = await run(text, { pooling: 'mean', normalize: true })
        const data = Float32Array.from(output.data as Float32Array)
        setEmbedCache(text, data)
        return data
    } finally {
        embedInFlight--
        // 一次活动结束：从此刻开始重新计算空闲时间
        extractorIdle.touch()
    }
}

/**
 * 获取特征提取管道（懒加载，并发共享）
 *
 * @returns 特征提取管道
 * @throws 本地模型缺失或加载失败时抛出友好异常
 */
function getExtractor(): Promise<FeatureExtractionPipeline> {
    if (extractor) {
        return Promise.resolve(extractor)
    }
    if (!extractorPromise) {
        extractorPromise = loadExtractor()
    }
    return extractorPromise
}

/**
 * 加载模型管道
 *
 * 强制离线：allowRemoteModels = false，避免任何网络下载。
 *
 * @returns 特征提取管道
 */
async function loadExtractor(): Promise<FeatureExtractionPipeline> {
    try {
        if (!isKbModelReady()) {
            throw new Error(`知识库嵌入模型缺失，请检查 ${getKbModelDir()} 是否包含模型文件`)
        }
        // 关闭远程模型下载，保证完全离线（模型已固化在资源目录）
        env.allowRemoteModels = false
        const modelDir = getKbModelDir()
        // 加载前后 RSS 增量：主进程内嵌管道无法单独计量，取这次加载的实际增量作估算
        const beforeRss = process.memoryUsage().rss
        const instance: FeatureExtractionPipeline = (await pipeline(
            'feature-extraction',
            modelDir,
            {
                // dtype q8 对应 onnx/model_quantized.onnx（量化版，体积小）
                dtype: 'q8'
            }
        )) as unknown as FeatureExtractionPipeline
        const afterRss = process.memoryUsage().rss
        extractorMemoryBytes = afterRss > beforeRss ? afterRss - beforeRss : null
        extractor = instance
        return instance
    } catch (error: unknown) {
        // 加载失败：清空共享 Promise，下次调用重新尝试（否则会永久缓存失败结果）
        extractorPromise = null
        throw error
    }
}

/**
 * 释放主进程嵌入管道（空闲卸载 / 模型更新）
 *
 * transformers.js 的 pipeline.dispose() 会释放底层 ONNX 推理会话；
 * 释放后 extractor / extractorPromise 置空，下次 embed() 重新懒加载。
 */
function releaseExtractor(): void {
    const instance = extractor
    extractor = null
    extractorPromise = null
    extractorMemoryBytes = null
    if (!instance) {
        return
    }
    const disposable = instance as unknown as { dispose?: () => Promise<void> | void }
    try {
        void Promise.resolve(disposable.dispose?.()).catch(() => undefined)
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error)
        logger.warn(`[知识库嵌入模型] 推理管道释放失败：${message}`)
    }
}

/**
 * 批量嵌入（D5 修复：推理在子进程，向量化不阻塞主进程 / UI）
 *
 * 向量化时一次发送整批文本（数百次推理）到嵌入子进程（utilityProcess），
 * 主进程零阻塞；模型缺失 / 子进程异常时抛错由调用方降级。
 *
 * @param texts 待嵌入文本列表
 * @returns 各文本的归一化向量（Float32Array，维度与模型一致）
 * @throws 模型未就绪或子进程推理失败时抛出异常
 */
export async function batchEmbed(texts: string[]): Promise<Float32Array[]> {
    if (texts.length === 0) {
        return []
    }
    const vectors = await embedWorkerClient.embed(getKbModelDir(), texts)
    return vectors.map((vec) => Float32Array.from(vec))
}

/**
 * 嵌入运行时状态（首页「本地模型」卡片用）
 *
 * @returns 主进程管道是否已加载 + 估算内存字节数（无法测量为 null）
 */
export function getEmbedRuntimeStats(): {
    active: boolean
    estimatedBytes: number | null
} {
    return {
        active: extractor !== null || extractorPromise !== null,
        estimatedBytes: extractor ? extractorMemoryBytes : null
    }
}

/**
 * 读取模型信息（维度 / 名称 / 就绪状态）
 *
 * @returns 模型信息
 */
export function getModelInfo(): {
    model_name: string
    dimension: number
    ready: boolean
    model_path: string
} {
    return {
        model_name: MODEL_NAME,
        dimension: DEFAULT_DIMENSION,
        ready: isKbModelReady(),
        model_path: getKbModelDir()
    }
}
