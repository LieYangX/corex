/**
 * 插件宿主统一入口
 *
 * 目前仅剩内嵌宿主（embed 类型插件）。业务服务只依赖本文件的启动 / 停止函数，
 * 不反向依赖宿主实现；宿主不 import 插件管理器的运行时间单例（由 initPluginHosts 注入），
 * 避免循环依赖。
 */

import type { PluginManager } from '../plugin-manager'
import { EmbedHost } from './embed.host'

/** 内嵌插件宿主（随程序启动拉起插件后台服务） */
const embedHost = new EmbedHost()

/** 当前插件管理器（initPluginHosts 注入，避免模块加载期循环依赖） */
let currentManager: PluginManager | undefined

/**
 * 初始化全部插件宿主（插件注册完成后调用一次）
 *
 * 内嵌插件串行启动，保证插件后台服务就绪后再进入程序其它初始化。
 *
 * @param manager 插件管理器
 */
export async function initPluginHosts(manager: PluginManager): Promise<void> {
    currentManager = manager
    await embedHost.start(manager)
}

/**
 * 停止全部宿主（应用退出 / 测试清理）
 */
export async function stopPluginHosts(): Promise<void> {
    const manager = currentManager
    currentManager = undefined
    if (manager) {
        await embedHost.stop(manager)
    }
}
