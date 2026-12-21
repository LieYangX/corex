import { describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'

const mocks = vi.hoisted(() => ({ root: '', read: vi.fn(), clipboard: vi.fn() }))
vi.mock('../src/main/services/file.service', () => ({
    readTextFile: mocks.read,
    writeFilesToClipboard: mocks.clipboard
}))
vi.mock('../src/main/utils/app-data-path', () => ({
    getAppDataPath: (...segments: string[]) => join(mocks.root, 'data', ...segments)
}))
vi.mock('../src/main/utils/path-anchor', () => ({
    resolveAllowedPath: (target: string) => {
        const full = resolve(target)
        if (!full.startsWith(mocks.root + sep)) throw new Error('路径越界')
        return full
    }
}))

import { shareMarkdown } from '../src/main/services/markdown-share'

describe('Markdown 分享', () => {
    it('将未保存内容和内嵌图片写入同名副本，保留原文件并复制文件路径', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'corex-share-test-'))
        mocks.root = dir
        mocks.clipboard.mockReset().mockResolvedValue(true)
        try {
            const image = join(dir, 'a.png')
            const original = join(dir, 'doc.md')
            await writeFile(image, Buffer.from([1, 2, 3]))
            await writeFile(original, '磁盘内容')
            mocks.read.mockResolvedValue({ text: '磁盘内容' })
            const source =
                '![图](a.png)\n![外链](https://example.com/x.png)\n`![代码](a.png)`\n```\n![代码](a.png)\n```'
            await expect(shareMarkdown(original, source)).resolves.toBeUndefined()
            const copy = mocks.clipboard.mock.calls[0][0][0] as string
            expect(basename(copy)).toBe('doc.md')
            expect(await readFile(copy, 'utf8')).toBe(
                '![图](data:image/png;base64,AQID)\n![外链](https://example.com/x.png)\n`![代码](a.png)`\n```\n![代码](a.png)\n```'
            )
            const variants =
                '![带标题](<a.png> "说明")\n![引用][ID]\n![ID][]\n[ID]: a.png "说明"\n```\n[ignored]: bad.png\n![忽略][ignored]\n```'
            await shareMarkdown(original, variants)
            const secondCopy = mocks.clipboard.mock.calls[1][0][0] as string
            expect(secondCopy).not.toBe(copy)
            expect(await readFile(secondCopy, 'utf8')).toBe(
                '![带标题](data:image/png;base64,AQID "说明")\n![引用](data:image/png;base64,AQID)\n![ID](data:image/png;base64,AQID)\n[ID]: a.png "说明"\n```\n[ignored]: bad.png\n![忽略][ignored]\n```'
            )
            expect(await readFile(original, 'utf8')).toBe('磁盘内容')
            expect(await readFile(image)).toEqual(Buffer.from([1, 2, 3]))
            await shareMarkdown(original)
            expect(await readFile(mocks.clipboard.mock.calls[2][0][0], 'utf8')).toBe('磁盘内容')
            await expect(shareMarkdown(original, '![图][missing]')).rejects.toThrow(
                '找不到图片引用'
            )
            await expect(shareMarkdown(original, '![图](../outside.png)')).rejects.toThrow(
                '路径越界'
            )
            await expect(shareMarkdown(original, '![图](missing.png)')).rejects.toThrow()
            await expect(shareMarkdown(join(dir, 'doc.txt'), '')).rejects.toThrow()
            mocks.read.mockRejectedValueOnce(new Error('无权读取'))
            await expect(shareMarkdown(original, '')).rejects.toThrow('无权读取')
        } finally {
            await rm(dir, { recursive: true, force: true })
        }
    })

    it('延迟清理过期副本并保留其他文件，剪贴板失败时抛错', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'corex-share-test-'))
        mocks.root = dir
        mocks.read.mockResolvedValue({ text: '原文' })
        mocks.clipboard.mockReset().mockResolvedValue(true)
        try {
            const source = join(dir, 'doc.md')
            await shareMarkdown(source)
            const oldCopy = mocks.clipboard.mock.calls[0][0][0] as string
            const oldDir = dirname(oldCopy)
            const unrelated = join(oldDir, '其他文件.txt')
            await writeFile(unrelated, '保留')
            const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
            await utimes(join(oldDir, '.corex-share.json'), old, old)
            const root = dirname(oldDir)
            const unknown = join(root, '其他目录')
            await mkdir(unknown)
            await writeFile(join(unknown, '保留.md'), '保留')
            await shareMarkdown(source)
            await expect(readFile(oldCopy)).rejects.toThrow()
            expect(await readFile(unrelated, 'utf8')).toBe('保留')
            expect(await readFile(join(unknown, '保留.md'), 'utf8')).toBe('保留')
            const currentCopy = mocks.clipboard.mock.calls[1][0][0] as string
            mocks.clipboard.mockResolvedValueOnce(false)
            await expect(shareMarkdown(source)).rejects.toThrow('写入文件剪贴板失败')
            expect(await readFile(currentCopy, 'utf8')).toBe('原文')
            const dirs = await readdir(root)
            expect(dirs.filter((name) => name.startsWith('markdown-share-'))).toHaveLength(2)
        } finally {
            await rm(dir, { recursive: true, force: true })
        }
    })
})
