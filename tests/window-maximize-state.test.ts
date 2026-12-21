/**
 * 窗口最大化状态订阅工具单元测试
 */

import { describe, expect, it } from 'vitest'
import {
    observeMaximizeState,
    type MaximizeStateSource
} from '../src/renderer/src/components/window-maximize-state'

/** 构造可手动触发的状态源 */
function makeSource(): { listeners: Array<(v: boolean) => void>; source: MaximizeStateSource } {
    const listeners: Array<(v: boolean) => void> = []
    return {
        listeners,
        source: {
            getCurrent: async () => undefined as boolean | undefined,
            subscribe: (listener) => {
                listeners.push(listener)
                return () => {
                    const index = listeners.indexOf(listener)
                    if (index >= 0) listeners.splice(index, 1)
                }
            }
        }
    }
}

describe('observeMaximizeState', () => {
    it('事件推送优先于初始查询（避免初始值覆盖）', async () => {
        const { listeners, source } = makeSource()
        const received: boolean[] = []
        const stop = observeMaximizeState(source, (maximized) => received.push(maximized))

        listeners[0](true)
        await new Promise((resolve) => setTimeout(resolve, 10))

        expect(received).toEqual([true])
        stop()
    })

    it('无事件时用初始查询回填', async () => {
        const { source } = makeSource()
        source.getCurrent = async () => true
        const received: boolean[] = []
        const stop = observeMaximizeState(source, (maximized) => received.push(maximized))

        await new Promise((resolve) => setTimeout(resolve, 10))

        expect(received).toEqual([true])
        stop()
    })

    it('初始查询失败时静默降级，不抛错', async () => {
        const { source } = makeSource()
        source.getCurrent = async () => {
            throw new Error('查询失败')
        }
        const received: boolean[] = []
        const stop = observeMaximizeState(source, (maximized) => received.push(maximized))

        await new Promise((resolve) => setTimeout(resolve, 10))

        expect(received).toEqual([])
        stop()
    })

    it('停止订阅后不再收到回调', () => {
        const { listeners, source } = makeSource()
        const received: boolean[] = []
        const stop = observeMaximizeState(source, (maximized) => received.push(maximized))

        // 停止前捕获内部监听器引用，再停止订阅
        const listener = listeners[0] as (v: boolean) => void
        stop()
        expect(listeners).toHaveLength(0)

        // 即使手动调用旧监听器，active 守卫也会拦截
        listener(true)
        expect(received).toEqual([])
    })
})
