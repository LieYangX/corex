/**
 * RAG 查询改写子进程（utilityProcess 独立入口）
 *
 * 由主进程编排层 utilityProcess.fork 启动，承载 flan-t5-small 的文本生成推理，
 * 避免主进程被 0.3~1s/次的生成耗时冻结窗口与本地 HTTP。
 *
 * 消息协议（主进程 → 子进程）：
 *   { id, modelDir, prompt, maxNewTokens }
 * 响应（子进程 → 主进程）：
 *   { id, ok: true, outputs: string[] } | { id, ok: false, error: string }
 *
 * 模型目录经消息随请求传入（不依赖 app.getAppPath()，开发 / 打包路径均兼容）；
 * 完全离线：allowRemoteModels = false，模型缺失时直接报错由主进程降级。
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { env, pipeline } from '@huggingface/transformers'
import type { Text2TextGenerationPipeline } from '@huggingface/transformers'
import { parseOutputs } from './parse'

/** 改写模型任务前缀（FLAN 指令风格，无 chat 模板） */
const TASK_PREFIX = '改写查询：'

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
    throw new Error('改写子进程必须在 utilityProcess 环境下运行')
}

/** 文本生成管道（懒加载 + 单例，模型目录作为加载参数缓存） */
let generatorPromise: Promise<Text2TextGenerationPipeline> | null = null
let loadedModelDir = ''

/**
 * 校验本地改写模型文件是否齐备（ONNX 文件位于 onnx/ 子目录）
 *
 * tokenizer_config.json 是 transformers v4 AutoTokenizer 加载必需（缺失会导致
 * pipeline 判定无 tokenizer，生成阶段报错而静默降级），因此一并检查。
 *
 * @param modelDir 模型目录
 * @returns 是否就绪
 */
function isModelReady(modelDir: string): boolean {
    return (
        existsSync(join(modelDir, 'onnx', 'encoder_model_quantized.onnx')) &&
        existsSync(join(modelDir, 'onnx', 'decoder_model_merged_quantized.onnx')) &&
        existsSync(join(modelDir, 'config.json')) &&
        existsSync(join(modelDir, 'tokenizer.json')) &&
        existsSync(join(modelDir, 'tokenizer_config.json'))
    )
}

/**
 * 懒加载文本生成管道（q8 量化，完全离线）
 *
 * @param modelDir 模型目录
 * @returns 文本生成管道
 */
function getGenerator(modelDir: string): Promise<Text2TextGenerationPipeline> {
    if (generatorPromise && loadedModelDir === modelDir) {
        return generatorPromise
    }
    generatorPromise = (async () => {
        if (!isModelReady(modelDir)) {
            throw new Error(`改写模型缺失，请检查 ${modelDir} 是否包含模型文件`)
        }
        // 关闭远程模型下载，保证完全离线（模型已固化在资源目录）
        env.allowRemoteModels = false
        const instance = (await pipeline('text2text-generation', modelDir, {
            // dtype q8 对应 encoder/decoder 量化 onnx
            dtype: 'q8'
        })) as Text2TextGenerationPipeline
        loadedModelDir = modelDir
        return instance
    })()
    return generatorPromise
}

/**
 * 处理一条改写请求
 *
 * @param payload 请求载荷
 * @returns 响应载荷
 */
async function handleRequest(payload: {
    id: number
    modelDir: string
    prompt: string
    maxNewTokens: number
}): Promise<{ id: number; ok: boolean; outputs?: string[]; error?: string }> {
    const { id, modelDir, prompt, maxNewTokens } = payload
    try {
        const generator = await getGenerator(modelDir)
        const result = (await generator(prompt, {
            max_new_tokens: maxNewTokens,
            do_sample: false
        })) as Array<{ generated_text: string }>
        return { id, ok: true, outputs: parseOutputs(result) }
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error)
        return { id, ok: false, error: message }
    }
}

// 监听主进程消息并逐条响应（子进程串行处理，队列由主进程维护）
port.on('message', (event: { data: unknown }) => {
    const payload = event.data as {
        id: number
        modelDir: string
        prompt: string
        maxNewTokens: number
    }
    void handleRequest({
        id: payload.id,
        modelDir: payload.modelDir,
        prompt: `${TASK_PREFIX}${payload.prompt}`,
        maxNewTokens: payload.maxNewTokens ?? 64
    }).then((response) => {
        port.postMessage(response)
    })
})
