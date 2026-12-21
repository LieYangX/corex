/**
 * 文本编码检测与转换测试
 *
 * 覆盖 BOM 检测 / UTF-8 严格校验回退 GB18030 / 按检测编码原样写回（保留 BOM）。
 */

import { describe, expect, it } from 'vitest'
import * as iconv from 'iconv-lite'
import { decodeFileText, encodeFileText } from '../src/main/services/file-encoding'

/** GB18030 编码器（测试构造字节用） */
const gb = (text: string): Buffer => Buffer.from(iconv.encode(text, 'gb18030'))

describe('文件编码检测（decodeFileText）', () => {
    it('UTF-8 无 BOM：严格解码成功', () => {
        const buffer = Buffer.from('核心业务工作流', 'utf-8')
        const result = decodeFileText(buffer)
        expect(result.encoding).toBe('utf-8')
        expect(result.bom).toBe(false)
        expect(result.text).toBe('核心业务工作流')
    })

    it('UTF-8 带 BOM：识别并剥离 BOM', () => {
        const buffer = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('abc', 'utf-8')])
        const result = decodeFileText(buffer)
        expect(result.encoding).toBe('utf-8')
        expect(result.bom).toBe(true)
        expect(result.text).toBe('abc')
    })

    it('UTF-16 LE 带 BOM：正确解码', () => {
        const buffer = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('工作流', 'utf16le')])
        const result = decodeFileText(buffer)
        expect(result.encoding).toBe('utf-16le')
        expect(result.bom).toBe(true)
        expect(result.text).toBe('工作流')
    })

    it('UTF-16 BE 带 BOM：正确解码', () => {
        // 构造 BE 字节：对 LE 字节按 2 字节交换
        const le = Buffer.from('测试', 'utf16le')
        const be = Buffer.alloc(le.length)
        for (let i = 0; i < le.length; i += 2) {
            be[i] = le[i + 1]
            be[i + 1] = le[i]
        }
        const buffer = Buffer.concat([Buffer.from([0xfe, 0xff]), be])
        const result = decodeFileText(buffer)
        expect(result.encoding).toBe('utf-16be')
        expect(result.bom).toBe(true)
        expect(result.text).toBe('测试')
    })

    it('GB18030 有效字节（UTF-8 严格解码失败）：回退 GB18030', () => {
        // 一个典型的 GBK 字节序列：0xC4 0xE3（你）
        const buffer = gb('自动化任务')
        const result = decodeFileText(buffer)
        expect(result.encoding).toBe('gb18030')
        expect(result.text).toBe('自动化任务')
    })

    it('空文件按 UTF-8 处理', () => {
        const result = decodeFileText(Buffer.alloc(0))
        expect(result.encoding).toBe('utf-8')
        expect(result.text).toBe('')
    })
})

describe('文件编码回写（encodeFileText）', () => {
    it('UTF-8 无 BOM：写回原文', () => {
        const bytes = encodeFileText('hello', 'utf-8', false)
        expect(bytes.toString('utf-8')).toBe('hello')
    })

    it('UTF-8 带 BOM：前置 BOM 还原', () => {
        const bytes = encodeFileText('hello', 'utf-8', true)
        expect(bytes).toEqual(
            Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hello')])
        )
    })

    it('GB18030：往返一致（decode → encode → decode）', () => {
        const original = '任务推进计划123abc'
        const decoded = decodeFileText(gb(original))
        expect(decoded.encoding).toBe('gb18030')
        const encoded = encodeFileText(decoded.text, decoded.encoding, decoded.bom)
        expect(iconv.decode(encoded, 'gb18030')).toBe(original)
    })

    it('UTF-16 LE 带 BOM：还原 LE 字节序与 BOM', () => {
        const original = '工作流引擎'
        const encoded = encodeFileText(original, 'utf-16le', true)
        expect(encoded.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xfe]))
        expect(encoded.subarray(2).toString('utf16le')).toBe(original)
    })

    it('UTF-16 BE：字节序保持 BE 且带 BOM', () => {
        const original = '流程'
        const encoded = encodeFileText(original, 'utf-16be', true)
        expect(encoded.subarray(0, 2)).toEqual(Buffer.from([0xfe, 0xff]))
        // 解码回来应与原文一致
        expect(iconv.decode(encoded, 'utf16-be')).toBe(original)
    })
})
