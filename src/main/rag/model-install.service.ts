/**
 * RAG 本地模型安装服务（设置页「智能检索」开关联动）
 *
 * 打包不再随包分发改写 / 重排模型；用户在设置页选择对应 zip 压缩包安装到
 * data/models/<模型名>（打包后随包资源目录只读，用户数据目录可写）。
 * 安装即「解压到临时目录 → 定位并校验模型目录 → 原子替换到安装目录」，
 * 校验不通过直接报错，不允许启用智能检索。
 */

import { existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { dialog } from 'electron'
import AdmZip from 'adm-zip'
import type { KbLocalModelKey, KbLocalModelStatus, KbLocalModelsStatus } from '@shared/types'
import { logger } from '../utils/logger'
import {
    RERANK_MODEL_DIR_NAME,
    REWRITE_MODEL_DIR_NAME,
    getUserModelsDir,
    isUserInstalledModel,
    resolveBundledModelDir,
    resolveModelDir
} from './model-paths'

/** 模型定义（目录名 / 展示名 / 体积提示 / 就绪文件清单） */
const MODEL_DEFS: Record<
    KbLocalModelKey,
    {
        dirName: string
        label: string
        /** 分发压缩包文件名（界面引导用户选择对应 zip） */
        zipName: string
        sizeHint: string
        requiredFiles: string[]
    }
> = {
    rewrite: {
        dirName: REWRITE_MODEL_DIR_NAME,
        label: '查询改写模型',
        zipName: `${REWRITE_MODEL_DIR_NAME}.zip`,
        sizeHint: '约 95MB',
        requiredFiles: [
            'onnx/encoder_model_quantized.onnx',
            'onnx/decoder_model_merged_quantized.onnx',
            'config.json',
            'tokenizer.json',
            'tokenizer_config.json'
        ]
    },
    rerank: {
        dirName: RERANK_MODEL_DIR_NAME,
        label: '重排模型',
        zipName: `${RERANK_MODEL_DIR_NAME}.zip`,
        sizeHint: '约 320MB',
        requiredFiles: [
            'onnx/model_quantized.onnx',
            'config.json',
            'tokenizer.json',
            'tokenizer_config.json'
        ]
    }
}

/**
 * 读取单个模型状态
 *
 * @param key 模型键
 * @returns 模型状态
 */
export function getKbLocalModelStatus(key: KbLocalModelKey): KbLocalModelStatus {
    const def = MODEL_DEFS[key]
    const dir = resolveModelDir(def.dirName)
    const ready = def.requiredFiles.every((file) => existsSync(join(dir, file)))
    return {
        key,
        label: def.label,
        zipName: def.zipName,
        sizeHint: def.sizeHint,
        dir,
        ready,
        userInstalled: isUserInstalledModel(def.dirName)
    }
}

/**
 * 读取两个模型的整体状态（开关联动用）
 *
 * @returns 两模型状态与「是否都已就绪」
 */
export function getKbLocalModelsStatus(): KbLocalModelsStatus {
    const rewrite = getKbLocalModelStatus('rewrite')
    const rerank = getKbLocalModelStatus('rerank')
    return { rewrite, rerank, bothReady: rewrite.ready && rerank.ready }
}

/**
 * 停止即将被替换模型的推理进程（安装 / 卸载后强制重新加载，避免继续用旧模型）
 *
 * 动态导入：模型安装流程（含单元测试）不必在模块加载时拉起 ONNX / Electron 依赖；
 * 进程未启动时 kill 是空操作。
 *
 * @param key 模型键
 */
async function stopModelRuntime(key: KbLocalModelKey): Promise<void> {
    try {
        if (key === 'rewrite') {
            const { stopRewriteWorker } = await import('./rewrite')
            stopRewriteWorker('模型安装 / 卸载')
        } else {
            const { stopRerankWorker } = await import('./rerank/model')
            stopRerankWorker('模型安装 / 卸载')
        }
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error)
        logger.warn(`[模型安装] 停止旧模型推理进程失败：${message}`)
    }
}

/**
 * 卸载模型：删除模型目录（先删用户安装副本，再删随包资源）
 *
 * 两处都可能存在：用户安装副本（data/models，可写）与随包资源
 * （开发环境项目 resources 可写；打包后资源目录只读，删除失败时明确报错）。
 * 卸载前停掉对应推理进程（模型文件已替换 / 删除，继续用旧进程会拿到过期模型）；
 * 删除后该模型若缺失，智能检索自动降级（无改写 / 无模型打分）。
 *
 * @param key 模型键
 * @returns 卸载后的模型状态
 * @throws 随包资源删除失败（打包后只读）时抛出异常
 */
