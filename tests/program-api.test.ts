/**
 * 插件程序能力面（Program API）测试
 *
 * 覆盖：api.call 动态代理注册表（含 schema 校验复用、错误归一化）、
 * file 能力的路径越界 / 读写 / 移动 / 复制 / 删除全链路（原 capabilities 测试迁移）。
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import './helpers/flow-test-env'
import { defineApi } from '../src/main/api/registry'
import { buildContext, type CapabilityDeps } from '../src/main/plugins/capabilities'
import { RunContext } from '../src/main/flow/run-context'
import type { FlowPlugin } from '../src/main/plugins/types'

/** 测试运行数据袋 */
function makeRun(): RunContext {
    return new RunContext({
        instanceId: 1,
        input: {},
        abortSignal: new AbortController().signal,
        writeLog: () => undefined
    })
}

/** 测试依赖 */
function makeDeps(): CapabilityDeps {
    return {
        getFileRoot: () => process.cwd()
    }
}

/** 构造最小插件 */
function pluginWith(
    requires: FlowPlugin['requires'],
    permissions?: FlowPlugin['permissions']
): FlowPlugin {
    return {
        key: 'test.plugin',
        name: '测试',
        version: '1.0.0',
        description: '',
        requires,
        permissions,
        handle: () => ({ ok: true as const })
    }
}

/** 测试专用业务接口（全局注册表，仅测试进程内可见） */
defineApi({
    channel: 'test.echo',
    httpMethod: 'POST',
    httpPath: '/api/test/echo',
    schema: { message: { type: 'string', required: true } },
    handler: (request) => ({
        message: (request.body as { message: string }).message,
        params: request.params
    })
})

describe('api 业务接口代理', () => {
    it('call 直通注册表 handler 并返回结果', async () => {
        const ctx = buildContext(pluginWith(['log']), makeRun(), makeDeps())
        const result = await ctx.api.call('test.echo', { body: { message: '你好' } })
        expect(result).toEqual({ message: '你好', params: {} })
    })

    it('call 复用接口声明的 schema 校验（缺必填被拦截）', async () => {
        const ctx = buildContext(pluginWith(['log']), makeRun(), makeDeps())
        await expect(ctx.api.call('test.echo', { body: {} })).rejects.toThrow('入参校验失败')
    })

    it('call 未知接口抛插件错误（携带频道）', async () => {
        const ctx = buildContext(pluginWith(['log']), makeRun(), makeDeps())
        await expect(ctx.api.call('test.missing', {})).rejects.toThrow('程序接口不存在')
    })

    it('call 接口抛出异常时归一化为插件错误', async () => {
        defineApi({
            channel: 'test.boom',
            httpMethod: 'GET',
            httpPath: '/api/test/boom',
            handler: () => {
                throw new Error('内部炸了')
            }
        })
        const ctx = buildContext(pluginWith(['log']), makeRun(), makeDeps())
        await expect(ctx.api.call('test.boom', {})).rejects.toThrow('调用失败')
    })

    it('ns 命名空间便捷调用等价于 call', async () => {
        const ctx = buildContext(pluginWith(['log']), makeRun(), makeDeps())
        const result = await ctx.api.ns('test').echo({ body: { message: '命名空间' } })
        expect(result).toEqual({ message: '命名空间', params: {} })
    })

    it('listChannels 返回注册表接口清单', () => {
        const ctx = buildContext(pluginWith(['log']), makeRun(), makeDeps())
        const channels = ctx.api.listChannels()
        expect(channels.some((item) => item.channel === 'test.echo')).toBe(true)
        // 动态注册的接口对插件自动可见（程序新能力 = 插件新能力）
        expect(channels.some((item) => item.channel === 'test.boom')).toBe(true)
    })
})

