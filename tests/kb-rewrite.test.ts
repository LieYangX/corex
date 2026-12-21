/**
 * RAG 查询改写测试
 *
 * 覆盖：触发门控（长度 / 口语化评分边界值）、停用词表与归一化、模型生成输出
 * 解析器（去编号 / 去重 / 截断）、规则词典兜底、改写缓存（来源分槽）、
 * 改写编排（模型可用 / 缺失 / 超时降级 / 相关性校验弃用 / 全部弃用回退 raw）。
 * 改写模型与嵌入引擎均 mock，隔离真实 ONNX 推理。
 */

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { oralScore, shouldRewrite, normalizeQuery } from '../src/main/rag/rewrite/gating'
import {
    clearRewriteCache,
    getCachedRewrite,
    setCachedRewrite
} from '../src/main/rag/rewrite/cache'
import { rewriteByRules } from '../src/main/rag/rewrite/rules'
import { parseOutputs } from '../src/main/rag/rewrite/parse'
import { rewriteQuery, REWRITE_MODEL_NAME } from '../src/main/rag/rewrite'
import { isStopword, normalizeText, stripStopwords } from '../src/main/rag/stopwords'
import type { KbRetrievalConfig } from '@shared/types'

/** 临时数据目录（mock app-data-path 的 getAppDataPath 指向此处，词典 / 停用词热重载用） */
const hoisted = vi.hoisted(() => ({ dataDir: '' }))

/** mock 程序数据路径：指向临时目录，隔离真实用户数据 */
vi.mock('../src/main/utils/app-data-path', async () => {
    const { join: pathJoin } = await import('node:path')
    return {
        getAppDataPath: (...segments: string[]) => pathJoin(hoisted.dataDir, ...segments)
    }
})

/** 检索参数配置（默认值，供 rewriteQuery 测试） */
const CONFIG: KbRetrievalConfig = {
    rewriteTriggerLen: 10,
    rewriteOralThreshold: 25,
    rewriteSimilarityMin: 0.55,
    vectorSimilarityMin: 0.5,
    rrfK: 60,
    rrfTopN: 50,
    halfLifeDays: 30,
    weights: { model: 0.7, time: 0.2, click: 0.1 },
    clickCap: 0.8,
    rerankCandidates: 50,
    rerankTimeoutMs: 3000,
    smartRetrievalEnabled: true,
    rewriteTimeoutMs: 3000,
    chunkSize: 1000,
    chunkOverlap: 200,
    kwQueryStyle: 'both',
    cache: { ttlSeconds: 900, maxEntries: 2000 }
}

beforeEach(() => {
    hoisted.dataDir = mkdtempSync(join(tmpdir(), 'corex-rewrite-'))
    clearRewriteCache()
})

afterEach(() => {
    if (hoisted.dataDir) {
        rmSync(hoisted.dataDir, { recursive: true, force: true })
    }
})

/**
 * 可控嵌入函数：含「跑题」的候选返回正交向量（余弦 0），其余返回同向向量（余弦 1）
 *
 * @param text 文本
 * @returns 4 维归一化向量
 */
async function controllableEmbed(text: string): Promise<Float32Array> {
    if (text.includes('跑题')) {
        return new Float32Array([0, 1, 0, 0])
    }
    return new Float32Array([1, 0, 0, 0])
}

