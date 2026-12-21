/**
 * 局域网传输访问令牌
 *
 * 令牌在每次「开启传输」时轮换，二维码与访问链接都内嵌该令牌，
 * 因此关闭传输后旧二维码立即失效；校验用常量时间比较，避免时序侧信道。
 */

import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getAppDataDir } from '../utils/app-data-path'

/** 令牌文件名（程序数据目录） */
const TOKEN_FILE = 'transfer-token'

/** 当前令牌缓存 */
let cachedToken: string | null = null

/**
 * 获取当前访问令牌（不存在时生成并落盘）
 *
 * @returns 令牌字符串
 */
export function getTransferToken(): string {
    if (cachedToken) {
        return cachedToken
    }
    const path = join(getAppDataDir(), TOKEN_FILE)
    if (existsSync(path)) {
        const stored = readFileSync(path, 'utf-8').trim()
        if (stored) {
            cachedToken = stored
            return cachedToken
        }
    }
    return rotateTransferToken()
}

/**
 * 轮换访问令牌（旧令牌立即作废）
 *
 * @returns 新令牌字符串
 */
export function rotateTransferToken(): string {
    cachedToken = randomBytes(32).toString('hex')
    const dir = getAppDataDir()
    // 数据目录由启动链路创建，此处兜底保证令牌模块可独立使用
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, TOKEN_FILE), cachedToken, 'utf-8')
    return cachedToken
}

/**
 * 校验访问令牌是否合法
 *
 * @param value 待校验令牌（请求头 / query / Cookie）
 * @returns 是否通过
 */
export function isValidTransferToken(value: string | undefined | null): boolean {
    if (!value) {
        return false
    }
    const expected = getTransferToken()
    if (expected.length !== value.length) {
        return false
    }
    let diff = 0
    for (let index = 0; index < expected.length; index++) {
        diff |= expected.charCodeAt(index) ^ value.charCodeAt(index)
    }
    return diff === 0
}
