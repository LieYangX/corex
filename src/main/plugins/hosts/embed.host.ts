/**
 * 内嵌插件宿主（embed 类型插件）
 *
 * 程序启动时调用插件的 activate 拉起其后台服务（如本地 SQL 执行服务），
 * 程序退出时调用 deactivate 回收。插件自带页面由渲染层二级页面加载，
 * 页面动作经 plugin:invoke 直接转发到插件实例，不经过本宿主。
 *
 * 两个可选能力：
 * - activate 缺省时视为无后台服务，直接跳过；
 * - manifest.autoStart === false 时不在启动阶段拉起（首次打开页面时再启动）。
 *
 * 启动失败只记录日志，不影响程序主流程。
 */

import { logger } from '../../utils/logger'
import type { PluginManager } from '../plugin-manager'

/**
 * 内嵌插件宿主
 */
export class EmbedHost {
    /** 已启动的插件 key（退出时按此列表停止） */
    private started: string[] = []

    /**
     * 启动：逐个拉起已启用的内嵌插件
     *
     * 串行执行，避免多个插件同时抢占外部资源（服务安装 / 端口监听）。
     *
     * @param manager 插件管理器
     */
    async start(manager: PluginManager): Promise<void> {
        await this.stop(manager)
        const keys = manager
            .allPlugins()
            .filter(
                (plugin) =>
                    plugin.type === 'embed' &&
                    manager.isEnabled(plugin.key) &&
                    plugin.autoStart !== false
            )
            .map((plugin) => plugin.key)
        for (const key of keys) {
            const result = await manager.activatePlugin(key)
            if (result.ok) {
                this.started.push(key)
            }
        }
        if (keys.length > 0) {
            logger.info(`内嵌插件启动完成：${this.started.length}/${keys.length}`)
        }
    }

    /**
     * 停止：回收已启动的内嵌插件
     *
     * @param manager 插件管理器
     */
    async stop(manager: PluginManager): Promise<void> {
        const keys = this.started.splice(0)
        for (const key of keys) {
            await manager.deactivatePlugin(key)
        }
    }
}
