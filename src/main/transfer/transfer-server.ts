/**
 * 局域网传输 HTTP 服务（0.0.0.0:43112）
 *
 * 与开发用 HTTP API（43110，仅本机）和 MCP 服务（43111，仅本机）互相独立：
 * 本服务监听全部网卡、供手机浏览器访问，只在用户手动开启传输时启动，
 * 关闭即断开全部连接。除首页与静态资源外，所有接口都要求访问令牌。
 *
 * 职责边界：本文件只做传输层（路由 / 鉴权 / 流式收发 / SSE），
 * 业务动作（落库、广播、剪贴板写入）一律回调 transfer.service，
 * 纯读取（消息列表、文件列表）直接走 store。
 */

import { createHash, randomUUID } from 'node:crypto'
import {
    createReadStream,
    createWriteStream,
    readFileSync,
    renameSync,
    statSync,
    unlinkSync,
    readdirSync
} from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { basename, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import type {
    TransferBrowseResult,
    TransferDeviceDTO,
    TransferEvent,
    TransferFileDTO,
    TransferMessageDTO,
    TransferProgressDTO
} from '@shared/types'
import { logger } from '../utils/logger'
import { getTransferDir } from '../utils/app-data-path'
import { resolveAppIconPath } from '../utils/app-icon'
import {
    resolveUnderRoot,
    resolveUniqueName,
    sanitizeFileName,
    toRelativePath,
    type TransferRootId
} from './paths'
import { getFile, listFiles, listMessagesSince } from './store'

/** 静态资源目录（构建产物 out/main/transfer-web，随主进程一起分发） */
const WEB_DIR = join(__dirname, 'transfer-web')

/** 应用图标缓冲缓存（首次请求时缩放一次，避免每请求重复处理大图） */
let logoCache: Buffer | null = null

/** 应用图标（与主窗口 / 托盘同源解析，用作手机页页头 logo 与标签页图标） */
const LOGO_PATH = resolveAppIconPath()

/** 页头 logo 输出尺寸（源图 686×686 / 373KB，缩到该尺寸后约 14KB） */
const LOGO_SIZE = 96

/** 端口被占用时的最大尝试次数 */
const MAX_PORT_ATTEMPTS = 8

/** SSE 心跳间隔（毫秒，保活并让客户端感知断线） */
const SSE_HEARTBEAT_MS = 20000

/** 消息增量拉取条数（手机端断线重连后补齐用） */
const MESSAGE_PAGE_SIZE = 200

/** 剪贴板历史条数 */
const CLIPBOARD_HISTORY_LIMIT = 20

/** 单条消息最大长度（字符） */
const MESSAGE_MAX_LENGTH = 20000

/** 目录浏览返回的最大条目数 */
const BROWSE_ENTRY_LIMIT = 500

/** 传输进度上报节流间隔（毫秒）：按时间而不是字节数，快慢网络下都稳定 */
const PROGRESS_THROTTLE_MS = 200

/** 静态资源路由表 */
const STATIC_ROUTES: Record<string, { file: string; type: string }> = {
    '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
    '/static/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
    '/static/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' }
}

/** 消息写入参数 */
export interface TransferMessageInput {
    kind: 'text' | 'clipboard'
    direction: 'pc2mobile' | 'mobile2pc'
    deviceId: string | null
    deviceName: string
    content: string
}

