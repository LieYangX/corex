/**
 * 首页快捷启动程序服务
 *
 * 管理「一键打开程序」列表：增删查（SQLite 持久化，重启不丢）。
 * path 唯一约束保证同一程序不重复添加；展示名称随路径末段（无 .lnk 后缀）。
 */

import { asc, eq } from 'drizzle-orm'
import { db } from '../database/drizzle'
import { launchPrograms } from '../database/drizzle/schema'

/** 快捷启动程序条目 */
export interface LaunchProgramItem {
    /** 自增主键 */
    id: number
    /** 展示名称 */
    name: string
    /** 程序绝对路径 */
    path: string
}

/**
 * 列出全部快捷启动程序（按名称升序）
 *
 * @returns 程序列表
 */
export function listLaunchPrograms(): LaunchProgramItem[] {
    return db
        .select({ id: launchPrograms.id, name: launchPrograms.name, path: launchPrograms.path })
        .from(launchPrograms)
        .orderBy(asc(launchPrograms.name))
        .all()
}

/**
 * 添加快捷启动程序（路径已存在时幂等返回既有条目）
 *
 * @param name 展示名称
 * @param path 程序绝对路径
 * @returns 新增（或已存在）的条目
 */
export function addLaunchProgram(name: string, path: string): LaunchProgramItem {
    const inserted = db
        .insert(launchPrograms)
        .values({ name, path })
        .onConflictDoNothing({ target: launchPrograms.path })
        .run()
    if (inserted.changes === 0) {
        // 已存在（名称 / 路径相同）：直接返回既有条目
        const row = db.select().from(launchPrograms).where(eq(launchPrograms.path, path)).get()
        if (row) {
            return { id: row.id, name: row.name, path: row.path }
        }
    }
    const row = db.select().from(launchPrograms).where(eq(launchPrograms.path, path)).get()
    if (!row) {
        throw new Error('快捷启动程序保存失败')
    }
    return { id: row.id, name: row.name, path: row.path }
}

/**
 * 移除快捷启动程序
 *
 * @param id 条目 id
 * @returns 是否移除成功（不存在的 id 返回 false）
 */
export function removeLaunchProgram(id: number): boolean {
    const result = db.delete(launchPrograms).where(eq(launchPrograms.id, id)).run()
    return result.changes > 0
}
