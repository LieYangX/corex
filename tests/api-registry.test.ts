/**
 * API 注册表请求体归一化单元测试
 *
 * 覆盖「无参调用」场景：声明了 schema 的接口在调用方未传请求体时，
 * 应按空对象校验而不是直接报「参数必须是对象」。
 *
 * 回归背景：Laya 模型安装接口（schema 字段全可选、缺省 zipPath 由主进程弹选择框）
 * 在 IPC 传输下曾因渲染层传 undefined 被校验层拦截，表现为点了「导入模型」
 * 既不弹选择框、又直接提示安装失败；同接口在 HTTP 传输下传 {} 则正常。
 */

import { describe, expect, it } from 'vitest'
import { normalizeRequestBody } from '../src/main/api/registry'
import { browserModelInstallSchema } from '../src/shared/validate'
import type { Schema } from '../src/shared/validate'

/** 全字段可选的测试 schema */
const optionalSchema: Schema = {
    zipPath: { type: 'string', maxLength: 1024 }
}

/** 含必填字段的测试 schema */
const requiredSchema: Schema = {
    title: { type: 'string', required: true }
}

describe('normalizeRequestBody 请求体归一化', () => {
    it('未声明 schema 时原样透传（含 undefined）', () => {
        expect(normalizeRequestBody(undefined)).toBeUndefined()
        expect(normalizeRequestBody({ a: 1 })).toEqual({ a: 1 })
    })

    it('未传请求体时按空对象校验，全可选 schema 放行', () => {
        expect(normalizeRequestBody(undefined, optionalSchema)).toEqual({})
        expect(normalizeRequestBody(null, optionalSchema)).toEqual({})
    })

    it('未传请求体但存在必填字段时仍被拦截', () => {
        expect(() => normalizeRequestBody(undefined, requiredSchema)).toThrow('缺少必填参数：title')
    })

    it('合法请求体校验通过并原样返回', () => {
        expect(normalizeRequestBody({ title: '你好' }, requiredSchema)).toEqual({ title: '你好' })
    })

    it('非对象请求体仍被拦截', () => {
        expect(() => normalizeRequestBody('nope', requiredSchema)).toThrow('参数必须是对象')
    })

    it('超长字符串仍被拦截', () => {
        const longPath = 'a'.repeat(1025)
        expect(() => normalizeRequestBody({ zipPath: longPath }, optionalSchema)).toThrow(
            'zipPath 长度不能超过 1024'
        )
    })

    it('Laya 模型安装：不传 zipPath 时通过校验（缺省应由主进程弹选择框）', () => {
        expect(normalizeRequestBody(undefined, browserModelInstallSchema)).toEqual({})
        expect(normalizeRequestBody({}, browserModelInstallSchema)).toEqual({})
    })

    it('Laya 模型安装：显式传 zipPath 时原样放行', () => {
        expect(
            normalizeRequestBody(
                { zipPath: 'D:/release-models/laya-model.zip' },
                browserModelInstallSchema
            )
        ).toEqual({ zipPath: 'D:/release-models/laya-model.zip' })
    })
})
