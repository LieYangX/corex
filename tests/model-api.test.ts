import { afterEach, describe, expect, it } from 'vitest'
import { createServer, request } from 'node:http'
import { createModelApiHandler, type ModelApiEngines } from '../src/main/laya/model-api'

const engines: ModelApiEngines = {
    embed: async (text) => Float32Array.from([text.length, 0.5]),
    embedMany: async (texts) => texts.map((text) => Float32Array.from([text.length, 0.5])),
    rerank: async (_query, documents) => ({ scores: documents.map((_, index) => 1 - index / 10) }),
    embeddingReady: () => true,
    rerankReady: () => true,
    layaStatus: () => ({ installed: false, state: 'missing' }),
    decide: async (_state, questions) => ({
        model: 'native-model',
        answers: Object.fromEntries(Object.keys(questions).map((id) => [id, { answer: true }])),
        usage: { prompt_tokens: 2, completion_tokens: 3 }
    }),
    logFailure: () => undefined
}

interface ApiResponse {
    status: number
    headers: Record<string, string | string[] | undefined>
    body: Record<string, unknown>
}

let server: ReturnType<typeof createServer> | undefined

afterEach(async () => {
    if (server) {
        await new Promise<void>((resolve) => server?.close(() => resolve()))
        server = undefined
    }
})

async function call(
    method: string,
    path: string,
    body?: unknown,
    origin?: string,
    apiEngines: ModelApiEngines = engines
): Promise<ApiResponse> {
    if (server) {
        await new Promise<void>((resolve) => server?.close(() => resolve()))
    }
    server = createServer(createModelApiHandler(apiEngines))
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    return new Promise<ApiResponse>((resolve, reject) => {
        const req = request(
            {
                host: '127.0.0.1',
                port,
                path,
                method,
                headers: {
                    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
                    ...(origin ? { Origin: origin } : {})
                }
            },
            (res) => {
                const chunks: Buffer[] = []
                res.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
                res.on('end', () =>
                    resolve({
                        status: res.statusCode ?? 0,
                        headers: res.headers,
                        body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
                    })
                )
            }
        )
        req.on('error', reject)
        if (body !== undefined) req.end(typeof body === 'string' ? body : JSON.stringify(body))
        else req.end()
    })
}

