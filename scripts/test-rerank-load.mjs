/**
 * 重排模型加载 / 打分自检脚本（模型 smoke test）
 *
 * 与 src/main/rag/rerank/worker.ts 相同的推理路径（AutoTokenizer +
 * AutoModelForSequenceClassification + text_pair 成对编码 + sigmoid），
 * 在系统 Node 下直接验证模型文件可加载、打分区分度正常
 * （Electron 内该推理已跑在 rag-rerank-worker 子进程，本脚本仅兜底诊断用）。
 *
 * 用法：node scripts/test-rerank-load.mjs
 */

import { AutoModelForSequenceClassification, AutoTokenizer, env } from '@huggingface/transformers'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const modelDir = resolve(__dirname, '..', 'resources', 'kb-rerank-model')

console.log('模型目录:', modelDir)
console.log(
    '存在 model_quantized.onnx:',
    existsSync(join(modelDir, 'onnx', 'model_quantized.onnx'))
)
console.log('存在 tokenizer.json:', existsSync(join(modelDir, 'tokenizer.json')))
console.log('存在 config.json:', existsSync(join(modelDir, 'config.json')))

env.allowRemoteModels = false

const loadStart = Date.now()
try {
    const tokenizer = await AutoTokenizer.from_pretrained(modelDir)
    const model = await AutoModelForSequenceClassification.from_pretrained(modelDir, {
        dtype: 'q8'
    })
    console.log(`✅ 模型加载成功，耗时 ${Date.now() - loadStart} ms`)

    const queries = ['如何创建自动化工作流', '如何创建自动化工作流']
    const docs = ['工作流引擎支持流程定义与节点编排', '今天天气不错']
    const scoreStart = Date.now()
    const inputs = tokenizer(docs, { text_pair: queries, padding: true, truncation: true })
    const outputs = await model(inputs)
    console.log(`✅ 打分成功，耗时 ${Date.now() - scoreStart} ms`)
    const logits = outputs.logits
    console.log('logits dims:', logits.dims)
    // 逐行取首列 logit 做 sigmoid（与 model.ts 一致）
    const step = logits.dims.length === 1 ? 1 : logits.dims[1]
    const scores = []
    for (let i = 0; i < logits.dims[0]; i++) {
        scores.push(1 / (1 + Math.exp(-logits.data[i * step])))
    }
    console.log('sigmoid 分数:', scores)
} catch (error) {
    console.error('❌ 失败，耗时', Date.now() - loadStart, 'ms')
    console.error(error)
    process.exit(1)
}
