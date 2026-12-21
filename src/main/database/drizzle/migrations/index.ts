/**
 * 数据库迁移运行器
 * 每个迁移文件在独立事务中执行，失败时阻止应用启动
 */

import type Database from 'better-sqlite3'
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'

const META_TABLE = '__drizzle_migrations'

interface MigrationRecord {
    hash: string
}

/**
 * 运行所有待执行迁移
 *
 * @param database SQLite 连接
 * @param migrationsDir 迁移目录
 */
export function runMigrations(database: Database.Database, migrationsDir: string): void {
    const files = readdirSync(migrationsDir)
        .filter((file) => file.endsWith('.sql'))
        .sort()
    if (files.length === 0) {
        throw new Error(`迁移目录中没有 SQL 文件: ${migrationsDir}`)
    }

    database.exec(
        `CREATE TABLE IF NOT EXISTS ${META_TABLE} (
            hash TEXT PRIMARY KEY,
            created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        )`
    )
    const appliedRows = database
        .prepare(`SELECT hash FROM ${META_TABLE} ORDER BY hash`)
        .all() as MigrationRecord[]
    const appliedMigrations = new Set(appliedRows.map((row) => row.hash))
    const recordMigration = database.prepare(
        `INSERT INTO ${META_TABLE} (hash) VALUES (?) ON CONFLICT(hash) DO NOTHING`
    )

    for (const file of files) {
        const hash = file.replace(/\.sql$/, '')
        if (appliedMigrations.has(hash)) continue

        const sql = readFileSync(join(migrationsDir, file), 'utf-8')
        const applyMigration = database.transaction(() => {
            database.exec(sql)
            recordMigration.run(hash)
        })
        try {
            applyMigration()
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error)
            throw new Error(`迁移 ${hash} 失败: ${message}`)
        }
    }
}
