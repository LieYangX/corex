/**
 * 网络抓包记录器测试
 *
 * 覆盖：URL 过滤（子串 / 正则 / 非法退回）、环形缓冲容量、条件查询与体字段裁剪。
 */

import { describe, expect, it } from 'vitest'
import {
    matchNetworkFilter,
    NetworkRecorder,
    type NetworkRecord
} from '../src/main/browser/network-recorder'

/**
 * 构造记录（不含 id）
 *
 * @param partial 覆盖字段
 * @returns 记录
 */
function record(partial: Partial<Omit<NetworkRecord, 'id'>> = {}): Omit<NetworkRecord, 'id'> {
    return {
        method: 'GET',
        url: 'https://example.com/api/user',
        status: 200,
        ok: true,
        resourceType: 'xhr',
        startedAt: Date.now(),
        durationMs: 12,
        ...partial
    }
}

describe('matchNetworkFilter', () => {
    it('空过滤恒真', () => {
        expect(matchNetworkFilter('https://a.com/api', undefined)).toBe(true)
        expect(matchNetworkFilter('https://a.com/api', '  ')).toBe(true)
    })

    it('子串匹配（大小写不敏感）', () => {
        expect(matchNetworkFilter('https://A.com/api/user', 'API')).toBe(true)
        expect(matchNetworkFilter('https://a.com/api/user', 'orders')).toBe(false)
    })

    it('正则过滤（/pattern/）', () => {
        expect(matchNetworkFilter('https://a.com/api/orders/1', '/orders\\/\\d+/')).toBe(true)
        expect(matchNetworkFilter('https://a.com/api/user', '/orders\\/\\d+/')).toBe(false)
    })

    it('非法正则退回子串匹配', () => {
        expect(matchNetworkFilter('https://a.com/api', '/([/')).toBe(false)
    })
})

describe('NetworkRecorder', () => {
    it('编号自增并按容量丢弃最旧记录', () => {
        const recorder = new NetworkRecorder(2)
        recorder.push(record({ url: 'https://a.com/1' }))
        recorder.push(record({ url: 'https://a.com/2' }))
        recorder.push(record({ url: 'https://a.com/3' }))
        const all = recorder.query()
        expect(all).toHaveLength(2)
        expect(all.map((item) => item.url)).toEqual(['https://a.com/2', 'https://a.com/3'])
        expect(all[1].id).toBe(3)
    })

    it('按方法 / 类型 / 过滤条件查询且限制条数', () => {
        const recorder = new NetworkRecorder()
        recorder.push(record({ method: 'GET', url: 'https://a.com/api/list' }))
        recorder.push(
            record({ method: 'POST', url: 'https://a.com/api/create', resourceType: 'fetch' })
        )
        recorder.push(
            record({ method: 'POST', url: 'https://a.com/static/app.js', resourceType: 'script' })
        )

        expect(recorder.query({ method: 'post' })).toHaveLength(2)
        expect(recorder.query({ resourceType: 'fetch' })).toHaveLength(1)
        expect(recorder.query({ filter: '/api/' })).toHaveLength(2)
        expect(recorder.query({ filter: '/api/', limit: 1 })).toHaveLength(1)
    })

    it('默认不返回请求体 / 响应体字段，includeBody 时返回', () => {
        const recorder = new NetworkRecorder()
        recorder.push(record({ postData: '{"a":1}', responseBody: '{"ok":true}' }))
        expect(recorder.query()[0].postData).toBeUndefined()
        expect(recorder.query({ includeBody: true })[0].responseBody).toBe('{"ok":true}')
    })

    it('记录失败请求（status 0 + failed 原因）', () => {
        const recorder = new NetworkRecorder()
        recorder.push(record({ status: 0, ok: false, failed: 'net::ERR_FAILED' }))
        const found = recorder.query()[0]
        expect(found.ok).toBe(false)
        expect(found.failed).toBe('net::ERR_FAILED')
    })
})
