/**
 * 模板参数解析测试
 *
 * 覆盖：input / context / node / flow / run 路径、数组与对象递归、
 * 无法解析占位符保持原样。
 */

import { describe, expect, it } from 'vitest'
import { resolveTemplates } from '../src/main/flow/templates'
import { RunContext } from '../src/main/flow/run-context'
import type { TemplateScope } from '../src/main/flow/templates'

/** 组装测试作用域 */
function makeScope(extra?: Partial<TemplateScope>): TemplateScope {
    const context = new RunContext({
        instanceId: 7,
        input: { email: 'a@b.com' },
        abortSignal: new AbortController().signal,
        writeLog: () => undefined
    })
    context.set('total', 42)
    context.set('bag', { nested: { value: '深' } })
    return {
        input: context.input,
        context,
        node: { key: 'n1', name: '节点一', type: 'normal' },
        flow: { id: 3, name: '测试流程', versionNo: 2 },
        ...extra
    }
}

describe('模板参数解析', () => {
    it('解析 input / context / node / flow / run 路径', () => {
        const scope = makeScope()
        expect(resolveTemplates('{{input.email}}', scope)).toBe('a@b.com')
        expect(resolveTemplates('{{context.total}}', scope)).toBe('42')
        expect(resolveTemplates('{{node.name}}', scope)).toBe('节点一')
        expect(resolveTemplates('{{flow.name}}', scope)).toBe('测试流程')
        expect(resolveTemplates('{{run.id}}', scope)).toBe('7')
    })

    it('支持嵌套路径与对象输出', () => {
        const scope = makeScope()
        expect(resolveTemplates('{{context.bag.nested.value}}', scope)).toBe('深')
        // 对象类型序列化为 JSON
        expect(resolveTemplates('{{context.bag}}', scope)).toBe('{"nested":{"value":"深"}}')
    })

    it('递归解析数组与对象结构', () => {
        const scope = makeScope()
        const resolved = resolveTemplates(
            { list: ['{{node.name}}'], map: { key: '{{flow.versionNo}}' } },
            scope
        )
        expect(resolved).toEqual({ list: ['节点一'], map: { key: '2' } })
    })

    it('无法解析的占位符保持原样', () => {
        const scope = makeScope()
        expect(resolveTemplates('{{input.missing}} 与 {{unknown.path}}', scope)).toBe(
            '{{input.missing}} 与 {{unknown.path}}'
        )
    })

    it('解析动态时间变量 now.date / now.datetime', () => {
        const scope = makeScope()
        const before = new Date()
        const date = resolveTemplates('{{now.date}}', scope) as string
        const datetime = resolveTemplates('{{now.datetime}}', scope) as string
        const after = new Date()
        // 日期为 YYYY-MM-DD，且落在解析时刻当天
        expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
        // 日期时间形如 2026-08-24 15:20:00，且落在解析时刻前后区间内
        expect(datetime).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
        // 解析结果能转换回合法时间且与当前时刻一致
        const parsed = new Date(datetime.replace(' ', 'T'))
        expect(parsed.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1000)
        expect(parsed.getTime()).toBeLessThanOrEqual(after.getTime() + 1000)
    })

    it('动态时间变量可嵌套在数组与对象中', () => {
        const scope = makeScope()
        const resolved = resolveTemplates(
            { path: 'backup/{{now.date}}', logs: ['{{now.datetime}}'] },
            scope
        )
        expect(resolved.path).toMatch(/^backup\/\d{4}-\d{2}-\d{2}$/)
        expect(resolved.logs[0]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
    })

    it('非字符串原始值原样返回', () => {
        const scope = makeScope()
        expect(resolveTemplates(42, scope)).toBe(42)
        expect(resolveTemplates(null, scope)).toBe(null)
        expect(resolveTemplates(true, scope)).toBe(true)
    })
})
