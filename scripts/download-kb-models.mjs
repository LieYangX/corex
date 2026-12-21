/**
 * 知识库 RAG 模型固化脚本（多线程版）
 *
 * 从 HuggingFace（默认 hf-mirror 镜像，可用 HF_MIRROR 环境变量覆盖）下载
 * 知识库三个本地模型到 resources/ 目录（模型不入 git，克隆后由 npm install
 * 的 postinstall 自动调用本脚本固化）：
 *   - resources/kb-model          ← Xenova/bge-small-zh-v1.5（q8，约 24MB）
 *   - resources/kb-rewrite-model  ← Xenova/flan-t5-small（q8，约 95MB）
 *   - resources/kb-rerank-model   ← Xenova/bge-reranker-base（q8，约 279MB）
 *
 * 加速策略（对比单连接 fetch 快数倍）：
 *   - 多文件并发下载（默认 4 路）
 *   - 大文件（> 30MB）用 curl 分段并行拉取（4 连接各取一段再合并）
 *   - 已存在且大小一致的文件自动跳过（断点续传，重跑幂等）
 *   - 只下载运行所需文件（排除 bnb4 / fp16 / int8 / q4 等其它精度变体）
 *
 * 用法：node scripts/download-kb-models.mjs
 */

import {
    appendFileSync,
    closeSync,
    existsSync,
    mkdirSync,
    openSync,
    readFileSync,
    statSync,
    unlinkSync,
    writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const __dirname = dirname(fileURLToPath(import.meta.url))
const RESOURCES_DIR = join(__dirname, '..', 'resources')
const MIRROR = process.env.HF_MIRROR || 'https://hf-mirror.com'
const BUNDLED_MODEL_ONLY = process.env.COREX_BUNDLED_MODEL_ONLY === '1'
const BUNDLED_MODEL_FILES = [
    'config.json',
    'tokenizer.json',
    'tokenizer_config.json',
    'onnx/model_quantized.onnx'
]
/** 文件级并发数 */
const FILE_CONCURRENCY = 4
/** 大文件分段下载段数（curl 多连接） */
const SEGMENTS = 4
/** 单文件超过该大小（30MB）启用分段下载 */
const SEGMENT_THRESHOLD = 30 * 1024 * 1024
/** 单文件失败重试次数 */
const RETRY = 2

const execFileAsync = promisify(execFile)

/**
 * 待下载模型清单（模型目录名 / 仓库名 / 运行所需文件后缀过滤）
 * 改写模型（T5）q8 文件位于 onnx/ 子目录；两个模型的 bnb4/fp16/int8/q4/uint8
 * 等其它精度变体均非运行所需，过滤不下载。
 */
const MODELS = [
    {
        dir: 'kb-model',
        repo: 'Xenova/bge-small-zh-v1.5',
        note: '向量嵌入（检索基础，随包分发）',
        include: (file) => BUNDLED_MODEL_FILES.includes(file)
    },
    {
        dir: 'kb-rewrite-model',
        repo: 'Xenova/flan-t5-small',
        note: '查询改写',
        include: (file) =>
            file === 'config.json' ||
            file === 'generation_config.json' ||
            file === 'tokenizer.json' ||
            file === 'tokenizer_config.json' ||
            file === 'special_tokens_map.json' ||
            file === 'spiece.model' ||
            file === 'onnx/encoder_model_quantized.onnx' ||
            file === 'onnx/decoder_model_merged_quantized.onnx'
    },
    {
        dir: 'kb-rerank-model',
        repo: 'Xenova/bge-reranker-base',
        note: '三因子重排',
        include: (file) =>
            file === 'config.json' ||
            file === 'tokenizer.json' ||
            file === 'tokenizer_config.json' ||
            file === 'special_tokens_map.json' ||
            file === 'sentencepiece.bpe.model' ||
            file === 'onnx/model_quantized.onnx'
    }
]

/**
 * 并发执行任务池（文件级并发）
 *
 * @param {Array<unknown>} items 任务元素（文件名 / 分段索引）
 * @param {number} limit 并发上限
 * @param {(item: unknown) => Promise<void>} worker 任务函数
 * @returns {Promise<void>} 全部完成
 */

async function runPool(items, limit, worker) {
    const queue = [...items]
    const runners = Array.from({ length: Math.min(limit, queue.length) }, async () => {
        while (queue.length > 0) {
            const item = queue.shift()
            await worker(item)
        }
    })
    await Promise.all(runners)
}

/**
 * 校验文件是否已完整存在（大小与远端一致即跳过，断点续传）
 *
 * @param {string} dest 目标路径
 * @param {number|null} expectedLength 期望字节数（可空）
 * @returns {boolean} 是否可跳过
 */

function canSkip(dest, expectedLength) {
    try {
        if (!existsSync(dest)) {
            return false
        }
        const size = statSync(dest).size
        return expectedLength == null || size === expectedLength
    } catch {
        return false
    }
}

/**
 * 单连接下载（小文件 / 无 curl 时回退）
 *
 * @param {string} url 下载地址
 * @param {string} dest 目标路径
 * @returns {Promise<void>} 下载完成
 */

async function downloadSingle(url, dest) {
    const response = await fetch(url)
    if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
    }
    const buffer = Buffer.from(await response.arrayBuffer())
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, buffer)
}

/**
 * curl 分段并行下载大文件（4 连接各取一段，下载后合并并校验大小）
 *
 * @param {string} url 下载地址
 * @param {string} dest 目标路径
 * @param {number} length 文件总字节数
 * @returns {Promise<void>} 下载完成
 */

