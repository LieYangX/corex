/** 设置页未保存参数保护回归测试。 @author xiangwei */
import { describe, expect, it } from 'vitest'
import type { KbRetrievalConfig } from '../src/shared/types'
import {
    cloneRetrieval,
    hasRetrievalChanges,
    reconcileRetrievalDraft
} from '../src/renderer/src/views/settings/retrieval-draft'

const saved = {
    smartRetrievalEnabled: true,
    halfLifeDays: 30,
    chunkSize: 400,
    weights: { model: 0.7, time: 0.2, click: 0.1 },
    fuseWeights: { vector: 1, keyword: 0.85 },
    cache: { ttlSeconds: 900, maxEntries: 2000 }
} as KbRetrievalConfig

describe('设置页检索参数草稿', () => {
    it('切换智能检索时保留未保存参数并同步开关', () => {
        const draft = cloneRetrieval(saved)
        draft.chunkSize = 500
        draft.weights = { model: 0.75, time: 0.15, click: 0.1 }
        const next = { ...saved, smartRetrievalEnabled: false }
        const result = reconcileRetrievalDraft(draft, saved, next)
        expect(result.chunkSize).toBe(500)
        expect(result.weights.model).toBe(0.75)
        expect(result.smartRetrievalEnabled).toBe(false)
        expect(hasRetrievalChanges(result, next)).toBe(true)
        expect(saved.chunkSize).toBe(400)
    })

    it('切回页面刷新服务端数据时保留未保存草稿', () => {
        const draft = { ...cloneRetrieval(saved), halfLifeDays: 45 }
        const next = { ...cloneRetrieval(saved), halfLifeDays: 60 }
        expect(reconcileRetrievalDraft(draft, saved, next).halfLifeDays).toBe(45)
        expect(reconcileRetrievalDraft(saved, saved, next).halfLifeDays).toBe(60)
    })

    it('即时保存开关不产生未保存状态，保存后清除脏标记', () => {
        expect(hasRetrievalChanges({ ...saved, smartRetrievalEnabled: false }, saved)).toBe(false)
        const updated = { ...cloneRetrieval(saved), halfLifeDays: 45 }
        expect(hasRetrievalChanges(updated, updated)).toBe(false)
        expect(hasRetrievalChanges(null, saved)).toBe(false)
    })

    it('草稿嵌套对象独立，空输入不能在复制时被转换成合法零值', () => {
        const draft = cloneRetrieval(saved)
        draft.weights.model = NaN
        draft.cache.maxEntries = 50
        draft.fuseWeights.keyword = 0.9
        const result = cloneRetrieval(draft)
        expect(Number.isNaN(result.weights.model)).toBe(true)
        expect(saved.cache.maxEntries).toBe(2000)
        expect(saved.fuseWeights.keyword).toBe(0.85)
        expect(hasRetrievalChanges(result, saved)).toBe(true)
    })
})
