/**
 * 局域网地址发现测试
 *
 * 覆盖：回环 / 链路本地地址被排除、家用路由器常见网段优先排序、展示标签格式。
 * 网卡列表随运行环境变化，因此断言的是「契约」而非固定结果。
 */

import { describe, expect, it } from 'vitest'
import { formatAddressLabel, listLanAddresses } from '../src/main/transfer/network'

/**
 * 按排序规则计算期望权重（与实现约定一致：192.168 → 10 → 172.16-31 → 其它）
 *
 * @param address IPv4 地址
 * @returns 权重
 */
function expectedScore(address: string): number {
    if (address.startsWith('192.168.')) return 0
    if (address.startsWith('10.')) return 1
    const match = /^172\.(\d+)\./.exec(address)
    if (match) {
        const second = Number(match[1])
        if (second >= 16 && second <= 31) return 2
    }
    return 3
}

describe('局域网地址发现', () => {
    it('排除回环与链路本地地址，且只返回合法 IPv4', () => {
        for (const item of listLanAddresses()) {
            expect(item.address).toMatch(/^\d{1,3}(\.\d{1,3}){3}$/)
            expect(item.address.startsWith('127.')).toBe(false)
            expect(item.address.startsWith('169.254.')).toBe(false)
            expect(item.iface.length).toBeGreaterThan(0)
        }
    })

    it('结果按网段优先级非递减排序', () => {
        const scores = listLanAddresses().map((item) => expectedScore(item.address))
        const sorted = [...scores].sort((left, right) => left - right)
        expect(scores).toEqual(sorted)
    })

    it('展示标签包含地址与网卡名', () => {
        expect(formatAddressLabel({ address: '192.168.1.7', iface: 'WLAN' })).toBe(
            '192.168.1.7（WLAN）'
        )
    })
})
