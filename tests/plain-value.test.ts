/**
 * 纯值转换工具测试
 *
 * 覆盖：Vue 响应式代理（含嵌套数组 / 对象）经转换后可被结构化克隆、
 * 普通对象与基础类型保持不变、空值与数组元素正确处理。
 */

import { reactive } from 'vue'
import { describe, expect, it } from 'vitest'
import { toPlainValue } from '../src/renderer/src/utils/plain-value'

describe('toPlainValue', () => {
    it('剥离嵌套的响应式代理后可结构化克隆', () => {
        const source = reactive<Record<string, unknown>>({
            base_dirs: ['C:\\repo1', 'C:\\repo2'],
            services: { 'user-center': { target_branch: 'master', type: 'test' } }
        })
        const plain = toPlainValue({ ...source })

        expect(() => structuredClone(plain)).not.toThrow()
        expect(plain).toEqual({
            base_dirs: ['C:\\repo1', 'C:\\repo2'],
            services: { 'user-center': { target_branch: 'master', type: 'test' } }
        })
    })

    it('数组内嵌响应式对象同样被剥离', () => {
        const rows = reactive([{ key: 'a', values: { value: 'b' } }])
        const plain = toPlainValue(rows)

        expect(() => structuredClone(plain)).not.toThrow()
        expect(plain).toEqual([{ key: 'a', values: { value: 'b' } }])
    })

    it('基础类型与空值原样返回', () => {
        expect(toPlainValue('x')).toBe('x')
        expect(toPlainValue(0)).toBe(0)
        expect(toPlainValue(null)).toBeNull()
        expect(toPlainValue(undefined)).toBeUndefined()
    })

    it('普通对象保持内容不变', () => {
        const source = { a: 1, b: ['x'], c: { d: true } }
        expect(toPlainValue(source)).toEqual(source)
    })
})
