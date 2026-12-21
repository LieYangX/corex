import type { IncomingMessage, ServerResponse } from 'node:http'
export interface ModelApiEngines {
    embed: (text: string) => Promise<Float32Array | number[]>
    embedMany: (texts: string[]) => Promise<Array<Float32Array | number[]>>
    rerank: (query: string, documents: string[]) => Promise<{ scores: number[] }>
    embeddingReady: () => boolean
    rerankReady: () => boolean
    layaStatus: () => { installed: boolean; state: string }
    decide?: (
        state: unknown,
        questions: Record<string, unknown>
    ) => Promise<{ model?: string; answers?: Record<string, unknown>; usage?: unknown }>
    logFailure?: (error: unknown) => void
}

export const MODEL_API_MAX_BODY_BYTES = 1024 * 1024
const MAX_EMBED_INPUTS = 128
const MAX_TEXT_CHARS = 8192
const MAX_RERANK_DOCUMENTS = 128

export class ModelApiError extends Error {
    constructor(
        readonly status: number,
        message: string
    ) {
        super(message)
    }
}

export function createModelApiHandler(
    engines: ModelApiEngines
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
    return async (req, res) => {
        try {
            const origin = req.headers.origin
            if (origin && !isLocalOrigin(origin)) {
                sendJson(res, 403, { error: '仅允许本机 Origin' })
                return
            }
            applyCors(res, origin)
            if (req.method === 'OPTIONS') {
                res.writeHead(204)
                res.end()
                return
            }
            const path = (req.url ?? '/').split('?')[0]
            if (req.method === 'GET' && path === '/typesafe/v1/models') {
                sendJson(res, 200, {
                    object: 'list',
                    data: [
                        { id: 'laya', object: 'model', installed: engines.layaStatus().installed }
                    ]
                })
                return
            }
            if (
                req.method === 'POST' &&
                (path === '/v1/systemone' || path === '/typesafe/v1/systemone')
            ) {
                await handleSystemOne(req, res, engines)
                return
            }
            if (req.method === 'GET' && path === '/v1/models') {
                const laya = engines.layaStatus()
                sendJson(res, 200, {
                    object: 'list',
                    data: [
                        {
                            id: 'embedding-local',
                            object: 'model',
                            installed: engines.embeddingReady()
                        },
                        { id: 'rerank-local', object: 'model', installed: engines.rerankReady() },
                        { id: 'laya', object: 'model', installed: laya.installed }
                    ]
                })
                return
            }
            if (req.method === 'POST' && path === '/v1/embeddings') {
                await handleEmbeddings(req, res, engines)
                return
            }
            if (req.method === 'POST' && path === '/v1/rerank') {
                await handleRerank(req, res, engines)
                return
            }
            sendJson(res, 404, { error: '接口不存在' })
        } catch (error) {
            const status = error instanceof ModelApiError ? error.status : 503
            // 引擎侧失败（含返回非法数据）必须留痕，否则线上只能看到 503 而查不到原因
            if (status >= 500) engines.logFailure?.(error)
            sendJson(res, status, { error: error instanceof Error ? error.message : String(error) })
        }
    }
}

async function handleSystemOne(
    req: IncomingMessage,
    res: ServerResponse,
    engines: ModelApiEngines
): Promise<void> {
    let payload: unknown
    try {
        payload = await readJsonBody(req)
    } catch (error) {
        sendTypeSafeError(
            res,
            error instanceof ModelApiError ? error.status : 400,
            getErrorMessage(error)
        )
        return
    }
    if (!isRecord(payload)) {
        sendTypeSafeError(res, 400, '请求体必须是 JSON 对象')
        return
    }
    const model = payload.model
    if (model !== undefined && model !== 'laya' && model !== 'laya-rl-agent') {
        sendTypeSafeError(res, 400, 'model 仅支持 laya 或 laya-rl-agent')
        return
    }
    const questions = payload.questions
    if (!isRecord(questions) || Object.keys(questions).length === 0) {
        sendTypeSafeError(res, 400, 'questions 必须是非空对象')
        return
    }
    if (!engines.decide) {
        sendTypeSafeError(res, 503, 'Laya 决策引擎未配置')
        return
    }
    try {
        const result = await engines.decide(payload.state, questions)
        sendJson(res, 200, { model: 'laya', answers: result.answers, usage: result.usage })
    } catch (error) {
        engines.logFailure?.(error)
        sendTypeSafeError(res, 503, getErrorMessage(error))
    }
}

function sendTypeSafeError(res: ServerResponse, status: number, message: string): void {
    const errorType = status >= 500 ? 'model_error' : 'validation_error'
    sendJson(res, status, { message, error_type: errorType })
}

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