describe('RAG 触发门控与归一化', () => {
    it('短词 / 明确词不触发改写（零模型调用）', () => {
        expect(shouldRewrite('查询文档', CONFIG)).toBe(false)
        expect(shouldRewrite('FTS5 检索', CONFIG)).toBe(false)
    })

    it('长度超过阈值触发改写', () => {
        const long = '这是一个非常长的查询语句用来测试改写触发条件是否生效'
        expect(Array.from(long).length).toBeGreaterThan(CONFIG.rewriteTriggerLen)
        expect(shouldRewrite(long, CONFIG)).toBe(true)
    })

    it('口语化评分达到阈值触发改写', () => {
        // 请问(+8) 帮我(+8) 怎么(+6) 呢(+8) 我(+4) 这(+4) = 38 ≥ 25
        const query = '请问帮我怎么查这个文档呢'
        expect(oralScore(query)).toBe(38)
        expect(shouldRewrite(query, CONFIG)).toBe(true)
    })

    it('口语化评分未达阈值不触发', () => {
        // 帮我(+8) 吗(+8) 我(+4) = 20 < 25
        expect(oralScore('帮我查文档吗')).toBe(20)
        expect(shouldRewrite('帮我查文档吗', CONFIG)).toBe(false)
    })

    it('归一化：全角转半角、合并空白、清理首尾标点', () => {
        expect(normalizeQuery('  ，ＦＴＳ５ 检 索 。 ')).toBe('FTS5 检 索')
        expect(normalizeText('你好，世界！')).toBe('你好,世界')
    })
})

describe('RAG 停用词表', () => {
    it('内置停用词命中', () => {
        expect(isStopword('的')).toBe(true)
        expect(isStopword('请问')).toBe(true)
        expect(isStopword('文档')).toBe(false)
    })

    it('剔停用词保留有区分度的词（无空格中文串内部剔除）', () => {
        // 多字口语词（请问/帮我/怎么/这个）+ 语气字（呢）剔除，实词保留
        expect(stripStopwords('请问帮我怎么查这个文档呢')).toBe('查文档')
        expect(stripStopwords('如何实现 FTS5 检索呢')).toBe('实现 FTS5 检索')
    })

    it('用户扩展停用词热重载（data/kb-stopwords.txt）', () => {
        // 写入用户停用词文件后，该词应被过滤
        writeFileSync(join(hoisted.dataDir, 'kb-stopwords.txt'), '临时词\n', 'utf-8')
        expect(isStopword('临时词')).toBe(true)
        expect(stripStopwords('这是一个临时词示例')).toBe('这是一个示例')
    })
})

describe('RAG 生成输出解析器', () => {
    it('去编号前缀', () => {
        expect(parseOutputs([{ generated_text: '1. 帮我找文档' }])).toEqual(['帮我找文档'])
        expect(parseOutputs([{ generated_text: '2、查询方案' }])).toEqual(['查询方案'])
        expect(parseOutputs([{ generated_text: '- 检索增强' }])).toEqual(['检索增强'])
    })

    it('去空输出 / 去重 / 截断到 3 条', () => {
        const result = [
            { generated_text: '' },
            { generated_text: '重复的改写' },
            { generated_text: '重复的改写' },
            { generated_text: '第三条改写' },
            { generated_text: '第四条改写' }
        ]
        expect(parseOutputs(result)).toEqual(['重复的改写', '第三条改写', '第四条改写'])
    })
})

describe('RAG 规则词典兜底', () => {
    it('无词典时产出关键词精简版（剔停用词）', () => {
        const candidates = rewriteByRules('请问帮我怎么查这个文档呢')
        expect(candidates).toContain('查文档')
    })

    it('同义词最长匹配替换（data/kb-synonyms.json 热重载）', () => {
        writeFileSync(
            join(hoisted.dataDir, 'kb-synonyms.json'),
            JSON.stringify({ 文档: ['文件', '资料'], 查询: ['检索', '搜索'] }),
            'utf-8'
        )
        const candidates = rewriteByRules('查询这个文档')
        // 最高优替换变体：查询→检索 且 文档→文件（两条替换都命中时取首条最长匹配）
        expect(candidates.some((c) => c.includes('文件') || c.includes('检索'))).toBe(true)
    })
})

describe('RAG 改写缓存', () => {
    it('按来源分槽存储，互不污染', () => {
        setCachedRewrite('查询A', 'model', ['模型改写'])
        setCachedRewrite('查询A', 'rules', ['规则改写'])
        expect(getCachedRewrite('查询A', 'model')).toEqual(['模型改写'])
        expect(getCachedRewrite('查询A', 'rules')).toEqual(['规则改写'])
    })

    it('来源未命中返回 null（模型可用性切换不误命中）', () => {
        setCachedRewrite('查询B', 'model', ['模型改写'])
        expect(getCachedRewrite('查询B', 'rules')).toBeNull()
    })
})

