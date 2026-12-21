/**
 * 只读检查 ASAR 内容边界，阻止开发脚本、插件源码和私有数据进入安装包。
 *
 * 用法：node scripts/verify-packaged-content.mjs [app.asar 路径]
 * @author xiangwei
 */

import { listPackage } from '@electron/asar'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** ASAR 内允许的顶层目录；生产依赖由 electron-builder 单独收集。 */
const ALLOWED_DIRECTORIES = new Set(['out', 'node_modules'])

/** 防止空包或缺入口的归档误通过。 */
const REQUIRED_FILES = [
    'package.json',
    'out/main/index.js',
    'out/preload/index.js',
    'out/renderer/index.html'
]

/**
 * 校验现有归档，不提取或执行其中的文件。
 *
 * @param {string} archivePath ASAR 绝对路径或当前目录下的相对路径
 * @returns {number} 归档中的条目数量
 * @throws {Error} 存在越界条目、缺少入口或归档不可读时抛出
 * @author xiangwei
 */
export function verifyPackagedContent(archivePath) {
    const archive = resolve(archivePath)
    const entries = listPackage(archive).map((entry) =>
        entry.replace(/\\/g, '/').replace(/^\/+/, '')
    )
    const unexpected = entries.filter(
        (entry) => entry !== 'package.json' && !ALLOWED_DIRECTORIES.has(entry.split('/')[0])
    )
    if (unexpected.length > 0) {
        throw new Error(
            `ASAR 含 ${unexpected.length} 个非运行时条目：${unexpected.slice(0, 12).join(', ')}`
        )
    }
    const present = new Set(entries)
    const missing = REQUIRED_FILES.filter((entry) => !present.has(entry))
    if (missing.length > 0) {
        throw new Error(`ASAR 缺少运行入口：${missing.join(', ')}`)
    }
    return entries.length
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const target = process.argv[2] ?? 'dist/win-unpacked/resources/app.asar'
    try {
        const count = verifyPackagedContent(target)
        console.log(`[verify-content] ASAR 内容边界通过（${count} 个条目）`)
    } catch (error) {
        console.error(`[verify-content] ${error instanceof Error ? error.message : String(error)}`)
        process.exitCode = 1
    }
}
