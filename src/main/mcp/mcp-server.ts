/**
 * MCP 服务主体
 *
 * Streamable HTTP MCP 服务：仅监听 127.0.0.1（端口见 MCP_PORT），所有请求校验
 * Authorization: Bearer <data/mcp-token>。外部 AI 工具（opencode /
 * Claude Code / DeepSeek Harness / Codex）以 http 类型 MCP 配置接入，连的是
 * 同一个 CoreX 实例与同一份 SQLite——记忆 / 知识库天然一致。
 *
 * 传输模型：无状态（stateless），每个请求独立 McpServer + transport，
 * 不维护 Mcp-Session-Id。本服务工具全是「请求即完成」的操作，会话不承载任何
 * 状态，却会在应用重启后让客户端手里的旧会话 id 永久 404（客户端普遍不会
 * 重新 initialize），因此不再使用会话（详见 stateless.ts）。
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { getAppDataDir } from '../utils/app-data-path'
import { logger } from '../utils/logger'
import { MCP_PORT } from './port'
import { registerSharedTools } from './registry'
import { registerResources } from './resources'
import { CORE_X_AI_PROTOCOL } from './prompt'
import { handleStatelessMcpRequest } from './stateless'
import { isValidBearerToken } from './token'

export { MCP_PORT }

/** MCP 服务实现名 */
const SERVER_INFO = { name: 'corex', version: '1.0.0' }

/** HTTP 服务器实例 */
let server: ReturnType<typeof createServer> | null = null

/**
 * 创建带全部工具与资源的 MCP 服务器（每请求一个实例）
 *
 * @returns MCP 服务器
 */
function createMcpServer(): McpServer {
    const server = new McpServer({ name: SERVER_INFO.name, version: SERVER_INFO.version })
    // 工具定义来自统一工具定义层（单一事实源，更新自动同步）
    registerSharedTools(server)
    registerResources(server)
    return server
}

/**
 * 启动 MCP 服务
 *
 * 幂等：已启动时直接跳过。启动时把 AI 工作协议落盘 data/mcp-prompt.md
 * （供手动复制到客户端系统提示词），并确保 data/mcp-token 存在。
 *
 * @returns 是否成功启动
 */
export async function startMcpServer(): Promise<boolean> {
    if (server) {
        return true
    }
    // 协议落盘供客户端配置参考（令牌在首次鉴权时惰性生成）
    writeFileSync(join(getAppDataDir(), 'mcp-prompt.md'), CORE_X_AI_PROTOCOL, 'utf-8')

    server = createServer((req, res) => {
        void handleRequest(req, res)
    })
    server.on('error', (error) => {
        logger.error('MCP 服务异常', error)
    })

    await new Promise<void>((resolvePromise) => {
        server!.listen(MCP_PORT, '127.0.0.1', resolvePromise)
    })
    logger.info(`MCP 服务已启动：http://127.0.0.1:${MCP_PORT}/mcp（令牌见 data/mcp-token）`)
    return true
}

/**
 * 停止 MCP 服务（关闭监听；进行中的请求由各自处理完即释放）
 */
export async function stopMcpServer(): Promise<void> {
    const instance = server
    server = null
    await new Promise<void>((resolvePromise) => {
        if (!instance) {
            resolvePromise()
            return
        }
        instance.close(() => resolvePromise())
    })
}

/**
 * MCP 服务是否正在监听
 *
 * @returns 是否运行中
 */
export function isMcpServerRunning(): boolean {
    return server !== null
}

/**
 * 处理单个 MCP HTTP 请求（鉴权 → 无状态处理）
 *
 * @param req 请求
 * @param res 响应
 */
async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // 令牌鉴权：全部请求（含 initialize）必须带合法 Bearer
    if (!isValidBearerToken(req.headers.authorization)) {
        res.writeHead(401, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: '未授权：缺少或错误的 MCP 令牌（见 data/mcp-token）' }))
        return
    }
    try {
        // 读取请求体（MCP 请求均为 JSON-RPC；GET/DELETE 无体）
        const body =
            req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH'
                ? await readJsonBody(req)
                : undefined
        await handleStatelessMcpRequest(createMcpServer, req, res, body)
    } catch (error: unknown) {
        if (!res.headersSent) {
            const message = error instanceof Error ? error.message : String(error)
            logger.error(`MCP 请求处理失败：${message}`)
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: 'MCP 请求处理失败' }))
        }
    }
}

/**
 * 读取并解析 JSON 请求体
 *
 * @param req 请求
 * @returns 解析后的 JSON（空体返回 undefined）
 */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = []
    for await (const chunk of req) {
        chunks.push(chunk as Buffer)
    }
    const raw = Buffer.concat(chunks).toString('utf-8').trim()
    if (!raw) {
        return undefined
    }
    try {
        return JSON.parse(raw)
    } catch {
        // 非法 JSON 交给 transport 处理（返回 JSON-RPC 错误）
        return raw
    }
}