/** 传输服务业务上下文（由 transfer.service 实现） */
export interface TransferServerContext {
    /** 校验访问令牌 */
    isValidToken(token: string): boolean
    /** 是否要求 PIN 二次校验 */
    isPinRequired(): boolean
    /** 校验 PIN */
    verifyPin(pin: string): boolean
    /** 服务名（手机页标题） */
    getServerName(): string
    /** 单文件上传上限（字节） */
    getMaxUploadBytes(): number
    /** 允许浏览的根（传输目录，及可选的「文件管理根目录」） */
    getAllowedRoots(): TransferRootId[]
    /** 登记设备访问（返回 null 表示设备被拉黑） */
    touchDevice(input: { id: string; ua: string; ip: string }): TransferDeviceDTO | null
    /** 设备 SSE 上线（维护在线状态并广播；传设备快照，下线时不再查库） */
    markDeviceOnline(device: TransferDeviceDTO): void
    /** 设备 SSE 下线 */
    markDeviceOffline(deviceId: string): void
    /** 新增消息并广播 */
    addMessage(input: TransferMessageInput): TransferMessageDTO
    /** 手机剪贴板内容写入电脑剪贴板并广播 */
    submitClipboard(content: string, device: TransferDeviceDTO | null): TransferMessageDTO
    /** 上报文件传输进度（大文件传输期间持续调用，由服务层节流后广播） */
    reportProgress(progress: TransferProgressDTO): void
    /** 手机上传完成：落库并广播 */
    registerUpload(
        input: { fileName: string; absPath: string; size: number },
        device: TransferDeviceDTO | null
    ): TransferFileDTO
    /** 电脑 → 手机 文件被下载：记录下载时间 */
    markDownloaded(id: number): void
    /** 读取电脑剪贴板文本 */
    readPcClipboard(): string
    /** 电脑发件箱（手机可下载列表） */
    listOutbox(): TransferFileDTO[]
}

/** 服务句柄 */
export interface TransferServerHandle {
    /** 实际监听端口 */
    port: number
    /** 关闭服务（断开全部连接） */
    close(): Promise<void>
    /** 向全部手机端 SSE 连接广播事件 */
    broadcast(event: TransferEvent): void
}

/** 鉴权信息 */
interface AuthInfo {
    token: string
    pin: string
}

/**
 * 启动局域网传输服务
 *
 * 端口被占用时自动向后尝试（最多 MAX_PORT_ATTEMPTS 个端口）。
 *
 * @param options 端口与业务上下文
 * @returns 服务句柄
 * @throws 全部候选端口都不可用时抛出异常
 */
export function startTransferServer(options: {
    port: number
    ctx: TransferServerContext
}): Promise<TransferServerHandle> {
    const sseClients = new Set<ServerResponse>()
    const server = createServer((req, res) => {
        void handleRequest(req, res, options.ctx, sseClients)
    })
    // 心跳：保活并让客户端及时感知断线
    const heartbeat = setInterval(() => {
        for (const client of sseClients) {
            client.write(': ping\n\n')
        }
    }, SSE_HEARTBEAT_MS)

    return new Promise<TransferServerHandle>((resolve, reject) => {
        let attempt = 0
        const onListenError = (error: NodeJS.ErrnoException): void => {
            if (error.code === 'EADDRINUSE' && attempt < MAX_PORT_ATTEMPTS - 1) {
                attempt += 1
                server.listen(options.port + attempt, '0.0.0.0')
                return
            }
            clearInterval(heartbeat)
            reject(error)
        }
        server.on('error', onListenError)
        server.once('listening', () => {
            server.removeListener('error', onListenError)
            server.on('error', (error) => logger.error('传输服务异常', error))
            const address = server.address()
            const port = typeof address === 'object' && address ? address.port : options.port
            resolve({
                port,
                broadcast(event) {
                    const payload = `data: ${JSON.stringify(event)}\n\n`
                    for (const client of sseClients) {
                        try {
                            client.write(payload)
                        } catch {
                            // 关闭过程中连接已被销毁：忽略写入失败，避免异常冒泡到主进程
                        }
                    }
                },
                close() {
                    clearInterval(heartbeat)
                    for (const client of sseClients) {
                        client.end()
                    }
                    sseClients.clear()
                    return new Promise<void>((done) => {
                        server.close(() => done())
                        // 主动断开 keep-alive 空闲连接，避免 close 长时间不返回
                        server.closeAllConnections()
                    })
                }
            })
        })
        server.listen(options.port, '0.0.0.0')
    })
}

/**
 * 请求总入口：静态资源 → 鉴权 → 路由分发
 *
 * @param req 请求
 * @param res 响应
 * @param ctx 业务上下文
 * @param sseClients SSE 连接集合
 */
