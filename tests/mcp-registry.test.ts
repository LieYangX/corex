/**
 * MCP 统一装配测试（统一工具定义层 → MCP 服务）
 *
 * 验证：工具定义（zod/v4 schema）经 registerSharedTools 注册到 McpServer 后，
 * SDK 能正确序列化 JSON Schema 并通过 tools/list 暴露；agent_only 工具不进 MCP；
 * 工具执行走统一 format 渲染文本。
 */

import { describe, expect, it, vi } from 'vitest'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { ALL_TOOLS, MCP_TOOLS, resolveMcpTools } from '../src/main/tools'
import { registerSharedTools } from '../src/main/mcp/registry'

// mock electron：registerSharedTools 仅注册不执行，工具定义不含 electron 顶层依赖
vi.mock('electron', () => ({
    app: { isPackaged: false, getAppPath: () => '' }
}))

/**
 * 建立内存 MCP 会话（client ↔ server 直接连通）
 *
 * @param allowEvaluate 是否允许执行页面 JS（决定 browser_evaluate 是否注册）
 * @returns 已连通的 server 与 client
 */
async function createLinkedServer(
    allowEvaluate = false
): Promise<{ server: McpServer; client: Client }> {
    const server = new McpServer({ name: 'corex-test', version: '1.0.0' })
    registerSharedTools(server, { allowEvaluate })
    const client = new Client({ name: 'test-client', version: '1.0.0' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)])
    return { server, client }
}

describe('统一工具定义层 → MCP 装配', () => {
    it('工具名唯一，全部工具都对外暴露（不再有内置智能体专用工具）', () => {
        const names = ALL_TOOLS.map((tool) => tool.name)
        expect(new Set(names).size).toBe(names.length)
        expect(MCP_TOOLS.length).toBeGreaterThan(0)
        // 内置智能体已移除：其专用工具（run_command / fs_edit / plan_* / skill_*）不再存在
        expect(names.some((name) => name === 'run_command')).toBe(false)
        expect(names.some((name) => name === 'plan_add')).toBe(false)
        // 文件工具随智能体一起下线（外部 AI 不直接读写本地文件）
        expect(names.some((name) => name === 'fs_read')).toBe(false)
        expect(names.some((name) => name === 'fs_write')).toBe(false)
        // 保留的对外能力：知识库 / 记忆 / 任务 / 待办 / 浏览器
        expect(names.some((name) => name === 'kb_search')).toBe(true)
        expect(names.some((name) => name === 'mem_recall')).toBe(true)
        expect(names.some((name) => name === 'todo_list')).toBe(true)
        expect(names.some((name) => name === 'browser_open')).toBe(true)
        expect(names.some((name) => name === 'browser_click')).toBe(true)
    })

    it('注册后 tools/list 能序列化全部共享工具（zod/v4 schema 兼容 SDK）', async () => {
        const { client } = await createLinkedServer()
        try {
            const { tools } = await client.listTools()
            // 未允许执行 JS：browser_evaluate 不注册
            const expected = resolveMcpTools(false)
            expect(expected.some((tool) => tool.name === 'browser_evaluate')).toBe(false)
            expect(tools.length).toBe(expected.length)
            const names = new Set(tools.map((tool) => tool.name))
            for (const def of expected) {
                expect(names.has(def.name)).toBe(true)
                // JSON Schema 可序列化（含 inputSchema 非 undefined）
                const listed = tools.find((tool) => tool.name === def.name)
                expect(listed?.inputSchema).toBeDefined()
            }
        } finally {
            await client.close().catch(() => undefined)
        }
    })

    it('允许执行 JS 时 browser_evaluate 注册暴露', async () => {
        const { client } = await createLinkedServer(true)
        try {
            const { tools } = await client.listTools()
            expect(tools.length).toBe(MCP_TOOLS.length)
            expect(tools.some((tool) => tool.name === 'browser_evaluate')).toBe(true)
        } finally {
            await client.close().catch(() => undefined)
        }
    })

    it('tools/call 执行共享工具（kb_stats 无副作用）并返回文本', async () => {
        const { client } = await createLinkedServer()
        try {
            const result = await client.callTool({ name: 'kb_stats', arguments: {} })
            const text = result.content
                .filter((part) => part.type === 'text')
                .map((part) => (part as { text?: string }).text ?? '')
                .join('\n')
            // 统一 format 渲染人读文本（结构化 JSON 或统计文案均可）
            expect(text.length).toBeGreaterThan(0)
        } finally {
            await client.close().catch(() => undefined)
        }
    }, 20000) // kb_stats 会扫描真实文件根目录（文件数随机器而异），并发跑全量用例时给足预算
})
