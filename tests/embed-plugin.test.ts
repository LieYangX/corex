/**
 * 内嵌插件体系测试
 *
 * 覆盖：注册校验（embed 需要 invoke）/ 页面动作 invokePage 与 paramsSchema 校验 /
 * 固定配置读写（任意类型可持有）/ 页面生命周期回调 /
 * 页面桥接能力的权限门控（storage / config）。
 */

import { describe, expect, it } from 'vitest'
import './helpers/flow-test-env'
import { PluginManager, pluginManager } from '../src/main/plugins/plugin-manager'
import { getNativeDatabase } from '../src/main/database/drizzle'
import type { CapabilityDeps } from '../src/main/plugins/capabilities'
import type { FlowPlugin } from '../src/main/plugins/types'

/** 测试依赖（appDataPath 指向临时目录，避免依赖 electron） */
function makeDeps(): CapabilityDeps {
    return {
        getFileRoot: () => process.cwd(),
        appDataPath: process.cwd()
    }
}

/** 最小内嵌探针插件：invoke 原样返回动作与参数 */
const probePlugin: FlowPlugin = {
    key: 'test.probe',
    name: '探针',
    version: '1.0.0',
    apiVersion: 2,
    description: '',
    type: 'embed',
    requires: [],
    permissions: [],
    invoke: (request) => ({ ok: true, data: { action: request.action, ...request.payload } })
}

/** 构造最小流程插件（仅 handle） */
function flowOnlyPlugin(): FlowPlugin {
    return {
        key: 'test.flow-only',
        name: '仅流程',
        version: '1.0.0',
        apiVersion: 2,
        description: '',
        requires: [],
        handle: () => ({ ok: true as const })
    }
}

describe('内嵌插件注册校验', () => {
    it('embed 类型插件缺少 invoke 时拒绝注册', () => {
        const manager = new PluginManager(makeDeps())
        const bad: FlowPlugin = {
            key: 'test.bad-embed',
            name: '坏内嵌插件',
            version: '1.0.0',
            apiVersion: 2,
            description: '',
            type: 'embed',
            requires: [],
            handle: () => ({ ok: true as const })
        }
        expect(() => manager.register(bad, 'builtin')).toThrow('缺少 invoke 函数')
    })

    it('flow 类型插件缺少 handle 时拒绝注册', () => {
        const manager = new PluginManager(makeDeps())
        const bad: FlowPlugin = {
            key: 'test.bad-flow',
            name: '坏流程插件',
            version: '1.0.0',
            apiVersion: 2,
            description: '',
            requires: [],
            invoke: () => ({ ok: true as const })
        }
        expect(() => manager.register(bad, 'builtin')).toThrow('缺少 handle 函数')
    })

    it('既有 flow 插件未声明 type 时按 flow 处理', () => {
        const manager = new PluginManager(makeDeps())
        manager.register(flowOnlyPlugin(), 'builtin')
        expect(manager.list()[0]?.type).toBe('flow')
    })
})

describe('内嵌插件页面动作与配置', () => {
    it('invokePage 回传插件返回的 data', async () => {
        const manager = new PluginManager(makeDeps())
        manager.register(probePlugin, 'builtin')
        manager.syncDatabase()
        const result = await manager.invokePage('test.probe', {
            action: 'status',
            payload: { a: 1 }
        })
        expect(result.ok).toBe(true)
        expect(result.data).toEqual({ action: 'status', a: 1 })
    })

    it('invokePage 对流程插件返回失败', async () => {
        const manager = new PluginManager(makeDeps())
        manager.register(flowOnlyPlugin(), 'builtin')
        manager.syncDatabase()
        const result = await manager.invokePage('test.flow-only', { action: 'status', payload: {} })
        expect(result.ok).toBe(false)
        expect(result.error).toContain('不是内嵌插件')
    })

    it('action=run 时按 paramsSchema 校验参数（必填缺失时失败）', async () => {
        const manager = new PluginManager(makeDeps())
        manager.register(
            {
                ...probePlugin,
                key: 'test.with-params',
                paramsSchema: [{ key: 'branches', label: '源分支', type: 'string', required: true }]
            },
            'builtin'
        )
        manager.syncDatabase()
        const result = await manager.invokePage('test.with-params', { action: 'run', payload: {} })
        expect(result.ok).toBe(false)
        expect(result.error).toContain('源分支')
    })

    it('禁用插件调用页面动作返回失败', async () => {
        const manager = new PluginManager(makeDeps())
        manager.register(probePlugin, 'builtin')
        manager.syncDatabase()
        manager.disable('test.probe')
        const result = await manager.invokePage('test.probe', { action: 'status', payload: {} })
        expect(result.ok).toBe(false)
        expect(result.error).toContain('已禁用')
    })

    it('宿主不再提供插件固定配置（配置由插件页面自行保存）', () => {
        const manager = new PluginManager(makeDeps())
        manager.register(probePlugin, 'builtin')
        manager.syncDatabase()
        const summary = manager.list().find((item) => item.plugin_key === 'test.probe')
        expect(summary).toBeDefined()
        // 概要里不再透出 config / config_schema
        expect(Object.keys(summary ?? {})).not.toContain('config')
        expect(Object.keys(summary ?? {})).not.toContain('config_schema')
    })
})