async function handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
    ctx: TransferServerContext,
    sseClients: Set<ServerResponse>
): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const path = url.pathname
    const method = req.method ?? 'GET'

    try {
        // 首页、静态资源与站点图标不含任何数据，无需令牌（令牌错误时由页面自行提示）
        if (method === 'GET' && STATIC_ROUTES[path]) {
            serveStatic(path, res)
            return
        }
        if (method === 'GET' && (path === '/favicon.ico' || path === '/logo.png')) {
            await serveLogo(res)
            return
        }

        const auth = extractAuth(req, url)
        if (!ctx.isValidToken(auth.token)) {
            sendError(res, 401, '访问令牌无效，请重新扫码')
            return
        }
        if (ctx.isPinRequired() && !ctx.verifyPin(auth.pin)) {
            sendError(res, 403, '需要访问密码', 'pin')
            return
        }

        await route(req, res, url, path, method, ctx, sseClients)
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error)
        logger.error(`传输接口失败 ${method} ${path}：${message}`)
        // 关闭过程中连接可能已被销毁，这里的回写失败不能再往外抛（会弹出主进程错误框）
        try {
            if (!res.headersSent) {
                sendError(res, 500, message)
            } else {
                res.end()
            }
        } catch {
            // 连接已断开，忽略
        }
    }
}

/**
 * 业务路由分发
 *
 * @param req 请求
 * @param res 响应
 * @param url 解析后的 URL
 * @param path 路径
 * @param method 方法
 * @param ctx 业务上下文
 * @param sseClients SSE 连接集合
 */
async function route(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    path: string,
    method: string,
    ctx: TransferServerContext,
    sseClients: Set<ServerResponse>
): Promise<void> {
    if (method === 'GET' && path === '/api/session') {
        handleSession(req, res, ctx)
        return
    }
    if (method === 'GET' && path === '/api/events') {
        handleEventStream(req, res, ctx, sseClients)
        return
    }
    if (method === 'GET' && path === '/api/messages') {
        const since = Number(url.searchParams.get('since') ?? '0') || 0
        const kind = parseKind(url.searchParams.get('kind'))
        sendJson(res, 200, { ok: true, data: listMessagesSince(since, MESSAGE_PAGE_SIZE, kind) })
        return
    }
    if (method === 'POST' && path === '/api/messages') {
        handleSendMessage(req, res, ctx)
        return
    }
    if (method === 'GET' && path === '/api/clipboard') {
        sendJson(res, 200, {
            ok: true,
            data: {
                pc: ctx.readPcClipboard(),
                history: listMessagesSince(0, CLIPBOARD_HISTORY_LIMIT, 'clipboard')
            }
        })
        return
    }
    if (method === 'POST' && path === '/api/clipboard') {
        handleSubmitClipboard(req, res, ctx)
        return
    }
    if (method === 'PUT' && path === '/api/upload') {
        await handleUpload(req, res, url, ctx)
        return
    }
    if (method === 'GET' && path === '/api/inbox') {
        sendJson(res, 200, { ok: true, data: ctx.listOutbox() })
        return
    }
    if (method === 'GET' && path === '/api/files') {
        handleBrowse(res, url, ctx)
        return
    }
    if (method === 'GET' && path === '/api/download') {
        handleDownload(req, res, url, ctx)
        return
    }
    sendError(res, 404, '接口不存在')
}

/**
 * 从请求头 / query 提取令牌与 PIN
 *
 * 令牌同时支持请求头与 query：SSE 与下载链接由浏览器直接发起，无法自定义请求头。
 *
 * @param req 请求
 * @param url 解析后的 URL
 * @returns 鉴权信息
 */
function extractAuth(req: IncomingMessage, url: URL): AuthInfo {
    const headerToken = req.headers['x-transfer-token']
    const headerPin = req.headers['x-transfer-pin']
    return {
        token:
            (typeof headerToken === 'string' ? headerToken : '') || url.searchParams.get('t') || '',
        pin: (typeof headerPin === 'string' ? headerPin : '') || url.searchParams.get('p') || ''
    }
}

/**
 * 解析消息类型参数
 *
 * @param value 原始参数
 * @returns 消息类型（未指定返回 undefined）
 */
function parseKind(value: string | null): 'text' | 'clipboard' | undefined {
    return value === 'text' || value === 'clipboard' ? value : undefined
}

/**
 * 读取请求体文本（限长，防御异常输入）
 *
 * @param req 请求
 * @returns 请求体文本
 */
