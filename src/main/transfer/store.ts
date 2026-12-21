/**
 * 传输数据读写（设备 / 消息 / 文件）
 *
 * 只做数据存取与「行 → DTO」映射，不含业务编排：
 * 设备在线状态、事件广播、磁盘校验等都在 transfer.service 中处理。
 */

import { and, asc, desc, eq, gt, inArray, lt, sql } from 'drizzle-orm'
import { db } from '../database/drizzle'
import { transferDevices, transferFiles, transferMessages } from '../database/drizzle/schema'
import type { TransferDeviceDTO, TransferFileDTO, TransferMessageDTO } from '@shared/types'

/** 设备行 */
type DeviceRow = typeof transferDevices.$inferSelect

/** 消息行 */
type MessageRow = typeof transferMessages.$inferSelect

/** 文件行 */
type FileRow = typeof transferFiles.$inferSelect

/** 当前时间（本地时间字符串，与建表默认值一致） */
const NOW = sql`(datetime('now', 'localtime'))`

/**
 * 行转设备 DTO
 *
 * @param row 设备行
 * @returns 设备 DTO（online 由服务层补齐）
 */
function toDeviceDTO(row: DeviceRow): TransferDeviceDTO {
    return {
        id: row.id,
        name: row.name,
        ua: row.ua,
        lastIp: row.last_ip,
        blocked: row.blocked === 1,
        online: false,
        firstSeen: row.first_seen,
        lastSeen: row.last_seen
    }
}

/**
 * 行转消息 DTO
 *
 * @param row 消息行
 * @returns 消息 DTO
 */
function toMessageDTO(row: MessageRow): TransferMessageDTO {
    return {
        id: row.id,
        kind: row.kind === 'clipboard' ? 'clipboard' : 'text',
        direction: row.direction === 'mobile2pc' ? 'mobile2pc' : 'pc2mobile',
        deviceId: row.device_id,
        deviceName: row.device_name,
        content: row.content,
        pinned: row.pinned === 1,
        createdAt: row.created_at
    }
}

/**
 * 行转文件 DTO
 *
 * @param row 文件行
 * @param exists 磁盘上是否仍存在
 * @returns 文件 DTO
 */
function toFileDTO(row: FileRow, exists: boolean): TransferFileDTO {
    return {
        id: row.id,
        direction: row.direction === 'pc2mobile' ? 'pc2mobile' : 'mobile2pc',
        deviceId: row.device_id,
        deviceName: row.device_name,
        fileName: row.file_name,
        absPath: row.abs_path,
        size: row.size,
        status: row.status === 'done' ? 'done' : row.status === 'failed' ? 'failed' : 'ready',
        downloadedAt: row.downloaded_at,
        createdAt: row.created_at,
        exists
    }
}

// ---------------------------------------------------------------------------
// 设备
// ---------------------------------------------------------------------------

/**
 * 登记设备访问（不存在则新建，存在则刷新名称 / UA / IP / 最后访问时间）
 *
 * @param input 设备访问信息
 * @returns 设备 DTO
 */
export function upsertDevice(input: {
    id: string
    name: string
    ua: string
    ip: string
}): TransferDeviceDTO {
    const row = db
        .insert(transferDevices)
        .values({
            id: input.id,
            name: input.name,
            ua: input.ua,
            last_ip: input.ip
        })
        .onConflictDoUpdate({
            target: transferDevices.id,
            set: {
                name: input.name,
                ua: input.ua,
                last_ip: input.ip,
                last_seen: NOW
            }
        })
        .returning()
        .get() as DeviceRow
    return toDeviceDTO(row)
}

/**
 * 读取单个设备
 *
 * @param id 设备标识
 * @returns 设备 DTO（不存在返回 null）
 */
export function getDevice(id: string): TransferDeviceDTO | null {
    const row = db.select().from(transferDevices).where(eq(transferDevices.id, id)).get() as
        DeviceRow | undefined
    return row ? toDeviceDTO(row) : null
}

/**
 * 列出全部设备（按最后访问时间倒序）
 *
 * @returns 设备 DTO 列表
 */
