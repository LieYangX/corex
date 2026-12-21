/**
 * Laya 决策模型文件管理（纯逻辑可单测：目录由调用方传入，不依赖 electron）
 *
 * 模型目录布局（laya-ts 导出产物）：
 *   encoder.onnx + head.onnx + rl_agent_config.json + tokenizer.json（或 tokenizer/tokenizer.json）
 * 安装即「解压到临时目录 → 定位并校验模型目录 → 原子替换到安装目录」。
 */

import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import AdmZip from 'adm-zip'

/** 模型目录名（data/models/laya-model） */
export const LAYA_MODEL_DIR_NAME = 'laya-model'

/** 分发压缩包文件名（安装引导用） */
export const LAYA_ZIP_NAME = 'laya-model.zip'

/** 体积提示（与流水线实际产物对齐：int8 默认 / fp32 经 --skip-quantize） */
export const LAYA_SIZE_HINT = '约 270MB（int8）/ 约 1.3GB（fp32）'

/** 必需文件（encoder / head 拆分导出 + 配置） */
const REQUIRED_FILES = ['encoder.onnx', 'head.onnx', 'rl_agent_config.json']

/** tokenizer 支持两种布局 */
const TOKENIZER_CANDIDATES = ['tokenizer.json', join('tokenizer', 'tokenizer.json')]

/** 模型文件状态 */
export interface LayaFileStatus {
    /** 是否就绪 */
    installed: boolean
    /** 模型目录绝对路径 */
    dir: string
}

/**
 * 读取模型文件状态
 *
 * @param modelsDir 模型根目录（data/models）
 * @returns 文件状态
 */
export function getLayaFileStatus(modelsDir: string): LayaFileStatus {
    const dir = join(modelsDir, LAYA_MODEL_DIR_NAME)
    const installed =
        REQUIRED_FILES.every((file) => existsSync(join(dir, file))) &&
        TOKENIZER_CANDIDATES.some((file) => existsSync(join(dir, file)))
    return { installed, dir }
}

/**
 * 安装模型（zip 解压 → 校验 → 原子落位）
 *
 * @param modelsDir 模型根目录
 * @param zipPath 压缩包绝对路径
 * @returns 安装后的文件状态
 * @throws 压缩包非法 / 必需文件缺失 / 落盘失败时抛出异常
 */
export function installLayaModelFiles(modelsDir: string, zipPath: string): LayaFileStatus {
    if (!existsSync(zipPath)) {
        throw new Error(`压缩包不存在：${zipPath}`)
    }
    mkdirSync(modelsDir, { recursive: true })
    const staging = join(modelsDir, `.staging-laya-${Date.now()}`)
    try {
        mkdirSync(staging, { recursive: true })
        new AdmZip(zipPath).extractAllTo(staging, true)
        const modelDir = locateModelDir(staging)
        const missing = REQUIRED_FILES.filter((file) => !existsSync(join(modelDir, file)))
        if (!TOKENIZER_CANDIDATES.some((file) => existsSync(join(modelDir, file)))) {
            missing.push('tokenizer.json')
        }
        if (missing.length) {
            throw new Error(
                `压缩包不是有效的 Laya 模型：缺少 ${missing.slice(0, 3).join('、')}` +
                    (missing.length > 3 ? ' 等文件' : '')
            )
        }
        const target = join(modelsDir, LAYA_MODEL_DIR_NAME)
        rmSync(target, { recursive: true, force: true })
        renameSync(modelDir, target)
        return getLayaFileStatus(modelsDir)
    } finally {
        // 无论成功失败都清理临时目录（成功时模型目录已被移走，剩余为空壳）
        rmSync(staging, { recursive: true, force: true })
    }
}

/**
 * 卸载模型（删除模型目录）
 *
 * @param modelsDir 模型根目录
 * @returns 卸载后的文件状态
 * @throws 模型未安装时抛出异常
 */
export function removeLayaModelFiles(modelsDir: string): LayaFileStatus {
    const dir = join(modelsDir, LAYA_MODEL_DIR_NAME)
    if (!existsSync(dir)) {
        throw new Error('Laya 模型尚未安装，无需卸载')
    }
    rmSync(dir, { recursive: true, force: true })
    return getLayaFileStatus(modelsDir)
}

/**
 * 在解压目录中定位模型根（兼容 zip 带顶层目录）
 *
 * @param root 解压根目录
 * @returns 模型根目录（未找到时返回 root，由校验阶段报缺失清单）
 */
function locateModelDir(root: string): string {
    if (REQUIRED_FILES.every((file) => existsSync(join(root, file)))) {
        return root
    }
    const subdirs = readdirSync(root, { withFileTypes: true }).filter((entry) =>
        entry.isDirectory()
    )
    for (const entry of subdirs) {
        const candidate = join(root, entry.name)
        if (REQUIRED_FILES.every((file) => existsSync(join(candidate, file)))) {
            return candidate
        }
    }
    return root
}
