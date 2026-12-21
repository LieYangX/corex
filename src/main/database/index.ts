/**
 * 数据库连接初始化
 */

import { app } from 'electron'
import { closeDatabaseConnection, getNativeDatabase, initializeDatabaseConnection } from './drizzle'
import { runMigrations } from './drizzle/migrations'
import { migrationsDir } from './drizzle/migrations/paths'
import { getAppDataPath } from '../utils/app-data-path'
import { logger } from '../utils/logger'

let initialized = false

/**
 * 获取数据库文件路径
 *
 * 开发环境使用项目根目录 data 目录下的 starter-dev.db，方便查看和重置；
 * 打包后使用用户数据目录 data 目录下的 starter.db，遵循标准桌面应用规范。
 *
 * @returns 数据库文件绝对路径
 */
export function getDbPath(): string {
    return getAppDataPath(app.isPackaged ? 'starter.db' : 'starter-dev.db')
}

/**
 * 初始化数据库连接并执行迁移
 *
 */
export async function initDatabase(): Promise<void> {
    if (initialized) return

    const databasePath = getDbPath()
    logger.info('数据库初始化，路径：', databasePath)
    initializeDatabaseConnection(databasePath)
    try {
        runMigrations(getNativeDatabase(), migrationsDir)
        initialized = true
    } catch (error: unknown) {
        closeDatabaseConnection()
        throw error
    }
}

/**
 * 关闭数据库连接
 *
 */
export function closeDatabase(): void {
    closeDatabaseConnection()
    initialized = false
}

/**
 * 获取数据库初始化状态
 *
 * @returns 数据库初始化状态
 */
export function getDbStatus(): { initialized: boolean } {
    return { initialized }
}
