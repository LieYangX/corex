/**
 * RAG 点击计数服务（三因子重排的点击因子数据源）
 *
 * 检索结果卡点击打开文件 → 调 kb.click 计数 +1（fire-and-forget，不阻塞 UI）；
 * 计数存 kb_clicks 表（file_path 主键），无记录 = 0 次。
 */

import { inArray } from 'drizzle-orm'
import { sql } from 'drizzle-orm'
import { db } from '../database/drizzle'
import { kbClicks } from '../database/drizzle/schema'

/**
 * 点击计数 +1（upsert，首次插入为 1）
 *
 * fire-and-forget：调用方不等待也不依赖返回值。
 *
 * @param filePath 被点击打开的文件绝对路径
 */
export function incrementClick(filePath: string): void {
    try {
        db.insert(kbClicks)
            .values({ file_path: filePath, click_count: 1 })
            .onConflictDoUpdate({
                target: kbClicks.file_path,
                set: {
                    click_count: sql`${kbClicks.click_count} + 1`,
                    updated_at: sql`(datetime('now', 'localtime'))`
                }
            })
            .run()
    } catch {
        // 埋点失败不影响主流程（计数为尽力而为的行为因子）
    }
}

/**
 * 批量读取点击计数（重排时按候选文件一次取回）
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
