/**
 * 界面动效开关测试
 *
 * 覆盖 applyMotionEnabled（写根元素属性 + 同步响应式状态）与
 * prefersReducedMotion（系统「减少动态效果」的降级判断）。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
    applyMotionEnabled,
    motionEnabled,
    prefersReducedMotion
} from '../src/renderer/src/utils/motion'

describe('界面动效开关', () => {
    /** 记录根元素属性写入的最小替身 */
    const attributes = new Map<string, string>()

    beforeEach(() => {
        attributes.clear()
        vi.stubGlobal('document', {
            documentElement: {
                setAttribute: (name: string, value: string) => attributes.set(name, value)
            }
        })
    })

    afterEach(() => {
        vi.unstubAllGlobals()
        vi.unstubAllEnvs()
    })

    it('开启时写入 data-motion=on 并同步响应式状态', () => {
        applyMotionEnabled(true)
        expect(attributes.get('data-motion')).toBe('on')
        expect(motionEnabled.value).toBe(true)
    })

    it('关闭时写入 data-motion=off 并同步响应式状态', () => {
        applyMotionEnabled(false)
        expect(attributes.get('data-motion')).toBe('off')
        expect(motionEnabled.value).toBe(false)
        applyMotionEnabled(true)
        expect(motionEnabled.value).toBe(true)
    })

    it('系统「减少动态效果」时 prefersReducedMotion 为 true', () => {
        vi.stubGlobal('window', {
            matchMedia: () => ({ matches: true })
        })
        expect(prefersReducedMotion()).toBe(true)
    })

    it('系统未要求减少动效时为 false', () => {
        vi.stubGlobal('window', {
            matchMedia: () => ({ matches: false })
        })
        expect(prefersReducedMotion()).toBe(false)
    })

    it('环境不支持 matchMedia 时按「不减少」处理（不能因此卡住动画）', () => {
        vi.stubGlobal('window', {})
        expect(prefersReducedMotion()).toBe(false)
    })
})
