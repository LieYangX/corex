/**
 * 应用路径锚定（MCP 工具 / file:// 资源 / corex-file 预览协议共用）
 *
 * 统一规则：只放行「文件管理根目录（含任务工作目录）+ data/AI 暂存区 + data/images
 * 图片资源目录」内的路径，从各入口杜绝访问任意文件。任何新的文件访问通道都必须
 * 经本模块校验，避免多条链路行为分叉。
 */

import { mkdirSync, realpathSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import { getAppDataDir, getImagesDir } from './app-data-path'
import { getFileRoot } from '../services/settings.service'

/** AI 暂存区目录名（程序数据目录下） */
const AI_STAGING_DIR_NAME = 'AI'

/**
 * 获取 AI 中间产物暂存区（data/AI，不存在时自动创建）
 *
 * @returns 暂存区绝对路径
 */
export function getAiStagingDir(): string {
    const dir = resolve(getAppDataDir(), AI_STAGING_DIR_NAME)
    mkdirSync(dir, { recursive: true })
    return dir
}

/**
 * 校验路径是否位于允许的根下（文件管理根 / AI 暂存区 / 图片资源目录）
 *
 * @param target 目标绝对路径
 * @returns 是否放行
 */
export function isAllowedPath(target: string): boolean {
    const resolved = resolve(target)
    const roots = [resolve(getFileRoot()), getAiStagingDir(), getImagesDir()]
    return roots.some((root) => resolved === root || resolved.startsWith(root + sep))
}

/**
 * 解析并校验一个必须位于允许根下的路径
 *
 * 链接越界（T07）：路径已存在时以 realpath 解析真实位置再校验，
 * 符号链接 / junction 指向允许根之外一律拒绝；不存在的路径（新建场景）
 * 按 resolve 校验即可，创建后归属父目录根内。
 *
 * @param raw 原始路径
 * @returns 解析后的绝对路径
 * @throws 越界 / 非法时抛出异常
 */
/**
 * 解析最近存在的祖先的真实路径（目标本身不存在时，防链接父目录越界写入）
 *
 * @param target 绝对路径
 * @returns 最近存在祖先的 realpath（不存在则 null）
 */
function nearestExistingReal(target: string): string | null {
    let current = target
    for (;;) {
        try {
            return realpathSync(current)
        } catch {
            // 当前层级不存在，向上一级继续
        }
        const parent = dirname(current)
        if (parent === current) {
            return null
        }
        current = parent
    }
}

export function resolveAllowedPath(raw: string): string {
    const resolved = resolve(raw)
    if (!isAllowedPath(resolved)) {
        throw new Error('路径越界，仅允许文件管理根目录、AI 暂存区或图片资源目录内的路径')
    }
    // 链接越界：存在则校验真实位置（链接指向根外拒绝）
    try {
        const real = realpathSync(resolved)
        if (!isAllowedPath(real)) {
            throw new Error('路径越界：链接指向允许范围之外')
        }
    } catch (error) {
        if (error instanceof Error && error.message.includes('链接指向')) {
            throw error
        }
        // 目标不存在（新建 / 中间目录未创建）：校验最近存在祖先的真实位置
        const ancestorReal = nearestExistingReal(resolved)
        if (ancestorReal && !isAllowedPath(ancestorReal)) {
            throw new Error('路径越界：链接指向允许范围之外')
        }
    }
    return resolved
}
