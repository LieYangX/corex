import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const mocks = vi.hoisted(() => ({ dir: '', read: vi.fn() }))
vi.mock('../src/main/utils/app-data-path', () => ({ getImagesDir: () => mocks.dir }))
vi.mock('../src/main/services/file.service', () => ({ readTextFile: mocks.read }))

import { decodeClipboardImage, saveClipboardImage } from '../src/main/services/clipboard-image'
import { renderMarkdown, renderMarkdownBlocks } from '../src/renderer/src/utils/markdown'
import { htmlToMarkdown } from '../src/renderer/src/utils/markdown-edit'

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64')

describe('剪贴板图片', () => {
    it('校验格式、内容和编码', () => {
        expect(decodeClipboardImage('image/png', png).ext).toBe('png')
        expect(() => decodeClipboardImage('image/jpeg', png)).toThrow()
        expect(() => decodeClipboardImage('image/svg+xml', png)).toThrow()
        expect(() => decodeClipboardImage('image/png', `${png}!`)).toThrow()
        expect(() => decodeClipboardImage('image/png', 'A'.repeat(11184816))).toThrow()
    })

    it('先检查文件权限，再将图片二进制写入转换图片目录', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'corex-paste-test-'))
        mocks.dir = dir
        try {
            mocks.read.mockRejectedValueOnce(new Error('路径越界'))
            await expect(saveClipboardImage('outside.md', 'image/png', png)).rejects.toThrow(
                '路径越界'
            )
            mocks.read.mockResolvedValueOnce({ text: '' })
            const path = await saveClipboardImage('test.md', 'image/png', png)
            expect(path).toContain('/paste_')
            expect(await readFile(path)).toEqual(Buffer.from(png, 'base64'))
            await expect(saveClipboardImage('test.txt', 'image/png', png)).rejects.toThrow()
        } finally {
            await rm(dir, { recursive: true, force: true })
        }
    })

    it('预览回写保留原始图片路径', () => {
        const source = '![图片](<C:/data/my images/test.png>)'
        expect(htmlToMarkdown(renderMarkdown(source))).toBe(source)
    })
})

describe('目录来源', () => {
    it('重复标题使用各自源码行且代码块内的标题不进入目录', () => {
        const blocks = renderMarkdownBlocks('# 同名\n\n```md\n# 代码\n```\n\n# 同名')
        expect(
            blocks.filter((block) => /^<h[1-6]/.test(block.html)).map((block) => block.startLine)
        ).toEqual([0, 6])
    })
})
