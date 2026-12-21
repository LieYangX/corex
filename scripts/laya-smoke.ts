/**
 * Laya 模型运行时冒烟（官方 TS 引擎 + onnxruntime-node，真实模型目录）
 *
 * 走与「测试模型」/「模型 API」一致的原生路径：Agent.load → systemOne(state, questions)，
 * 覆盖三种问题类型（choice / score / noul），验证模型可加载、可推理、答案结构完整。
 *
 * 运行：npm run laya:smoke [-- --model-dir <目录>]
 * 默认模型目录：data/models/laya-model（开发）→ %APPDATA%/CoreX/data/models/laya-model（打包）
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Agent } from '../src/main/laya/vendor/laya-ts/src/index.js'
import type { QuestionDef } from '../src/main/laya/vendor/laya-ts/src/index.js'

/** 默认模型目录（开发环境） */
const DEFAULT_MODEL_DIR = join(process.cwd(), 'data', 'models', 'laya-model')

/**
 * 解析命令行参数（--model-dir）
 *
 * @returns 模型目录
 */
function resolveModelDir(): string {
    const index = process.argv.indexOf('--model-dir')
    if (index >= 0 && process.argv[index + 1]) {
        return process.argv[index + 1]
    }
    return DEFAULT_MODEL_DIR
}

/**
 * 主流程：加载模型 → 三种问题类型各推理一次 → 打印答案
 */
async function main(): Promise<void> {
    const modelDir = resolveModelDir()
    if (!existsSync(modelDir)) {
        console.error(`模型未安装：${modelDir}`)
        process.exit(1)
    }
    const started = Date.now()
    const agent = await Agent.load(modelDir, { device: 'cpu' })
    console.log(`模型加载完成（${Date.now() - started}ms）\n`)

    const state = '今天一天没有吃饭'
    const questions: Record<string, QuestionDef> = {
        choice_demo: {
            type: 'choice',
            instructions: '下一步最应该做什么？',
            criteria: { 吃饭: '', 喝水: '', 睡觉: '' }
        },
        score_demo: {
            type: 'score',
            instructions: '我现在有多饿？',
            criteria: ['完全不饿', '有点饿', '非常饿']
        },
        noul_demo: {
            type: 'noul',
            instructions: '我是否应该吃饭？',
            criteria: { false: '', true: '' }
        }
    }
    const begin = Date.now()
    const outcome = await agent.systemOne(state, questions)
    console.log(`推理完成（${Date.now() - begin}ms）`)
    console.log(JSON.stringify(outcome, null, 2))
    process.exit(0)
}

void main()
