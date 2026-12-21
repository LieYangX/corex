/**
 * Laya 模型 API 服务（本地 HTTP，供外部程序调用原生推理）
 *
 * 仅监听 127.0.0.1（端口见 LAYA_API_PORT，与其它本地服务独立；开发环境后移避开打包版），
 * 默认关闭、由「模型管理 → 模型 API」开关启停；纯推理无副作用且仅本机可达，
 * 故不做令牌鉴权（与 MCP / 传输服务的鉴权场景不同）。
 *
 * 端点：
 * - GET  /health  服务与模型状态（探活）
 * - POST /decide  { state, questions } → 引擎原始返回 { model, answers, usage }
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { LayaApiInfo } from '@shared/types'
import { resolveLocalPort } from '../utils/local-port'
import { logger } from '../utils/logger'
import {
    getSettings,
    setLayaApiEnabled as persistLayaApiEnabled
} from '../services/settings.service'
import { decideNative, getLayaModelStatus } from './laya.service'
import { createModelApiHandler } from './model-api'
import { modelApiEngines } from './model-api-runtime'

/** 模型 API 端口（与其它本地服务区分；开发环境后移 100 避开打包版） */
export const LAYA_API_PORT = resolveLocalPort(43113)

/** 请求体上限（1MB：questions 可能带较长 instructions / criteria） */
const MAX_BODY_BYTES = 1024 * 1024

/** OpenAI 风格模型端点处理器（引擎可在测试中注入） */
const modelApiHandler = createModelApiHandler(modelApiEngines)

/** HTTP 服务器实例 */
let server: ReturnType<typeof createServer> | null = null

/**
 * 启动模型 API 服务（幂等：已启动直接返回）
 *
 * @returns 是否成功启动
 * @throws 端口被占用等启动失败时抛出异常
 */
export async function startLayaApiServer(): Promise<boolean> {
    if (server) {
        return true
    }
    const instance = createServer((req, res) => {
        void handleRequest(req, res)
    })
    instance.on('error', (error) => {
        logger.error('Laya 模型 API 服务异常', error)
    })
    await new Promise<void>((resolve, reject) => {
        instance.once('error', reject)
        instance.listen(LAYA_API_PORT, '127.0.0.1', () => {
            instance.off('error', reject)
            resolve()
        })
    })
    server = instance
    logger.info(`Laya 模型 API 服务已启动：http://127.0.0.1:${LAYA_API_PORT}`)
    return true
}

/**
 * 停止模型 API 服务（幂等）
 */
export async function stopLayaApiServer(): Promise<void> {
    const instance = server
    if (!instance) {
        return
    }
    server = null
    await new Promise<void>((resolve) => {
        instance.close(() => resolve())
        // 保底：连接迟迟不释放时强制关闭
        instance.closeAllConnections?.()
    })
}

/**
 * 服务是否正在监听
 *
 * @returns 是否运行中
 */
export function isLayaApiRunning(): boolean {
    return server !== null
}

/**
 * 获取模型 API 信息（开关 + 运行状态 + 地址）
 *
 * @returns API 信息
 */
export function getLayaApiInfo(): LayaApiInfo {
    return {
        enabled: getSettings().layaApiEnabled,
        running: server !== null,
        url: `http://127.0.0.1:${LAYA_API_PORT}`,
        port: LAYA_API_PORT
    }
}

/**
 * 初始化模型 API 服务（bootstrap 调用）：按设置开关决定是否启动
 *
 * @returns 是否成功启动
 */
export async function initLayaApiServer(): Promise<boolean> {
    if (!getSettings().layaApiEnabled) {
        return false
    }
    return startLayaApiServer()
}

/**
 * 启停模型 API 服务（UI 开关联动：开启立即监听，关闭停止服务）
 *
 * @param enabled 是否启用
 * @returns 更新后的 API 信息
 */
export async function setLayaApiEnabled(enabled: boolean): Promise<LayaApiInfo> {
    if (enabled) {
        await startLayaApiServer()
        persistLayaApiEnabled(true)
    } else {
        persistLayaApiEnabled(false)
        await stopLayaApiServer()
    }
    return getLayaApiInfo()
}

/**
 * 请求分发（仅两条端点，保持极小面）
 *
 * @param req 请求
 * @param res 响应
 */
