/**
 * 知识库跳过标记服务
 *
 * 记录「无法向量化」的文件，避免自动维护与手动处理反复重试同一批必然失败的文件：
 * - 超过单文件大小上限（确定性跳过，文件缩小后 mtime 变化会自动回到待处理）
 * - 向量化过程抛错（读取失败 / 嵌入子进程异常等，原因原文一并记录）
 *
 * 文件被修改（mtime 变化）后标记自动失效、回到待处理重新评估；
 * 也可在知识库「跳过文件」页一键取消标记（系统性问题修好后重试）。
 */

import { and, eq, inArray, sql } from 'drizzle-orm'
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { db } from '../database/drizzle'
import { kbFiles } from '../database/drizzle/schema'
import type { KbSkippedFile } from '@shared/types'

/** 跳过原因最大长度（错误信息可能很长，截断后再落库，列表悬停展示够用） */
const SKIP_REASON_MAX = 200

/** 「已跳过」状态值 */
const SKIP_STATUS = 'skipped'

/**
 * 判定为系统性失败的最少文件数
 *
 * 少量文件失败多是个别文件问题（内容 / 格式异常），应当逐个标记跳过；
 * 一批文件同时失败且原因一致才视为系统性问题（模型缺失 / 推理进程崩溃）。
 */
const SYSTEMIC_FAILURE_MIN = 3

/** 参与跳过标记的文件元信息（扫描结果 / 待向量化文件均可直接传入） */
interface SkippableFile {
    path: string
    name: string
    size: number
    mtime: string
}

/**
 * 截断过长的跳过原因
 *
 * @param reason 原始原因
 * @returns 截断后的原因
 */
function truncateReason(reason: string): string {
    return reason.length > SKIP_REASON_MAX ? `${reason.slice(0, SKIP_REASON_MAX)}…` : reason
}

/**
 * 检测本轮批量向量化是否属于「系统性失败」（一批文件全部失败且原因一致）
 *
 * 模型缺失 / 嵌入子进程崩溃等系统性问题会让整批文件同时失败，
 * 此时不应把整库文件都标记为跳过（否则模型修好后还要逐个恢复）；
 * 少于 {@link SYSTEMIC_FAILURE_MIN} 个文件的失败按个别文件处理，照常标记。
 *
 * @param items 批量向量化结果条目
 * @returns 系统性失败原因（非系统性失败返回空串）
 */
export function detectSystemicFailure(items: Array<{ ok: boolean; error?: string }>): string {
    if (items.length < SYSTEMIC_FAILURE_MIN) return ''
    if (items.some((item) => item.ok)) return ''
    const first = items[0].error ?? ''
    // 原因不一致说明是单文件问题（格式 / 内容异常），不是系统性故障
    return items.every((item) => (item.error ?? '') === first) ? first : ''
}

/**
 * 把向量化失败的文件标记为「已跳过」（原因 = 失败详情，供列表排查）
 *
 * 已有记录（含已索引记录）会被覆盖为跳过态：跳过表示「不再处理」，
 * 失败场景下不存在可用向量。
 *
 * @param files 失败的文件列表
 * @param errorText 失败原因（批量场景取首条错误）
 */
export function markVectorizeFailures(files: SkippableFile[], errorText: string): void {
    const detail = truncateReason(errorText.trim() || '未知原因')
    writeSkips(files, `向量化失败：${detail}`)
}

/**
 * 写入跳过记录（存在则覆盖）
 *
 * @param files 待标记文件
 * @param reason 统一的跳过原因
 */
function writeSkips(files: SkippableFile[], reason: string): void {
    for (const file of files) {
        const values = {
            file_path: file.path,
            file_name: file.name,
            file_size: file.size,
            mtime: file.mtime,
            chunk_count: 0,
            status: SKIP_STATUS,
            skip_reason: reason
        }
        db.insert(kbFiles)
            .values(values)
            .onConflictDoUpdate({
                target: kbFiles.file_path,
                set: {
                    file_name: values.file_name,
                    file_size: values.file_size,
                    mtime: values.mtime,
                    chunk_count: 0,
                    status: SKIP_STATUS,
                    skip_reason: values.skip_reason,
                    updated_at: sql`(datetime('now','localtime'))`
                }
            })
            .run()
    }
}

/**
 * 列出仍有效的跳过标记
 *
 * 逐条与磁盘比对：文件已删除、或修改时间已变化（内容变了需重新评估）的记录
 * 视为失效并删除，保证列表里永远是「当下仍无法向量化」的文件。
 *
 * @returns 跳过文件列表（按路径升序）
 */
export async function listSkippedFiles(): Promise<KbSkippedFile[]> {
    const rows = db.select().from(kbFiles).where(eq(kbFiles.status, SKIP_STATUS)).all()
    const valid: KbSkippedFile[] = []
    const stalePaths: string[] = []
    for (const row of rows) {
        const absPath = resolve(row.file_path)
        const info = await stat(absPath).catch(() => null)
        // 文件已删除或已被修改：标记失效，回到待处理由下一轮重新评估
        if (!info || info.mtime.toISOString() !== row.mtime) {
            stalePaths.push(absPath)
            continue
        }
        valid.push({
            name: row.file_name,
            path: absPath,
            size: row.file_size,
            mtime: row.mtime,
            reason: row.skip_reason || '未记录原因'
        })
    }
    if (stalePaths.length > 0) {
        db.delete(kbFiles).where(inArray(kbFiles.file_path, stalePaths)).run()
    }
    return valid.sort((a, b) => a.path.localeCompare(b.path))
}

/**
 * 取消跳过标记（传 paths 只清指定文件，不传清全部）
 *
 * 只删除「已跳过」记录，已索引记录的向量与状态不受影响；
 * 清除后文件回到未索引，下一轮自动维护或手动向量化会重新尝试。
 *
 * @param paths 目标文件绝对路径（可空，空 = 全部）
 * @returns 清除的标记条数
 */
export async function unskipFiles(paths?: string[]): Promise<number> {
    if (paths && paths.length > 0) {
        const normalized = paths.map((path) => resolve(path))
        const result = db
            .delete(kbFiles)
            .where(and(inArray(kbFiles.file_path, normalized), eq(kbFiles.status, SKIP_STATUS)))
            .run()
        return result.changes
    }
    return db.delete(kbFiles).where(eq(kbFiles.status, SKIP_STATUS)).run().changes
}