export function listDevices(): TransferDeviceDTO[] {
    const rows = db
        .select()
        .from(transferDevices)
        .orderBy(desc(transferDevices.last_seen))
        .all() as DeviceRow[]
    return rows.map(toDeviceDTO)
}

/**
 * 更新设备名称 / 拉黑状态
 *
 * @param id 设备标识
 * @param patch 更新内容
 * @returns 是否更新到记录
 */
export function updateDevice(id: string, patch: { name?: string; blocked?: boolean }): boolean {
    const values: Record<string, unknown> = {}
    if (patch.name !== undefined) {
        values.name = patch.name
    }
    if (patch.blocked !== undefined) {
        values.blocked = patch.blocked ? 1 : 0
    }
    if (Object.keys(values).length === 0) {
        return false
    }
    const result = db.update(transferDevices).set(values).where(eq(transferDevices.id, id)).run()
    return result.changes > 0
}

/**
 * 删除设备记录
 *
 * @param id 设备标识
 * @returns 是否删除成功
 */
export function removeDevice(id: string): boolean {
    const result = db.delete(transferDevices).where(eq(transferDevices.id, id)).run()
    return result.changes > 0
}

// ---------------------------------------------------------------------------
// 消息（文字 / 剪贴板）
// ---------------------------------------------------------------------------

/**
 * 写入一条消息
 *
 * @param input 消息内容
 * @returns 消息 DTO
 */
export function addMessage(input: {
    kind: 'text' | 'clipboard'
    direction: 'pc2mobile' | 'mobile2pc'
    deviceId: string | null
    deviceName: string
    content: string
}): TransferMessageDTO {
    const row = db
        .insert(transferMessages)
        .values({
            kind: input.kind,
            direction: input.direction,
            device_id: input.deviceId,
            device_name: input.deviceName,
            content: input.content
        })
        .returning()
        .get() as MessageRow
    return toMessageDTO(row)
}

/**
 * 按 id 增量拉取消息（手机端断线重连后补齐）
 *
 * @param since 起始消息 id（不含，0 表示全部）
 * @param limit 最大条数
 * @param kind 可选类型过滤
 * @returns 消息 DTO 列表（按 id 升序）
 */
export function listMessagesSince(
    since: number,
    limit: number,
    kind?: 'text' | 'clipboard'
): TransferMessageDTO[] {
    const conditions = []
    if (since > 0) {
        conditions.push(gt(transferMessages.id, since))
    }
    if (kind) {
        conditions.push(eq(transferMessages.kind, kind))
    }
    const rows = db
        .select()
        .from(transferMessages)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(asc(transferMessages.id))
        .limit(limit)
        .all() as MessageRow[]
    return rows.map(toMessageDTO)
}

/**
 * 分页列出最近消息（电脑端列表用，按 id 倒序）
 *
 * @param limit 最大条数
 * @param before 只取 id 小于该值的消息（翻页游标，0 表示不限）
 * @param kind 可选类型过滤
 * @returns 消息 DTO 列表（按 id 降序）
 */
export function listRecentMessages(
    limit: number,
    before: number,
    kind?: 'text' | 'clipboard'
): TransferMessageDTO[] {
    const conditions = []
    if (before > 0) {
        conditions.push(lt(transferMessages.id, before))
    }
    if (kind) {
        conditions.push(eq(transferMessages.kind, kind))
    }
    const rows = db
        .select()
        .from(transferMessages)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(transferMessages.id))
        .limit(limit)
        .all() as MessageRow[]
    return rows.map(toMessageDTO)
}

/**
 * 读取某类型的最新一条消息（剪贴板面板用）
 *
 * @param kind 消息类型
 * @returns 消息 DTO（无记录返回 null）
 */
export function getLatestMessage(kind: 'text' | 'clipboard'): TransferMessageDTO | null {
    const row = db
        .select()
        .from(transferMessages)
        .where(eq(transferMessages.kind, kind))
        .orderBy(desc(transferMessages.id))
        .limit(1)
        .get() as MessageRow | undefined
    return row ? toMessageDTO(row) : null
}

/**
 * 删除单条消息
 *
 * @param id 消息 id
 * @returns 是否删除成功
 */
