/**
 * 插件工具注入 MCP（宿主侧）测试
 *
 * 覆盖：工具目录 → 统一工具定义（名称前缀 / JSON Schema→zod）、
 * 开关过滤、执行转发（mcpCall）、非法工具名跳过、开关持久化。
 */

import { beforeEach, describe, expect, it } from 'vitest'
import './helpers/flow-test-env'
import {
    attachPluginManager,
    getPluginToolDefs,
    isPluginToolsEnabled,
    refreshPluginToolDefs,
    setPluginToolsEnabled,
    setPluginToolsStateStore
} from '../src/main/mcp/plugin-tools'
import type { PluginManager } from '../src/main/plugins/plugin-manager'

/** 内存态开关存储（避免测试写 data 目录） */
let state: Record<string, boolean> = {}

/** 插件目录样例（含一个合法工具与一个非法名工具） */
const CATALOG = [
    {
        name: 'query',
        title: '执行 SQL（测试环境数据库）',
        description: '在测试环境执行 SQL',
        inputSchema: {
            type: 'object',
            properties: {
                sql: { type: 'string', description: 'SQL 文本' },
                database: { type: 'string', enum: ['inventory', 'orders'] },
                pageSize: { type: 'integer', minimum: 1, maximum: 1000 }
            },
            required: ['sql']
        }
    },
    { name: 'Bad Name', description: '名字非法应被跳过' }
]

interface Call {
    key: string
    payload: { action: string; payload: Record<string, unknown> }
}

/**
 * 构造假插件管理器
 *
 * @param calls 记录调用
 * @returns 假管理器
 */
function makeManager(calls: Call[]): PluginManager {
    return {
        allPlugins: () => [{ key: 'builtin.demo-sql', type: 'embed' }],
        isEnabled: () => true,
        invokePage: async (
            key: string,
            payload: { action: string; payload: Record<string, unknown> }
        ) => {
            calls.push({ key, payload })
            if (payload.action === 'mcpTools') {
                return { ok: true, data: { tools: CATALOG } }
            }
            if (payload.action === 'mcpCall') {
                return {
                    ok: true,
                    data: { text: '执行完成', arguments: payload.payload.arguments }
                }
            }
            return { ok: false, error: `unsupported ${payload.action}` }
        }
    } as unknown as PluginManager
}

beforeEach(() => {
    state = {}
    setPluginToolsStateStore({
        read: () => ({ ...state }),
        write: (next) => {
            state = { ...next }
        }
    })
})

describe('插件工具注入 MCP', () => {
    it('关闭时不会拉取目录', async () => {
        const calls: Call[] = []
        attachPluginManager(makeManager(calls))
        expect(await refreshPluginToolDefs()).toBe(0)
        expect(calls).toHaveLength(0)
        expect(getPluginToolDefs()).toHaveLength(0)
    })

    it('开启后生成带前缀的工具定义，非法名跳过', async () => {
        const calls: Call[] = []
        attachPluginManager(makeManager(calls))
        setPluginToolsEnabled('builtin.demo-sql', true)
        expect(isPluginToolsEnabled('builtin.demo-sql')).toBe(true)
        expect(state['builtin.demo-sql']).toBe(true)

        const count = await refreshPluginToolDefs()
        expect(count).toBe(1)
        const defs = getPluginToolDefs()
        expect(defs.map((item) => item.name)).toEqual(['demosql_query'])
        expect(defs[0].title).toBe('执行 SQL（测试环境数据库）')
        expect(defs[0].category).toContain('builtin.demo-sql')
    })

    it('入参按插件声明的 JSON Schema 校验', async () => {
        attachPluginManager(makeManager([]))
        setPluginToolsEnabled('builtin.demo-sql', true)
        await refreshPluginToolDefs()
        const schema = getPluginToolDefs()[0].inputSchema

        expect(() => schema.parse({ sql: 'select 1 from dual' })).not.toThrow()
        expect(schema.safeParse({ database: 'inventory' }).success).toBe(false)
        expect(schema.safeParse({ sql: 'x', database: 'other' }).success).toBe(false)
        expect(schema.safeParse({ sql: 'x', pageSize: 0 }).success).toBe(false)
        expect(schema.safeParse({ sql: 'x', pageSize: 100 }).success).toBe(true)
    })

    it('执行转发到插件 mcpCall，并优先使用 text 回显', async () => {
        const calls: Call[] = []
        attachPluginManager(makeManager(calls))
        setPluginToolsEnabled('builtin.demo-sql', true)
        await refreshPluginToolDefs()
        const def = getPluginToolDefs()[0]

        const output = await def.execute({ sql: 'select 1 from dual' }, {})
        expect(calls.at(-1)?.payload).toEqual({
            action: 'mcpCall',
            payload: { name: 'query', arguments: { sql: 'select 1 from dual' } }
        })
        expect(def.format?.(output)).toBe('执行完成')
    })

    it('执行失败时抛出插件的错误信息', async () => {
        const manager = {
            allPlugins: () => [{ key: 'builtin.demo-sql', type: 'embed' }],
            isEnabled: () => true,
            invokePage: async (_key: string, payload: { action: string }) =>
                payload.action === 'mcpTools'
                    ? { ok: true, data: { tools: CATALOG } }
                    : { ok: false, error: 'SQL 不能为空' }
        } as unknown as PluginManager
        attachPluginManager(manager)
        setPluginToolsEnabled('builtin.demo-sql', true)
        await refreshPluginToolDefs()

        await expect(getPluginToolDefs()[0].execute({}, {})).rejects.toThrow('SQL 不能为空')
    })

    it('关闭开关后刷新即移除工具', async () => {
        attachPluginManager(makeManager([]))
        setPluginToolsEnabled('builtin.demo-sql', true)
        await refreshPluginToolDefs()
        expect(getPluginToolDefs()).toHaveLength(1)

        setPluginToolsEnabled('builtin.demo-sql', false)
        await refreshPluginToolDefs()
        expect(getPluginToolDefs()).toHaveLength(0)
        expect(state['builtin.demo-sql']).toBe(false)
    })
})