describe('file 能力（路径防护）', () => {
    it('拒绝越界路径', () => {
        const ctx = buildContext(pluginWith(['file']), makeRun(), makeDeps())
        expect(() => ctx.file?.readText('../../../etc/passwd')).toThrow('路径越界')
        expect(() => ctx.file?.exists('../../../etc/passwd')).toThrow('路径越界')
    })

    it('可创建目录（多级路径自动创建）', () => {
        const root = mkdtempSync(join(tmpdir(), 'corex-file-'))
        try {
            const ctx = buildContext(pluginWith(['file']), makeRun(), {
                getFileRoot: () => root
            })
            ctx.file?.mkdir('a/b/c')
            expect(existsSync(join(root, 'a/b/c'))).toBe(true)
            expect(statSync(join(root, 'a/b/c')).isDirectory()).toBe(true)
        } finally {
            rmSync(root, { recursive: true, force: true })
        }
    })

    it('可复制文件，目标父目录自动创建', () => {
        const root = mkdtempSync(join(tmpdir(), 'corex-file-'))
        try {
            const ctx = buildContext(pluginWith(['file']), makeRun(), {
                getFileRoot: () => root
            })
            ctx.file?.mkdir('src')
            ctx.file?.writeText('src/a.txt', '副本内容')
            ctx.file?.copy('src/a.txt', 'dst/b.txt')
            expect(readFileSync(join(root, 'dst/b.txt'), 'utf-8')).toBe('副本内容')
        } finally {
            rmSync(root, { recursive: true, force: true })
        }
    })

    it('可递归复制目录', () => {
        const root = mkdtempSync(join(tmpdir(), 'corex-file-'))
        try {
            const ctx = buildContext(pluginWith(['file']), makeRun(), {
                getFileRoot: () => root
            })
            ctx.file?.mkdir('src/sub')
            ctx.file?.writeText('src/sub/1.txt', '一')
            ctx.file?.writeText('src/sub/2.txt', '二')
            ctx.file?.copy('src', 'dst')
            expect(existsSync(join(root, 'dst/sub/1.txt'))).toBe(true)
            expect(existsSync(join(root, 'dst/sub/2.txt'))).toBe(true)
        } finally {
            rmSync(root, { recursive: true, force: true })
        }
    })

    it('复制不存在的源路径时抛错', () => {
        const root = mkdtempSync(join(tmpdir(), 'corex-file-'))
        try {
            const ctx = buildContext(pluginWith(['file']), makeRun(), {
                getFileRoot: () => root
            })
            expect(() => ctx.file?.copy('missing/x', 'dst/x')).toThrow('源路径不存在')
        } finally {
            rmSync(root, { recursive: true, force: true })
        }
    })

    it('可移动文件到新目标（目标父目录自动创建）', () => {
        const root = mkdtempSync(join(tmpdir(), 'corex-file-'))
        try {
            const ctx = buildContext(pluginWith(['file']), makeRun(), {
                getFileRoot: () => root
            })
            ctx.file?.mkdir('src')
            ctx.file?.writeText('src/a.txt', '移动内容')
            ctx.file?.move('src/a.txt', 'dst/a.txt')
            expect(readFileSync(join(root, 'dst/a.txt'), 'utf-8')).toBe('移动内容')
            expect(existsSync(join(root, 'src/a.txt'))).toBe(false)
        } finally {
            rmSync(root, { recursive: true, force: true })
        }
    })

    it('移动目录，目标已存在时替换旧目标', () => {
        const root = mkdtempSync(join(tmpdir(), 'corex-file-'))
        try {
            const ctx = buildContext(pluginWith(['file']), makeRun(), {
                getFileRoot: () => root
            })
            ctx.file?.mkdir('src')
            ctx.file?.writeText('src/new.txt', '新内容')
            ctx.file?.mkdir('dst')
            ctx.file?.writeText('dst/old.txt', '旧内容')
            ctx.file?.move('src', 'dst')
            expect(existsSync(join(root, 'src'))).toBe(false)
            expect(readFileSync(join(root, 'dst/new.txt'), 'utf-8')).toBe('新内容')
            expect(existsSync(join(root, 'dst/old.txt'))).toBe(false)
        } finally {
            rmSync(root, { recursive: true, force: true })
        }
    })

    it('拒绝目标路径与源路径相同或互相包含', () => {
        const root = mkdtempSync(join(tmpdir(), 'corex-file-'))
        try {
            const ctx = buildContext(pluginWith(['file']), makeRun(), {
                getFileRoot: () => root
            })
            ctx.file?.mkdir('src')
            expect(() => ctx.file?.move('src', 'src')).toThrow('相同或互相包含')
            expect(() => ctx.file?.move('src', 'src/sub')).toThrow('相同或互相包含')
        } finally {
            rmSync(root, { recursive: true, force: true })
        }
    })

    it('remove 删除文件与目录', () => {
        const root = mkdtempSync(join(tmpdir(), 'corex-file-'))
        try {
            // remove 需 fs:delete 权限，requires 映射不含，显式声明
            const ctx = buildContext(
                pluginWith(['file'], ['fs:read', 'fs:write', 'fs:delete']),
                makeRun(),
                {
                    getFileRoot: () => root
                }
            )
            ctx.file?.writeText('gone.txt', 'x')
            ctx.file?.mkdir('dir')
            ctx.file?.remove('gone.txt')
            ctx.file?.remove('dir')
            expect(ctx.file?.exists('gone.txt')).toBe(false)
            expect(ctx.file?.exists('dir')).toBe(false)
        } finally {
            rmSync(root, { recursive: true, force: true })
        }
    })
})
