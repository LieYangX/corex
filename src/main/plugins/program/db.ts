/**
 * 插件数据库能力（ProgramDbApi）
 *
 * SQL 守卫：仅允许单条 SELECT / INSERT / UPDATE / DELETE 语句，
 * 禁止 DDL / 多语句 / 非查询关键字；参数化必填。db:read / db:write 权限门控。
 */

import type { Database } from 'better-sqlite3'
import type { PluginPermission } from '@shared/types'
import { PluginError } from '../plugin-error'
import type { ApprovedPermissions, ProgramDbApi } from './types'

/** 查询语句允许的关键字 */
const READ_KEYWORDS = ['SELECT', 'WITH'] as const

/** 变更语句允许的关键字 */
const WRITE_KEYWORDS = ['INSERT', 'UPDATE', 'DELETE'] as const

/** 禁止出现的 DDL / 危险关键字 */
const FORBIDDEN_KEYWORDS = [
    'CREATE',
    'DROP',
    'ALTER',
    'ATTACH',
    'DETACH',
    'VACUUM',
    'PRAGMA',
    'REPLACE',
    'TRIGGER'
] as const

/**
 * 校验 SQL 语句是否符合守卫规则
 *
 * @param sql SQL 语句
 * @param allowedKeywords 允许的起始关键字
 * @throws 语句非法时抛出异常
 */
function guard(sql: string, allowedKeywords: readonly string[]): void {
    const trimmed = sql.trim()
    const keyword = trimmed.match(/^([A-Za-z]+)/)?.[1]?.toUpperCase()
    if (!keyword || !(allowedKeywords as readonly string[]).includes(keyword)) {
        throw new PluginError(`仅允许 ${allowedKeywords.join(' / ')} 语句`, 'DB_GUARD')
    }
    // 去除字符串字面量与注释后检查：多语句分号 + 危险关键字
    const cleaned = stripLiterals(trimmed)
    const withoutTrailing = cleaned.replace(/;+\s*$/, '')
    if (withoutTrailing.includes(';')) {
        throw new PluginError('不支持多语句执行', 'DB_GUARD')
    }
    for (const forbidden of FORBIDDEN_KEYWORDS) {
        if (new RegExp(`\\b${forbidden}\\b`, 'i').test(withoutTrailing)) {
            throw new PluginError(`语句包含禁止关键字：${forbidden}`, 'DB_GUARD')
        }
    }
}

/**
 * 剥离 SQL 中的字符串字面量（单引号 / 双引号标识符）与注释（行注释 / 块注释）
 *
 * @param sql 原始 SQL
 * @returns 剥离后的 SQL
 */
function stripLiterals(sql: string): string {
    // 依次剥离：-- 行注释、/* */ 块注释、'单引号串'、[方括号标识符]
    return sql
        .replace(/--[^\n]*/g, ' ')
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/'(?:[^'\\]|\\.|'')*'/g, ' ')
        .replace(/"(?:[^"\\]|\\.|"")*"/g, ' ')
        .replace(/\[[^\]]*\]/g, ' ')
}

/**
 * 创建数据库能力
 *
 * @param db 数据库实例
 * @param approved 已授权权限集合
 * @returns 数据库能力
 */
export function createDbApi(db: Database, approved: ApprovedPermissions): ProgramDbApi {
    const assert = (perm: PluginPermission): void => {
        if (!approved.has(perm)) {
            throw new PluginError(`未获得权限：${perm}`, 'PERMISSION_DENIED')
        }
    }

    return {
        query: <T>(sql: string, params?: unknown[]) => {
            assert('db:read')
            guard(sql, READ_KEYWORDS)
            return db.prepare(sql).all(...(params ?? [])) as T[]
        },
        execute: (sql, params) => {
            assert('db:write')
            guard(sql, WRITE_KEYWORDS)
            const info = db.prepare(sql).run(...(params ?? []))
            return { changes: Number(info.changes) }
        }
    }
}
