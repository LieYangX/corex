/**
 * 局域网地址发现
 *
 * 列出可供手机访问的本机 IPv4 地址：排除回环与链路本地地址，
 * 虚拟网卡（VMware / VirtualBox / WSL / Docker）排在最后，
 * 家用路由器常见网段（192.168 → 10 → 172.16-31）优先，第一项作为默认二维码地址。
 */

import { networkInterfaces } from 'node:os'

/** 局域网地址候选 */
export interface LanAddress {
    /** IPv4 地址 */
    address: string
    /** 网卡名（如 WLAN / 以太网） */
    iface: string
}

/** 直接排除的地址前缀（回环 / 链路本地） */
const EXCLUDED_PREFIXES = ['127.', '169.254.']

/** 虚拟网卡名特征（命中则排在真实网卡之后） */
const VIRTUAL_IFACE_PATTERN = /vethernet|vmware|virtualbox|hyper-v|docker|wsl|loopback|tap|tun/i

/**
 * 计算地址的优先级权重（越小越靠前）
 *
 * @param address IPv4 地址
 * @returns 权重
 */
function scoreAddress(address: string): number {
    if (address.startsWith('192.168.')) {
        return 0
    }
    if (address.startsWith('10.')) {
        return 1
    }
    const match = /^172\.(\d+)\./.exec(address)
    if (match) {
        const second = Number(match[1])
        if (second >= 16 && second <= 31) {
            return 2
        }
    }
    return 3
}

/**
 * 列出局域网可访问的本机 IPv4 地址
 *
 * @returns 按优先级排序的地址列表
 */
export function listLanAddresses(): LanAddress[] {
    const result: LanAddress[] = []
    const interfaces = networkInterfaces()
    for (const [iface, infos] of Object.entries(interfaces)) {
        for (const info of infos ?? []) {
            // Node 18 起 family 为字符串，兼容旧版数字写法
            const isIpv4 = info.family === 'IPv4' || (info.family as unknown as number) === 4
            if (!isIpv4 || info.internal) {
                continue
            }
            if (EXCLUDED_PREFIXES.some((prefix) => info.address.startsWith(prefix))) {
                continue
            }
            result.push({ address: info.address, iface })
        }
    }
    return result.sort((left, right) => {
        const virtualDiff =
            Number(VIRTUAL_IFACE_PATTERN.test(left.iface)) -
            Number(VIRTUAL_IFACE_PATTERN.test(right.iface))
        if (virtualDiff !== 0) {
            return virtualDiff
        }
        const scoreDiff = scoreAddress(left.address) - scoreAddress(right.address)
        return scoreDiff !== 0 ? scoreDiff : left.address.localeCompare(right.address)
    })
}

/**
 * 计算地址的展示标签（网卡名 + 地址）
 *
 * @param item 局域网地址
 * @returns 展示标签
 */
export function formatAddressLabel(item: LanAddress): string {
    return `${item.address}（${item.iface}）`
}
