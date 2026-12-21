/**
 * 流程引擎测试环境
 *
 * 每个用例使用全新内存 SQLite（迁移全部执行），并把分发包内置插件自动导入
 * 临时外部插件目录后注册进全局 PluginManager、同步启停状态到新库。
 * 关闭 electron-log 文件落盘，避免测试产生日志文件。
 */

import { fileURLToPath } from 'url'
import { join } from 'path'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { afterEach, beforeEach } from 'vitest'
import {
    closeDatabaseConnection,
    getNativeDatabase,
    initializeDatabaseConnection
} from '../../src/main/database/drizzle'
import { runMigrations } from '../../src/main/database/drizzle/migrations'
import { initPluginSystem, pluginManager } from '../../src/main/plugins/plugin-manager'
import { registerBuiltinPluginTypes } from '../../src/main/plugins/type-registry'
import { ensureBuiltinPlugins } from '../../src/main/plugins/bundled'
import { logger } from '../../src/main/utils/logger'

// 顶层预注册插件类型：测试文件模块级 scanPluginDirectory（扫描分发包插件）需要类型表
registerBuiltinPluginTypes()

/** 迁移 SQL 目录（基于测试文件定位到源码目录） */
const testDir = fileURLToPath(new URL('.', import.meta.url))
const migrationsDir = join(testDir, '../../src/main/database/drizzle/migrations')

// 测试环境不落日志文件，仅保留控制台输出
logger.transports.file.level = false

/** 初始化一次内置插件注册（registry 全局唯一，仅注册一次） */
let pluginsInitialized = false

/** 当前用例的外部插件临时目录（分发包内置插件自动导入到此处） */
let externalPluginsDir = ''

/**
 * 每个用例前重建内存数据库、重建临时插件目录并同步插件状态
 */
beforeEach(async () => {
    initializeDatabaseConnection(':memory:')
    runMigrations(getNativeDatabase(), migrationsDir)
    // 全新临时目录：分发包内置插件（项目根 plugins/）自动导入
    externalPluginsDir = mkdtempSync(join(tmpdir(), 'corex-plugins-'))
    if (!pluginsInitialized) {
        await initPluginSystem(externalPluginsDir)
        pluginsInitialized = true
    } else {
        // 新库的 plugins 表为空：重新导入分发包 + 扫描 + 同步启停状态
        await ensureBuiltinPlugins(externalPluginsDir)
        pluginManager.scanExternal(externalPluginsDir)
        pluginManager.syncDatabase()
    }
})

/**
 * 每个用例后关闭数据库并清理临时插件目录
 */
afterEach(() => {
    closeDatabaseConnection()
    if (externalPluginsDir) {
        rmSync(externalPluginsDir, { recursive: true, force: true })
        externalPluginsDir = ''
    }
})

/** 迁移目录（供个别用例直接使用） */
export { migrationsDir }

/** 轮询等待运行结束 */
export async function waitForRun(runId: number, timeoutMs = 5000): Promise<string> {
    const start = Date.now()
    for (;;) {
        const row = getNativeDatabase()
            .prepare('SELECT status FROM flow_runs WHERE id = ?')
            .get(runId) as { status: string } | undefined
        if (row && row.status !== 'running') {
            return row.status
        }
        if (Date.now() - start > timeoutMs) {
            throw new Error(`运行 ${runId} 在 ${timeoutMs}ms 内未结束`)
        }
        await new Promise((resolve) => setTimeout(resolve, 20))
    }
}