export async function removeKbLocalModel(key: KbLocalModelKey): Promise<KbLocalModelStatus> {
    const def = MODEL_DEFS[key]
    const installedDir = join(getUserModelsDir(), def.dirName)
    let removedAny = false
    if (existsSync(installedDir)) {
        rmSync(installedDir, { recursive: true, force: true })
        removedAny = true
        logger.info(`已卸载模型「${def.label}」（用户安装）：${installedDir}`)
    }
    // 随包资源：开发环境可删（便于测试装/卸载流程）；打包后资源目录只读会抛错 → 明确提示
    const bundledDir = resolveBundledModelDir(def.dirName)
    if (existsSync(bundledDir)) {
        try {
            rmSync(bundledDir, { recursive: true, force: true })
            removedAny = true
            logger.info(`已卸载模型「${def.label}」（随包资源）：${bundledDir}`)
        } catch {
            if (!removedAny) {
                throw new Error(
                    '随程序安装的模型所在目录只读，无法删除；可用「重新安装」覆盖为用户版本后再删除'
                )
            }
        }
    }
    if (!removedAny) {
        throw new Error('该模型尚未安装，无需删除')
    }
    await stopModelRuntime(key)
    return getKbLocalModelStatus(key)
}

/**
 * 安装模型：选择 zip（可传入路径跳过对话框）→ 解压校验 → 落到 data/models
 *
 * @param key 模型键
 * @param zipPath zip 绝对路径（缺省时弹出系统文件选择对话框）
 * @returns 安装后的模型状态；用户取消选择压缩包时返回 null
 * @throws zip 非法 / 必要文件缺失 / 落盘失败时抛出异常
 */
export async function installKbModel(
    key: KbLocalModelKey,
    zipPath?: string
): Promise<KbLocalModelStatus | null> {
    const def = MODEL_DEFS[key]
    const source = zipPath ?? (await pickZipFile(def.zipName))
    if (!source) {
        // 用户取消选择属正常操作，不是错误（调用方按 null 静默处理）
        logger.info(`[模型安装] 已取消选择压缩包：${def.label}`)
        return null
    }
    if (!existsSync(source)) {
        throw new Error(`压缩包不存在：${source}`)
    }
    const staging = join(getUserModelsDir(), `.staging-${def.dirName}-${Date.now()}`)
    try {
        mkdirSync(staging, { recursive: true })
        logger.info(`安装模型「${def.label}」：解压 ${source}`)
        new AdmZip(source).extractAllTo(staging, true)
        // zip 内可能含顶层目录（kb-xxx-model/）：定位真正的模型目录
        const modelDir = locateModelDir(staging, def.dirName)
        const missing = def.requiredFiles.filter((file) => !existsSync(join(modelDir, file)))
        if (missing.length) {
            throw new Error(
                `压缩包不是有效的${def.label}：缺少 ${missing.slice(0, 3).join('、')}` +
                    (missing.length > 3 ? ' 等文件' : '')
            )
        }
        // 原子替换：先删旧目录再移动（同盘 rename，避免大目录整份复制）
        const target = join(getUserModelsDir(), def.dirName)
        rmSync(target, { recursive: true, force: true })
        mkdirSync(getUserModelsDir(), { recursive: true })
        renameSync(modelDir, target)
        logger.info(`模型「${def.label}」安装完成：${target}`)
        // 旧推理进程可能仍持有旧模型：停掉，下次检索按新模型重新加载
        await stopModelRuntime(key)
        return getKbLocalModelStatus(key)
    } finally {
        // 无论成功失败都清理临时目录（成功时模型目录已被移走，剩余为空壳）
        rmSync(staging, { recursive: true, force: true })
    }
}

/**
 * 在解压目录中定位模型目录
 *
 * 支持两种打包形态：zip 顶层直接是模型文件，或 zip 含同名顶层目录
 * （kb-rewrite-model/...，即 `Compress-Archive -Path resources/kb-rewrite-model` 的产物）。
 *
 * @param staging 解压临时目录
 * @param dirName 期望的模型目录名
 * @returns 模型目录绝对路径
 */
function locateModelDir(staging: string, dirName: string): string {
    const nested = join(staging, dirName)
    if (existsSync(nested) && statSync(nested).isDirectory()) {
        return nested
    }
    return staging
}

/**
 * 弹出系统文件选择对话框选择模型压缩包
 *
 * @param zipName 压缩包文件名（对话框标题用，引导选择正确文件）
 * @returns 选中的 zip 路径（用户取消返回 null）
 */
async function pickZipFile(zipName: string): Promise<string | null> {
    const result = await dialog.showOpenDialog({
        title: `选择模型压缩包（${zipName}）`,
        properties: ['openFile'],
        filters: [{ name: '模型压缩包', extensions: ['zip'] }]
    })
    if (result.canceled || !result.filePaths.length) {
        return null
    }
    return result.filePaths[0]
}
