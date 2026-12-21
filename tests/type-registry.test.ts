/**
 * 插件类型注册表测试
 *
 * 覆盖：注册 / 查重 / 未注册拒绝 / 入口函数契约校验 / 内置类型预注册 / 排序。
 */

import { describe, expect, it } from 'vitest'
import './helpers/flow-test-env'
import {
    PluginTypeRegistry,
    pluginTypeRegistry,
    registerBuiltinPluginTypes
} from '../src/main/plugins/type-registry'
import type { FlowPlugin } from '../src/main/plugins/types'

/** 构造最小插件 */
function pluginWith(type: string | undefined, entry: Record<string, unknown>): FlowPlugin {
    return {
        key: 'test.plugin',
        name: '测试',
        version: '1.0.0',
        description: '',
        type,
        ...(entry as object)
    } as FlowPlugin
}

describe('PluginTypeRegistry', () => {
    it('注册后可查询 / 列出', () => {
        const registry = new PluginTypeRegistry()
        registry.register({
            id: 'demo',
            label: '演示',
            category: 'embedded',
            description: '演示类型',
            entryFn: 'run',
            paramsMode: 'config-only',
            presentKinds: ['json']
        })
        expect(registry.has('demo')).toBe(true)
        expect(registry.get('demo')?.label).toBe('演示')
        expect(registry.require('demo').entryFn).toBe('run')
        expect(registry.list().some((def) => def.id === 'demo')).toBe(true)
    })

    it('重复注册同一类型被拒绝', () => {
        const registry = new PluginTypeRegistry()
        registry.register({
            id: 'demo',
            label: '演示',
            category: 'embedded',
            description: '演示类型',
            entryFn: 'run',
            paramsMode: 'config-only',
            presentKinds: ['json']
        })
        expect(() =>
            registry.register({
                id: 'demo',
                label: '重复',
                category: 'embedded',
                description: '重复',
                entryFn: 'run',
                paramsMode: 'config-only',
                presentKinds: ['json']
            })
        ).toThrow('重复注册')
    })

    it('缺入口函数声明的类型被拒绝', () => {
        const registry = new PluginTypeRegistry()
        expect(() =>
            registry.register({
                id: 'bad',
                label: '坏',
                category: 'embedded',
                description: '',
                entryFn: '',
                paramsMode: 'config-only',
                presentKinds: ['json']
            })
        ).toThrow('缺少入口函数声明')
    })

    it('require 未注册类型抛错', () => {
        const registry = new PluginTypeRegistry()
        expect(() => registry.require('missing')).toThrow('未注册')
    })

    it('validateEntryFn 校验类型注册与入口函数', () => {
        const registry = new PluginTypeRegistry()
        registry.register({
            id: 'demo',
            label: '演示',
            category: 'embedded',
            description: '',
            entryFn: 'run',
            paramsMode: 'config-only',
            presentKinds: ['json']
        })
        expect(registry.validateEntryFn(pluginWith('demo', { run: () => ({ ok: true }) }))).toBe(
            null
        )
        // 缺入口函数
        expect(registry.validateEntryFn(pluginWith('demo', {}))).toContain('缺少 run 函数')
        // 未注册类型
        expect(
            registry.validateEntryFn(pluginWith('ghost', { run: () => ({ ok: true }) }))
        ).toContain('未注册')
    })

    it('list 按 order 排序（未设置 order 排最后）', () => {
        const registry = new PluginTypeRegistry()
        registry.register({
            id: 'b',
            label: 'B',
            category: 'embedded',
            description: '',
            entryFn: 'run',
            paramsMode: 'config-only',
            presentKinds: ['json'],
            order: 2
        })
        registry.register({
            id: 'a',
            label: 'A',
            category: 'embedded',
            description: '',
            entryFn: 'run',
            paramsMode: 'config-only',
            presentKinds: ['json'],
            order: 1
        })
        registry.register({
            id: 'c',
            label: 'C',
            category: 'embedded',
            description: '',
            entryFn: 'run',
            paramsMode: 'config-only',
            presentKinds: ['json']
        })
        expect(registry.list().map((def) => def.id)).toEqual(['a', 'b', 'c'])
    })
})

describe('内置类型预注册', () => {
    it('全局注册表只有 flow / embed 两类', () => {
        expect(registerBuiltinPluginTypes).toBeTypeOf('function')
        expect(pluginTypeRegistry.list().map((def) => def.id)).toEqual(['flow', 'embed'])
        expect(pluginTypeRegistry.has('flow')).toBe(true)
        expect(pluginTypeRegistry.has('embed')).toBe(true)
        // 已移除的类型不再注册
        for (const removed of ['operation', 'schedule', 'task-hook', 'trigger']) {
            expect(pluginTypeRegistry.has(removed)).toBe(false)
        }
        expect(pluginTypeRegistry.get('flow')?.entryFn).toBe('handle')
        expect(pluginTypeRegistry.get('embed')?.entryFn).toBe('invoke')
    })
})
