/**
 * 内嵌插件私有键值存储
 *
 * 按 plugin_key 隔离，值为 JSON 序列化文本；容量受限（单值 ≤ 64KB、单插件总量 ≤ 2MB），
 * 防止插件把大对象塞进业务数据库。重数据应走插件私有目录（data/plugin-data/<key>）。
 */

import { and, eq } from 'drizzle-orm'
import { db } from '../database/drizzle'
import { pluginStorage } from '../database/drizzle/schema'

/** 单值上限（字节） */
export const PLUGIN_STORAGE_VALUE_LIMIT = 64 * 1024
/** 单插件总量上限（字节） */
export const PLUGIN_STORAGE_TOTAL_LIMIT = 2 * 1024 * 1024

/**
 * 读取键值
 *
 * @param pluginKey 插件 key
 * @param key 键名
 * @returns 解析后的值（不存在返回 undefined）
 */
export function getPluginValue(pluginKey: string, key: string): unknown {
    const row = db
        .select({ value: pluginStorage.value })
        .from(pluginStorage)
        .where(and(eq(pluginStorage.plugin_key, pluginKey), eq(pluginStorage.key, key)))
        .get()
    if (!row) {
        return undefined
    }
    try {
        return JSON.parse(row.value) as unknown
    } catch {
        return undefined
    }
}

/**
 * 写入键值（同键覆盖）
 *
 * @param pluginKey 插件 key
 * @param key 键名
 * @param value 值（JSON 可序列化）
 * @throws 单值或总量超限时抛出异常
 */
export function setPluginValue(pluginKey: string, key: string, value: unknown): void {
    if (!key || key.length > 200) {
        throw new Error('存储键名不合法（长度 1~200）')
    }
    const serialized = JSON.stringify(value ?? null)
    if (Buffer.byteLength(serialized, 'utf-8') > PLUGIN_STORAGE_VALUE_LIMIT) {
        throw new Error(`存储值超出上限（单值 ≤ ${PLUGIN_STORAGE_VALUE_LIMIT / 1024}KB）`)
    }
    const others = db
        .select({ value: pluginStorage.value })
        .from(pluginStorage)
        .where(eq(pluginStorage.plugin_key, pluginKey))
        .all()
        .reduce((total, row) => total + Buffer.byteLength(row.value, 'utf-8'), 0)
    // 覆盖写入时先扣掉旧值占用
    const existing = db
        .select({ value: pluginStorage.value })
        .from(pluginStorage)
        .where(and(eq(pluginStorage.plugin_key, pluginKey), eq(pluginStorage.key, key)))
        .get()
    const existingSize = existing ? Buffer.byteLength(existing.value, 'utf-8') : 0
    if (
        others - existingSize + Buffer.byteLength(serialized, 'utf-8') >
        PLUGIN_STORAGE_TOTAL_LIMIT
    ) {
        throw new Error(`插件存储总量超出上限（≤ ${PLUGIN_STORAGE_TOTAL_LIMIT / 1024 / 1024}MB）`)
    }
    db.insert(pluginStorage)
        .values({
            plugin_key: pluginKey,
            key,
            value: serialized,
            updated_at: new Date().toISOString()
        })
        .onConflictDoUpdate({
            target: [pluginStorage.plugin_key, pluginStorage.key],
            set: { value: serialized, updated_at: new Date().toISOString() }
        })
        .run()
}

/**
 * 删除键值
 *
 * @param pluginKey 插件 key
 * @param key 键名
 */
export function removePluginValue(pluginKey: string, key: string): void {
    db.delete(pluginStorage)
        .where(and(eq(pluginStorage.plugin_key, pluginKey), eq(pluginStorage.key, key)))
        .run()
}

/**
 * 列出插件全部键名
 *
 * @param pluginKey 插件 key
 * @returns 键名列表（按写入顺序）
 */
export function listPluginKeys(pluginKey: string): string[] {
    return db
        .select({ key: pluginStorage.key })
        .from(pluginStorage)
        .where(eq(pluginStorage.plugin_key, pluginKey))
        .all()
        .map((row) => row.key)
}

/**
 * 清空插件全部键值
 *
 * @param pluginKey 插件 key
 */
export function clearPluginValues(pluginKey: string): void {
    db.delete(pluginStorage).where(eq(pluginStorage.plugin_key, pluginKey)).run()
}
