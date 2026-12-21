/**
 * 插件文件能力（ProgramFsApi）
 *
 * 相对路径强制解析到文件管理根目录内，越界直接拒绝；
 * 每个方法按权限门控（fs:read / fs:write / fs:delete），未授权抛 PluginError。
 */

import {
    cpSync,
    existsSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    renameSync,
    rmSync,
    statSync,
    writeFileSync
} from 'node:fs'
import { dirname, sep } from 'node:path'
import type { PluginPermission } from '@shared/types'
import { resolveSafePath } from '../permissions'
import { PluginError } from '../plugin-error'
import type { ProgramFsApi, ApprovedPermissions } from './types'

/** 文件能力运行环境依赖 */
export interface FsApiDeps {
    /** 文件根目录绝对路径（懒加载） */
    getFileRoot: () => string
    /** 在系统文件管理器中打开路径（openDir 用，未注入时抛错） */
    shellOpenPath?: (path: string) => void | Promise<void>
}

/**
 * 创建受限文件能力
 *
 * @param deps 运行环境依赖
 * @param approved 已授权权限集合
 * @returns 文件能力
 */
export function createFsApi(deps: FsApiDeps, approved: ApprovedPermissions): ProgramFsApi {
    const assert = (perm: PluginPermission): void => {
        if (!approved.has(perm)) {
            throw new PluginError(`未获得权限：${perm}`, 'PERMISSION_DENIED')
        }
    }

    const resolveSafe = (relPath: string): string => resolveSafePath(deps.getFileRoot(), relPath)

    return {
        readText: (relPath) => {
            assert('fs:read')
            return readFileSync(resolveSafe(relPath), 'utf-8')
        },
        readJson: (relPath) => {
            assert('fs:read')
            return JSON.parse(readFileSync(resolveSafe(relPath), 'utf-8')) as unknown
        },
        exists: (relPath) => {
            assert('fs:read')
            return existsSync(resolveSafe(relPath))
        },
        readdir: (relPath) => {
            assert('fs:read')
            return readdirSync(resolveSafe(relPath))
        },
        stat: (relPath) => {
            assert('fs:read')
            const info = statSync(resolveSafe(relPath))
            return { size: info.size, isDir: info.isDirectory(), mtimeMs: info.mtimeMs }
        },
        writeText: (relPath, content) => {
            assert('fs:write')
            writeFileSync(resolveSafe(relPath), content, 'utf-8')
        },
        writeJson: (relPath, value) => {
            assert('fs:write')
            writeFileSync(resolveSafe(relPath), JSON.stringify(value, null, 2), 'utf-8')
        },
        mkdir: (relPath) => {
            assert('fs:write')
            mkdirSync(resolveSafe(relPath), { recursive: true })
        },
        move: (relFrom, relTo) => {
            assert('fs:write')
            const from = resolveSafe(relFrom)
            const to = resolveSafe(relTo)
            if (!existsSync(from)) {
                throw new Error(`源路径不存在：${relFrom}`)
            }
            // 源与目标相同或互相包含时拒绝移动，避免删除目标连带删除源
            if (from === to || from.startsWith(to + sep) || to.startsWith(from + sep)) {
                throw new Error(`目标路径不能与源路径相同或互相包含：${relFrom} → ${relTo}`)
            }
            // 目标父目录不存在时先自动创建，保证跨目录移动落位
            mkdirSync(dirname(to), { recursive: true })
            // 目标已存在（Windows 上 rename 无法覆盖非空目录）：先删除旧目标再移动，实现替换语义
            if (existsSync(to)) {
                try {
                    rmSync(to, { recursive: true, force: true })
                } catch {
                    throw new Error(`无法替换目标目录（可能被其他程序占用）：${relTo}`)
                }
            }
            try {
                renameSync(from, to)
            } catch (error) {
                const code = (error as NodeJS.ErrnoException)?.code
                // 同盘 rename 失败（目录被占用 / 跨盘 / 权限）时，回退为「复制 + 删除源」，
                // 覆盖杀软扫描 / 云同步等「看不见的程序」占用 rename 无法处理的情形；
                // 复制成功后即使删除源失败也不丢数据（源目录可手动清理）
                if (code === 'EXDEV' || code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
                    try {
                        cpSync(from, to, { recursive: true })
                    } catch {
                        throw new Error(
                            `无法移动（目录可能被其他程序占用，rename 与复制均失败）：从 ${relFrom} 到 ${relTo}`
                        )
                    }
                    try {
                        rmSync(from, { recursive: true, force: true })
                    } catch {
                        throw new Error(
                            `已复制到 ${relTo}，但源目录 ${relFrom} 删除失败（可能被占用），请手动清理`
                        )
                    }
                    return
                }
                throw error
            }
        },
        copy: (relFrom, relTo) => {
            assert('fs:write')
            const from = resolveSafe(relFrom)
            const to = resolveSafe(relTo)
            if (!existsSync(from)) {
                throw new Error(`源路径不存在：${relFrom}`)
            }
            mkdirSync(dirname(to), { recursive: true })
            try {
                cpSync(from, to, { recursive: true })
            } catch (error) {
                // Windows 上目标被占用时 cpSync 抛 EPERM，给出可定位的中文提示
                if ((error as NodeJS.ErrnoException)?.code === 'EPERM') {
                    throw new Error(
                        `无法复制（目标路径可能被其他程序占用）：从 ${relFrom} 到 ${relTo}`
                    )
                }
                throw error
            }
        },
        remove: (relPath) => {
            assert('fs:delete')
            rmSync(resolveSafe(relPath), { recursive: true, force: true })
        },
        openDir: (relPath) => {
            assert('fs:read')
            if (!deps.shellOpenPath) {
                throw new Error('当前环境不支持打开目录')
            }
            void deps.shellOpenPath(resolveSafe(relPath))
        }
    }
}
