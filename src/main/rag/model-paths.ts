/**
 * RAG 本地模型目录解析（内置资源 / 用户安装）
 *
 * 模型可来自两处：
 * - 用户安装：data/models/<模型名>（设置页选择 zip 安装，打包后可写）；
 * - 随包资源：打包后 resourcesPath/<模型名>，开发环境项目 resources/<模型名>。
 *
 * 用户安装目录优先：已安装的模型覆盖随包版本，卸载（删目录）即回到内置版本。
 */

import { app } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { getAppDataDir } from '../utils/app-data-path'

/** 模型名（目录名，与随包资源、安装包内顶层目录一致） */
export const REWRITE_MODEL_DIR_NAME = 'kb-rewrite-model'
export const RERANK_MODEL_DIR_NAME = 'kb-rerank-model'

/** 用户安装模型根目录名（data/models） */
export const MODELS_DIR_NAME = 'models'

/**
 * 用户安装模型根目录（data/models，不存在时返回路径本身，不创建）
 *
 * @returns 目录绝对路径
 */
export function getUserModelsDir(): string {
    return join(getAppDataDir(), MODELS_DIR_NAME)
}

/**
 * 解析模型目录：用户安装优先，其次随包资源
 *
 * @param dirName 模型目录名（kb-rewrite-model / kb-rerank-model）
 * @returns 模型目录绝对路径（可能不存在，调用方用 isReady 判定）
 */
export function resolveModelDir(dirName: string): string {
    const installed = join(getUserModelsDir(), dirName)
    if (existsSync(installed)) {
        return installed
    }
    return resolveBundledModelDir(dirName)
}

/**
 * 随包模型目录（打包后在资源目录，开发环境在项目 resources 下；不含用户安装）
 *
 * @param dirName 模型目录名
 * @returns 目录绝对路径（可能不存在）
 */
export function resolveBundledModelDir(dirName: string): string {
    return app.isPackaged
        ? join(process.resourcesPath, dirName)
        : join(app.getAppPath(), 'resources', dirName)
}

/**
 * 模型是否由用户安装（位于 data/models 下）
 *
 * @param dirName 模型目录名
 * @returns 是否用户安装
 */
export function isUserInstalledModel(dirName: string): boolean {
    try {
        return existsSync(join(getUserModelsDir(), dirName))
    } catch {
        return false
    }
}
