/**
 * RAG 反馈闭环服务（v3.0：替代 clicks.ts 作为点击因子数据源）
 *
 * 检索结果卡打开 / 停留 / 跳过 / 显式反馈统一落 kb_feedback 表：
 * - click 点击打开（+1，现有埋点升级）
 * - dwell 停留正反馈（打开后停留 ≥ dwellPositiveMs 关闭，+1 强化）
 * - skip 跳过负反馈（打开后很快返回 / 结果卡「无帮助」，−0.5）
 * - helpful / unhelpful 显式反馈（+2 / −1）
 *
 * 点击因子 = 按事件时间半衰衰减聚合（D15 修复）：
 *   decay_count = Σ w_type × 0.5^(age_days / clickHalfLifeDays)
 * 累计点击无衰减是马太效应源头（热门旧文档永久霸榜），90 天半衰让
 * 反馈信号随时间回归真实使用。旧 kb_clicks 表保留兼容（kb.click 仍写）。
 */

import { inArray } from 'drizzle-orm'
import { db } from '../database/drizzle'
import { kbClicks, kbFeedback } from '../database/drizzle/schema'
import { sql } from 'drizzle-orm'

/** 反馈事件类型 */
export type FeedbackEventType = 'click' | 'dwell' | 'skip' | 'helpful' | 'unhelpful'

/** 事件分值（半衰衰减聚合的权重基数） */
const EVENT_WEIGHTS: Record<FeedbackEventType, number> = {
    click: 1,
    dwell: 1,
    skip: -0.5,
    helpful: 2,
    unhelpful: -1
}

/**
 * 记录一条反馈事件（fire-and-forget：调用方不等待也不依赖返回值）
 *
 * @param input 反馈入参（文件路径 + 事件类型 + 可选停留时长）
 */
export function recordFeedback(input: {
    file_path: string
    event_type: FeedbackEventType
    dwell_ms?: number
}): void {
    try {
        db.insert(kbFeedback)
            .values({
                file_path: input.file_path,
                event_type: input.event_type,
                ...(typeof input.dwell_ms === 'number' ? { dwell_ms: input.dwell_ms } : {})
            })
            .run()
        // 兼容保留：click 事件同时写旧表（旧查询路径 / 旧调用方仍可读）
        if (input.event_type === 'click') {
            db.insert(kbClicks)
                .values({ file_path: input.file_path, click_count: 1 })
                .onConflictDoUpdate({
                    target: kbClicks.file_path,
                    set: {
                        click_count: sql`${kbClicks.click_count} + 1`,
                        updated_at: sql`(datetime('now', 'localtime'))`
                    }
                })
                .run()
        }
    } catch {
        // 埋点失败不影响主流程（计数为尽力而为的行为因子）
    }
}

/**
 * 点击计数 +1（v2.2 兼容入口，等价 recordFeedback({ event_type: 'click' })）
 *
 * @param filePath 被点击打开的文件绝对路径
 */
export function incrementClick(filePath: string): void {
    recordFeedback({ file_path: filePath, event_type: 'click' })
}

/**
 * 批量读取点击计数（v2.2 兼容接口：累计计数，无衰减）
 *
 * 新代码请用 getDecayClickCounts（半衰衰减，D15 修复）。
 *
 * @param paths 文件绝对路径列表
 * @returns 路径 → 点击次数映射（无记录为 0）
 */
export function getClickCounts(paths: string[]): Map<string, number> {
    const result = new Map<string, number>()
    if (paths.length === 0) {
        return result
    }
    try {
        const rows = db
            .select({ file_path: kbClicks.file_path, click_count: kbClicks.click_count })
            .from(kbClicks)
            .where(inArray(kbClicks.file_path, paths))
            .all()
        for (const row of rows) {
            result.set(row.file_path, row.click_count)
        }
    } catch {
        // 读取失败按全 0 处理（不阻塞检索）
    }
    return result
}

/**
 * 批量读取半衰衰减反馈计数（点击因子数据源，D15 修复）
 *
 * decay_count = Σ w_type × 0.5^(age_days / halfLifeDays)
 * 90 天半衰：90 天前的点击权重减半，热门旧文档不再永久霸榜。
 *
 * @param paths 文件绝对路径列表
 * @param halfLifeDays 半衰期（天，默认 90）
 * @param now 当前时间戳（测试可注入）
 * @returns 路径 → 衰减计数映射（无记录为 0，负反馈可累计为负）
 */
export function getDecayClickCounts(
    paths: string[],
    halfLifeDays = 90,
    now: number = Date.now()
): Map<string, number> {
    const result = new Map<string, number>()
    if (paths.length === 0) {
        return result
    }
    try {
        const rows = db
            .select({
                file_path: kbFeedback.file_path,
                event_type: kbFeedback.event_type,
                event_at: kbFeedback.event_at
            })
            .from(kbFeedback)
            .where(inArray(kbFeedback.file_path, paths))
            .all()
        // 按文件聚合衰减加权（事件时间越近权重越高）
        const totals = new Map<string, number>()
        for (const row of rows) {
            const weight = EVENT_WEIGHTS[row.event_type as FeedbackEventType] ?? 0
            if (weight === 0) {
                continue
            }
            const ageMs = now - Date.parse(`${row.event_at}`.replace(' ', 'T'))
            const ageDays = Number.isFinite(ageMs) && ageMs > 0 ? ageMs / 86400000 : 0
            const decay = Math.pow(0.5, ageDays / halfLifeDays)
            totals.set(row.file_path, (totals.get(row.file_path) ?? 0) + weight * decay)
        }
        for (const [path, total] of totals) {
            result.set(path, total)
        }
    } catch {
        // 读取失败按全 0 处理（不阻塞检索）
    }
    return result
}
