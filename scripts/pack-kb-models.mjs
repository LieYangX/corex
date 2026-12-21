/**
 * 打包知识库本地模型（改写 / 重排）为可分发的 zip 安装包
 *
 * 模型不再随应用打包分发（electron-builder.yml 已排除），用户在
 * 「设置 → 知识库 → 智能检索」开关处选择对应 zip 安装到 data/models/。
 * 本脚本把 resources/kb-rewrite-model 与 resources/kb-rerank-model 各自压成
 * release-models/<目录名>.zip（zip 内保留顶层目录，安装端自动识别）。
 *
 * 用法：node scripts/pack-kb-models.mjs [--only rewrite|rerank] [--level fastest|optimal]
 */

import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 项目根目录 */
const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')

/** 输出目录（与打包产物分离，已在 .gitignore 忽略） */
const outDir = join(root, 'release-models')

/** 待打包模型（源目录 → zip 名，zip 内保留顶层目录名） */
const MODELS = [
    { key: 'rewrite', dirName: 'kb-rewrite-model', label: '查询改写模型（约 95MB）' },
    { key: 'rerank', dirName: 'kb-rerank-model', label: '重排模型（约 320MB）' }
]

/**
 * 解析命令行参数
 *
 * @returns 过滤后的模型清单与压缩级别
 */
function parseArgs() {
    const args = process.argv.slice(2)
    const onlyIndex = args.indexOf('--only')
    const levelIndex = args.indexOf('--level')
    const only = onlyIndex >= 0 ? args[onlyIndex + 1] : null
    const level = levelIndex >= 0 ? args[levelIndex + 1] : 'fastest'
    return {
        models: only ? MODELS.filter((model) => model.key === only) : MODELS,
        level: level === 'optimal' ? 'Optimal' : 'Fastest'
    }
}

/**
 * 压缩单个模型目录为 zip（PowerShell Compress-Archive，Windows 自带）
 *
 * @param dirName 模型目录名（resources 下）
 * @param level 压缩级别（Fastest / Optimal）
 * @returns 生成的 zip 绝对路径
 */
function packModel(dirName, level) {
    const source = join(root, 'resources', dirName)
    if (!existsSync(source)) {
        throw new Error(
            `模型目录不存在：${source}（先运行 node scripts/download-kb-models.mjs 固化）`
        )
    }
    const zipPath = join(outDir, `${dirName}.zip`)
    rmSync(zipPath, { force: true })
    const started = Date.now()
    execFileSync(
        'powershell.exe',
        [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `Compress-Archive -Path '${source}' -DestinationPath '${zipPath}' -CompressionLevel ${level}`
        ],
        { stdio: 'inherit', windowsHide: true }
    )
    const seconds = ((Date.now() - started) / 1000).toFixed(1)
    return { zipPath, seconds }
}

const { models, level } = parseArgs()
mkdirSync(outDir, { recursive: true })
console.log(`[模型打包] 输出目录：${outDir}（压缩级别 ${level}）`)
for (const model of models) {
    console.log(`[模型打包] ${model.label} → ${model.dirName}.zip …`)
    const { zipPath, seconds } = packModel(model.dirName, level)
    console.log(`[模型打包] 完成：${zipPath}（${seconds}s）`)
}
console.log('[模型打包] 全部完成')
