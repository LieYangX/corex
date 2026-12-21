/**
 * MCP 无状态传输测试
 *
 * 回归重点：应用重启后客户端手里残留的 Mcp-Session-Id 不应导致请求失败——
 * 服务端忽略该头，照常返回结果（历史故障：返回 404「会话不存在或已过期」，
 * 且多数客户端不会重新 initialize，于是永久失败）。
 */

import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { handleStatelessMcpRequest } from '../src/main/mcp/stateless'

/** 测试用 MCP 服务器工厂（echo 工具 + 一个固定资源） */
function createTestMcpServer(): McpServer {
    const server = new McpServer({ name: 'probe', version: '1.0.0' })
    server.registerTool(
        'echo',
        { description: '回显输入文本', inputSchema: { text: z.string() } },
        async ({ text }) => ({ content: [{ type: 'text', text }] })
    )
    return server
}

/** 测试服务地址 */
let baseUrl = ''
/** 测试 HTTP 服务器 */
let httpServer: Server | null = null

/**
 * 发送 JSON-RPC 请求并返回状态码 / 响应头 / 正文
 *
 * @param body JSON-RPC 消息
 * @param headers 附加请求头（如残留会话 id）
 * @returns 响应
 */
async function postJson(
    body: unknown,
    headers: Record<string, string> = {}
): Promise<{ status: number; headers: Headers; text: string }> {
    const response = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            ...headers
        },
        body: JSON.stringify(body)
    })
    return { status: response.status, headers: response.headers, text: await response.text() }
}

/**
 * 从响应正文解析 JSON-RPC 消息（兼容 SSE 与纯 JSON 两种响应）
 *
 * @param text 响应正文
 * @returns JSON-RPC 消息
 */
function parseMessage(text: string): Record<string, unknown> {
    const payloads = text
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .filter((line) => line.length > 0)
    const raw = payloads.length > 0 ? payloads[0] : text.trim()
    return JSON.parse(raw) as Record<string, unknown>
}

beforeAll(async () => {
    httpServer = createServer((req, res) => {
        void (async () => {
            const chunks: Buffer[] = []
            for await (const chunk of req) {
                chunks.push(chunk as Buffer)
            }
            const raw = Buffer.concat(chunks).toString('utf-8').trim()
            const body = raw ? JSON.parse(raw) : undefined
            await handleStatelessMcpRequest(createTestMcpServer, req, res, body)
        })()
    })
    await new Promise<void>((resolve) => {
        httpServer!.listen(0, '127.0.0.1', resolve)
    })
    const address = httpServer.address() as AddressInfo
    baseUrl = `http://127.0.0.1:${address.port}`
})

afterAll(async () => {
    await new Promise<void>((resolve) => {
        if (!httpServer) {
            resolve()
            return
        }
        httpServer.close(() => resolve())
    })
})

describe('MCP 无状态传输', () => {
    it('initialize 成功且不返回会话 id', async () => {
        const response = await postJson({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
                protocolVersion: '2025-06-18',
                capabilities: {},
                clientInfo: { name: 'probe', version: '1.0.0' }
            }
        })
        expect(response.status).toBe(200)
        expect(response.headers.get('mcp-session-id')).toBeNull()
        const message = parseMessage(response.text)
        expect((message.result as { serverInfo: { name: string } }).serverInfo.name).toBe('probe')
    })

    it('携带残留会话 id 的 tools/list 照常返回（不报会话过期）', async () => {
        const response = await postJson(
            { jsonrpc: '2.0', id: 2, method: 'tools/list' },
            { 'mcp-session-id': '00000000-0000-0000-0000-000000000000' }
        )
        expect(response.status).toBe(200)
        expect(response.text).not.toContain('会话')
        const message = parseMessage(response.text)
        const tools = (message.result as { tools: Array<{ name: string }> }).tools
        expect(tools.map((tool) => tool.name)).toContain('echo')
    })

    it('携带残留会话 id 的 tools/call 正常执行', async () => {
        const response = await postJson(
            {
                jsonrpc: '2.0',
                id: 3,
                method: 'tools/call',
                params: { name: 'echo', arguments: { text: 'hello' } }
            },
            { 'mcp-session-id': 'stale-session-from-previous-run' }
        )
        expect(response.status).toBe(200)
        const message = parseMessage(response.text)
        const content = (message.result as { content: Array<{ text: string }> }).content
        expect(content[0].text).toBe('hello')
    })

    it('并发请求各自独立成功（每请求独立 transport）', async () => {
        const calls = Array.from({ length: 5 }, (_item, index) =>
            postJson(
                {
                    jsonrpc: '2.0',
                    id: 100 + index,
                    method: 'tools/call',
                    params: { name: 'echo', arguments: { text: `n-${index}` } }
                },
                { 'mcp-session-id': 'same-stale-id' }
            )
        )
        const responses = await Promise.all(calls)
        for (const [index, response] of responses.entries()) {
            expect(response.status).toBe(200)
            const message = parseMessage(response.text)
            const content = (message.result as { content: Array<{ text: string }> }).content
            expect(content[0].text).toBe(`n-${index}`)
        }
    })

    it('GET 返回 405 并声明只接受 POST', async () => {
        const response = await fetch(`${baseUrl}/mcp`, {
            method: 'GET',
            headers: { accept: 'text/event-stream' }
        })
        expect(response.status).toBe(405)
        expect(response.headers.get('allow')).toBe('POST')
        await response.text()
    })
})