describe('模型 API HTTP 契约', () => {
    it('TypeSafe systemone 透传 choice/noul，默认 laya 并提供兼容模型目录', async () => {
        const result = await call('POST', '/typesafe/v1/systemone', {
            state: { page: 'checkout' },
            questions: {
                choice1: { type: 'choice', instructions: '选择按钮', criteria: ['继续', '取消'] },
                noul1: { type: 'noul', instructions: '页面可提交', criteria: ['否', '是'] }
            }
        })
        expect(result.status).toBe(200)
        expect(result.body).toEqual({
            model: 'laya',
            answers: { choice1: { answer: true }, noul1: { answer: true } },
            usage: { prompt_tokens: 2, completion_tokens: 3 }
        })
        const models = await call('GET', '/typesafe/v1/models')
        expect(models.body.data).toEqual([{ id: 'laya', object: 'model', installed: false }])
    })

    it('TypeSafe 接受 laya-rl-agent，拒绝其他 model，缺引擎返回 model_error', async () => {
        const accepted = await call('POST', '/v1/systemone', {
            model: 'laya-rl-agent',
            state: {},
            questions: { q: { type: 'noul', instructions: 'x' } }
        })
        expect(accepted.status).toBe(200)
        const invalid = await call('POST', '/v1/systemone', {
            model: 'typesafe-ai/jev',
            state: {},
            questions: { q: {} }
        })
        expect(invalid.status).toBe(400)
        expect(invalid.body.error_type).toBe('validation_error')
        const unavailable: ModelApiEngines = { ...engines, decide: undefined }
        const unavailableResult = await call(
            'POST',
            '/v1/systemone',
            {
                state: {},
                questions: { q: {} }
            },
            undefined,
            unavailable
        )
        expect(unavailableResult.status).toBe(503)
        expect(unavailableResult.body.error_type).toBe('model_error')
    })

    it('模型目录返回真实 installed 状态', async () => {
        const result = await call('GET', '/v1/models')
        expect(result.status).toBe(200)
        expect(result.body.data).toEqual([
            { id: 'embedding-local', object: 'model', installed: true },
            { id: 'rerank-local', object: 'model', installed: true },
            { id: 'laya', object: 'model', installed: false }
        ])
    })

    it('返回 OpenAI 结构的 embeddings，并允许无 Origin curl', async () => {
        const result = await call('POST', '/v1/embeddings', {
            model: 'embedding-local',
            input: ['a', 'hello']
        })
        expect(result.status).toBe(200)
        expect(result.body.model).toBe('embedding-local')
        expect(result.body.data).toEqual([
            { object: 'embedding', index: 0, embedding: [1, 0.5] },
            { object: 'embedding', index: 1, embedding: [5, 0.5] }
        ])
    })

    it('重排使用引擎分数并按 top_n 返回原始索引', async () => {
        const result = await call(
            'POST',
            '/v1/rerank',
            {
                model: 'rerank-local',
                query: 'q',
                documents: ['a', 'b', 'c'],
                top_n: 2
            },
            'http://localhost:3000'
        )
        expect(result.status).toBe(200)
        expect(result.body.model).toBe('rerank-local')
        expect(result.body.results).toEqual([
            { index: 0, relevance_score: 1 },
            { index: 1, relevance_score: 0.9 }
        ])
        expect(result.headers['access-control-allow-origin']).toBe('http://localhost:3000')
    })

    it('拒绝非本机 Origin、非法参数和过大请求', async () => {
        expect((await call('GET', '/v1/models', undefined, 'https://evil.example')).status).toBe(
            403
        )
        expect((await call('POST', '/v1/embeddings', { model: 'wrong', input: 'x' })).status).toBe(
            400
        )
        expect(
            (
                await call('POST', '/v1/rerank', {
                    model: 'rerank-local',
                    query: 'q',
                    documents: ['a'],
                    top_n: 2
                })
            ).status
        ).toBe(400)
        expect(
            (
                await call('POST', '/v1/embeddings', {
                    model: 'embedding-local',
                    input: 'x'.repeat(1_100_000)
                })
            ).status
        ).toBe(413)
    })

    it('缺模型返回 503，拒绝空白输入与 base64 encoding', async () => {
        const unavailable: ModelApiEngines = { ...engines, embeddingReady: () => false }
        expect(
            (
                await call(
                    'POST',
                    '/v1/embeddings',
                    { model: 'embedding-local', input: 'text' },
                    undefined,
                    unavailable
                )
            ).status
        ).toBe(503)
        expect(
            (await call('POST', '/v1/embeddings', { model: 'embedding-local', input: '   ' }))
                .status
        ).toBe(400)
        expect(
            (
                await call('POST', '/v1/embeddings', {
                    model: 'embedding-local',
                    input: 'text',
                    encoding_format: 'base64'
                })
            ).status
        ).toBe(400)
        const rerankUnavailable: ModelApiEngines = { ...engines, rerankReady: () => false }
        expect(
            (
                await call(
                    'POST',
                    '/v1/rerank',
                    {
                        model: 'rerank-local',
                        query: 'q',
                        documents: ['doc']
                    },
                    undefined,
                    rerankUnavailable
                )
            ).status
        ).toBe(503)
    })

    it('malformed JSON 和非有限引擎分数返回 400 / 503', async () => {
        const malformed = await call('POST', '/v1/embeddings', 'not-json')
        expect(malformed.status).toBe(400)
        const invalidScores: ModelApiEngines = {
            ...engines,
            rerank: async () => ({ scores: [Number.NaN] })
        }
        const result = await call(
            'POST',
            '/v1/rerank',
            {
                model: 'rerank-local',
                query: 'q',
                documents: ['doc']
            },
            undefined,
            invalidScores
        )
        expect(result.status).toBe(503)
    })

    it('支持 CORS 预检', async () => {
        const result = await call('OPTIONS', '/v1/embeddings', undefined, 'http://127.0.0.1:5173')
        expect(result.status).toBe(204)
        expect(result.headers['access-control-allow-methods']).toContain('GET, POST, OPTIONS')
    })
})
