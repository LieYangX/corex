/**
 * 本地 HTTP API 服务
 *
 * 仅开发环境启动，供浏览器直接打开前端（如 localhost:5173）时调用。
 * 路由从 API 注册表自动生成，与 IPC 共用同一批 handler。
 * 打包后不启动，保证只有 Electron IPC 一种通信方式。
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { app } from 'electron'
import { HTTP_API_PORT } from '@shared/http'
import { buildHttpRoutes } from '../api'
import { normalizeRequestBody } from '../api/registry'
import { subscribeFileChanges } from '../services/file-watcher'
import { subscribeKbMaintenance } from '../services/kb-maintain.service'
import { subscribeTransferEvents } from '../transfer'
import { logger } from '../utils/logger'

let server: ReturnType<typeof createServer> | null = null

/**
 * 启动本地 HTTP API 服务
 *
 * 仅在开发环境（未打包）启动；已启动或已打包时直接跳过。
 */
export function startHttpApiServer(): void {
    if (app.isPackaged || server) return

    // 从注册表生成一次路由，避免每个请求重复构建
    const routes = buildHttpRoutes()

    server = createServer((req, res) => {
        // 允许浏览器跨域访问（仅开发环境本地服务）
        res.setHeader('Access-Control-Allow-Origin', '*')
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
        if (req.method === 'OPTIONS') {
            res.writeHead(204)
            res.end()
            return
        }
        void handleRequest(routes, req, res)
    })

    server.on('error', (error) => {
        logger.error('HTTP API 服务异常', error)
    })

    server.listen(HTTP_API_PORT, '127.0.0.1', () => {
        logger.info(`HTTP API 服务已启动：http://127.0.0.1:${HTTP_API_PORT}`)
    })
}

/**
 * 停止本地 HTTP API 服务
 */
export function stopHttpApiServer(): void {
    server?.close()
    server = null
}

/**
 * 按方法 + 路径匹配路由并分发请求
 *
 * @param routes 路由表
 * @param req 请求
 * @param res 响应
 */
async function handleRequest(
    routes: ReturnType<typeof buildHttpRoutes>,
    req: IncomingMessage,
    res: ServerResponse
): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const path = url.pathname
    const method = req.method ?? 'GET'

    // 文件变化事件流（SSE）：浏览器模式渲染层经 EventSource 订阅，
    // 主进程监听文件管理根目录后实时推送变化路径，与 IPC 推送同一数据源
    if (method === 'GET' && path === '/api/file/events') {
        streamFileEvents(res)
        return
    }

    // 知识库自动维护进度事件流（SSE）：浏览器模式渲染层经 EventSource 订阅，
    // 主进程自动维护时实时推送进度，与 IPC 推送同一数据源
    if (method === 'GET' && path === '/api/kb/events') {
        streamKbEvents(res)
        return
    }

    // 局域网传输事件流（SSE）：浏览器模式渲染层经 EventSource 订阅，
    // 状态 / 设备 / 消息 / 文件变化实时推送，与 IPC 推送同一数据源
    if (method === 'GET' && path === '/api/transfer/events') {
        streamTransferEvents(res)
        return
    }

    try {
        for (const route of routes) {
            if (route.httpMethod !== method) continue
            const match = path.match(route.pattern)
            if (!match) continue

            // 提取路径参数（跳过整串匹配的第 0 项）
            const paramNames = route.httpPath.match(/:([^/]+)/g) ?? []
            const params: Record<string, string> = {}
            for (let i = 0; i < paramNames.length; i++) {
                params[paramNames[i].slice(1)] = decodeURIComponent(match[i + 1])
            }
            // 合并查询参数（供 GET 列表接口按 status / keyword 等筛选）
            for (const [key, value] of url.searchParams) {
                params[key] = value
            }

            // 读取并校验请求体
            const body = await readJsonBody(req)
            const validated = normalizeRequestBody(body, route.schema)

            const result = await route.handler({ params, body: validated })
            // void 接口统一回 { ok: true }
            sendJson(res, 200, result === undefined ? { ok: true } : result)
            return
        }
        sendJson(res, 404, { error: '接口不存在' })
    } catch (error) {
        sendError(res, error)
    }
}

/**
 * 以 JSON 格式写响应
 *
 * @param res 响应
 * @param status HTTP 状态码
 * @param data 响应数据
 */
function sendJson(res: ServerResponse, status: number, data: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(data))
}

/**
 * 以 SSE 事件流推送文件变化路径（浏览器模式专用）
 *
 * 长连接保持到客户端断开；变化事件序列化为 data: {paths:[...]} 消息。
 *
 * @param res 响应
 */
function streamFileEvents(res: ServerResponse): void {
    res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
    })
    const unsubscribe = subscribeFileChanges((paths) => {
        res.write(`data: ${JSON.stringify({ paths })}\n\n`)
    })
    // 客户端断开或响应异常时释放订阅，避免监听器泄漏
    const cleanup = (): void => {
        unsubscribe()
        res.removeListener('close', cleanup)
        res.removeListener('error', cleanup)
    }
    res.on('close', cleanup)
    res.on('error', cleanup)
}

/**
 * 以 SSE 事件流推送知识库自动维护进度（浏览器模式专用）
 *
 * 长连接保持到客户端断开；进度事件序列化为 data: {event} 消息。
 *
 * @param res 响应
 */
function streamKbEvents(res: ServerResponse): void {
    res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
    })
    const unsubscribe = subscribeKbMaintenance((event) => {
        res.write(`data: ${JSON.stringify(event)}\n\n`)
    })
    // 客户端断开或响应异常时释放订阅，避免监听器泄漏
    const cleanup = (): void => {
        unsubscribe()
        res.removeListener('close', cleanup)
        res.removeListener('error', cleanup)
    }
    res.on('close', cleanup)
    res.on('error', cleanup)
}

/**
 * 以 SSE 事件流推送局域网传输事件（浏览器模式专用）
 *
 * 长连接保持到客户端断开；事件序列化为 data: {event} 消息。
 *
 * @param res 响应
 */
function streamTransferEvents(res: ServerResponse): void {
    res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
    })
    const unsubscribe = subscribeTransferEvents((event) => {
        res.write(`data: ${JSON.stringify(event)}\n\n`)
    })
    // 客户端断开或响应异常时释放订阅，避免监听器泄漏
    const cleanup = (): void => {
        unsubscribe()
        res.removeListener('close', cleanup)
        res.removeListener('error', cleanup)
    }
    res.on('close', cleanup)
    res.on('error', cleanup)
}

/**
 * 以 JSON 格式写错误响应
 *
 * @param res 响应
 * @param error 异常
 */
function sendError(res: ServerResponse, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error)
    logger.error('HTTP API 处理失败', error)
    sendJson(res, 500, { error: message })
}

/**
 * 读取并解析请求体 JSON
 *
 * @param req 请求
 * @returns 解析后的请求体（空体返回 undefined）
 */
function readJsonBody(req: IncomingMessage): Promise<unknown> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = []
        req.on('data', (chunk) => chunks.push(chunk as Buffer))
        req.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8')
            if (!raw) {
                resolve(undefined)
                return
            }
            try {
                resolve(JSON.parse(raw))
            } catch (error) {
                reject(error)
            }
        })
        req.on('error', reject)
    })
}
