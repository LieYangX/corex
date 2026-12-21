/**
 * MCP 服务装配入口
 *
 * 供 bootstrap 接线：按设置开关启停，应用退出前停止。
 * 与 API 注册表（IPC / HTTP）平级，构成第三传输——外部 AI 工具接入通道。
 */

import { join } from 'node:path'
import type { AppSettings, McpInfo } from '@shared/types'
import { getAppDataDir } from '../utils/app-data-path'
import { logger } from '../utils/logger'
import { getSettings, setMcpEnabled as persistMcpEnabled } from '../services/settings.service'
import { stopBrowserService } from '../browser/browser.service'
import { stopLaya } from '../laya/laya.service'
import { startMcpServer, stopMcpServer, MCP_PORT } from './mcp-server'
import { getMcpToken } from './token'

export { startMcpServer, stopMcpServer, isMcpServerRunning, MCP_PORT } from './mcp-server'
export { getMcpToken } from './token'
export { CORE_X_AI_PROTOCOL } from './prompt'

/**
 * 初始化 MCP 服务（bootstrap 调用）：按设置开关决定是否启动
 *
 * @returns 是否成功启动
 */
export async function initMcpServer(): Promise<boolean> {
    if (!getSettings().mcpEnabled) {
        return false
    }
    return startMcpServer()
}

/**
 * 获取 MCP 服务信息（MCP 管理页接入引导：地址 / 令牌 / 协议文件路径）
 *
 * @returns MCP 信息
 */
export function getMcpInfo(): McpInfo {
    return {
        enabled: getSettings().mcpEnabled,
        url: `http://127.0.0.1:${MCP_PORT}/mcp`,
        port: MCP_PORT,
        token: getMcpToken(),
        promptPath: join(getAppDataDir(), 'mcp-prompt.md')
    }
}

/**
 * 启用 / 关闭 MCP 服务（MCP 管理页开关联动）
 *
 * 开启立即启动服务（外部 AI 工具即可接入）；关闭停止监听，
 * 并一并回收受控浏览器与 Laya 推理进程（失去 browser_close 入口，避免实例悬挂）。
 *
 * @param enabled 是否启用
 * @returns 更新后的应用设置
 */
export async function setMcpEnabled(enabled: boolean): Promise<AppSettings> {
    const settings = persistMcpEnabled(enabled)
    if (enabled) {
        await startMcpServer()
    } else {
        await stopMcpServer()
        // 浏览器工具随服务停止而不可见（browser_close 也没了）：一并回收受控浏览器与
        // Laya 推理进程，避免实例失去关闭入口；登录态存专用配置目录，下次打开仍有效
        await stopBrowserService().catch((error: unknown) => {
            const message = error instanceof Error ? error.message : String(error)
            logger.warn(`关闭 MCP 服务时回收浏览器失败：${message}`)
        })
        stopLaya('MCP 服务关闭')
    }
    return settings
}
