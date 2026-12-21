/**
 * RAG 反馈闭环测试（v3.0：kb_feedback 半衰衰减计数）
 *
 * 覆盖：事件分值（click +1 / dwell +1 / skip −0.5 / helpful +2 / unhelpful −1）、
 * 半衰衰减（90 天半衰：90 天前点击权重减半）、负反馈压低计数、冷启动中性分、
 * kb.click 兼容入口（写 kb_clicks 旧表）。
 * 使用内存 SQLite + 迁移。
 */

import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { join } from 'node:path'
import {
    closeDatabaseConnection,
    getNativeDatabase,
    initializeDatabaseConnection
} from '../src/main/database/drizzle'
import { db } from '../src/main/database/drizzle'
import { kbClicks } from '../src/main/database/drizzle/schema'
import { runMigrations } from '../src/main/database/drizzle/migrations'
import {
    getClickCounts,
    getDecayClickCounts,
    incrementClick,
    recordFeedback
} from '../src/main/rag/feedback'
import { clickScore } from '../src/main/rag/rerank/factors'

/** 迁移 SQL 目录 */
const migrationsDir = join(__dirname, '../src/main/database/drizzle/migrations')

beforeEach(() => {
    initializeDatabaseConnection(':memory:')
    runMigrations(getNativeDatabase(), migrationsDir)
})

afterEach(() => {
    closeDatabaseConnection()
})

/** 写入一条带指定时间的历史反馈（event_at 直接插库，测试衰减） */
function insertFeedbackAt(path: string, type: string, daysAgo: number): void {
    getNativeDatabase()
        .prepare(
            `INSERT INTO kb_feedback (file_path, event_type, event_at)
             VALUES (?, ?, datetime('now', 'localtime', ?))`
        )
        .run(path, type, `-${daysAgo} days`)
}

describe('RAG 反馈记录（recordFeedback）', () => {
    it('click 事件同时写旧表 kb_clicks（兼容）', () => {
        recordFeedback({ file_path: '/a.md', event_type: 'click' })
        const row = db.select().from(kbClicks).all()
        expect(row).toHaveLength(1)
        expect(row[0].click_count).toBe(1)
        expect(getClickCounts(['/a.md']).get('/a.md')).toBe(1)
    })

    it('incrementClick 兼容入口等价 click 事件', () => {
        incrementClick('/b.md')
        incrementClick('/b.md')
        expect(getClickCounts(['/b.md']).get('/b.md')).toBe(2)
    })

    it('dwell / skip / helpful / unhelpful 不写旧表（仅事件流）', () => {
        recordFeedback({ file_path: '/c.md', event_type: 'dwell', dwell_ms: 12000 })
        recordFeedback({ file_path: '/c.md', event_type: 'skip' })
        recordFeedback({ file_path: '/c.md', event_type: 'helpful' })
        recordFeedback({ file_path: '/c.md', event_type: 'unhelpful' })
        expect(getClickCounts(['/c.md']).get('/c.md')).toBeUndefined()
    })
})

describe('RAG 半衰衰减计数（getDecayClickCounts，D15 修复）', () => {
    it('冷启动：无反馈时计数为 0（点击因子中性，行为无害）', () => {
        const counts = getDecayClickCounts(['/a.md'], 90, Date.now())
        expect(counts.get('/a.md')).toBeUndefined()
    })

    it('90 天半衰：今天点击权重 1，90 天前点击权重 0.5', () => {
        insertFeedbackAt('/a.md', 'click', 0)
        insertFeedbackAt('/a.md', 'click', 90)
        const now = Date.now()
        const counts = getDecayClickCounts(['/a.md'], 90, now)
        const total = counts.get('/a.md') ?? 0
        // 今天 +1，90 天前 +0.5 → 1.5
        expect(total).toBeCloseTo(1.5, 3)
    })

    it('事件分值：helpful +2 / unhelpful −1 / skip −0.5 按半衰加权', () => {
        insertFeedbackAt('/b.md', 'helpful', 0)
        insertFeedbackAt('/b.md', 'unhelpful', 0)
        insertFeedbackAt('/b.md', 'skip', 0)
        const counts = getDecayClickCounts(['/b.md'], 90, Date.now())
        // 2 - 1 - 0.5 = 0.5
        expect(counts.get('/b.md')).toBeCloseTo(0.5, 5)
    })

    it('负反馈可把点击因子压到 0（skip 多于正反馈）', () => {
        insertFeedbackAt('/c.md', 'skip', 0)
        insertFeedbackAt('/c.md', 'skip', 0)
        insertFeedbackAt('/c.md', 'unhelpful', 0)
        const counts = getDecayClickCounts(['/c.md'], 90, Date.now())
        const decay = counts.get('/c.md') ?? 0
        expect(decay).toBeLessThan(0)
        // clickScore 对负计数截断到 0
        expect(clickScore(decay, 0.8)).toBe(0)
    })

    it('新反馈比旧反馈权重高（马太效应抑制）', () => {
        insertFeedbackAt('/d.md', 'click', 0)
        insertFeedbackAt('/d.md', 'click', 180)
        const counts = getDecayClickCounts(['/d.md'], 90, Date.now())
        const total = counts.get('/d.md') ?? 0
        // 今天 1 + 180 天前 0.25 = 1.25（旧点击大幅衰减，不永久霸榜）
        expect(total).toBeCloseTo(1.25, 3)
    })
})
