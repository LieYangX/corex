/**
 * 快照 XML 字符清洗测试
 *
 * 真实事故：弹窗内容含控制字符（U+000B 等）时，XMLSerializer 不会转义它们，
 * 而 XML 1.0 禁止这些字符出现在属性值里 → 快照 SVG 解析失败
 * （报错 invalid character in attribute value）→ 神灯形变整个丢掉。
 *
 * 这里覆盖清洗函数的字符集边界，防止该问题回归。
 */

import { describe, expect, it } from 'vitest'
import { sanitizeXmlChars } from '../src/renderer/src/utils/capture-element-snapshot'

describe('快照 XML 字符清洗', () => {
    it('剔除 XML 1.0 禁止的控制字符（真实事故字符）', () => {
        // U+000B 垂直制表符是本次线上报错的实际字符
        expect(sanitizeXmlChars('before\u000Bafter')).toBe('beforeafter')
        expect(sanitizeXmlChars('a\u0000b')).toBe('ab')
        expect(sanitizeXmlChars('a\u001Fb')).toBe('ab')
        expect(sanitizeXmlChars('a\u0008b\u000Cc\u000Ed')).toBe('abcd')
    })

    it('保留合法空白：TAB / LF / CR', () => {
        expect(sanitizeXmlChars('a\tb')).toBe('a\tb')
        expect(sanitizeXmlChars('a\nb')).toBe('a\nb')
        expect(sanitizeXmlChars('a\r\nb')).toBe('a\r\nb')
    })

    it('保留正常文本与中文（不能误伤）', () => {
        expect(sanitizeXmlChars('配置文件与 SQL 文件的保存目录')).toBe(
            '配置文件与 SQL 文件的保存目录'
        )
        expect(sanitizeXmlChars('D:\\work\\form-config')).toBe('D:\\work\\form-config')
        expect(sanitizeXmlChars('rgb(20, 22, 26)')).toBe('rgb(20, 22, 26)')
    })

    it('保留代理对（emoji 等 U+10000 以上字符）', () => {
        expect(sanitizeXmlChars('前缀😀后缀')).toBe('前缀😀后缀')
    })

    it('剔除非法代理项', () => {
        expect(sanitizeXmlChars('a\uD800b')).toBe('ab')
        expect(sanitizeXmlChars('a\uDFFFb')).toBe('ab')
    })

    it('清洗后文本应能被 XML 解析器接受', () => {
        // 属性值里带控制字符的场景（与真实事故一致）
        const dirty = `<div style="color:red\u000B">x</div>`
        const cleaned = sanitizeXmlChars(dirty)
        // eslint-disable-next-line no-control-regex -- 断言结果里不再含控制字符
        expect(cleaned).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/)
        expect(cleaned).toBe('<div style="color:red">x</div>')
    })
})
