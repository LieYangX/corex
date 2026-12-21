/**
 * 插件权限体系（主进程侧）
 *
 * 权限元数据与共享层（@shared/permissions）一致，此处负责主进程专属逻辑：
 * 旧 requires 白名单 → 新权限映射、路径越界防护。
 */

import { resolve, sep } from 'node:path'
import type { PluginPermission } from '@shared/types'
import type { PluginCapability } from './types'

// 共享权限元数据 re-export（主进程各模块统一从本文件引用）
export { PERMISSION_KEYS, PERMISSION_LIST, permissionInfoOf } from '@shared/permissions'

/**
 * 旧 requires 白名单 → 新权限映射
 *
 * log / run 为基础能力恒挂载，不映射；file 对应数据目录内读写。
 *
 * @param requires 旧能力声明
 * @returns 映射后的权限列表
 */
export function mapRequiresToPermissions(requires: PluginCapability[]): PluginPermission[] {
    const mapped: PluginPermission[] = []
    for (const capability of requires) {
        if (capability === 'file') {
            mapped.push('fs:read', 'fs:write')
        }
        // log / run 为基础能力，恒挂载，无需权限
    }
    return mapped
}

/**
 * 把相对路径安全解析到根目录内，越界直接抛错
 *
 * @param root 根目录绝对路径
 * @param relPath 相对路径
 * @returns 解析后的绝对路径
 * @throws 路径越界时抛出异常
 */
export function resolveSafePath(root: string, relPath: string): string {
    const absolute = resolve(root, relPath)
    if (absolute !== root && !absolute.startsWith(root + sep)) {
        throw new Error(`文件路径越界：${relPath}`)
    }
    return absolute
}
