/**
 * 全局搜索分支回归：受控异步响应验证独立回填、去重与过期保护。
 * @author xiangwei
 */
import { describe, expect, it, vi } from 'vitest'
import { createSearchBranch } from '../src/renderer/src/components/search-branch'

/** 创建可手动完成的异步请求。 @author xiangwei */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((done) => {
        resolve = done
    })
    return { promise, resolve }
}

describe('search-branch', () => {
    it('文件先返回即可回填，不等待仍挂起的知识库分支', async () => {
        const file = createSearchBranch(() => true)
        const kb = createSearchBranch(() => true)
        const fileResponse = deferred<string[]>()
        const kbResponse = deferred<string[]>()
        const applyFile = vi.fn()
        const applyKb = vi.fn()
        const fileRun = file.run('notes', () => fileResponse.promise, applyFile)
        const kbRun = kb.run('notes', () => kbResponse.promise, applyKb)
        fileResponse.resolve(['notes.md'])
        await fileRun
        expect(applyFile).toHaveBeenCalledWith(['notes.md'])
        expect(file.state.pending).toBe(false)
        expect(file.isFresh('notes')).toBe(true)
        expect(kb.state.pending).toBe(true)
        expect(applyKb).not.toHaveBeenCalled()
        kbResponse.resolve(['知识库命中'])
        await kbRun
    })

    it('切页签或连续回车复用同查询的在途请求，已完成结果也可复用', async () => {
        const branch = createSearchBranch(() => true)
        const response = deferred<string[]>()
        const load = vi.fn(() => response.promise)
        const apply = vi.fn()
        const first = branch.run('notes', load, apply)
        expect(branch.run('notes', load, apply)).toBe(first)
        expect(branch.run('notes', load, apply, true)).toBe(first)
        response.resolve(['notes.md'])
        await first
        await branch.run('notes', load, apply)
        expect(load).toHaveBeenCalledOnce()
        expect(apply).toHaveBeenCalledOnce()
        await branch.run('notes', load, apply, true)
        expect(load).toHaveBeenCalledTimes(2)
    })

    it('旧查询先结束不能清掉新查询的加载状态或写入旧结果', async () => {
        let current = 'old'
        const branch = createSearchBranch((key) => key === current)
        const oldResponse = deferred<string[]>()
        const newResponse = deferred<string[]>()
        const apply = vi.fn()
        const oldRun = branch.run('old', () => oldResponse.promise, apply)
        current = 'new'
        branch.invalidate()
        const newRun = branch.run('new', () => newResponse.promise, apply)
        oldResponse.resolve(['old.md'])
        await oldRun
        expect(branch.state.pending).toBe(true)
        expect(branch.state.completedKey).toBe('')
        expect(apply).not.toHaveBeenCalled()
        newResponse.resolve(['new.md'])
        await newRun
        expect(branch.isFresh('new')).toBe(true)
        expect(branch.isFresh('old')).toBe(false)
        expect(apply).toHaveBeenCalledWith(['new.md'])
    })

    it('关闭再打开相同关键词，上一会话的慢响应不能覆盖新结果', async () => {
        let open = true
        const branch = createSearchBranch(() => open)
        const previous = deferred<string[]>()
        const apply = vi.fn()
        const oldRun = branch.run('same', () => previous.promise, apply)
        open = false
        branch.invalidate()
        open = true
        await branch.run('same', async () => ['new.md'], apply)
        previous.resolve(['old.md'])
        await oldRun
        expect(apply.mock.calls).toEqual([[['new.md']]])
        expect(branch.isFresh('same')).toBe(true)
        expect(branch.state.pending).toBe(false)
    })

    it('关闭时直接丢弃在途响应及加载状态', async () => {
        let open = true
        const branch = createSearchBranch(() => open)
        const response = deferred<string[]>()
        const apply = vi.fn()
        const running = branch.run('notes', () => response.promise, apply)
        open = false
        branch.invalidate()
        response.resolve(['notes.md'])
        await running
        expect(apply).not.toHaveBeenCalled()
        expect(branch.state).toEqual({ pending: false, completedKey: '', failed: false })
    })

    it('失败独立标记且同查询可重试，不把失败当作新鲜结果', async () => {
        const branch = createSearchBranch(() => true)
        const apply = vi.fn()
        await branch.run('notes', async () => undefined, apply)
        expect(branch.state.failed).toBe(true)
        expect(branch.state.pending).toBe(false)
        expect(branch.isFresh('notes')).toBe(false)
        await branch.run('notes', async () => ['notes.md'], apply)
        expect(branch.state.failed).toBe(false)
        expect(branch.isFresh('notes')).toBe(true)
    })

    it('选项或项目范围纳入查询标识，旧选项响应无效', async () => {
        let key = JSON.stringify(['notes', 'project-a'])
        const branch = createSearchBranch((value) => value === key)
        const previous = deferred<string[]>()
        const apply = vi.fn()
        const oldRun = branch.run(key, () => previous.promise, apply)
        key = JSON.stringify(['notes', 'project-b'])
        branch.invalidate()
        await branch.run(key, async () => ['project-b'], apply)
        previous.resolve(['project-a'])
        await oldRun
        expect(apply.mock.calls).toEqual([[['project-b']]])
        expect(branch.isFresh(key)).toBe(true)
    })
})
