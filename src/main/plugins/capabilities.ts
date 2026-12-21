/**
 * 插件能力组装（兼容层）
 *
 * 原「能力白名单裁剪」已升级为「程序能力全开放 + 声明式权限确认」，
 * 本文件保留 buildContext / CapabilityDeps 作为向后兼容的薄适配：
 * 未传 approved 时按插件声明的全部权限授权（内置 / 测试插件场景）。
 */

import type { AppSettings } from '@shared/types'
import type { Database } from 'better-sqlite3'
import { mapRequiresToPermissions } from './permissions'
import { buildProgramCtx, type ProgramDeps } from './program'
import type { FlowPlugin, PluginContext, RunAccess } from './types'

/** 插件运行环境依赖（与外部系统交互的注入点，便于测试替换） */
export interface CapabilityDeps {
    /** 文件能力根目录（应用数据目录），懒加载避免模块加载期访问 electron */
    getFileRoot: () => string
    /** 在系统文件管理器中打开路径（openDir 能力用），未注入时调用 openDir 会抛错 */
    shellOpenPath?: (path: string) => void | Promise<void>
    /** 数据库实例（db 能力用，缺省不可用） */
    db?: Database
    /** 读取程序设置（config 能力用） */
    getSettings?: () => AppSettings
    /** 写入简单设置（config 能力用，白名单键） */
    setSetting?: (key: string, value: unknown) => void
    /** 向渲染层推送通知（ui 能力用，缺省静默） */
    notifyRenderer?: (message: string, type: 'info' | 'success' | 'warn' | 'error') => void
    /** 插件工具注入 MCP 的宿主能力（缺省不可用，插件据此隐藏 AI 工具开关） */
    pluginMcp?: {
        /** 某插件是否已开启工具注入 */
        isEnabled: (pluginKey: string) => boolean
        /** 设置某插件的工具注入开关（持久化） */
        setEnabled: (pluginKey: string, enabled: boolean) => void
        /** 刷新 MCP 工具缓存 */
        refresh: () => void
    }
    /** 程序版本 / 平台 / 架构 / 开发模式 / 路径（env 能力用） */
    appVersion?: string
    platform?: string
    arch?: string
    isDev?: boolean
    appDataPath?: string
    userDataPath?: string
}

/** 数据库不可用时的占位（调用即抛错，避免 undefined 崩溃难以定位） */
const unavailableDb = {
    prepare: () => {
        throw new Error('当前环境不支持数据库访问')
    }
} as unknown as Database

/**
 * 把兼容层依赖补齐为完整 ProgramDeps（缺省字段用安全默认值）
 *
 * @param deps 兼容层依赖
 * @returns 完整程序能力依赖
 */
export function toProgramDeps(deps: CapabilityDeps): ProgramDeps {
    return {
        getFileRoot: deps.getFileRoot,
        shellOpenPath: deps.shellOpenPath,
        db: deps.db ?? unavailableDb,
        getSettings: deps.getSettings ?? (() => ({}) as AppSettings),
        setSetting: deps.setSetting,
        notifyRenderer: deps.notifyRenderer,
        appVersion: deps.appVersion ?? '0.0.0',
        platform: deps.platform ?? process.platform,
        arch: deps.arch ?? process.arch,
        isDev: deps.isDev ?? false,
        appDataPath: deps.appDataPath ?? '',
        userDataPath: deps.userDataPath ?? '',
        fileRoot: deps.getFileRoot(),
        pluginMcp: deps.pluginMcp
    }
}

/**
 * 按插件能力声明组装插件上下文（未传 approved 时按声明全量授权）
 *
 * @param plugin 插件定义
 * @param run 运行数据袋
 * @param deps 运行环境依赖
 * @returns 能力裁剪后的上下文
 */
export function buildContext(
    plugin: FlowPlugin,
    run: RunAccess,
    deps: CapabilityDeps
): PluginContext {
    // 全量授权：requires 映射 + manifest permissions 并集
    const declared = new Set([
        ...mapRequiresToPermissions(plugin.requires ?? []),
        ...(plugin.permissions ?? [])
    ])
    return buildProgramCtx(plugin, run, toProgramDeps(deps), declared)
}
