/**
 * 分发包内置插件自动导入测试
 *
 * 覆盖：只导入流程（flow）类型插件（非流程只能是外部插件）、重复调用不重复覆盖、
 * 本地版本落后时覆盖更新、模板目录跳过。
 *
 * 分发包源 = 项目根 plugins/（纯 Node 测试环境 getBundledPluginsDir 回退 cwd）。
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { ensureBuiltinPlugins } from '../src/main/plugins/bundled'

/** 分发包内置插件目录（项目根 plugins/） */
const BUNDLED_DIR = join(process.cwd(), 'plugins')

describe('ensureBuiltinPlugins 分发包自动导入', () => {
    it('首次导入复制分发包内置插件（含 manifest 与入口）', async () => {
        const target = mkdtempSync(join(tmpdir(), 'corex-bundled-'))
        try {
            const count = await ensureBuiltinPlugins(target)
            expect(count).toBeGreaterThan(0)
            // 流程插件（内置）已复制
            expect(existsSync(join(target, 'mkdir', 'manifest.json'))).toBe(true)
            expect(existsSync(join(target, 'mkdir', 'index.js'))).toBe(true)
            // 只有流程插件可以是内置插件：非流程（operation / embed）不自动导入
            expect(existsSync(join(target, 'git-merge', 'manifest.json'))).toBe(false)
            expect(existsSync(join(target, 'form-config', 'manifest.json'))).toBe(false)
            expect(existsSync(join(target, 'sql-query', 'manifest.json'))).toBe(false)
            // 模板目录（_ 前缀）不导入
            expect(existsSync(join(target, '_templates'))).toBe(false)
        } finally {
            rmSync(target, { recursive: true, force: true })
        }
    })

    it('重复调用不重复覆盖（本地版本一致）', async () => {
        const target = mkdtempSync(join(tmpdir(), 'corex-bundled-'))
        try {
            const first = await ensureBuiltinPlugins(target)
            const second = await ensureBuiltinPlugins(target)
            expect(first).toBeGreaterThan(0)
            expect(second).toBe(0)
        } finally {
            rmSync(target, { recursive: true, force: true })
        }
    })

    it('本地版本落后于分发包时覆盖更新', async () => {
        const target = mkdtempSync(join(tmpdir(), 'corex-bundled-'))
        try {
            await ensureBuiltinPlugins(target)
            // 把本地 mkdir 包版本改低，模拟旧版本
            const manifestPath = join(target, 'mkdir', 'manifest.json')
            const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as {
                version: string
            }
            manifest.version = '0.0.1'
            writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8')

            const updated = await ensureBuiltinPlugins(target)
            expect(updated).toBe(1)
            const after = JSON.parse(readFileSync(manifestPath, 'utf-8')) as {
                version: string
            }
            expect(after.version).toBe('1.0.0')
        } finally {
            rmSync(target, { recursive: true, force: true })
        }
    })

    it('版本相同但 manifest 内容不一致（旧格式）时覆盖更新', async () => {
        const target = mkdtempSync(join(tmpdir(), 'corex-bundled-'))
        try {
            await ensureBuiltinPlugins(target)
            // 模拟改造前的旧格式包：版本号不变，但 manifest 是旧 requires 格式（无 apiVersion/permissions）
            const manifestPath = join(target, 'mkdir', 'manifest.json')
            const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as Record<
                string,
                unknown
            >
            manifest.apiVersion = undefined
            manifest.permissions = undefined
            manifest.requires = ['file']
            writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8')

            // 内容不一致即使版本相同也必须覆盖（否则旧格式残留导致新能力不生效）
            const updated = await ensureBuiltinPlugins(target)
            expect(updated).toBe(1)
            const after = JSON.parse(readFileSync(manifestPath, 'utf-8')) as Record<string, unknown>
            expect(after.permissions).toBeDefined()
            expect((after.permissions as string[]).length).toBeGreaterThan(0)
        } finally {
            rmSync(target, { recursive: true, force: true })
        }
    })

    it('分发包目录存在且含全部内置 key', async () => {
        expect(existsSync(BUNDLED_DIR)).toBe(true)
        for (const key of ['mkdir', 'write-file', 'open-dir', 'move-file', 'copy-file']) {
            expect(existsSync(join(BUNDLED_DIR, key, 'manifest.json'))).toBe(true)
            expect(existsSync(join(BUNDLED_DIR, key, 'index.js'))).toBe(true)
        }
    })
})
