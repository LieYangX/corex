/**
 * 本地服务端口状态（首页「本地服务端口」卡片）
 *
 * 让用户一眼看清程序开放了哪些端口、各自做什么用：
 * 43110 开发 HTTP API（仅开发环境，不在本列表）/ 43111 MCP / 43112 局域网传输 / 43113 模型 API；
 * 开发环境端口整体后移 100（见 utils/local-port），避免与同时运行的打包版冲突。
 */

import type { ServicePortStatus } from '@shared/types'
import { DEFAULT_TRANSFER_SETTINGS, getSettings } from './settings.service'
import { MCP_PORT, isMcpServerRunning } from '../mcp'
import { getTransferStatus } from '../transfer'
import { LAYA_API_PORT, isLayaApiRunning } from '../laya/api-server'

/**
 * 列出对外服务的端口状态（首页展示用）
 *
 * @returns 三个对外服务的端口状态（顺序固定：MCP / 传输 / 模型 API）
 */
export function listServicePorts(): ServicePortStatus[] {
    const settings = getSettings()
    const transfer = getTransferStatus()
    return [
        {
            key: 'mcp',
            name: 'MCP 服务',
            port: MCP_PORT,
            host: '127.0.0.1',
            running: isMcpServerRunning(),
            enabled: settings.mcpEnabled,
            description: '外部 AI 工具接入（Claude Code / opencode / Codex），共享知识库与记忆'
        },
        {
            key: 'transfer',
            name: '局域网传输',
            port: transfer.port || DEFAULT_TRANSFER_SETTINGS.port,
            host: '0.0.0.0',
            running: transfer.state === 'running',
            enabled: transfer.state === 'running' || transfer.state === 'starting',
            description: '手机扫码与本机互传文件 / 剪贴板 / 文字（局域网内可访问）'
        },
        {
            key: 'layaApi',
            name: '模型 API',
            port: LAYA_API_PORT,
            host: '127.0.0.1',
            running: isLayaApiRunning(),
            enabled: settings.layaApiEnabled,
            description: '本机模型接口：向量生成、结果排序与 Laya 决策，供外部程序调用'
        }
    ]
}
