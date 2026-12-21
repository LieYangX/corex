/**
 * 输入校验层单元测试
 */

import { describe, expect, it } from 'vitest'
import { validate, validateId, validatePluginParams, type Schema } from '../src/shared/validate'
import type { PluginParamDef } from '../src/shared/types'

/** 测试用 schema：与具体业务解耦，仅验证校验机制 */
const demoSchema: Schema = {
    title: { type: 'string', required: true, maxLength: 100 },
    content: { type: 'string', maxLength: 2000 }
}

/** 测试用插件参数定义 */
const paramSchema: PluginParamDef[] = [
    { key: 'path', label: '目录地址', type: 'string', required: true, maxLength: 50 },
    { key: 'retry', label: '重试次数', type: 'number', min: 0, max: 10, default: 0 },
    { key: 'enabled', label: '是否启用', type: 'boolean' },
    { key: 'mode', label: '模式', type: 'select', options: [{ label: '增量', value: 'incr' }] }
]

describe('validate 对象校验', () => {
    it('必填字段缺失时抛错', () => {
        expect(() => validate({ content: '只有内容' }, demoSchema)).toThrow('缺少必填参数：title')
    })

    it('字段类型不符时抛错', () => {
        expect(() => validate({ title: 123 }, demoSchema)).toThrow('title 必须是字符串')
    })

    it('字符串超长时抛错', () => {
        const longTitle = 'a'.repeat(101)
        expect(() => validate({ title: longTitle }, demoSchema)).toThrow('title 长度不能超过 100')
    })

    it('非对象入参时抛错', () => {
        expect(() => validate('nope', demoSchema)).toThrow('参数必须是对象')
        expect(() => validate(null, demoSchema)).toThrow('参数必须是对象')
    })

    it('合法对象通过并原样返回', () => {
        const data = validate({ title: '你好', content: '内容' }, demoSchema)
        expect(data).toEqual({ title: '你好', content: '内容' })
    })

    it('可选字段缺省时通过', () => {
        expect(() => validate({ title: '只有标题' }, demoSchema)).not.toThrow()
    })
})

describe('validateId 校验', () => {
    it('正整数通过', () => {
        expect(validateId(3)).toBe(3)
    })

    it('字符串数字通过（兼容 URL 路径参数）', () => {
        expect(validateId('12')).toBe(12)
    })

    it('零或负数抛错', () => {
        expect(() => validateId(0)).toThrow('ID 必须是正整数')
        expect(() => validateId(-1)).toThrow('ID 必须是正整数')
    })

    it('非数字或小数抛错', () => {
        expect(() => validateId('abc')).toThrow('ID 必须是正整数')
        expect(() => validateId(1.5)).toThrow('ID 必须是正整数')
    })
})

describe('validatePluginParams 插件参数校验', () => {
    it('非对象入参时返回整体错误', () => {
        const errors = validatePluginParams('nope', paramSchema)
        expect(errors).toEqual([{ key: '', message: '参数必须是对象' }])
    })

    it('必填参数缺失或为空时返回错误', () => {
        expect(validatePluginParams({}, paramSchema)).toContainEqual({
            key: 'path',
            message: '缺少必填参数：目录地址'
        })
        expect(validatePluginParams({ path: '' }, paramSchema)).toContainEqual({
            key: 'path',
            message: '缺少必填参数：目录地址'
        })
    })

    it('字符串超长时返回错误', () => {
        const errors = validatePluginParams({ path: 'a'.repeat(51) }, paramSchema)
        expect(errors).toContainEqual({ key: 'path', message: '目录地址 长度不能超过 50' })
    })

    it('数字越界时返回错误', () => {
        expect(validatePluginParams({ path: 'x', retry: -1 }, paramSchema)).toContainEqual({
            key: 'retry',
            message: '重试次数 不能小于 0'
        })
        expect(validatePluginParams({ path: 'x', retry: 11 }, paramSchema)).toContainEqual({
            key: 'retry',
            message: '重试次数 不能大于 10'
        })
    })

    it('布尔类型不符时返回错误', () => {
        expect(validatePluginParams({ path: 'x', enabled: 'yes' }, paramSchema)).toContainEqual({
            key: 'enabled',
            message: '是否启用 必须是布尔值'
        })
    })

    it('下拉取值不在范围内时返回错误', () => {
        expect(validatePluginParams({ path: 'x', mode: 'full' }, paramSchema)).toContainEqual({
            key: 'mode',
            message: '模式 取值不在可选范围内'
        })
    })

    it('合法参数通过且返回空错误列表', () => {
        const errors = validatePluginParams(
            { path: 'backup/a', retry: 2, enabled: true, mode: 'incr' },
            paramSchema
        )
        expect(errors).toEqual([])
    })

    it('键值映射同名条目（值为数组）逐条校验子字段', () => {
        // 同名服务配多条（复制条目后只改环境），前端合并成数组传下来
        const mapSchema: PluginParamDef[] = [
            {
                key: 'services',
                label: '服务配置',
                type: 'map',
                valueFields: [
                    {
                        key: 'env',
                        label: '环境',
                        type: 'select',
                        required: true,
                        optionsFromField: 'environments'
                    }
                ]
            }
        ]
        expect(
            validatePluginParams(
                { services: { svc: [{ env: '测试' }, { env: '生产' }] } },
                mapSchema
            )
        ).toEqual([])
        expect(
            validatePluginParams({ services: { svc: [{ env: '测试' }, { env: '' }] } }, mapSchema)
        ).toContainEqual({ key: 'services', message: '服务配置.svc.环境 必填' })
    })
})
