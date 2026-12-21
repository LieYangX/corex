/**
 * 传输访问令牌测试
 *
 * 覆盖：令牌生成与落盘、轮换后旧令牌立即失效、常量时间校验对异常输入的拒绝。
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** 临时项目根目录（vi.mock 工厂内引用，惰性求值） */
let tempRoot = ''

vi.mock('electron', () => ({
    app: {
        isPackaged: false,
        getAppPath: () => tempRoot
    }
}))

import {
    getTransferToken,
    isValidTransferToken,
    rotateTransferToken
} from '../src/main/transfer/token'

describe('传输访问令牌', () => {
    beforeEach(() => {
        tempRoot = mkdtempSync(join(tmpdir(), 'corex-transfer-token-'))
    })

    afterEach(() => {
        rmSync(tempRoot, { recursive: true, force: true })
    })

    it('首次获取即生成 64 位十六进制令牌并落盘', () => {
        const token = getTransferToken()
        expect(token).toMatch(/^[0-9a-f]{64}$/)
        const file = join(tempRoot, 'data', 'transfer-token')
        expect(existsSync(file)).toBe(true)
        expect(readFileSync(file, 'utf-8').trim()).toBe(token)
    })

    it('重复获取返回同一令牌（不会每次调用都轮换）', () => {
        expect(getTransferToken()).toBe(getTransferToken())
    })

    it('轮换后旧令牌立即失效', () => {
        const before = getTransferToken()
        const after = rotateTransferToken()
        expect(after).not.toBe(before)
        expect(isValidTransferToken(before)).toBe(false)
        expect(isValidTransferToken(after)).toBe(true)
    })

    it('拒绝空值与长度不符的令牌', () => {
        expect(isValidTransferToken('')).toBe(false)
        expect(isValidTransferToken(undefined)).toBe(false)
        expect(isValidTransferToken(null)).toBe(false)
        expect(isValidTransferToken('short')).toBe(false)
        expect(isValidTransferToken('f'.repeat(64))).toBe(false)
    })
})
