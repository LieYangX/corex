/**
 * 打包产物原生模块 ABI 自检（防「装完启动报数据库初始化失败」）
 *
 * 背景（真实事故）：开发机跑测试前会执行 `npm run rebuild:node`（better-sqlite3
 * 切到系统 Node ABI 127），随后打包时 electron-builder 的「重建原生依赖」在本机
 * 可能**静默空转**（CLAUDE.md 已记录该坑），于是把 127 的二进制打进安装包，
 * 用户装完启动就是 `NODE_MODULE_VERSION 127 ... requires 140`，数据库初始化失败。
 *
 * 本脚本用「目标运行时本身」验证：在 ELECTRON_RUN_AS_NODE 模式下让 Electron 直接
 * require 打包产物里的 .node 文件——能加载才算对，不靠猜也不靠硬编码 ABI 号。
 *
 * 用法：
 *   node scripts/verify-packaged-native.mjs [app.asar.unpacked 目录]
 * 默认检查 dist/win-unpacked/resources/app.asar.unpacked。
 */

import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { verifyPackagedContent } from './verify-packaged-content.mjs'

/** 需要校验的原生模块（相对 app.asar.unpacked） */
const NATIVE_MODULES = ['node_modules/better-sqlite3/build/Release/better_sqlite3.node']

/** 默认打包产物根目录（Windows 未打包目录） */
const DEFAULT_TARGET = 'dist/win-unpacked/resources/app.asar.unpacked'

/** Electron 可执行文件（ELECTRON_RUN_AS_NODE 模式下当作 Node 用） */
const ELECTRON_BIN = join(process.cwd(), 'node_modules', 'electron', 'dist', 'electron.exe')

/**
 * 在 Electron 运行时里执行一段脚本（ELECTRON_RUN_AS_NODE：不启动窗口，只当 Node）
 *
 * @param script 脚本内容
 * @returns 执行结果（stdout / stderr / 状态）
 */
function runInElectron(script) {
    return spawnSync(ELECTRON_BIN, ['-e', script], {
        encoding: 'utf-8',
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    })
}

const targetRoot = resolve(process.argv[2] ?? DEFAULT_TARGET)
if (!existsSync(targetRoot)) {
    console.error(`[verify-native] 找不到打包产物目录：${targetRoot}`)
    console.error('[verify-native] 请先执行打包（npm run build:win）再校验')
    process.exit(1)
}

// 先检查相邻 ASAR 的内容边界，避免 ABI 正确但夹带开发文件的安装包通过。
try {
    const count = verifyPackagedContent(targetRoot.replace(/\.unpacked$/, ''))
    console.log(`[verify-content] ASAR 内容边界通过（${count} 个条目）`)
} catch (error) {
    console.error(`[verify-content] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
}

// 目标运行时的 ABI 号（Electron 内嵌 Node 的 NODE_MODULE_VERSION）
const abiProbe = runInElectron('console.log(process.versions.modules)')
const expectedAbi = (abiProbe.stdout ?? '').trim()
if (!expectedAbi) {
    console.error('[verify-native] 无法读取 Electron 的 ABI：', abiProbe.stderr || abiProbe.error)
    process.exit(1)
}

let failed = false
for (const relative of NATIVE_MODULES) {
    const file = join(targetRoot, relative)
    if (!existsSync(file)) {
        console.error(`[verify-native] 缺文件：${file}`)
        failed = true
        continue
    }
    const probe = runInElectron(
        `try{require(${JSON.stringify(file)});console.log('OK')}catch(e){console.error(e.message);process.exit(2)}`
    )
    if (probe.status === 0 && (probe.stdout ?? '').includes('OK')) {
        console.log(`[verify-native] ✓ ${relative}（ABI ${expectedAbi} 加载通过）`)
        continue
    }
    failed = true
    console.error(`[verify-native] ✗ ${relative} 在 Electron 运行时里加载失败：`)
    console.error((probe.stderr ?? '').trim() || probe.error)
    console.error(
        '[verify-native] 处理：先 npm run rebuild:electron（切成 Electron ABI）再重新打包；' +
            '不要带着 npm run rebuild:node 留下的二进制打包'
    )
}

if (failed) {
    process.exit(1)
}
console.log(`[verify-native] 全部原生模块在 Electron ${expectedAbi} 下可用`)
