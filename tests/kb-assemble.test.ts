/**
 * RAG 上下文组装测试（v3.0 Layer 5：child → parent 聚合）
 *
 * 覆盖：同 parent 多 child 合并为 1 条（保留组内最高分代表 + 高亮）、
 * 同文件多 parent 限流（maxPerFile）、旧索引（无 section_index）退化为
 * 每 child 一条、context 统计（parent 数 / token 估算）。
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
import { kbChunks, kbSections } from '../src/main/database/drizzle/schema'
import { runMigrations } from '../src/main/database/drizzle/migrations'
import { assembleHits, type AssembleInput } from '../src/main/rag/assemble'

/** 迁移 SQL 目录 */
const migrationsDir = join(__dirname, '../src/main/database/drizzle/migrations')

/** 构造组装输入 */
function input(filePath: string, chunkIndex: number, score: number): AssembleInput {
    return {
        file_path: filePath,
        chunk_index: chunkIndex,
        chunk_text: `块${chunkIndex}文本`,
        score
    }
}

beforeEach(() => {
    initializeDatabaseConnection(':memory:')
    runMigrations(getNativeDatabase(), migrationsDir)
})

afterEach(() => {
    closeDatabaseConnection()
})

describe('RAG 上下文组装（assembleHits）', () => {
    it('同 parent 多 child 合并为 1 条：保留组内最高分代表与高亮', () => {
        // 文件 A：section 0 含 child 0、1（同 parent）
        db.insert(kbChunks)
            .values([
                { file_path: '/a.md', chunk_index: 0, chunk_text: '块0', section_index: 0 },
                { file_path: '/a.md', chunk_index: 1, chunk_text: '块1', section_index: 0 }
            ])
            .run()
        db.insert(kbSections)
            .values({
                file_path: '/a.md',
                section_index: 0,
                section_title: '标题A',
                section_text: '父段全文内容'
            })
            .run()
        const { hits, context } = assembleHits(getNativeDatabase(), [
            input('/a.md', 0, 0.5),
            input('/a.md', 1, 0.9)
        ])
        // 合并为 1 条：代表 = 高分 child（index 1），文本 = parent 全文
        expect(hits).toHaveLength(1)
        expect(hits[0].chunk_index).toBe(1)
        expect(hits[0].score).toBe(0.9)
        expect(hits[0].chunk_text).toBe('父段全文内容')
        expect(hits[0].section_title).toBe('标题A')
        expect(hits[0].section_index).toBe(0)
        expect(hits[0].highlight).toBe('块1文本')
        // context 统计：1 个 parent，token ≈ 父段字符数
        expect(context?.parents).toBe(1)
        expect(context?.tokens).toBe('父段全文内容'.length)
    })

    it('同文件多 parent 命中限流（默认最多 2 条）', () => {
        // 文件 A：3 个 parent 各 1 个 child
        for (let section = 0; section < 3; section++) {
            db.insert(kbChunks)
                .values({
                    file_path: '/a.md',
                    chunk_index: section,
                    chunk_text: `块${section}`,
                    section_index: section
                })
                .run()
            db.insert(kbSections)
                .values({
                    file_path: '/a.md',
                    section_index: section,
                    section_title: null,
                    section_text: `父段${section}`
                })
                .run()
        }
        const { hits } = assembleHits(getNativeDatabase(), [
            input('/a.md', 0, 0.3),
            input('/a.md', 1, 0.7),
            input('/a.md', 2, 0.9)
        ])
        // 保留前二高分 parent（section 2、1），section 0 被限流
        expect(hits).toHaveLength(2)
        expect(hits.map((hit) => hit.section_index)).toEqual([2, 1])
    })

    it('无 section_index（旧索引）退化为每 child 一条', () => {
        db.insert(kbChunks)
            .values([
                { file_path: '/old.md', chunk_index: 0, chunk_text: '旧块0', section_index: null },
                { file_path: '/old.md', chunk_index: 1, chunk_text: '旧块1', section_index: null }
            ])
            .run()
        const { hits, context } = assembleHits(getNativeDatabase(), [
            input('/old.md', 0, 0.5),
            input('/old.md', 1, 0.6)
        ])
        // 旧索引无 parent 映射：保持每 child 一条
        expect(hits).toHaveLength(2)
        expect(context?.parents).toBe(0)
    })

    it('整体按分降序（parent 聚合后与原始排序一致）', () => {
        for (const [path, section, text] of [
            ['/a.md', 0, '父段A'],
            ['/b.md', 0, '父段B']
        ] as const) {
            db.insert(kbChunks)
                .values({
                    file_path: path,
                    chunk_index: 0,
                    chunk_text: text,
                    section_index: section
                })
                .run()
            db.insert(kbSections)
                .values({
                    file_path: path,
                    section_index: section,
                    section_title: null,
                    section_text: text
                })
                .run()
        }
        const { hits } = assembleHits(getNativeDatabase(), [
            input('/b.md', 0, 0.9),
            input('/a.md', 0, 0.4)
        ])
        expect(hits.map((hit) => hit.file_path)).toEqual(['/b.md', '/a.md'])
    })

    it('空输入直接返回', () => {
        const { hits, context } = assembleHits(getNativeDatabase(), [])
        expect(hits).toEqual([])
        expect(context).toBeUndefined()
    })
})
