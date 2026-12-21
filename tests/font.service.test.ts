/**
 * 系统字体枚举服务测试
 *
 * 真实调用系统命令枚举已安装字体（Windows 走 PowerShell 注册表），
 * 仅在本机对应平台运行（非 Windows 时跳过）。
 */

import { describe, expect, it } from 'vitest'
import { clearFontCache, listSystemFonts } from '../src/main/services/font.service'

const isWindows = process.platform === 'win32'

describe.skipIf(!isWindows)('系统字体枚举服务', () => {
    it('列出系统字体：数量充足、元素为去重后的非空字符串', async () => {
        const fonts = await listSystemFonts()
        expect(Array.isArray(fonts)).toBe(true)
        expect(fonts.length).toBeGreaterThan(50)
        // 去重校验
        expect(new Set(fonts).size).toBe(fonts.length)
        for (const font of fonts) {
            expect(typeof font).toBe('string')
            expect(font.trim().length).toBeGreaterThan(0)
        }
    })

    it('结果缓存：TTL 内重复调用返回同一数组，清缓存后重新枚举', async () => {
        const first = await listSystemFonts()
        const second = await listSystemFonts()
        // 缓存命中：同一引用
        expect(second).toBe(first)
        clearFontCache()
        const third = await listSystemFonts()
        // 重新枚举后内容一致
        expect(third).toEqual(first)
    })
})