describe('内嵌插件页面生命周期', () => {
    it('preparePage / releasePage 触发 onPageOpen / onPageClose', async () => {
        const calls: string[] = []
        const manager = new PluginManager(makeDeps())
        manager.register(
            {
                ...probePlugin,
                key: 'test.lifecycle',
                onPageOpen: () => {
                    calls.push('open')
                },
                onPageClose: () => {
                    calls.push('close')
                }
            },
            'builtin'
        )
        manager.syncDatabase()
        expect((await manager.preparePage('test.lifecycle')).ok).toBe(true)
        expect((await manager.releasePage('test.lifecycle')).ok).toBe(true)
        expect(calls).toEqual(['open', 'close'])
    })

    it('autoStart=false 的插件在首次打开页面时才启动后台服务', async () => {
        let activated = 0
        const manager = new PluginManager(makeDeps())
        manager.register(
            {
                ...probePlugin,
                key: 'test.lazy',
                autoStart: false,
                activate: async () => {
                    activated += 1
                    return { ok: true }
                }
            },
            'builtin'
        )
        manager.syncDatabase()
        expect(manager.list().find((item) => item.plugin_key === 'test.lazy')?.auto_start).toBe(
            false
        )
        expect(activated).toBe(0)
        await manager.preparePage('test.lazy')
        expect(activated).toBe(1)
        // 幂等：再次打开不重复启动
        await manager.preparePage('test.lazy')
        expect(activated).toBe(1)
    })

    it('同一插件被页签与独立窗口同时打开时，只有最后一处关闭才触发 onPageClose', async () => {
        const calls: string[] = []
        const manager = new PluginManager(makeDeps())
        manager.register(
            {
                ...probePlugin,
                key: 'test.shared-page',
                onPageOpen: () => {
                    calls.push('open')
                },
                onPageClose: () => {
                    calls.push('close')
                }
            },
            'builtin'
        )
        manager.syncDatabase()
        // 页签先打开，独立窗口再打开：onPageOpen 只触发一次
        await manager.preparePage('test.shared-page', 'tab')
        await manager.preparePage('test.shared-page', 'plugin-window')
        expect(calls).toEqual(['open'])
        // 关掉独立窗口时页签仍在使用，不应触发 onPageClose
        await manager.releasePage('test.shared-page', 'plugin-window')
        expect(calls).toEqual(['open'])
        // 页签也关闭后才释放页面
        await manager.releasePage('test.shared-page', 'tab')
        expect(calls).toEqual(['open', 'close'])
        // 重复释放同一持有者不重复触发（渲染进程崩溃后主进程兜底释放的兜底路径）
        await manager.releasePage('test.shared-page', 'tab')
        expect(calls).toEqual(['open', 'close'])
    })

    it('未实现 activate 的内嵌插件启动时视为无后台服务（成功）', async () => {
        const manager = new PluginManager(makeDeps())
        manager.register(
            { ...probePlugin, key: 'test.no-service', invoke: probePlugin.invoke },
            'builtin'
        )
        manager.syncDatabase()
        expect((await manager.activatePlugin('test.no-service')).ok).toBe(true)
    })
})