function readBodyText(req: IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = []
        let size = 0
        req.on('data', (chunk: Buffer) => {
            size += chunk.length
            // 消息体只可能是短文本，超限直接断开
            if (size > MESSAGE_MAX_LENGTH * 4) {
                reject(new Error('请求体过大'))
                req.destroy()
                return
            }
            chunks.push(chunk)
        })
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
        req.on('error', reject)
    })
}

/**
 * 读取并解析 JSON 请求体
 *
 * @param req 请求
 * @returns 解析后的对象（空体返回空对象）
 */
async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
    const raw = await readBodyText(req)
    if (!raw.trim()) {
        return {}
    }
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('请求体格式错误')
    }
    return parsed as Record<string, unknown>
}

/**
 * 获取请求方 IP（去掉 IPv6 映射前缀）
 *
 * @param req 请求
 * @returns IP 字符串
 */
function getClientIp(req: IncomingMessage): string {
    const raw = req.socket.remoteAddress ?? ''
    return raw.startsWith('::ffff:') ? raw.slice(7) : raw
}

/**
 * 解析并登记请求设备（deviceId 由手机页 localStorage 生成）
 *
 * @param req 请求
 * @param ctx 业务上下文
 * @returns 设备（未携带标识返回 null）
 * @throws 设备被拉黑时抛出异常
 */
function resolveDevice(req: IncomingMessage, ctx: TransferServerContext): TransferDeviceDTO | null {
    const header = req.headers['x-device-id']
    const fromHeader = typeof header === 'string' ? header.trim() : ''
    // SSE 用 EventSource 发起，浏览器不允许它自定义请求头，标识只能像令牌一样走 query；
    // 少了这一路，连接中的手机就永远匹配不到设备记录、在线状态恒为「无设备」
    const fromQuery = new URL(req.url ?? '/', 'http://localhost').searchParams.get('d') ?? ''
    const provided = fromHeader || fromQuery.trim()
    const ua = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : ''
    const ip = getClientIp(req)
    // 浏览器拿不到标识时（隐私模式 / 扫码打开的应用内浏览器常禁用 localStorage，
    // 且非安全上下文没有 crypto.randomUUID）按 UA + IP 派生稳定标识，
    // 否则每次打开页面都会生成新随机 id，设备列表里就会不断多出同一台手机
    const deviceId =
        provided || `auto-${createHash('sha1').update(`${ua}|${ip}`).digest('hex').slice(0, 16)}`
    const device = ctx.touchDevice({ id: deviceId, ua, ip })
    if (!device) {
        throw new Error('该设备已被禁止访问')
    }
    return device
}

/**
 * 会话信息（手机页启动时调用，同时登记设备）
 *
 * @param req 请求
 * @param res 响应
 * @param ctx 业务上下文
 */
function handleSession(
    req: IncomingMessage,
    res: ServerResponse,
    ctx: TransferServerContext
): void {
    const device = resolveDevice(req, ctx)
    sendJson(res, 200, {
        ok: true,
        data: {
            deviceId: device?.id ?? '',
            deviceName: device?.name ?? '',
            serverName: ctx.getServerName(),
            maxUploadMb: Math.floor(ctx.getMaxUploadBytes() / (1024 * 1024)),
            pinRequired: ctx.isPinRequired(),
            roots: ctx.getAllowedRoots()
        }
    })
}

/**
 * SSE 事件流（手机端实时接收消息 / 剪贴板 / 文件变化）
 *
 * @param req 请求
 * @param res 响应
 * @param ctx 业务上下文
 * @param sseClients SSE 连接集合
 */
function handleEventStream(
    req: IncomingMessage,
    res: ServerResponse,
    ctx: TransferServerContext,
    sseClients: Set<ServerResponse>
): void {
    const device = resolveDevice(req, ctx)
    res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
    })
    res.write(': connected\n\n')
    sseClients.add(res)
    if (device) {
        ctx.markDeviceOnline(device)
    }
    const cleanup = (): void => {
        sseClients.delete(res)
        if (device) {
            ctx.markDeviceOffline(device.id)
        }
        res.removeListener('close', cleanup)
        res.removeListener('error', cleanup)
    }
    res.on('close', cleanup)
    res.on('error', cleanup)
    logger.info(`传输设备已连接：${device?.name ?? '未知设备'}`)
}