export function removeMessage(id: number): boolean {
    const result = db.delete(transferMessages).where(eq(transferMessages.id, id)).run()
    return result.changes > 0
}

/**
 * 清空消息（置顶消息保留）
 *
 * @param kind 可选类型过滤
 * @returns 删除条数
 */
export function clearMessages(kind?: 'text' | 'clipboard'): number {
    const where = kind
        ? and(eq(transferMessages.kind, kind), eq(transferMessages.pinned, 0))
        : eq(transferMessages.pinned, 0)
    const result = db.delete(transferMessages).where(where).run()
    return result.changes
}

// ---------------------------------------------------------------------------
// 文件
// ---------------------------------------------------------------------------

/**
 * 写入一条文件记录
 *
 * @param input 文件元信息
 * @returns 文件 DTO
 */
export function addFile(input: {
    direction: 'mobile2pc' | 'pc2mobile'
    deviceId: string | null
    deviceName: string
    fileName: string
    absPath: string
    size: number
}): TransferFileDTO {
    const row = db
        .insert(transferFiles)
        .values({
            direction: input.direction,
            device_id: input.deviceId,
            device_name: input.deviceName,
            file_name: input.fileName,
            abs_path: input.absPath,
            size: input.size
        })
        .returning()
        .get() as FileRow
    return toFileDTO(row, true)
}

/**
 * 列出文件记录（按创建时间倒序）
 *
 * @param direction 方向
 * @param status 可选状态过滤
 * @returns 文件 DTO 列表（exists 统一为 true，由服务层按磁盘实况校正）
 */
export function listFiles(
    direction: 'mobile2pc' | 'pc2mobile',
    status?: 'ready' | 'done' | 'failed'
): TransferFileDTO[] {
    const conditions = [eq(transferFiles.direction, direction)]
    if (status) {
        conditions.push(eq(transferFiles.status, status))
    }
    const rows = db
        .select()
        .from(transferFiles)
        .where(and(...conditions))
        .orderBy(desc(transferFiles.id))
        .all() as FileRow[]
    return rows.map((row) => toFileDTO(row, true))
}

/**
 * 读取单个文件记录
 *
 * @param id 文件 id
 * @returns 文件 DTO（不存在返回 null）
 */
export function getFile(id: number): TransferFileDTO | null {
    const row = db.select().from(transferFiles).where(eq(transferFiles.id, id)).get() as
        FileRow | undefined
    return row ? toFileDTO(row, true) : null
}

/**
 * 标记文件已被手机下载
 *
 * @param id 文件 id
 */
export function markFileDownloaded(id: number): void {
    db.update(transferFiles).set({ downloaded_at: NOW }).where(eq(transferFiles.id, id)).run()
}

/**
 * 批量更新文件状态（磁盘文件丢失时标记 failed）
 *
 * @param ids 文件 id 列表
 * @param status 目标状态
 */
export function updateFileStatus(ids: number[], status: 'ready' | 'done' | 'failed'): void {
    if (ids.length === 0) {
        return
    }
    db.update(transferFiles).set({ status }).where(inArray(transferFiles.id, ids)).run()
}

/**
 * 删除文件记录
 *
 * @param id 文件 id
 * @returns 是否删除成功
 */
export function removeFile(id: number): boolean {
    const result = db.delete(transferFiles).where(eq(transferFiles.id, id)).run()
    return result.changes > 0
}

/**
 * 统计文件条数
 *
 * @param direction 方向
 * @param status 可选状态过滤
 * @returns 条数
 */
export function countFiles(direction: 'mobile2pc' | 'pc2mobile', status?: string): number {
    const conditions = [eq(transferFiles.direction, direction)]
    if (status) {
        conditions.push(eq(transferFiles.status, status))
    }
    const row = db
        .select({ value: sql<number>`count(*)` })
        .from(transferFiles)
        .where(and(...conditions))
        .get() as { value: number } | undefined
    return row?.value ?? 0
}

/**
 * 统计消息条数
 *
 * @returns 条数
 */
export function countMessages(): number {
    const row = db
        .select({ value: sql<number>`count(*)` })
        .from(transferMessages)
        .get() as { value: number } | undefined
    return row?.value ?? 0
}
