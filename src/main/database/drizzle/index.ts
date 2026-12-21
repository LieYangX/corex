/**
 * Drizzle ORM 数据库实例
 */

import Database from 'better-sqlite3'
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import { getLoadablePath } from 'sqlite-vec'
import * as schema from './schema'

export { schema }
export * from './schema'

let nativeDatabase: Database.Database | null = null

export let db: BetterSQLite3Database<typeof schema>

/**
 * 初始化 SQLite 与 Drizzle 实例
 *
 * @param databasePath 数据库文件路径
 */
export function initializeDatabaseConnection(databasePath: string): void {
    if (nativeDatabase) return

    nativeDatabase = new Database(databasePath)
    nativeDatabase.pragma('journal_mode = WAL')
    nativeDatabase.pragma('foreign_keys = ON')
    nativeDatabase.pragma('busy_timeout = 5000')
    // 注册 sqlite-vec 向量检索扩展（vec_distance_cosine 等 SQL 函数）
    nativeDatabase.loadExtension(resolveVecLoadablePath())
    db = drizzle(nativeDatabase, { schema, logger: false })
}

/**
 * 解析 sqlite-vec 扩展可加载路径
 *
 * 打包后 DLL 被 electron-builder asarUnpack 解包到 app.asar.unpacked，
 * 而 getLoadablePath 返回 app.asar 内路径（SQLite 无法从 asar 加载原生扩展），
 * 需替换为 .unpacked 真实路径；开发/测试环境返回 node_modules 真实路径。
 * 不依赖 electron.app 判断，便于 vitest（系统 Node）直接引用本模块。
 *
 * @returns 扩展文件绝对路径
 */
function resolveVecLoadablePath(): string {
    const raw = getLoadablePath()
    return raw.includes('app.asar') ? raw.replace('app.asar', 'app.asar.unpacked') : raw
}

/**
 * 获取底层 SQLite 连接
 *
 * @returns SQLite 连接
 */
export function getNativeDatabase(): Database.Database {
    if (!nativeDatabase) {
        throw new Error('数据库尚未初始化')
    }
    return nativeDatabase
}

/**
 * 关闭数据库连接
 *
 */
export function closeDatabaseConnection(): void {
    nativeDatabase?.close()
    nativeDatabase = null
}