async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
        const origin = req.headers.origin
        if (origin && !isLocalOrigin(origin)) {
            sendJson(res, 403, { error: '仅允许本机 Origin' })
            return
        }
        applyCors(res, origin)
        const path = (req.url ?? '/').split('?')[0]
        if (path.startsWith('/v1/') || path.startsWith('/typesafe/v1/')) {
            await modelApiHandler(req, res)
            return
        }
        if (req.method === 'OPTIONS') {
            res.writeHead(204)
            res.end()
            return
        }
        if (req.method === 'GET' && path === '/health') {
            const status = getLayaModelStatus()
            sendJson(res, 200, {
                ok: true,
                model: { installed: status.installed, state: status.state }
            })
            return
        }
        if (req.method === 'POST' && path === '/decide') {
            await handleDecide(req, res)
            return
        }
        sendJson(res, 404, {
            error: '接口不存在（可用：GET /health、POST /decide、GET /v1/models、POST /v1/embeddings、POST /v1/rerank）'
        })
    } catch (error) {
        const message = getErrorMessage(error)
        logger.warn(`Laya 模型 API 请求失败：${message}`)
        sendJson(res, getErrorStatus(error), { error: message })
    }
}

/**
 * 推理端点：{ state, questions } → 引擎原始返回
 *
 * 结构校验在此完成；问题定义交给 worker 侧的引擎校验（与真实运行同一套规则，
 * 主进程刻意不加载引擎——推理运行时只存在于 utilityProcess）。
 *
 * @param req 请求
 * @param res 响应
 */
async function handleDecide(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body: unknown
    try {
        body = await readJsonBody(req)
    } catch (error) {
        sendJson(res, getErrorStatus(error), { error: `请求体解析失败：${getErrorMessage(error)}` })
        return
    }
    const payload = body as { state?: unknown; questions?: unknown } | null
    if (typeof payload !== 'object' || payload === null) {
        sendJson(res, 400, { error: '请求体必须是 JSON 对象：{ state, questions }' })
        return
    }
    const questions = payload.questions
    if (typeof questions !== 'object' || questions === null || Array.isArray(questions)) {
        sendJson(res, 400, {
            error: 'questions 必须是对象：{ "<问题id>": { type, instructions, criteria } }'
        })
        return
    }
    if (Object.keys(questions as Record<string, unknown>).length === 0) {
        sendJson(res, 400, { error: 'questions 不能为空（至少一个问题）' })
        return
    }
    try {
        const result = await decideNative(payload.state, questions as Record<string, unknown>)
        sendJson(res, 200, result)
    } catch (error) {
        const message = getErrorMessage(error)
        // 引擎校验失败的消息形如「question q1: ...」（问题定义非法 → 400）；
        // 其余（模型未安装 / 加载失败 / 推理超时）→ 503 服务暂时不可用
        sendJson(res, message.startsWith('question ') ? 400 : 503, { error: message })
    }
}

/**
 * 读取并解析 JSON 请求体（超限拒绝）
 *
 * @param req 请求
 * @returns 解析后的值
 */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
        const buffer = chunk as Buffer
        size += buffer.length
        if (size > MAX_BODY_BYTES) {
            const error = new Error('请求体过大（上限 1MB）') as Error & { status?: number }
            error.status = 413
            throw error
        }
        chunks.push(buffer)
    }
    if (chunks.length === 0) {
        return {}
    }
    try {
        return JSON.parse(Buffer.concat(chunks).toString('utf-8'))
    } catch {
        const error = new Error('请求体必须是合法 JSON') as Error & { status?: number }
        error.status = 400
        throw error
    }
}

/**
 * 发送 JSON 响应
 *
 * @param res 响应
 * @param status HTTP 状态码
 * @param payload 响应体
 */
function sendJson(res: ServerResponse, status: number, payload: unknown): void {
    const body = JSON.stringify(payload)
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body)
    })
    res.end(body)
}

/**
 * 异常转文本
 *
 * @param error 异常
 * @returns 错误信息
 */
function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

function getErrorStatus(error: unknown): number {
    if (error instanceof Error && 'status' in error && typeof error.status === 'number') {
        return error.status
    }
    return 500
}

function isLocalOrigin(origin: string): boolean {
    try {
        const url = new URL(origin)
        return (
            (url.protocol === 'http:' || url.protocol === 'https:') &&
            (url.hostname === 'localhost' ||
                url.hostname === '127.0.0.1' ||
                url.hostname === '::1' ||
                url.hostname === '[::1]')
        )
    } catch {
        return false
    }
}

function applyCors(res: ServerResponse, origin?: string): void {
    if (origin) {
        res.setHeader('Access-Control-Allow-Origin', origin)
        res.setHeader('Vary', 'Origin')
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
}
