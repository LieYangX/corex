/**
 * 插件开发 SDK 测试
 *
 * 覆盖：definePlugin 形状自检、Content-Disposition 文件名解析、扩展名推断、
 * SQL 转义、日志收集器。
 *
 * SDK 为无状态纯工具（程序能力经插件上下文 ctx 访问，不含 http 请求）。
 */

import { describe, expect, it } from 'vitest'
import {
    createLogger,
    definePlugin,
    escapeSql,
    inferExt,
    parseDispositionFileName
} from '../plugins/_templates/_sdk/plugin-sdk.js'

describe('SDK definePlugin 形状自检', () => {
    it('合法内嵌插件定义原样返回', () => {
        const def = definePlugin({
            key: 'demo.embed',
            name: '演示',
            version: '1.0.0',
            type: 'embed',
            invoke: () => ({ ok: true })
        })
        expect(def.key).toBe('demo.embed')
    })

    it('非法 key 报错', () => {
        expect(() =>
            definePlugin({
                key: 'bad key!',
                name: '演示',
                version: '1.0.0',
                invoke: () => ({ ok: true })
            })
        ).toThrow('key 非法')
    })

    it('缺入口函数报错（flow 需要 handle）', () => {
        expect(() =>
            definePlugin({
                key: 'demo.flow',
                name: '演示',
                version: '1.0.0',
                type: 'flow'
            })
        ).toThrow('缺少 handle 函数')
    })

    it('embed 类型需要 invoke', () => {
        expect(() =>
            definePlugin({
                key: 'demo.page',
                name: '演示',
                version: '1.0.0',
                type: 'embed'
            })
        ).toThrow('缺少 invoke 函数')
    })
})

describe('SDK 工具函数', () => {
    it('parseDispositionFileName 支持 filename*=UTF-8 与 filename="..."', () => {
        expect(
            parseDispositionFileName("attachment; filename*=UTF-8''%E4%B8%AD%E6%96%87.zip")
        ).toBe('中文.zip')
        expect(parseDispositionFileName('attachment; filename="report.json"')).toBe('report.json')
        expect(parseDispositionFileName(undefined)).toBe('')
    })

    it('inferExt 按 Content-Type 推断扩展名', () => {
        expect(inferExt('application/zip')).toBe('.zip')
        expect(inferExt('application/xml')).toBe('.xml')
        expect(inferExt('text/plain')).toBe('.txt')
        expect(inferExt('application/json')).toBe('.json')
        expect(inferExt('')).toBe('.json')
    })

    it('escapeSql 转义单引号并保留 null', () => {
        expect(escapeSql("O'Reilly")).toBe("'O''Reilly'")
        expect(escapeSql(null)).toBe('null')
        expect(escapeSql(undefined)).toBe('null')
        expect(escapeSql(123)).toBe("'123'")
    })
})

describe('SDK 日志收集器', () => {
    it('createLogger 收集消息并生成标准返回结构', () => {
        const log = createLogger()
        log.info('开始')
        log.warn('注意')
        log.error('出错')
        expect(log.messages).toHaveLength(3)

        const okResult = log.ok({ value: 1 })
        expect(okResult.ok).toBe(true)
        expect(okResult.data).toEqual({ value: 1, messages: log.messages })

        const failResult = log.fail('失败了')
        expect(failResult).toEqual({ ok: false, error: '失败了' })
    })

    it('createLogger.ok 缺省 data 时仅带 messages', () => {
        const log = createLogger()
        log.info('完成')
        expect(log.ok().data).toEqual({ messages: ['[信息] 完成'] })
    })
})
