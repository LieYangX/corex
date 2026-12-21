/**
 * MCP 无状态请求处理（Streamable HTTP，stateless）
 *
 * 为什么不做会话：本服务的全部工具 / 资源都是「请求即完成」的无状态操作，
 * 会话不携带任何业务状态，只会带来一类无法自愈的故障——服务端每次重启
 * （应用重启、设置页开关 MCP）都会清空内存会话表，而客户端会一直复用启动时
 * 拿到的 Mcp-Session-Id，且多数客户端（含 DeepSeek Harness 的 MCP 传输层）
 * 收到 404 后不会重新 initialize，表现就是「会话不存在或已过期」永久复现。
 *
 * 因此这里改为无状态：忽略请求携带的 Mcp-Session-Id，每个请求独立
 * McpServer + transport（SDK 硬约束：无 sessionIdGenerator 的 transport
 * 不可跨请求复用），握手返回的响应也不带会话 id。客户端即使带着旧 id 请求，
 * 也照常得到结果。
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'

/** 无状态模式下不支持的方法（无独立 SSE 流、无会话可终止） */
const UNSUPPORTED_METHODS = new Set(['GET', 'DELETE'])

/**
 * 处理单个无状态 MCP 请求
 *
 * @param createServer 服务器工厂（每次请求新建，调用方负责装配工具与资源）
 * @param req 请求
 * @param res 响应
 * @param body 已解析的 JSON 请求体（undefined 表示空体）
 */
export async function handleStatelessMcpRequest(
    createServer: () => McpServer,
    req: IncomingMessage,
    res: ServerResponse,
    body: unknown
): Promise<void> {
    if (UNSUPPORTED_METHODS.has(req.method ?? '')) {
        // 规范允许服务端拒绝 GET（独立 SSE 流）与 DELETE（会话终止）；
        // 客户端（如 DeepSeek Harness）把 405 视为「服务端无通知流」正常继续
        res.writeHead(405, { 'Content-Type': 'application/json', Allow: 'POST' })
        res.end(JSON.stringify({ error: '无状态 MCP 服务只接受 POST' }))
        return
    }
    const server = createServer()
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    let closed = false
    /** 释放本次请求的 server / transport（幂等） */
    const cleanup = (): void => {
        if (closed) {
            return
        }
        closed = true
        void server.close().catch(() => undefined)
    }
    // 响应结束（含客户端中断）后释放，避免每请求实例泄漏
    res.on('close', cleanup)
    try {
        await server.connect(transport)
        await transport.handleRequest(req, res, body)
    } catch (error) {
        cleanup()
        throw error
    }
}
