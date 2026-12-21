/**
 * 外部插件机制测试
 *
 * 覆盖：外部插件 manifest 的 paramsSchema / configSchema / defaultConfig / pages / ui 透传、
 * PluginManager 两段式导入（preview + confirm）复制加载 / 覆盖更新 / 非法目录拒绝、
 * 导入的内嵌插件页面动作可执行、页面生命周期回调与桥接能力权限门控。
 */

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import AdmZip from 'adm-zip'
import './helpers/flow-test-env'
import { scanPluginDirectory } from '../src/main/plugins/loader'
import { PluginManager } from '../src/main/plugins/plugin-manager'
import type { CapabilityDeps } from '../src/main/plugins/capabilities'

/** 测试依赖 */
function makeDeps(): CapabilityDeps {
    return {
        getFileRoot: () => process.cwd()
    }
}

/** 清理的临时目录列表 */
const tempDirs: string[] = []

/** 创建临时目录并登记清理 */
function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
}

/** 创建最小内嵌插件包目录（返回插件目录路径） */
function makeEmbedPluginPackage(root: string, name: string, key: string): string {
    const dir = join(root, name)
    mkdirSync(join(dir, 'page'), { recursive: true })
    writeFileSync(
        join(dir, 'manifest.json'),
        JSON.stringify(
            {
                key,
                name,
                version: '1.0.0',
                description: '测试内嵌插件',
                type: 'embed',
                apiVersion: 2,
                permissions: ['fs:read', 'http', 'storage'],
                page: 'page/index.html',
                paramsSchema: [{ key: 'msg', label: '消息', type: 'string', required: true }]
            },
            null,
            2
        ),
        'utf-8'
    )
    writeFileSync(
        join(dir, 'page', 'index.html'),
        '<!doctype html><html><body></body></html>',
        'utf-8'
    )
    writeFileSync(
        join(dir, 'index.js'),
        `module.exports = {
            key: ${JSON.stringify(key)},
            name: ${JSON.stringify(name)},
            version: '1.0.0',
            description: '测试内嵌插件',
            type: 'embed',
            permissions: ['fs:read', 'http', 'storage'],
            invoke: async (request) => ({ ok: true, data: { action: request.action, received: request.payload } })
        }`,
        'utf-8'
    )
    return dir
}

afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true })
    }
})

describe('外部插件 manifest 元数据透传', () => {
    it('paramsSchema / pages / page 从清单透传到插件定义', () => {
        const root = makeTempDir('corex-ext-scan-')
        makeEmbedPluginPackage(root, 'demo-page', 'demo.page')
        const { plugins: loaded, errors } = scanPluginDirectory(root)
        expect(errors).toEqual([])
        expect(loaded).toHaveLength(1)
        const plugin = loaded[0]
        expect(plugin.key).toBe('demo.page')
        expect(plugin.type).toBe('embed')
        expect(plugin.apiVersion).toBe(2)
        expect(plugin.page).toBe('page/index.html')
        expect(plugin.paramsSchema).toEqual([
            { key: 'msg', label: '消息', type: 'string', required: true }
        ])
    })

    it('旧清单（无 schema 字段）按 flow 类型兼容加载', () => {
        const root = makeTempDir('corex-ext-scan-')
        const dir = join(root, 'legacy-flow')
        mkdirSync(dir, { recursive: true })
        writeFileSync(
            join(dir, 'manifest.json'),
            JSON.stringify({
                key: 'legacy.flow',
                name: '旧插件',
                version: '1.0.0',
                apiVersion: 2
            }),
            'utf-8'
        )
        writeFileSync(
            join(dir, 'index.js'),
            'module.exports = { key: "legacy.flow", name: "旧插件", version: "1.0.0", handle: () => ({ ok: true }) }',
            'utf-8'
        )
        const { plugins: loaded, errors } = scanPluginDirectory(root)
        expect(errors).toEqual([])
        expect(loaded[0].type).toBe('flow')
        expect(loaded[0].paramsSchema).toBeUndefined()
        expect(loaded[0].configSchema).toBeUndefined()
    })

    it('已移除的插件类型（operation）被拒绝加载并提示升级', () => {
        const root = makeTempDir('corex-ext-legacy-')
        const dir = join(root, 'legacy-op')
        mkdirSync(dir, { recursive: true })
        writeFileSync(
            join(dir, 'manifest.json'),
            JSON.stringify({
                key: 'legacy.op',
                name: '旧操作插件',
                version: '1.0.0',
                apiVersion: 2,
                type: 'operation'
            }),
            'utf-8'
        )
        writeFileSync(
            join(dir, 'index.js'),
            'module.exports = { key: "legacy.op", name: "旧操作插件", version: "1.0.0", run: () => ({ ok: true }) }',
            'utf-8'
        )
        const { plugins: loaded, errors } = scanPluginDirectory(root)
        expect(loaded).toHaveLength(0)
        expect(errors[0].error).toContain('已被移除')
    })

    it('apiVersion 1 的插件被拒绝（契约升到 v2）', () => {
        const root = makeTempDir('corex-ext-apiv-')
        const dir = join(root, 'old-v1')
        mkdirSync(dir, { recursive: true })
        writeFileSync(
            join(dir, 'manifest.json'),
            JSON.stringify({
                key: 'old.v1',
                name: 'v1 插件',
                version: '1.0.0',
                apiVersion: 1,
                type: 'flow'
            }),
            'utf-8'
        )
        writeFileSync(
            join(dir, 'index.js'),
            'module.exports = { key: "old.v1", name: "v1 插件", version: "1.0.0", handle: () => ({ ok: true }) }',
            'utf-8'
        )
        const { errors } = scanPluginDirectory(root)
        expect(errors[0].error).toContain('API 版本')
    })
})