/**
 * 手机发送文字消息
 *
 * @param req 请求
 * @param res 响应
 * @param ctx 业务上下文
 */
async function handleSendMessage(
    req: IncomingMessage,
    res: ServerResponse,
    ctx: TransferServerContext
): Promise<void> {
    const device = resolveDevice(req, ctx)
    const body = await readJsonBody(req)
    const content = typeof body.content === 'string' ? body.content.trim() : ''
    if (!content) {
        sendError(res, 400, '消息内容不能为空')
        return
    }
    const message = ctx.addMessage({
        kind: 'text',
        direction: 'mobile2pc',
        deviceId: device?.id ?? null,
        deviceName: device?.name ?? '手机',
        content: content.slice(0, MESSAGE_MAX_LENGTH)
    })
    sendJson(res, 200, { ok: true, data: message })
}

/**
 * 手机剪贴板内容写入电脑剪贴板
 *
 * @param req 请求
 * @param res 响应
 * @param ctx 业务上下文
 */
async function handleSubmitClipboard(
    req: IncomingMessage,
    res: ServerResponse,
    ctx: TransferServerContext
): Promise<void> {
    const device = resolveDevice(req, ctx)
    const body = await readJsonBody(req)
    const content = typeof body.content === 'string' ? body.content : ''
    if (!content.trim()) {
        sendError(res, 400, '剪贴板内容不能为空')
        return
    }
    const message = ctx.submitClipboard(content.slice(0, MESSAGE_MAX_LENGTH), device)
    sendJson(res, 200, { ok: true, data: message })
}

/**
 * 手机上传文件（原始二进制流式落盘，内存占用恒定）
 *
 * @param req 请求
 * @param res 响应
 * @param url 解析后的 URL
 * @param ctx 业务上下文
 */
async function handleUpload(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    ctx: TransferServerContext
): Promise<void> {
    const device = resolveDevice(req, ctx)
    const fileName = sanitizeFileName(url.searchParams.get('name') ?? '')
    const maxBytes = ctx.getMaxUploadBytes()
    const declared = Number(req.headers['content-length'] ?? '0')
    if (Number.isFinite(declared) && declared > maxBytes) {
        sendError(res, 413, `文件超过上限（${Math.floor(maxBytes / (1024 * 1024))} MB）`)
        return
    }

    const target = resolveUniqueName(getTransferDir(), fileName)
    const finalName = basename(target)
    const partPath = `${target}.part`
    const uploadId = randomUUID()
    const total = Number.isFinite(declared) && declared > 0 ? declared : 0
    const deviceName = device?.name ?? '手机'
    let written = 0
    let lastReportAt = 0
    // 大文件要几分钟，先报一条 0 进度，电脑端立刻能看到"正在接收"
    ctx.reportProgress({
        id: uploadId,
        direction: 'mobile2pc',
        fileName: finalName,
        received: 0,
        total,
        deviceName,
        done: false
    })

    // 边写边计数：无 Content-Length（分块传输）时也能及时拦截超限
    const counter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
            written += chunk.length
            if (written > maxBytes) {
                callback(new Error('FILE_TOO_LARGE'))
                return
            }
            // 节流上报：按时间间隔而不是固定字节数，快慢网络下都稳定
            const now = Date.now()
            if (now - lastReportAt >= PROGRESS_THROTTLE_MS) {
                lastReportAt = now
                ctx.reportProgress({
                    id: uploadId,
                    direction: 'mobile2pc',
                    fileName: finalName,
                    received: written,
                    total,
                    deviceName,
                    done: false
                })
            }
            callback(null, chunk)
        }
    })

    try {
        await pipeline(req, counter, createWriteStream(partPath))
        renameSync(partPath, target)
    } catch (error: unknown) {
        removeQuietly(partPath)
        // 中断的传输也要发结束通知，否则进度行会一直挂在界面上
        ctx.reportProgress({
            id: uploadId,
            direction: 'mobile2pc',
            fileName: finalName,
            received: written,
            total,
            deviceName,
            done: true
        })
        const message = error instanceof Error ? error.message : String(error)
        if (message.includes('FILE_TOO_LARGE')) {
            sendError(res, 413, `文件超过上限（${Math.floor(maxBytes / (1024 * 1024))} MB）`)
            return
        }
        throw error
    }

    const file = ctx.registerUpload({ fileName: finalName, absPath: target, size: written }, device)
    ctx.reportProgress({
        id: uploadId,
        direction: 'mobile2pc',
        fileName: finalName,
        received: written,
        total: total || written,
        deviceName,
        done: true
    })
    sendJson(res, 200, { ok: true, data: file })
}