async function downloadSegmented(url, dest, length) {
    const partSize = Math.ceil(length / SEGMENTS)
    const partPaths = Array.from({ length: SEGMENTS }, (_, index) => `${dest}.part${index}`)
    // 清理可能残留的分段文件
    for (const part of partPaths) {
        if (existsSync(part)) {
            unlinkSync(part)
        }
    }
    // 并发拉取各分段（curl -r 支持 Range）
    await runPool(
        Array.from({ length: SEGMENTS }, (_, index) => index),
        SEGMENTS,
        async (index) => {
            const start = index * partSize
            const end =
                index === SEGMENTS - 1 ? length - 1 : Math.min(start + partSize - 1, length - 1)
            await execFileAsync('curl', [
                '-sL',
                '--retry',
                '2',
                '-r',
                `${start}-${end}`,
                '-o',
                partPaths[index],
                url
            ])
        }
    )
    // 顺序合并分段并删除临时文件
    const fd = openSync(dest, 'w')
    for (const part of partPaths) {
        appendFileSync(fd, readFileSync(part))
        unlinkSync(part)
    }
    closeSync(fd)
    // 校验合并后大小
    if (statSync(dest).size !== length) {
        throw new Error(`下载不完整（${statSync(dest).size}/${length}）`)
    }
}

/**
 * 下载单个文件（带重试与加速）
 *
 * 大文件（> SEGMENT_THRESHOLD）走 curl 分段并行，小文件走单连接 fetch；
 * 分段不可用时（如 HEAD 未拿到长度）回退单连接。
 *
 * @param {string} url 下载地址
 * @param {string} dest 目标路径
 * @param {number|null} length 期望大小（HEAD 获取，可空）
 * @returns {Promise<void>} 下载完成
 */

async function downloadFile(url, dest, length) {
    mkdirSync(dirname(dest), { recursive: true })
    let lastError = null
    for (let attempt = 0; attempt <= RETRY; attempt++) {
        try {
            if (length != null && length > SEGMENT_THRESHOLD) {
                // 大文件：curl 分段并行
                await downloadSegmented(url, dest, length)
            } else {
                await downloadSingle(url, dest)
            }
            return
        } catch (error) {
            lastError = error
            if (attempt < RETRY) {
                console.error(`  重试 ${attempt + 1}/${RETRY}（${error.message}）`)
            }
        }
    }
    throw lastError
}

/**
 * 下载一个模型的全部文件（经 HF API 自动枚举仓库文件列表）
 *
 * @param {object} model 模型清单项
 * @returns {Promise<void>} 下载完成
 */

async function downloadModel(model) {
    console.log(`\n[${model.note}] ${model.repo} → resources/${model.dir}`)
    const infoResponse = await fetch(`${MIRROR}/api/models/${model.repo}`)
    if (!infoResponse.ok) {
        console.error(`  ✗ 模型信息获取失败（HTTP ${infoResponse.status}），跳过`)
        return
    }
    const info = await infoResponse.json()
    const files = (info.siblings || [])
        .map((sibling) => sibling.rfilename)
        .filter((name) => !name.endsWith('/'))
        // 只保留运行所需文件（排除 bnb4 / fp16 / int8 / q4 / uint8 等其它精度变体）
        .filter((name) => (model.include ? model.include(name) : true))
    if (files.length === 0) {
        console.error('  ✗ 仓库文件列表为空（或全部被过滤），跳过')
        return
    }
    // 文件级并发下载，先探各文件长度用于跳过与分段判断
    await runPool(files, FILE_CONCURRENCY, async (file) => {
        const url = `${MIRROR}/${model.repo}/resolve/main/${encodeURI(file)}`
        const dest = join(RESOURCES_DIR, model.dir, file)
        let length = null
        try {
            const head = await fetch(url, { method: 'HEAD' })
            length = Number(head.headers.get('content-length')) || null
        } catch {
            length = null
        }
        if (canSkip(dest, length)) {
            const mb = ((length ?? statSync(dest).size) / 1024 / 1024).toFixed(1)
            console.log(`  - ${file}（${mb}MB，已存在跳过）`)
            return
        }
        console.log(`  ↓ ${file}${length ? `（${(length / 1024 / 1024).toFixed(1)}MB）` : ''}`)
        await downloadFile(url, dest, length)
        const done = statSync(dest).size / 1024 / 1024
        console.log(`  ✓ ${file}（${done.toFixed(1)}MB）`)
    })
}

// 入口：逐个下载全部模型
const modelsToDownload = BUNDLED_MODEL_ONLY ? MODELS.slice(0, 1) : MODELS
for (const model of modelsToDownload) {
    await downloadModel(model)
}
if (BUNDLED_MODEL_ONLY) {
    for (const file of BUNDLED_MODEL_FILES) {
        if (!canSkip(join(RESOURCES_DIR, 'kb-model', file), null)) {
            throw new Error(`缺少随包嵌入模型文件：${file}`)
        }
    }
}
console.log(
    '\n模型固化完成（模型不入 git，npm install 的 postinstall 会自动调用本脚本）。\n' +
        '打包策略：kb-model 随包分发（extraResources）；kb-rewrite-model / kb-rerank-model ' +
        '不随包，由用户在选择「智能检索」时安装 zip（npm run models:pack 生成分发压缩包）。'
)
