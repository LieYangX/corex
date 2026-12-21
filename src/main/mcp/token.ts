/**
 * MCP 服务访问令牌
 *
 * 启动时从 data/mcp-token 读取（不存在则生成随机令牌落盘）：
 * 外部 AI 工具（opencode / Claude Code / Codex）在 MCP 配置中以
 * Authorization: Bearer <token> 访问，防止本机其它进程滥用。
 */

import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getAppDataDir } from '../utils/app-data-path'

/** 令牌文件名（程序数据目录） */
const TOKEN_FILE = 'mcp-token'

/** 当前令牌缓存 */
let cachedToken: string | null = null

/**
 * 获取 MCP 访问令牌（不存在时生成并落盘）
 *
 * @returns 令牌字符串
 */
export function getMcpToken(): string {
    if (cachedToken) {
        return cachedToken
    }
    const path = join(getAppDataDir(), TOKEN_FILE)
    if (existsSync(path)) {
        cachedToken = readFileSync(path, 'utf-8').trim()
    } else {
        cachedToken = randomBytes(32).toString('hex')
        writeFileSync(path, cachedToken, 'utf-8')
    }
    return cachedToken
}

/**
 * 校验请求的 Bearer 令牌是否合法
 *
 * @param authHeader Authorization 请求头（如 "Bearer xxx"）
 * @returns 是否通过
 */
export function isValidBearerToken(authHeader: string | undefined): boolean {
    if (!authHeader) {
        return false
    }
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim())
    if (!match) {
        return false
    }
    // 常量时间比较，避免时序侧信道
    const expected = getMcpToken()
    const actual = match[1]
    if (expected.length !== actual.length) {
        return false
    }
    let diff = 0
    for (let index = 0; index < expected.length; index++) {
        diff |= expected.charCodeAt(index) ^ actual.charCodeAt(index)
    }
    return diff === 0
}
