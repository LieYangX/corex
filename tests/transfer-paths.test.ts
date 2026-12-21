/**
 * 传输路径与文件名规则测试
 *
 * 覆盖：文件名清洗（路径剥离 / 非法字符 / 尾随点空格 / 设备保留名 / 超长截断）、
 * 同名自动追加序号、目录穿越双重拦截、相对路径回算。
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** 临时项目根目录（vi.mock 工厂内引用，惰性求值） */
let tempRoot = ''

// 把 electron app 的根目录指向临时目录，避免测试触碰真实项目 data
vi.mock('electron', () => ({
    app: {
        isPackaged: false,
        getAppPath: () => tempRoot
    }
}))

import {
    resolveUnderRoot,
    resolveUniqueName,
    sanitizeFileName,
    toRelativePath
} from '../src/main/transfer/paths'

describe('传输文件名清洗', () => {
    it('剥离客户端携带的完整路径，只保留文件名', () => {
        expect(sanitizeFileName('C:\\Users\\someone\\报告.docx')).toBe('报告.docx')
        expect(sanitizeFileName('../../etc/passwd')).toBe('passwd')
    })

    it('替换 Windows 非法字符', () => {
        expect(sanitizeFileName('a<b>c:d"e|f?g*h.txt')).toBe('a_b_c_d_e_f_g_h.txt')
    })

    it('去掉尾随的点与空格', () => {
        expect(sanitizeFileName('name...   ')).toBe('name')
    })

    it('规避 Windows 设备保留名', () => {
        expect(sanitizeFileName('CON.txt')).toBe('_CON.txt')
        expect(sanitizeFileName('com1')).toBe('_com1')
    })

    it('清洗后为空时回退占位名', () => {
        expect(sanitizeFileName('')).toBe('未命名文件')
        expect(sanitizeFileName('   ')).toBe('未命名文件')
        expect(sanitizeFileName('///')).toBe('未命名文件')
    })

    it('超长文件名截断并保留扩展名', () => {
        const result = sanitizeFileName(`${'a'.repeat(300)}.txt`)
        expect(result.endsWith('.txt')).toBe(true)
        expect(result.length).toBeLessThanOrEqual(120)
    })
})

describe('传输落盘路径解析', () => {
    beforeEach(() => {
        tempRoot = mkdtempSync(join(tmpdir(), 'corex-transfer-paths-'))
    })

    afterEach(() => {
        rmSync(tempRoot, { recursive: true, force: true })
    })

    it('同名文件自动追加序号，绝不覆盖', () => {
        const dir = join(tempRoot, 'inbox')
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, 'a.txt'), 'first')
        expect(resolveUniqueName(dir, 'a.txt')).toBe(resolve(dir, 'a (1).txt'))
        writeFileSync(join(dir, 'a (1).txt'), 'second')
        expect(resolveUniqueName(dir, 'a.txt')).toBe(resolve(dir, 'a (2).txt'))
    })

    it('目录不存在冲突时直接返回原名', () => {
        const dir = join(tempRoot, 'empty')
        mkdirSync(dir, { recursive: true })
        expect(resolveUniqueName(dir, 'a.txt')).toBe(resolve(dir, 'a.txt'))
    })

    it('相对路径在根内正常解析', () => {
        const root = resolveUnderRoot('transfer', '')
        expect(resolveUnderRoot('transfer', 'sub/a.txt')).toBe(resolve(root, 'sub', 'a.txt'))
        expect(resolveUnderRoot('transfer', './sub//a.txt')).toBe(resolve(root, 'sub', 'a.txt'))
    })

    it('含 .. 的相对路径一律拒绝（目录穿越）', () => {
        expect(() => resolveUnderRoot('transfer', '../outside.txt')).toThrow('路径非法')
        expect(() => resolveUnderRoot('transfer', 'sub/../../outside.txt')).toThrow('路径非法')
    })

    it('回算相对路径时根外路径返回空串', () => {
        const root = resolveUnderRoot('transfer', '')
        expect(toRelativePath('transfer', root)).toBe('')
        expect(toRelativePath('transfer', resolve(root, 'sub', 'a.txt'))).toBe('sub/a.txt')
        expect(toRelativePath('transfer', join(tempRoot, 'elsewhere.txt'))).toBe('')
    })
})
