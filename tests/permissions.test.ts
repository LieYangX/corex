/**
 * 插件声明式权限体系测试
 *
 * 覆盖：权限元数据完整性、旧 requires 映射、未授权命名空间不挂载、
 * fs 方法级权限门控、db SQL 守卫（禁 DDL / 多语句 / 越权拒绝）。
 */

import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import Database, { type Database as DatabaseType } from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import './helpers/flow-test-env'
import { buildContext, type CapabilityDeps } from '../src/main/plugins/capabilities'
import { createDbApi } from '../src/main/plugins/program/db'
import { buildProgramCtx, resolveApproved, type ProgramDeps } from '../src/main/plugins/program'
import {
    mapRequiresToPermissions,
    PERMISSION_LIST,
    PERMISSION_KEYS
} from '../src/main/plugins/permissions'
import { RunContext } from '../src/main/flow/run-context'
import type { PluginPermission } from '@shared/types'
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
    options: { requires?: FlowPlugin['requires']; permissions?: FlowPlugin['permissions'] } = {}
): FlowPlugin {
    return {
        key: 'test.plugin',
        name: '测试',
        version: '1.0.0',
        description: '',
        requires: options.requires,
        permissions: options.permissions,
        handle: () => ({ ok: true as const })
    }
}

/** 构造最小 ProgramDeps（fs 场景用，db 占位） */
function makeProgramDeps(root: string): ProgramDeps {
    return {
        getFileRoot: () => root,
        db: {} as unknown as DatabaseType,
        getSettings: () => ({}) as never,
        appVersion: '0.0.0',
        platform: process.platform,
        arch: process.arch,
        isDev: false,
        appDataPath: '',
        userDataPath: '',
        fileRoot: root
    }
}

describe('权限元数据', () => {
    it('权限清单覆盖全部权限键且字段完整', () => {
        expect(PERMISSION_LIST.map((item) => item.id).sort()).toEqual([...PERMISSION_KEYS].sort())
        for (const item of PERMISSION_LIST) {
            expect(item.label.length).toBeGreaterThan(0)
            expect(['low', 'medium', 'high']).toContain(item.risk)
            expect(item.description.length).toBeGreaterThan(0)
        }
    })

    it('旧 requires 映射：file → fs:read + fs:write，log/run 不映射', () => {
        expect(mapRequiresToPermissions(['file'])).toEqual(['fs:read', 'fs:write'])
        expect(mapRequiresToPermissions(['log', 'run'])).toEqual([])
        expect(mapRequiresToPermissions([])).toEqual([])
    })
})

describe('权限门控（未授权不挂载）', () => {
    it('requires 映射的权限：file → fs 命名空间挂载（全量授权场景）', () => {
        const ctx = buildContext(pluginWith({ requires: ['file'] }), makeRun(), makeDeps())
        expect(ctx.fs).toBeDefined()
        expect(ctx.file).toBeDefined()
    })

    it('仅声明 requires 的插件不获得 http / db / config 能力', () => {
        const ctx = buildContext(pluginWith({ requires: ['file'] }), makeRun(), makeDeps())
        expect(ctx.http).toBeUndefined()
        expect(ctx.db).toBeUndefined()
        expect(ctx.config).toBeUndefined()
    })

    it('基础能力恒挂载：api / log / ui / env', () => {
        const ctx = buildContext(pluginWith(), makeRun(), makeDeps())
        expect(ctx.api).toBeDefined()
        expect(ctx.log).toBeDefined()
        expect(ctx.ui).toBeDefined()
        expect(ctx.env).toBeDefined()
    })

    it('api 恒开放：可列出已注册接口（测试进程注册表可查）', async () => {
        const ctx = buildContext(pluginWith(), makeRun(), makeDeps())
        const channels = ctx.api.listChannels()
        expect(Array.isArray(channels)).toBe(true)
        // api 调用未知接口会被拦截而非静默
        await expect(ctx.api.call('test.none', {})).rejects.toThrow('程序接口不存在')
    })
})

describe('resolveApproved（声明与授权取交集）', () => {
    it('声明的权限 ∩ 已确认授权 = 实际授权', () => {
        const plugin = pluginWith({ permissions: ['fs:read', 'http'] })
        const approved = resolveApproved(plugin, ['fs:read'])
        expect(approved.has('fs:read')).toBe(true)
        expect(approved.has('http')).toBe(false)
    })

    it('requires 映射与 permissions 并集参与授权判定', () => {
        const plugin = pluginWith({ requires: ['file'], permissions: ['http'] })
        const approved = resolveApproved(plugin, ['fs:write', 'http'])
        expect(approved.has('fs:write')).toBe(true)
        expect(approved.has('fs:read')).toBe(false)
    })
})

