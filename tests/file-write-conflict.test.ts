/**
 * 文件写入预期基线测试：使用临时磁盘验证冲突保护与旧契约兼容。
 * @author xiangwei
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

import { encodeFileText } from '../src/main/services/file-encoding'
import { createTempFile, readTextFile, writeTextFile } from '../src/main/services/file.service'
import { setFileRoot } from '../src/main/services/settings.service'
import { HttpApi } from '../src/renderer/src/api/http-api'
import { fileWriteSchema, validate } from '../src/shared/validate'

let workspace = ''
let target = ''

describe('文件写入预期基线', () => {
    beforeEach(() => {
        tempRoot = mkdtempSync(join(tmpdir(), 'corex-file-write-conflict-'))
        workspace = join(tempRoot, 'workspace')
        mkdirSync(workspace, { recursive: true })
        target = join(workspace, 'note.txt')
        setFileRoot(workspace)
        writeFileSync(target, 'original', 'utf8')
    })

    afterEach(() => {
        vi.unstubAllGlobals()
        expect(tempRoot.startsWith(join(tmpdir(), 'corex-file-write-conflict-'))).toBe(true)
        rmSync(tempRoot, { recursive: true, force: true })
    })

    it('磁盘匹配 expected 时写入并返回 true', async () => {
        const expected = await readTextFile(target)

        await expect(
            writeTextFile(target, 'updated', expected.encoding, expected.bom, expected)
        ).resolves.toBe(true)
        expect((await readTextFile(target)).text).toBe('updated')
    })

    it('磁盘内容外部变化时返回 false 且不覆盖外部内容', async () => {
        const expected = await readTextFile(target)
        writeFileSync(target, 'external edit', 'utf8')

        await expect(writeTextFile(target, 'local edit', 'utf-8', false, expected)).resolves.toBe(
            false
        )
        expect(readFileSync(target, 'utf8')).toBe('external edit')
    })

    it('磁盘编码或 BOM 外部变化时返回 false', async () => {
        const expected = await readTextFile(target)
        writeFileSync(target, encodeFileText(expected.text, 'utf-16le', true))

        await expect(writeTextFile(target, 'local edit', 'utf-8', false, expected)).resolves.toBe(
            false
        )
        const current = await readTextFile(target)
        expect(current.text).toBe('original')
        expect(current.encoding).toBe('utf-16le')
        expect(current.bom).toBe(true)
    })

    it('同一 expected 的并发写入仅首个成功', async () => {
        const expected = await readTextFile(target)
        const first = writeTextFile(target, 'first', 'utf-8', false, expected)
        const second = writeTextFile(target, 'second', 'utf-8', false, expected)
        const results = await Promise.all([first, second])

        expect(results).toEqual([true, false])
        expect((await readTextFile(target)).text).toBe('first')
    })

    it('未提供 expected 时保持旧四参数写入契约', async () => {
        writeFileSync(target, 'external edit', 'utf8')

        await expect(writeTextFile(target, 'legacy write', 'utf-8', false)).resolves.toBe(true)
        expect((await readTextFile(target)).text).toBe('legacy write')
    })

    it('读取失败继续抛错，后续同路径写入仍可成功', async () => {
        const expected = await readTextFile(target)
        const missing = join(workspace, 'missing.txt')
        const failed = writeTextFile(missing, 'first', 'utf-8', false, expected)
        const following = writeTextFile(missing, 'created with defaults')
        await expect(failed).rejects.toThrow(/ENOENT/)
        await expect(following).resolves.toBe(true)
        expect((await readTextFile(missing)).text).toBe('created with defaults')
    })

    it('带基线写入保持根目录边界，登记的临时外部路径仍可写', async () => {
        const expected = await readTextFile(target)
        const outside = join(tempRoot, 'outside.txt')
        writeFileSync(outside, expected.text)
        await expect(writeTextFile(outside, 'blocked', 'utf-8', false, expected)).rejects.toThrow(
            '超出文件管理根目录'
        )
        expect(readFileSync(outside, 'utf8')).toBe(expected.text)
        const temporary = await createTempFile()
        const tempBaseline = await readTextFile(temporary.path)
        await expect(
            writeTextFile(temporary.path, 'approved', 'utf-8', false, tempBaseline)
        ).resolves.toBe(true)
    })

    it('写入 schema 校验可选基线的完整类型，拒绝缺字段和畸形值', () => {
        const body = { path: target, content: 'updated' }
        const expected = { text: '', encoding: 'utf-8', bom: false }
        expect(() => validate(body, fileWriteSchema)).not.toThrow()
        expect(() => validate({ ...body, expected }, fileWriteSchema)).not.toThrow()
        for (const invalid of [
            null,
            [],
            'text',
            {},
            { ...expected, text: undefined },
            { ...expected, encoding: 123 },
            { ...expected, bom: 'false' }
        ]) {
            expect(() => validate({ ...body, expected: invalid }, fileWriteSchema)).toThrow(
                /expected/
            )
        }
    })

    it('HTTP 透传 expected 并保留冲突 false 返回值', async () => {
        const expected = await readTextFile(target)
        const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => false })
        vi.stubGlobal('fetch', fetchMock)
        const api = new HttpApi()
        await expect(api.file.write(target, 'updated', 'utf-8', false, expected)).resolves.toBe(
            false
        )
        const [url, options] = fetchMock.mock.calls[0]
        expect(url).toMatch(/\/api\/file\/write$/)
        expect(JSON.parse(options.body)).toEqual({
            path: target,
            content: 'updated',
            encoding: 'utf-8',
            bom: false,
            expected
        })
    })
})
