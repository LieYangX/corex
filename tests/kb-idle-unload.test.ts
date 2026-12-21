/**
 * 本地模型空闲卸载调度测试（RAG 三个模型共用的计时器）
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IdleUnload } from '../src/main/rag/idle-unload'

describe('IdleUnload', () => {
    beforeEach(() => {
        vi.useFakeTimers()
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    /**
     * 构造调度器（默认 10 分钟、空闲、已加载）
     *
     * @param overrides 覆盖项
     * @returns 调度器与探针
     */
    function createIdle(overrides: {
        getIdleMinutes?: () => number
        isBusy?: () => boolean
        isAlive?: () => boolean
        unload?: () => void
    }): { idle: IdleUnload; probe: { unload: ReturnType<typeof vi.fn>; alive: boolean } } {
        const probe = {
            unload: vi.fn(() => {
                probe.alive = false
            }),
            alive: true
        }
        const idle = new IdleUnload({
            label: '测试模型',
            getIdleMinutes: overrides.getIdleMinutes ?? (() => 10),
            isBusy: overrides.isBusy ?? (() => false),
            isAlive: overrides.isAlive ?? (() => probe.alive),
            unload: overrides.unload ?? probe.unload
        })
        return { idle, probe }
    }

    it('空闲达到设定时长后卸载', () => {
        const { idle, probe } = createIdle({})
        idle.touch()

        vi.advanceTimersByTime(9 * 60_000)
        expect(probe.unload).not.toHaveBeenCalled()

        vi.advanceTimersByTime(60_000)
        expect(probe.unload).toHaveBeenCalledTimes(1)
    })

    it('有在途请求时本轮不卸载并重新计时', () => {
        let busy = true
        const { idle, probe } = createIdle({ isBusy: () => busy })
        idle.touch()

        vi.advanceTimersByTime(10 * 60_000)
        expect(probe.unload).not.toHaveBeenCalled()

        // 忙状态持续期间继续不卸载
        vi.advanceTimersByTime(10 * 60_000)
        expect(probe.unload).not.toHaveBeenCalled()

        // 空闲后下一轮到期即卸载
        busy = false
        vi.advanceTimersByTime(10 * 60_000)
        expect(probe.unload).toHaveBeenCalledTimes(1)
    })

    it('每次活动重置计时', () => {
        const { idle, probe } = createIdle({})
        idle.touch()
        vi.advanceTimersByTime(9 * 60_000)
        idle.touch()
        vi.advanceTimersByTime(9 * 60_000)
        expect(probe.unload).not.toHaveBeenCalled()
        vi.advanceTimersByTime(60_000)
        expect(probe.unload).toHaveBeenCalledTimes(1)
    })

    it('0 分钟表示常驻不卸载', () => {
        const { idle, probe } = createIdle({ getIdleMinutes: () => 0 })
        idle.touch()
        vi.advanceTimersByTime(24 * 60 * 60_000)
        expect(probe.unload).not.toHaveBeenCalled()
    })

    it('资源未加载时不挂计时器', () => {
        const { idle, probe } = createIdle({ isAlive: () => false })
        idle.touch()
        vi.advanceTimersByTime(60 * 60_000)
        expect(probe.unload).not.toHaveBeenCalled()
    })

    it('计时期间改为常驻（0）则不卸载', () => {
        let minutes = 10
        const { idle, probe } = createIdle({ getIdleMinutes: () => minutes })
        idle.touch()
        vi.advanceTimersByTime(5 * 60_000)
        minutes = 0
        vi.advanceTimersByTime(5 * 60_000)
        expect(probe.unload).not.toHaveBeenCalled()
    })

    it('计时期间调大时长：按新时长补足剩余时间再卸载', () => {
        let minutes = 10
        const { idle, probe } = createIdle({ getIdleMinutes: () => minutes })
        idle.touch()
        // 计时期间把空闲时长调大到 20 分钟
        minutes = 20
        vi.advanceTimersByTime(10 * 60_000)
        expect(probe.unload).not.toHaveBeenCalled()
        // 距「最近活动 + 20 分钟」还差 10 分钟
        vi.advanceTimersByTime(9 * 60_000)
        expect(probe.unload).not.toHaveBeenCalled()
        vi.advanceTimersByTime(60_000)
        expect(probe.unload).toHaveBeenCalledTimes(1)
    })

    it('cancel 后不再触发卸载', () => {
        const { idle, probe } = createIdle({})
        idle.touch()
        idle.cancel()
        vi.advanceTimersByTime(60 * 60_000)
        expect(probe.unload).not.toHaveBeenCalled()
    })
})