async function handleEmbeddings(
    req: IncomingMessage,
    res: ServerResponse,
    engines: ModelApiEngines
): Promise<void> {
    const payload = await readJsonBody(req)
    if (!isRecord(payload) || payload.model !== 'embedding-local') {
        throw new ModelApiError(400, 'model 必须是 embedding-local')
    }
    if (payload.encoding_format !== undefined && payload.encoding_format !== 'float') {
        throw new ModelApiError(400, 'encoding_format 仅支持 float')
    }
    if (!engines.embeddingReady()) {
        throw new ModelApiError(503, '嵌入模型未就绪')
    }
    const input = payload.input
    const texts = typeof input === 'string' ? [input] : Array.isArray(input) ? input : null
    if (
        !texts ||
        texts.length === 0 ||
        texts.length > MAX_EMBED_INPUTS ||
        texts.some((text) => typeof text !== 'string' || text.trim().length === 0)
    ) {
        throw new ModelApiError(
            400,
            `input 必须是非空 string 或 string[]（最多 ${MAX_EMBED_INPUTS} 条）`
        )
    }
    if (texts.some((text) => text.length > MAX_TEXT_CHARS)) {
        throw new ModelApiError(400, `单条 input 不得超过 ${MAX_TEXT_CHARS} 个字符`)
    }
    const vectors: Array<Float32Array | number[]> = []
    if (texts.length === 1) {
        vectors.push(await engines.embed(texts[0]))
    } else {
        for (const part of chunk(texts, 32)) {
            vectors.push(...(await engines.embedMany(part)))
        }
    }
    if (vectors.length !== texts.length || vectors.some((vector) => !isFiniteVector(vector))) {
        throw new ModelApiError(503, '嵌入引擎返回无效向量')
    }
    sendJson(res, 200, {
        object: 'list',
        model: 'embedding-local',
        data: vectors.map((embedding, index) => ({
            object: 'embedding',
            index,
            embedding: Array.from(embedding)
        }))
    })
}

async function handleRerank(
    req: IncomingMessage,
    res: ServerResponse,
    engines: ModelApiEngines
): Promise<void> {
    const payload = await readJsonBody(req)
    if (!isRecord(payload) || payload.model !== 'rerank-local') {
        throw new ModelApiError(400, 'model 必须是 rerank-local')
    }
    if (!engines.rerankReady()) {
        throw new ModelApiError(503, '重排模型未就绪')
    }
    const query = payload.query
    const documents = payload.documents
    if (typeof query !== 'string' || query.trim().length === 0 || query.length > MAX_TEXT_CHARS) {
        throw new ModelApiError(400, `query 必须是长度 1-${MAX_TEXT_CHARS} 的字符串`)
    }
    if (
        !Array.isArray(documents) ||
        documents.length === 0 ||
        documents.length > MAX_RERANK_DOCUMENTS ||
        documents.some(
            (text) =>
                typeof text !== 'string' || text.trim().length === 0 || text.length > MAX_TEXT_CHARS
        )
    ) {
        throw new ModelApiError(400, `documents 必须是最多 ${MAX_RERANK_DOCUMENTS} 条的字符串数组`)
    }
    const topN = payload.top_n === undefined ? documents.length : payload.top_n
    if (
        typeof topN !== 'number' ||
        !Number.isInteger(topN) ||
        topN < 1 ||
        topN > documents.length
    ) {
        throw new ModelApiError(400, 'top_n 必须是 1 到 documents.length 的整数')
    }
    const result = await engines.rerank(query, documents)
    if (
        result.scores.length !== documents.length ||
        result.scores.some((score) => !Number.isFinite(score))
    ) {
        throw new ModelApiError(503, '重排引擎返回无效分数')
    }
    const results = result.scores
        .map((relevance_score, index) => ({ index, relevance_score }))
        .sort((a, b) => b.relevance_score - a.relevance_score)
        .slice(0, topN)
    sendJson(res, 200, { model: 'rerank-local', results })
}

function chunk<T>(items: T[], size: number): T[][] {
    const groups: T[][] = []
    for (let index = 0; index < items.length; index += size) {
        groups.push(items.slice(index, index + size))
    }
    return groups
}

function isFiniteVector(vector: Float32Array | number[]): boolean {
    return vector.length > 0 && Array.from(vector).every((value) => Number.isFinite(value))
}

export async function readJsonBody(
    req: IncomingMessage,
    maxBytes = MODEL_API_MAX_BODY_BYTES
): Promise<unknown> {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        size += buffer.length
        if (size > maxBytes) {
            throw new ModelApiError(413, '请求体过大（上限 1MB）')
        }
        chunks.push(buffer)
    }
    try {
        return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
    } catch {
        throw new ModelApiError(400, '请求体必须是合法 JSON')
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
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

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
    const body = JSON.stringify(payload)
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body)
    })
    res.end(body)
}