describe('内嵌插件页面桥接能力', () => {
    it('未授权 storage 时被拒绝，授权后可读写', async () => {
        const deniedManager = new PluginManager(makeDeps())
        deniedManager.register({ ...probePlugin, key: 'test.bridge', permissions: [] }, 'builtin')
        deniedManager.syncDatabase()

        const denied = await deniedManager.bridgeCall('test.bridge', 'storage.set', {
            key: 'k',
            value: 1
        })
        expect(denied.ok).toBe(false)
        expect(denied.error).toContain('storage')

        // 授予 storage 后可用（外部插件授权落库后能力面才挂载）
        const manager = new PluginManager(makeDeps())
        manager.register(
            { ...probePlugin, key: 'test.bridge-grant', permissions: ['storage'] },
            'builtin'
        )
        manager.syncDatabase()
        getNativeDatabase()
            .prepare('UPDATE plugins SET approved_permissions = ? WHERE plugin_key = ?')
            .run(JSON.stringify(['storage']), 'test.bridge-grant')
        const okSet = await manager.bridgeCall('test.bridge-grant', 'storage.set', {
            key: 'k',
            value: 1
        })
        expect(okSet.ok).toBe(true)
        const got = await manager.bridgeCall('test.bridge-grant', 'storage.get', { key: 'k' })
        expect(got).toEqual({ ok: true, data: 1 })
    })

    it('config 桥接已移除（插件设置走自己的存储）', async () => {
        const manager = new PluginManager(makeDeps())
        manager.register(probePlugin, 'builtin')
        manager.syncDatabase()
        const got = await manager.bridgeCall('test.probe', 'config.get', {})
        expect(got.ok).toBe(false)
        expect(got.error).toContain('未知桥接方法')
    })

    it('未授权 clipboard / dialog 时被拒绝', async () => {
        const manager = new PluginManager(makeDeps())
        manager.register(probePlugin, 'builtin')
        manager.syncDatabase()
        const clip = await manager.bridgeCall('test.probe', 'clipboard.readText', {})
        expect(clip.ok).toBe(false)
        expect(clip.error).toContain('clipboard')
        const dlg = await manager.bridgeCall('test.probe', 'dialog.pickFile', {})
        expect(dlg.ok).toBe(false)
        expect(dlg.error).toContain('dialog')
    })

    it('shell.openExternal 只放行 http / https 且需要 system 权限', async () => {
        const manager = new PluginManager(makeDeps())
        manager.register(probePlugin, 'builtin')
        manager.register(
            { ...probePlugin, key: 'test.system-grant', permissions: ['system'] },
            'builtin'
        )
        manager.syncDatabase()
        getNativeDatabase()
            .prepare('UPDATE plugins SET approved_permissions = ? WHERE plugin_key = ?')
            .run(JSON.stringify(['system']), 'test.system-grant')
        const bad = await manager.bridgeCall('test.system-grant', 'shell.openExternal', {
            url: 'file:///c:/windows/system32/calc.exe'
        })
        expect(bad.ok).toBe(false)
        expect(bad.error).toContain('http')

        // 未授权时即便链接合法也被拒绝
        const denied = await manager.bridgeCall('test.probe', 'shell.openExternal', {
            url: 'https://gitlab.example/group/repo'
        })
        expect(denied.ok).toBe(false)
        expect(denied.error).toContain('system')
    })

    it('未知桥接方法返回错误', async () => {
        const manager = new PluginManager(makeDeps())
        manager.register(probePlugin, 'builtin')
        manager.syncDatabase()
        const result = await manager.bridgeCall('test.probe', 'unknown.method', {})
        expect(result.ok).toBe(false)
        expect(result.error).toContain('未知桥接方法')
    })

    it('桥接禁止调用 plugin.* 自身接口', async () => {
        const manager = new PluginManager(makeDeps())
        manager.register(probePlugin, 'builtin')
        manager.syncDatabase()
        const result = await manager.bridgeCall('test.probe', 'api.call', {
            channel: 'plugin.list'
        })
        expect(result.ok).toBe(false)
        expect(result.error).toContain('plugin.*')
    })
})

describe('分发包插件清单', () => {
    it('内嵌插件即使标记为内置也按外部处理', () => {
        const manager = new PluginManager(makeDeps())
        manager.register(probePlugin, 'builtin')
        const summary = manager.list().find((item) => item.plugin_key === probePlugin.key)
        expect(summary).toMatchObject({ type: 'embed', source: 'external' })
    })

    it('分发包内置流程插件按声明全量授权（能力可用）', () => {
        // 分发包自动导入的内置（流程）插件不依赖导入确认：声明权限全部授权，能力面可用
        for (const key of ['builtin.mkdir', 'builtin.write-file']) {
            const summary = pluginManager.list().find((p) => p.plugin_key === key)
            expect(summary, `插件 ${key} 应已注册`).toBeDefined()
            for (const permission of summary?.permissions ?? []) {
                expect(
                    summary?.approved_permissions.includes(permission),
                    `插件 ${key} 的权限 ${permission} 应已授权`
                ).toBe(true)
            }
        }
        // 与导入确认的外部插件语义区分：分发包不依赖 db 授权记录
        expect(pluginManager.getApprovedPermissions('builtin.mkdir')).toContain('fs:write')
    })

    it('流程插件只声明节点参数，无插件级配置', () => {
        const summary = pluginManager.list().find((p) => p.plugin_key === 'builtin.mkdir')
        expect(summary).toBeDefined()
        expect(summary?.type).toBe('flow')
        expect(Object.keys(summary ?? {})).not.toContain('config_schema')
    })
})
