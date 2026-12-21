/**
 * 插件程序能力面组装（ProgramCtx）
 *
 * 插件默认拥有全部程序能力，此处按已确认授权（approved）挂载命名空间：
 * 未授权的命名空间不挂载（插件访问得到 undefined 立即报错，不静默失败）。
 * api / log / ui / env 恒挂载；fs / http / config / db 按权限挂载。
 */

import type { PluginPermission } from '@shared/types'
import type { Database } from 'better-sqlite3'
import { mapRequiresToPermissions } from '../permissions'
import {
    clearPluginValues,
    getPluginValue,
    listPluginKeys,
    removePluginValue,
    setPluginValue
} from '../plugin-storage'
import type { FlowPlugin, LogApi, PluginContext, RunAccess } from '../types'
import { createApiProxy } from './api-proxy'
import { createConfigApi, type ConfigApiDeps } from './config'
import { createDbApi } from './db'
import { createEnvApi, type EnvApiDeps } from './env'
import { createFsApi, type FsApiDeps } from './fs'
import { createHttpApi } from './http'
import { createUiApi, type NotifyType, type UiApiDeps } from './ui'
import type { ApprovedPermissions } from './types'

/** 插件工具注入 MCP 的宿主依赖（由 bootstrap / 测试注入） */
export interface PluginMcpHostDeps {
    /** 某插件是否已开启工具注入 */
    isEnabled: (pluginKey: string) => boolean
    /** 设置某插件的工具注入开关（持久化） */
    setEnabled: (pluginKey: string, enabled: boolean) => void
    /** 刷新 MCP 工具缓存 */
    refresh: () => void
}

/** 程序能力面运行环境依赖（插件与外部系统交互的注入点，便于测试替换） */
export interface ProgramDeps extends FsApiDeps, ConfigApiDeps, UiApiDeps, EnvApiDeps {
    /** 数据库实例（db 能力用） */
    db: Database
    /** 插件工具注入 MCP 的宿主能力（缺省不可用） */
    pluginMcp?: PluginMcpHostDeps
}

/** 设置写入回调（白名单键由 config.ts 内部断言） */
export type { ConfigApiDeps }

/**
 * 组装插件的已授权权限集合
 *
 * 内置插件 / 测试插件全量授权；外部插件由导入确认结果决定。
 * 旧 requires 声明自动映射为权限（file → fs:read/fs:write）。
 *
 * @param plugin 插件定义
 * @param approved 已确认授权的权限
 * @returns 已授权权限集合
 */
export function resolveApproved(
    plugin: FlowPlugin,
    approved: readonly PluginPermission[]
): ApprovedPermissions {
    // 旧 requires 映射 + manifest permissions 并集，与已确认授权取交集
    const declared = new Set<PluginPermission>([
        ...mapRequiresToPermissions(plugin.requires ?? []),
        ...(plugin.permissions ?? [])
    ])
    return new Set([...approved].filter((perm) => declared.has(perm)))
}

/**
 * 组装插件上下文（能力面全开放，按授权挂载）
 *
 * @param _plugin 插件定义（approved 已由 resolveApproved 解析，此处仅保留语义）
 * @param run 运行数据袋
 * @param deps 运行环境依赖
 * @param approved 已确认授权的权限
 * @returns 插件上下文
 */
export function buildProgramCtx(
    _plugin: FlowPlugin,
    run: RunAccess,
    deps: ProgramDeps,
    approved: ApprovedPermissions
): PluginContext {
    const has = (perm: PluginPermission): boolean => approved.has(perm)

    const log: LogApi = {
        info: (message) => run.log('info', message),
        warn: (message) => run.log('warn', message),
        error: (message) => run.log('error', message)
    }

    const context: PluginContext = {
        api: createApiProxy(),
        log,
        ui: createUiApi({ notifyRenderer: deps.notifyRenderer }),
        env: createEnvApi(deps),
        run
    }

    // 文件能力：fs:* 任一授权即挂载（方法级再断言），同时挂载旧版 file 兼容字段
    if (has('fs:read') || has('fs:write') || has('fs:delete')) {
        const fsApi = createFsApi(deps, approved)
        context.fs = fsApi
        context.file = fsApi
    }
    if (has('http')) {
        context.http = createHttpApi()
    }
    if (has('config')) {
        context.config = createConfigApi(deps)
    }
    if (has('db:read') || has('db:write')) {
        context.db = createDbApi(deps.db, approved)
    }
    // 插件私有键值存储（storage 授权后挂载，按插件 key 隔离）
    if (has('storage')) {
        const pluginKey = _plugin.key
        context.storage = {
            get: (key) => getPluginValue(pluginKey, key),
            set: (key, value) => setPluginValue(pluginKey, key, value),
            remove: (key) => removePluginValue(pluginKey, key),
            keys: () => listPluginKeys(pluginKey),
            clear: () => clearPluginValues(pluginKey)
        }
    }
    // 工具注入 MCP（宿主提供时挂载；未提供则插件隐藏「AI 工具」开关）
    if (deps.pluginMcp) {
        const hostMcp = deps.pluginMcp
        const pluginKey = _plugin.key
        context.mcp = {
            isToolsEnabled: () => hostMcp.isEnabled(pluginKey),
            setToolsEnabled: (enabled) => {
                hostMcp.setEnabled(pluginKey, enabled)
                hostMcp.refresh()
            },
            refresh: () => hostMcp.refresh()
        }
    }

    return context
}

export type { ApprovedPermissions, NotifyType }
