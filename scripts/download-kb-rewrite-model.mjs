/**
 * 改写模型（flan-t5-small q8）下载脚本
 *
 * 只下载改写模型缺失的 4 个文件（encoder 已就位时无需重下）：
 *   - resources/kb-rewrite-model/onnx/decoder_model_merged_quantized.onnx（59.3MB，大头，分段加速）
 *   - resources/kb-rewrite-model/tokenizer.json
 *   - resources/kb-rewrite-model/special_tokens_map.json
 *   - resources/kb-rewrite-model/spiece.model
 *
 * 加速：大文件 curl 分段并行（4 连接）；已存在且大小一致自动跳过（重跑幂等）。
 * 用法：node scripts/download-kb-rewrite-model.mjs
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
const TARGET_DIR = join(__dirname, '..', 'resources', 'kb-rewrite-model')
const MIRROR = process.env.HF_MIRROR || 'https://hf-mirror.com'
const REPO = 'Xenova/flan-t5-small'
/** 大文件分段下载段数（curl 多连接） */
const SEGMENTS = 4
/** 单文件失败重试次数 */
const RETRY = 2

const execFileAsync = promisify(execFile)

/** 待下载文件清单（相对模型目录路径；大小运行时经 HEAD 获取） */
const FILES = [
    'onnx/decoder_model_merged_quantized.onnx',
    'tokenizer.json',
    'special_tokens_map.json',
    'spiece.model'
]

/**
 * 并发执行任务池
 *
 * @param {Array<unknown>} items 任务元素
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
 * 文件是否已完整存在（可跳过）
 *
 * @param {string} dest 目标路径
 * @param {number|null} size 期望大小（null 时不校验大小，存在即跳过）
 * @returns {boolean} 是否可跳过
 */

function canSkip(dest, size) {
    try {
        return existsSync(dest) && (size == null || statSync(dest).size === size)
    } catch {
        return false
    }
}

/**
 * curl 分段并行下载大文件
 *
 * @param {string} url 下载地址
 * @param {string} dest 目标路径
 * @param {number} length 文件总字节数
 * @returns {Promise<void>} 下载完成
 */

async function downloadSegmented(url, dest, length) {
    const partSize = Math.ceil(length / SEGMENTS)
    const partPaths = Array.from({ length: SEGMENTS }, (_, index) => `${dest}.part${index}`)
    for (const part of partPaths) {
        if (existsSync(part)) {
            unlinkSync(part)
        }
    }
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
    const fd = openSync(dest, 'w')
    for (const part of partPaths) {
        appendFileSync(fd, readFileSync(part))
        unlinkSync(part)
    }
    closeSync(fd)
    if (statSync(dest).size !== length) {
        throw new Error(`下载不完整（${statSync(dest).size}/${length}）`)
    }
}

/**
 * 单连接下载（小文件）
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
 * 下载单个文件（带重试与大小感知）
 *
 * 先 HEAD 获取远端大小：已存在且大小一致跳过（断点续传）；
 * 大文件（> 30MB）走 curl 分段并行。
 *
 * @param {string} rel 相对模型目录路径
 * @returns {Promise<void>} 下载完成
 */

async function downloadFile(rel) {
    const dest = join(TARGET_DIR, rel)
    const url = `${MIRROR}/${REPO}/resolve/main/${encodeURI(rel)}`
    let length = null
    try {
        const head = await fetch(url, { method: 'HEAD' })
        length = Number(head.headers.get('content-length')) || null
    } catch {
        length = null
    }
    if (canSkip(dest, length)) {
        console.log(`  - ${rel}（已存在，跳过）`)
        return
    }
    console.log(`  ↓ ${rel}${length ? `（${(length / 1024 / 1024).toFixed(1)}MB）` : ''}`)
    let lastError = null
    for (let attempt = 0; attempt <= RETRY; attempt++) {
        try {
            if (length != null && length > 30 * 1024 * 1024) {
                // 大文件：curl 分段并行
                await downloadSegmented(url, dest, length)
            } else {
                await downloadSingle(url, dest)
            }
            console.log(`  ✓ ${rel}（${(statSync(dest).size / 1024 / 1024).toFixed(1)}MB）`)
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

// 入口：并发下载全部缺失文件
console.log(`[改写模型] ${REPO} → resources/kb-rewrite-model`)
await runPool(FILES, 4, downloadFile)
console.log(
    '\n改写模型补齐完成。运行时会检查 onnx/encoder_model_quantized.onnx 与 onnx/decoder_model_merged_quantized.onnx。'
)