describe('fs 方法级权限门控', () => {
    it('未授权 fs:write 时写入方法抛权限错误', () => {
        // 仅授权 fs:read：写方法必须拒绝
        const root = mkdtempSync(join(tmpdir(), 'corex-perm-'))
        try {
            const plugin = pluginWith({ permissions: ['fs:read'] })
            const ctx = buildProgramCtx(
                plugin,
                makeRun(),
                makeProgramDeps(root),
                resolveApproved(plugin, ['fs:read'])
            )
            expect(ctx.fs?.readText).toBeDefined()
            expect(() => ctx.fs?.writeText('a.txt', 'x')).toThrow('未获得权限')
            expect(() => ctx.fs?.mkdir('dir')).toThrow('未获得权限')
            expect(() => ctx.fs?.remove('a.txt')).toThrow('未获得权限')
        } finally {
            rmSync(root, { recursive: true, force: true })
        }
    })

    it('授权 fs:write 后可写，未授权 fs:delete 时删除仍拒绝', () => {
        const root = mkdtempSync(join(tmpdir(), 'corex-perm-'))
        try {
            const plugin = pluginWith({ permissions: ['fs:read', 'fs:write'] })
            const ctx = buildProgramCtx(
                plugin,
                makeRun(),
                makeProgramDeps(root),
                resolveApproved(plugin, ['fs:read', 'fs:write'])
            )
            ctx.fs?.writeText('a.txt', '内容')
            expect(ctx.fs?.readText('a.txt')).toBe('内容')
            expect(() => ctx.fs?.remove('a.txt')).toThrow('未获得权限')
        } finally {
            rmSync(root, { recursive: true, force: true })
        }
    })
})

describe('db SQL 守卫', () => {
    /** 内存数据库与受控 db 能力 */
    function makeDbApi(approved: PluginPermission[]): ReturnType<typeof createDbApi> {
        const mem = new Database(':memory:')
        mem.exec('CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT)')
        return createDbApi(mem, new Set(approved))
    }

    it('查询需 db:read，变更需 db:write', () => {
        const readOnly = makeDbApi(['db:read'])
        expect(readOnly.query('SELECT * FROM t')).toEqual([])
        expect(() => readOnly.execute("INSERT INTO t (name) VALUES ('a')")).toThrow('未获得权限')

        const writeOnly = makeDbApi(['db:write'])
        expect(() => writeOnly.query('SELECT * FROM t')).toThrow('未获得权限')
        expect(writeOnly.execute("INSERT INTO t (name) VALUES ('a')")).toEqual({
            changes: 1
        })
    })

    it('禁止 DDL / 危险关键字', () => {
        const api = makeDbApi(['db:read', 'db:write'])
        expect(() => api.query('DROP TABLE t')).toThrow('仅允许')
        expect(() => api.execute('CREATE TABLE x (id INTEGER)')).toThrow('仅允许')
        expect(() => api.execute('ALTER TABLE t ADD COLUMN y TEXT')).toThrow('仅允许')
        expect(() => api.query('PRAGMA table_info(t)')).toThrow('仅允许')
    })

    it('禁止多语句执行', () => {
        const api = makeDbApi(['db:read'])
        expect(() => api.query('SELECT * FROM t; DELETE FROM t')).toThrow('多语句')
    })

    it('字符串字面量中的关键字不误伤（注释与引号剥离）', () => {
        const api = makeDbApi(['db:read', 'db:write'])
        // INSERT 值中带 "DROP" 字样应正常执行
        const result = api.execute("INSERT INTO t (name) VALUES ('DROP TABLE')")
        expect(result).toEqual({ changes: 1 })
        expect(api.query('SELECT name FROM t')).toEqual([{ name: 'DROP TABLE' }])
        // 行注释中的关键字不误伤
        expect(() => api.query('SELECT 1 -- DROP TABLE')).not.toThrow()
    })

    it('参数化查询正常返回', () => {
        const api = makeDbApi(['db:read', 'db:write'])
        api.execute('INSERT INTO t (name) VALUES (?)', ['你好'])
        expect(api.query('SELECT name FROM t WHERE name = ?', ['你好'])).toEqual([{ name: '你好' }])
    })
})

describe('文件能力基础读写（回归）', () => {
    it('读写目录内相对路径', () => {
        const root = mkdtempSync(join(tmpdir(), 'corex-perm-'))
        try {
            const ctx = buildContext(pluginWith({ requires: ['file'] }), makeRun(), {
                getFileRoot: () => root
            })
            ctx.file?.writeText('a.txt', '你好')
            expect(ctx.file?.readText('a.txt')).toBe('你好')
            expect(ctx.file?.exists('a.txt')).toBe(true)
            expect(() => ctx.file?.readText('../../outside')).toThrow('路径越界')
        } finally {
            rmSync(root, { recursive: true, force: true })
        }
    })

    it('新能力：readJson / readdir / stat / remove', () => {
        const root = mkdtempSync(join(tmpdir(), 'corex-perm-'))
        try {
            // remove 需 fs:delete 权限，requires 映射不含，显式声明
            const ctx = buildContext(
                pluginWith({ requires: ['file'], permissions: ['fs:delete'] }),
                makeRun(),
                {
                    getFileRoot: () => root
                }
            )
            ctx.file?.writeJson('data.json', { a: 1 })
            expect(ctx.file?.readJson('data.json')).toEqual({ a: 1 })
            writeFileSync(join(root, 'plain.txt'), 'x')
            expect(ctx.file?.readdir('')).toContain('data.json')
            expect(ctx.file?.stat('data.json').size).toBeGreaterThan(0)
            ctx.file?.remove('plain.txt')
            expect(ctx.file?.exists('plain.txt')).toBe(false)
        } finally {
            rmSync(root, { recursive: true, force: true })
        }
    })
})