/**
 * 浏览可下载目录
 *
 * @param res 响应
 * @param url 解析后的 URL
 * @param ctx 业务上下文
 */
function handleBrowse(res: ServerResponse, url: URL, ctx: TransferServerContext): void {
    const root = parseRoot(url.searchParams.get('root'))
    if (!ctx.getAllowedRoots().includes(root)) {
        sendError(res, 403, '该目录不允许访问')
        return
    }
    const dir = resolvePathOrReject(res, root, url.searchParams.get('path') ?? '')
    if (!dir) {
        return
    }
    const stat = statSync(dir)
    if (!stat.isDirectory()) {
        sendError(res, 400, '目标不是目录')
        return
    }
    const entries = readdirSync(dir, { withFileTypes: true })
        .filter((entry) => !entry.name.startsWith('.'))
        .slice(0, BROWSE_ENTRY_LIMIT)
        .map((entry) => {
            let size = 0
            let mtime = 0
            try {
                const info = statSync(join(dir, entry.name))
                size = info.size
                mtime = info.mtimeMs
            } catch {
                // 单个条目不可读时忽略其大小信息
            }
            return { name: entry.name, isDir: entry.isDirectory(), size, mtime }
        })
        .sort((left, right) => {
            if (left.isDir !== right.isDir) {
                return left.isDir ? -1 : 1
            }
            return left.name.localeCompare(right.name, 'zh-CN')
        })
    const relative = toRelativePath(root, dir)
    const result: TransferBrowseResult = {
        root,
        path: relative,
        parent: relative ? relative.slice(0, Math.max(0, relative.lastIndexOf('/'))) : null,
        entries
    }
    sendJson(res, 200, { ok: true, data: result })
}

/**
 * 下载文件（发件箱条目按 id，目录浏览按「根 + 相对路径」）
 *
 * @param req 请求
 * @param res 响应
 * @param url 解析后的 URL
 * @param ctx 业务上下文
 */
