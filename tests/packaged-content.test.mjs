/**
 * 使用打包器真实匹配规则和临时 ASAR 验证分发边界，不改动 dist 产物。
 * @author xiangwei
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { createPackage, uncache } from '@electron/asar'
import { load } from 'js-yaml'
import { verifyPackagedContent } from '../scripts/verify-packaged-content.mjs'

const projectDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
// 从已声明的打包器加载其匹配器，避免用另一套 glob 语义模拟打包行为。
const builderRequire = createRequire(require.resolve('electron-builder/package.json'))
const { FileMatcher, getMainFileMatchers, getNodeModuleFileMatcher } = builderRequire(
    'app-builder-lib/out/fileMatcher'
)
const config = load(await readFile(join(projectDir, 'electron-builder.yml'), 'utf8'))
const destination = join(projectDir, 'dist', 'test-unused')
const packager = {
    projectDir,
    buildResourcesDir: config.directories.buildResources,
    config,
    debugLogger: { isEnabled: false }
}
const asFile = { isDirectory: () => false }
const runtimeFiles = [
    'package.json',
    'out/main/index.js',
    'out/preload/index.js',
    'out/renderer/index.html'
]

/**
 * 在系统临时目录生成测试归档，回收前确认目录边界。
 * @param {string[]} entries 测试文件路径
 * @param {(archive: string) => unknown} run 校验回调
 * @author xiangwei
 */
async function withArchive(entries, run) {
    const tempBase = resolve(tmpdir())
    const root = await mkdtemp(join(tempBase, 'corex-asar-test-'))
    const source = join(root, 'app')
    const archive = join(root, 'app.asar')
    try {
        await mkdir(source)
        for (const entry of entries) {
            const target = join(source, entry)
            await mkdir(dirname(target), { recursive: true })
            await writeFile(target, 'fixture')
        }
        await createPackage(source, archive)
        await run(archive)
    } finally {
        uncache(archive)
        assert.equal(dirname(root), tempBase)
        assert.ok(root.startsWith(join(tempBase, 'corex-asar-test-')))
        await rm(root, { recursive: true, force: true })
    }
}

test('ASAR 主文件规则只保留构建输出和清单', () => {
    const [matcher] = getMainFileMatchers(
        projectDir,
        destination,
        (value) => value,
        {},
        { info: packager },
        join(projectDir, 'dist'),
        false
    )
    const accepts = matcher.createFilter()
    for (const entry of [
        ...runtimeFiles,
        'out/main/database/drizzle/migrations/0046_remove_agent.sql'
    ]) {
        assert.equal(accepts(join(projectDir, entry), asFile), true, entry)
    }
    for (const entry of [
        'scripts/agent-e2e-check.mjs',
        'plugins/sql-query/backend.js',
        'plugins/mkdir/index.js',
        'docs/architecture.md',
        'plugin-data/private.json',
        'data/starter-dev.db',
        '.claude/settings.json',
        '.omo/state.json',
        '.devtools/trace.json',
        'out/.cache/debug.json',
        'out/.env',
        'src/main/index.ts',
        'resources/kb-model/model.onnx',
        'tests/example.test.ts',
        'release-plugins/plugin.zip',
        'README.md',
        'CLAUDE.md',
        'new-private-directory/value.json'
    ]) {
        assert.equal(accepts(join(projectDir, entry), asFile), false, entry)
    }
})

test('生产依赖规则保留原生运行库及模型安装依赖', () => {
    const matcher = getNodeModuleFileMatcher(
        projectDir,
        destination,
        (value) => value,
        {},
        packager
    )
    const accepts = matcher.createFilter()
    for (const entry of [
        'node_modules/better-sqlite3/build/Release/better_sqlite3.node',
        'node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime_binding.node',
        'node_modules/@img/sharp-win32-x64/lib/sharp-win32-x64.node',
        'node_modules/adm-zip/adm-zip.js'
    ]) {
        assert.equal(accepts(join(projectDir, entry), asFile), true, entry)
    }
    assert.equal(
        accepts(join(projectDir, 'node_modules/better-sqlite3/src/better_sqlite3.cpp'), asFile),
        false
    )
})

test('extraResources 保留流程插件、页面 SDK、嵌入模型及图标', async () => {
    const plugins = config.extraResources.find((entry) => entry.from === 'plugins')
    assert.equal(plugins.to, 'plugins')
    const source = join(projectDir, plugins.from)
    const accepts = new FileMatcher(
        source,
        destination,
        (value) => value,
        plugins.filter
    ).createFilter()
    for (const entry of await readdir(source, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('_')) continue
        const manifestPath = join(source, entry.name, 'manifest.json')
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
        assert.equal(accepts(manifestPath, asFile), manifest.type === 'flow', entry.name)
        assert.equal(
            accepts(join(source, entry.name, 'index.js'), asFile),
            manifest.type === 'flow',
            entry.name
        )
    }
    assert.equal(accepts(join(source, '_sdk/kit.js'), asFile), true)
    assert.equal(accepts(join(source, '_templates/flow/index.js'), asFile), false)
    assert.equal(accepts(join(source, 'unlisted-plugin/manifest.json'), asFile), false)
    assert.equal(accepts(join(source, 'unlisted-plugin/index.js'), asFile), false)
    assert.equal(accepts(join(source, 'mkdir/private.json'), asFile), false)
    for (const [from, to] of [
        ['resources/kb-model', 'kb-model'],
        ['resources/logo.png', 'logo.png']
    ]) {
        assert.ok(config.extraResources.some((entry) => entry.from === from && entry.to === to))
    }
})

test('内容校验允许运行文件和依赖归档', async () => {
    await withArchive([...runtimeFiles, 'node_modules/adm-zip/adm-zip.js'], (archive) => {
        assert.ok(verifyPackagedContent(archive) >= runtimeFiles.length + 1)
    })
})

test('内容校验拒绝开发脚本、插件和私有目录', async () => {
    for (const entry of [
        'scripts/agent-e2e-check.mjs',
        'plugins/sql-query/backend.js',
        'plugin-data/private.json',
        '.claude/settings.json'
    ]) {
        await withArchive([...runtimeFiles, entry], (archive) => {
            assert.throws(() => verifyPackagedContent(archive), /ASAR 含 .*非运行时条目/)
        })
    }
})

test('内容校验拒绝缺入口归档，命令行检查失败时退出非零', async () => {
    await withArchive(['package.json'], (archive) => {
        assert.throws(() => verifyPackagedContent(archive), /ASAR 缺少运行入口/)
        const result = spawnSync(
            process.execPath,
            [join(projectDir, 'scripts/verify-packaged-content.mjs'), archive],
            { encoding: 'utf8' }
        )
        assert.equal(result.status, 1)
        assert.match(result.stderr, /ASAR 缺少运行入口/)
    })
})