describe('RAG 改写编排（rewriteQuery）', () => {
    it('未触发门控：直接按原查询，source = raw', async () => {
        const outcome = await rewriteQuery('查询文档', CONFIG, {
            embedFn: controllableEmbed
        })
        expect(outcome.queries).toEqual(['查询文档'])
        expect(outcome.source).toBe('raw')
        expect(outcome.validated).toBe(false)
        expect(outcome.dropped).toBe(0)
    })

    it('模型可用且改写通过相关性校验：source = model', async () => {
        const generateFn = vi.fn(async () => ['帮我找相关文档'])
        const outcome = await rewriteQuery('请问帮我怎么查这个文档呢', CONFIG, {
            embedFn: controllableEmbed,
            modelReady: () => true,
            generateFn
        })
        expect(generateFn).toHaveBeenCalledTimes(1)
        expect(outcome.queries).toEqual(['请问帮我怎么查这个文档呢', '帮我找相关文档'])
        expect(outcome.source).toBe('model')
        expect(outcome.model).toBe(REWRITE_MODEL_NAME)
        expect(outcome.validated).toBe(true)
        expect(outcome.dropped).toBe(0)
    })

    it('模型缺失：降级规则词典（source = rules）', async () => {
        const generateFn = vi.fn(async () => ['模型不该被调用'])
        const outcome = await rewriteQuery('请问帮我怎么查这个文档呢', CONFIG, {
            embedFn: controllableEmbed,
            modelReady: () => false,
            generateFn
        })
        expect(generateFn).not.toHaveBeenCalled()
        expect(outcome.source).toBe('rules')
        expect(outcome.queries.length).toBeGreaterThan(1)
    })

    it('模型生成超时（reject）：降级规则词典，检索不阻塞', async () => {
        const outcome = await rewriteQuery('请问帮我怎么查这个文档呢', CONFIG, {
            embedFn: controllableEmbed,
            modelReady: () => true,
            generateFn: async () => {
                throw new Error('改写生成超时')
            }
        })
        expect(outcome.source).toBe('rules')
        expect(outcome.queries.length).toBeGreaterThan(0)
    })

    it('相关性校验弃用跑题改写（dropped 计数）', async () => {
        const outcome = await rewriteQuery('请问帮我怎么查这个文档呢', CONFIG, {
            embedFn: controllableEmbed,
            modelReady: () => true,
            generateFn: async () => ['跑题的改写内容', '正常的改写内容']
        })
        expect(outcome.dropped).toBe(1)
        expect(outcome.queries).toContain('正常的改写内容')
        expect(outcome.queries).not.toContain('跑题的改写内容')
    })

    it('全部改写被弃用：回退 raw（不把跑题改写带入检索）', async () => {
        const outcome = await rewriteQuery('请问帮我怎么查这个文档呢', CONFIG, {
            embedFn: controllableEmbed,
            modelReady: () => true,
            generateFn: async () => ['跑题的改写内容一', '跑题的改写内容二']
        })
        expect(outcome.dropped).toBe(2)
        expect(outcome.queries).toEqual(['请问帮我怎么查这个文档呢'])
        expect(outcome.source).toBe('raw')
    })

    it('改写缓存命中：第二次调用不再生成', async () => {
        const generateFn = vi.fn(async () => ['帮我找相关文档'])
        const deps = {
            embedFn: controllableEmbed,
            modelReady: () => true,
            generateFn
        }
        await rewriteQuery('请问帮我怎么查这个文档呢', CONFIG, deps)
        const second = await rewriteQuery('请问帮我怎么查这个文档呢', CONFIG, deps)
        expect(generateFn).toHaveBeenCalledTimes(1)
        expect(second.queries).toEqual(['请问帮我怎么查这个文档呢', '帮我找相关文档'])
        expect(second.source).toBe('model')
    })
})