function handleDownload(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    ctx: TransferServerContext
): void {
    const id = Number(url.searchParams.get('id') ?? '0')
    let absPath = ''
    let fileName = ''
    let recordId = 0

    if (id > 0) {
        const record = getFile(id)
        if (!record || record.direction !== 'pc2mobile') {
            sendError(res, 404, '文件不存在')
            return
        }
        absPath = record.absPath
        fileName = record.fileName
        recordId = record.id
    } else {
        const root = parseRoot(url.searchParams.get('root'))
        if (!ctx.getAllowedRoots().includes(root)) {
            sendError(res, 403, '该目录不允许访问')
            return
        }
        const resolved = resolvePathOrReject(res, root, url.searchParams.get('path') ?? '')
        if (!resolved) {
            return
        }
        absPath = resolved
        fileName = basename(resolved)
    }

    const stat = statSync(absPath)
    if (!stat.isFile()) {
        sendError(res, 400, '目标不是文件')
        return
    }
    if (recordId > 0) {
        ctx.markDownloaded(recordId)
    }

    res.setHeader('Accept-Ranges', 'bytes')
    res.setHeader('Content-Type', 'application/octet-stream')
    res.setHeader('Content-Disposition', buildDisposition(fileName))

    // 支持 Range：手机端视频拖动进度 / 大文件断点续传
    const range = req.headers.range
    const match = typeof range === 'string' ? /bytes=(\d*)-(\d*)/.exec(range) : null
    if (match && (match[1] || match[2])) {
        const start = match[1] ? Number(match[1]) : Math.max(0, stat.size - Number(match[2]))
        const end = match[1] && match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1
        if (start >= stat.size || start > end) {
            res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` })
            res.end()
            return
        }
        res.writeHead(206, {
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Content-Length': end - start + 1
        })
        pipeWithProgress(ctx, createReadStream(absPath, { start, end }), res, {
            direction: 'pc2mobile',
            fileName,
            // Range 请求的总量按本段算，进度条才不会一上来就 90%
            total: end - start + 1,
            deviceName: getClientIp(req)
        })
        return
    }
    res.writeHead(200, { 'Content-Length': stat.size })
    pipeWithProgress(ctx, createReadStream(absPath), res, {
        direction: 'pc2mobile',
        fileName,
        total: stat.size,
        deviceName: getClientIp(req)
    })
}

/**
 * 把文件流写进响应，同时节流上报传输进度
 *
 * 下载没有 deviceId（浏览器直接发起的导航请求带不了自定义头），
 * 用 IP 作为来源标识，够电脑端把"谁在拉这个大文件"显示出来。
 *
 * @param ctx 业务上下文
 * @param source 文件读取流
 * @param res 响应
 * @param meta 进度元信息
 */
function pipeWithProgress(
    ctx: TransferServerContext,
    source: ReturnType<typeof createReadStream>,
    res: ServerResponse,
    meta: { direction: 'pc2mobile'; fileName: string; total: number; deviceName: string }
): void {
    const id = randomUUID()
    let sent = 0
    let lastReportAt = 0
    let finished = false
    const report = (done: boolean): void => {
        ctx.reportProgress({
            id,
            direction: meta.direction,
            fileName: meta.fileName,
            received: sent,
            total: meta.total,
            deviceName: meta.deviceName,
            done
        })
    }
    report(false)
    source.on('data', (chunk: string | Buffer) => {
        sent += chunk.length
        const now = Date.now()
        if (now - lastReportAt >= PROGRESS_THROTTLE_MS) {
            lastReportAt = now
            report(false)
        }
    })
    // 客户端中断（取消下载 / 网络断开）也要收尾，否则进度行一直挂着；
    // end / error / close 可能先后都触发，用标记保证只收尾一次
    const finish = (): void => {
        if (finished) {
            return
        }
        finished = true
        report(true)
    }
    source.on('end', finish)
    source.on('error', finish)
    res.on('close', finish)
    source.pipe(res)
}

/**
 * 解析根标识参数
 *
 * @param value 原始参数
 * @returns 根标识（缺省为传输目录）
 */
function parseRoot(value: string | null): TransferRootId {
    return value === 'files' ? 'files' : 'transfer'
}

/**
 * 解析受控路径（越界 / 非法路径按客户端错误返回 400，不落入 500）
 *
 * @param res 响应
 * @param root 根标识
 * @param relPath 相对路径
 * @returns 绝对路径（非法时返回 null，错误响应已写出）
 */
function resolvePathOrReject(
    res: ServerResponse,
    root: TransferRootId,
    relPath: string
): string | null {
    try {
        return resolveUnderRoot(root, relPath)
    } catch {
        sendError(res, 400, '路径非法')
        return null
    }
}

/**
 * 构造下载响应头文件名（兼容中文）
 *
 * @param fileName 文件名
 * @returns Content-Disposition 值
 */
function buildDisposition(fileName: string): string {
    const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
    return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`
}

/**
 * 返回静态资源
 *
 * @param path 请求路径
 * @param res 响应
 */
function serveStatic(path: string, res: ServerResponse): void {
    const entry = STATIC_ROUTES[path]
    if (!entry) {
        sendError(res, 404, '资源不存在')
        return
    }
    try {
        let content = readFileSync(join(WEB_DIR, entry.file))
        if (path === '/') {
            content = Buffer.from(versionedHtml(content.toString('utf8')), 'utf8')
        }
        res.writeHead(200, {
            'Content-Type': entry.type,
            'Cache-Control': 'no-store'
        })
        res.end(content)
    } catch {
        sendError(res, 500, '手机页面资源缺失，请重新构建应用')
    }
}

/**
 * 给首页里的静态资源引用追加内容版本号（文件 mtime）
 *
 * 手机浏览器会缓存 /static/*，仅靠 no-store 首页不足以让已打开的页面换新代码：
 * 版本号随文件修改时间变化，URL 变了才会重新拉取，否则「改了代码但手机行为不变」。
 *
 * @param html 首页 HTML
 * @returns 追加版本号后的 HTML
 */
function versionedHtml(html: string): string {
    const versioned = html.replace(
        /\/static\/(app\.js|style\.css)(\?v=\d+)?/g,
        (_match, file: string) => {
            let version = 0
            try {
                version = Math.round(statSync(join(WEB_DIR, file)).mtimeMs)
            } catch {
                // 资源缺失时用 0 占位，由静态资源路由自行报错
            }
            return `/static/${file}?v=${version}`
        }
    )
    // 页头 logo 同样带版本号：图标换新时 URL 变化，手机端才会重新拉取
    let logoVersion = 0
    try {
        logoVersion = Math.round(statSync(LOGO_PATH).mtimeMs)
    } catch {
        // 图标缺失时保持 0，路由会返回 204
    }
    return versioned.replace(/\/logo\.png(\?v=\d+)?/g, `/logo.png?v=${logoVersion}`)
}

/**
 * 读取页头尺寸的应用图标（首次调用缩放并缓存，后续直接复用）
 *
 * sharp 是 transformers 的传递依赖，这里按可选能力使用：不可用时回退原始图标，
 * 保证 logo 功能不会因为依赖变动而整体失效。
 *
 * @returns PNG 缓冲（图标缺失时返回 null）
 */
async function loadLogo(): Promise<Buffer | null> {
    if (logoCache) {
        return logoCache
    }
    let source: Buffer
    try {
        source = readFileSync(LOGO_PATH)
    } catch {
        return null
    }
    try {
        const sharp = (await import('sharp')).default
        logoCache = await sharp(source)
            .resize(LOGO_SIZE, LOGO_SIZE, {
                fit: 'contain',
                background: { r: 0, g: 0, b: 0, alpha: 0 }
            })
            .png({ compressionLevel: 9 })
            .toBuffer()
    } catch {
        logoCache = source
    }
    return logoCache
}

/**
 * 返回应用图标（页头 logo 与标签页图标共用；图标缺失时返回 204 而不是 401）
 *
 * @param res 响应
 */
async function serveLogo(res: ServerResponse): Promise<void> {
    const content = await loadLogo()
    if (!content) {
        res.writeHead(204)
        res.end()
        return
    }
    res.writeHead(200, {
        'Content-Type': 'image/png',
        // 内容稳定 + URL 带 mtime 版本号（见 versionedHtml），可安全长缓存
        'Cache-Control': 'max-age=604800'
    })
    res.end(content)
}

/**
 * 以 JSON 格式写响应
 *
 * @param res 响应
 * @param status 状态码
 * @param data 响应数据
 */
function sendJson(res: ServerResponse, status: number, data: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(data))
}

/**
 * 以 JSON 格式写错误响应
 *
 * @param res 响应
 * @param status 状态码
 * @param message 错误提示
 * @param code 错误码（供前端区分处理）
 */
function sendError(res: ServerResponse, status: number, message: string, code?: string): void {
    sendJson(res, status, { ok: false, error: message, code: code ?? '' })
}

/**
 * 静默删除文件（清理上传中断留下的 .part）
 *
 * @param path 文件路径
 */
function removeQuietly(path: string): void {
    try {
        unlinkSync(path)
    } catch {
        // 文件不存在或已被清理，忽略
    }
}

/**
 * 列出传输目录下超过保留天数的文件（自动清理用）
 *
 * @param days 保留天数
 * @returns 待清理文件绝对路径列表
 */
export function listExpiredTransferFiles(days: number): string[] {
    if (days <= 0) {
        return []
    }
    const dir = getTransferDir()
    const deadline = Date.now() - days * 24 * 60 * 60 * 1000
    const result: string[] = []
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile()) {
            continue
        }
        const full = join(dir, entry.name)
        try {
            if (statSync(full).mtimeMs < deadline) {
                result.push(full)
            }
        } catch {
            // 条目不可读时跳过
        }
    }
    return result
}

/**
 * 列出收件箱中磁盘已丢失的记录 id（读取时校正状态用）
 *
 * @returns 已丢失记录的 id 列表
 */
export function listMissingInboxIds(): number[] {
    return listFiles('mobile2pc')
        .filter((file) => {
            try {
                return !statSync(file.absPath).isFile()
            } catch {
                return true
            }
        })
        .map((file) => file.id)
}