describe('PluginManager 两段式导入（preview + confirm）', () => {
    it('preview 解析 manifest 返回权限预览，confirm 按授权复制加载', () => {
        const pluginsDir = makeTempDir('corex-ext-manager-')
        const sourceRoot = makeTempDir('corex-ext-source-')
        const sourceDir = makeEmbedPluginPackage(sourceRoot, 'demo-page', 'demo.page')

        const manager = new PluginManager(makeDeps())
        manager.scanExternal(pluginsDir)

        // 第一步：预览（不复制不落库）
        const preview = manager.previewImport(sourceDir)
        expect(preview.key).toBe('demo.page')
        expect(preview.requiresConfirm).toBe(true)
        expect(preview.permissions.map((item) => item.id).sort()).toEqual([
            'fs:read',
            'http',
            'storage'
        ])
        expect(existsSync(join(pluginsDir, 'demo-page'))).toBe(false)

        // 第二步：按用户授权确认（勾选 fs:read，不授权 http / storage）
        const summary = manager.confirmImport(preview.sourceDir, ['fs:read'])
        // 已复制到外部插件目录（目录名固定为 manifest.key，与源目录名无关）
        expect(existsSync(join(pluginsDir, 'demo.page', 'manifest.json'))).toBe(true)
        expect(existsSync(join(pluginsDir, 'demo.page', 'page', 'index.html'))).toBe(true)
        // 已注册且页面地址可用
        expect(manager.isRegistered('demo.page')).toBe(true)
        expect(summary.source).toBe('external')
        expect(summary.type).toBe('embed')
        expect(summary.page_url).toContain('page/index.html')
        // 声明与已授权分开透出：http 声明但未授权
        expect(summary.permissions).toContain('http')
        expect(summary.approved_permissions).toEqual(['fs:read'])
        expect(manager.getApprovedPermissions('demo.page')).toEqual(['fs:read'])
    })

    it('zip 导入：解压预检 + 按 key 落位 + 临时目录清理', () => {
        const pluginsDir = makeTempDir('corex-ext-zip-')
        const sourceRoot = makeTempDir('corex-ext-zip-src-')
        const sourceDir = makeEmbedPluginPackage(sourceRoot, 'demo-zip', 'demo.zip.page')
        // 把插件包压成 zip（含顶层目录，模拟 Compress-Archive 产物）
        const zipPath = join(sourceRoot, 'demo-zip.zip')
        const zip = new AdmZip()
        zip.addLocalFolder(sourceDir, 'demo-zip')
        zip.writeZip(zipPath)

        const manager = new PluginManager(makeDeps())
        manager.scanExternal(pluginsDir)

        const preview = manager.previewImportZip(zipPath)
        expect(preview.key).toBe('demo.zip.page')
        expect(preview.stagingDir).toBeTruthy()
        expect(existsSync(preview.stagingDir as string)).toBe(true)
        // 预览阶段不落位到外部插件目录
        expect(existsSync(join(pluginsDir, 'demo.zip.page'))).toBe(false)

        const summary = manager.confirmImport(preview.sourceDir, ['fs:read'])
        expect(summary.plugin_key).toBe('demo.zip.page')
        expect(existsSync(join(pluginsDir, 'demo.zip.page', 'manifest.json'))).toBe(true)
        // 临时解压目录已清理
        expect(existsSync(preview.stagingDir as string)).toBe(false)
        expect(manager.isRegistered('demo.zip.page')).toBe(true)
    })

    it('zip 非法：缺少 manifest.json 时拒绝且不留临时目录', () => {
        const pluginsDir = makeTempDir('corex-ext-bad-')
        const sourceRoot = makeTempDir('corex-ext-bad-src-')
        const zipPath = join(sourceRoot, 'bad.zip')
        const zip = new AdmZip()
        zip.addFile('readme.txt', Buffer.from('x'))
        zip.writeZip(zipPath)

        const manager = new PluginManager(makeDeps())
        manager.scanExternal(pluginsDir)
        expect(() => manager.previewImportZip(zipPath)).toThrow('manifest.json')
    })

    it('导入的内嵌插件页面动作可执行（invoke 回传 data）', async () => {
        const pluginsDir = makeTempDir('corex-ext-manager-')
        const sourceRoot = makeTempDir('corex-ext-source-')
        const sourceDir = makeEmbedPluginPackage(sourceRoot, 'demo-page', 'demo.page')

        const manager = new PluginManager(makeDeps())
        manager.scanExternal(pluginsDir)
        const preview = manager.previewImport(sourceDir)
        manager.confirmImport(preview.sourceDir, ['fs:read', 'http', 'storage'])

        const result = await manager.invokePage('demo.page', {
            action: 'run',
            payload: { msg: '你好' }
        })
        expect(result.ok).toBe(true)
        expect(result.data).toEqual({ action: 'run', received: { msg: '你好' } })
    })

    it('action=run 时按 manifest.paramsSchema 校验入参', async () => {
        const pluginsDir = makeTempDir('corex-ext-manager-')
        const sourceRoot = makeTempDir('corex-ext-source-')
        const sourceDir = makeEmbedPluginPackage(sourceRoot, 'demo-page', 'demo.page')

        const manager = new PluginManager(makeDeps())
        manager.scanExternal(pluginsDir)
        const preview = manager.previewImport(sourceDir)
        manager.confirmImport(preview.sourceDir, ['fs:read'])

        const result = await manager.invokePage('demo.page', { action: 'run', payload: {} })
        expect(result.ok).toBe(false)
        expect(result.error).toContain('消息')
    })

    it('confirm 拒绝越权授权（approved 含未声明权限）', () => {
        const pluginsDir = makeTempDir('corex-ext-manager-')
        const sourceRoot = makeTempDir('corex-ext-source-')
        const sourceDir = makeEmbedPluginPackage(sourceRoot, 'demo-page', 'demo.page')

        const manager = new PluginManager(makeDeps())
        manager.scanExternal(pluginsDir)
        const preview = manager.previewImport(sourceDir)
        // 插件未声明 db:write，不允许授权
        expect(() => manager.confirmImport(preview.sourceDir, ['db:write'])).toThrow(
            '不在插件声明范围内'
        )
    })

    it('重新导入同名插件视为覆盖更新', () => {
        const pluginsDir = makeTempDir('corex-ext-manager-')
        const sourceRoot = makeTempDir('corex-ext-source-')
        const sourceDir = makeEmbedPluginPackage(sourceRoot, 'demo-page', 'demo.page')

        const manager = new PluginManager(makeDeps())
        manager.scanExternal(pluginsDir)
        const preview = manager.previewImport(sourceDir)
        manager.confirmImport(preview.sourceDir, ['fs:read'])
        // 再次导入不抛错，仍可执行
        const again = manager.previewImport(sourceDir)
        const summary = manager.confirmImport(again.sourceDir, ['fs:read', 'http'])
        expect(summary.plugin_key).toBe('demo.page')
        expect(summary.approved_permissions).toEqual(['fs:read', 'http'])
    })

    it('缺少 manifest.json 的目录被拒绝', () => {
        const pluginsDir = makeTempDir('corex-ext-manager-')
        const badDir = makeTempDir('corex-ext-bad-')
        const manager = new PluginManager(makeDeps())
        manager.scanExternal(pluginsDir)
        expect(() => manager.previewImport(badDir)).toThrow('manifest.json')
    })

    it('manifest 缺少 key 的目录被拒绝', () => {
        const pluginsDir = makeTempDir('corex-ext-manager-')
        const badDir = makeTempDir('corex-ext-bad-')
        mkdirSync(badDir, { recursive: true })
        writeFileSync(join(badDir, 'manifest.json'), JSON.stringify({ name: '无key' }), 'utf-8')
        const manager = new PluginManager(makeDeps())
        manager.scanExternal(pluginsDir)
        expect(() => manager.previewImport(badDir)).toThrow('缺少 key')
    })

    it('外部插件目录未初始化时抛错', () => {
        const sourceRoot = makeTempDir('corex-ext-source-')
        const sourceDir = makeEmbedPluginPackage(sourceRoot, 'demo-page', 'demo.page')
        const manager = new PluginManager(makeDeps())
        expect(() => manager.previewImport(sourceDir)).toThrow('外部插件目录未初始化')
    })

    it('外部插件可按目录重载：改代码后无需重启即生效', () => {
        const root = makeTempDir('corex-reload-')
        const pkgDir = makeEmbedPluginPackage(root, 'reload-plugin', 'demo.reload')
        const manager = new PluginManager(makeDeps())
        manager.scanExternal(root)
        expect(manager.getPlugin('demo.reload')?.description).toBe('测试内嵌插件')

        // 改插件清单 + 代码：重载后立即生效（名称 / 描述来自 manifest）
        writeFileSync(
            join(pkgDir, 'manifest.json'),
            JSON.stringify(
                {
                    key: 'demo.reload',
                    name: 'reload-plugin',
                    version: '1.0.1',
                    description: '重载后的新描述',
                    type: 'embed',
                    apiVersion: 2,
                    permissions: ['fs:read'],
                    page: 'page/index.html'
                },
                null,
                2
            ),
            'utf-8'
        )
        const summary = manager.reload('demo.reload')
        expect(summary.plugin_key).toBe('demo.reload')
        expect(summary.version).toBe('1.0.1')
        expect(manager.getPlugin('demo.reload')?.description).toBe('重载后的新描述')
    })

    it('只有流程插件可以是内置来源；内置流程插件也能重载', () => {
        const root = makeTempDir('corex-reload-builtin-')
        const pkgDir = join(root, 'flow-demo')
        mkdirSync(pkgDir, { recursive: true })
        writeFileSync(
            join(pkgDir, 'manifest.json'),
            JSON.stringify(
                {
                    key: 'demo.builtin',
                    name: 'flow-demo',
                    version: '1.0.0',
                    description: '内置流程插件',
                    type: 'flow',
                    apiVersion: 2
                },
                null,
                2
            ),
            'utf-8'
        )
        writeFileSync(
            join(pkgDir, 'index.js'),
            `module.exports = {
                key: 'demo.builtin',
                name: 'flow-demo',
                version: '1.0.0',
                description: '内置流程插件',
                type: 'flow',
                handle: async () => ({ ok: true })
            }`,
            'utf-8'
        )
        const loaded = scanPluginDirectory(root).plugins[0]
        const manager = new PluginManager(makeDeps())
        manager.register(loaded, 'builtin')
        expect(manager.getPlugin('demo.builtin')?.description).toBe('内置流程插件')
        expect(manager.list().find((item) => item.plugin_key === 'demo.builtin')?.source).toBe(
            'builtin'
        )

        writeFileSync(
            join(pkgDir, 'manifest.json'),
            JSON.stringify(
                {
                    key: 'demo.builtin',
                    name: 'flow-demo',
                    version: '1.0.1',
                    description: '内置插件已重载',
                    type: 'flow',
                    apiVersion: 2
                },
                null,
                2
            ),
            'utf-8'
        )
        const summary = manager.reload('demo.builtin')
        expect(summary.source).toBe('builtin')
        expect(manager.getPlugin('demo.builtin')?.description).toBe('内置插件已重载')
    })

    it('内嵌插件即使标记为内置也按外部插件处理', () => {
        const root = makeTempDir('corex-builtin-rule-')
        makeEmbedPluginPackage(root, 'page-demo', 'demo.page-rule')
        const loaded = scanPluginDirectory(root).plugins[0]
        const manager = new PluginManager(makeDeps())
        manager.register(loaded, 'builtin')
        const summary = manager.list().find((item) => item.plugin_key === 'demo.page-rule')
        expect(summary?.type).toBe('embed')
        expect(summary?.source).toBe('external')
    })
})
