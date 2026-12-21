/**
 * 文件搜索服务测试
 *
 * 覆盖：按名称关键字递归搜索（含子目录）、大小写不敏感、目录命中后继续向下搜索、
 * 空白 / 无匹配返回空、结果目录在前。
 */

import {
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

import { TASK_WORKDIR_MARKER } from '../src/shared/constants'
import { createEntry, listDirectory, searchFiles } from '../src/main/services/file.service'
import { setFileRoot, setShowHiddenFiles } from '../src/main/services/settings.service'

/** 文件搜索工作区（每个用例锚定为文件根目录） */
let workspace = ''

describe('文件搜索服务', () => {
    beforeEach(() => {
        tempRoot = mkdtempSync(join(tmpdir(), 'corex-file-search-'))
        workspace = join(tempRoot, 'workspace')
        // 把文件根目录锚定到临时工作区（同时刷新设置服务缓存）
        setFileRoot(workspace)
    })

    afterEach(() => {
        rmSync(tempRoot, { recursive: true, force: true })
    })

    it('新文件可写入初始 UTF-8 文本，且不覆盖已有文件', async () => {
        const text = '# 任务交接'
        const entry = await createEntry(workspace, '交接.md', false, text)
        expect(entry.size).toBe(Buffer.byteLength(text))
        await expect(createEntry(workspace, entry.name, false, '覆盖')).rejects.toThrow('已存在')
        expect(readFileSync(entry.path, 'utf-8')).toBe(text)
    })

    it('新文件正文不能通过目录链接写到工作区外', async () => {
        const outside = join(tempRoot, 'outside')
        const link = join(workspace, 'link')
        mkdirSync(outside)
        symlinkSync(outside, link, 'junction')
        await expect(createEntry(link, '交接.md', false, '内容')).rejects.toThrow('超出')
    })

    it('按名称关键字递归搜索命中文件与目录', async () => {
        mkdirSync(join(workspace, 'docs', '项目A'), { recursive: true })
        writeFileSync(join(workspace, 'docs', '项目A', '报告.md'), '')
        writeFileSync(join(workspace, 'docs', 'readme.txt'), '')
        writeFileSync(join(workspace, 'app.js'), '')

        const hits = await searchFiles('报告')
        expect(hits.some((h) => h.name === '报告.md')).toBe(true)
        // 不匹配的内容不应出现
        expect(hits.some((h) => h.name === 'readme.txt')).toBe(false)
    })

    it('目录列表返回真实的文件和目录时间，目录不显示文件大小', async () => {
        mkdirSync(join(workspace, 'docs'))
        writeFileSync(join(workspace, 'note.md'), 'text')
        const items = await listDirectory()
        expect(items).toHaveLength(2)
        for (const item of items) {
            const info = statSync(item.path)
            expect(item.mtime).toBe(info.mtime.toISOString())
            expect(item.birthtime).toBe(
                info.birthtimeMs > 0 ? info.birthtime.toISOString() : undefined
            )
            expect(item.size).toBe(item.is_dir ? 0 : info.size)
        }
    })

    it('搜索不区分大小写', async () => {
        writeFileSync(join(workspace, 'README.md'), '')
        const hits = await searchFiles('readme')
        expect(hits.some((h) => h.name === 'README.md')).toBe(true)
    })

    it('目录命中后仍继续向下搜索其内部文件', async () => {
        mkdirSync(join(workspace, '项目A'), { recursive: true })
        writeFileSync(join(workspace, '项目A', '项目A.md'), '')

        const hits = await searchFiles('项目A')
        expect(hits.some((h) => h.is_dir && h.name === '项目A')).toBe(true)
        expect(hits.some((h) => !h.is_dir && h.name === '项目A.md')).toBe(true)
    })

    it('空白关键字返回空数组', async () => {
        writeFileSync(join(workspace, 'a.txt'), '')
        expect(await searchFiles('   ')).toEqual([])
    })

    it('无匹配关键字返回空数组', async () => {
        writeFileSync(join(workspace, 'a.txt'), '')
        expect(await searchFiles('不存在的关键字')).toEqual([])
    })

    it('结果目录在前，同类型按名称升序', async () => {
        writeFileSync(join(workspace, 'a-file.txt'), '')
        mkdirSync(join(workspace, 'a-dir'), { recursive: true })
        writeFileSync(join(workspace, 'a-second.txt'), '')

        const hits = await searchFiles('a-')
        expect(hits.length).toBe(3)
        expect(hits[0].is_dir).toBe(true)
        expect(hits[0].name).toBe('a-dir')
        // 文件按名称升序
        expect(hits[1].name).toBe('a-file.txt')
        expect(hits[2].name).toBe('a-second.txt')
    })

    it('默认不显示隐藏文件：目录列表与搜索均过滤以 . 开头的条目', async () => {
        mkdirSync(join(workspace, '.hidden-dir'), { recursive: true })
        writeFileSync(join(workspace, '.env'), '')
        writeFileSync(join(workspace, '.hidden-dir', 'secret.txt'), '')
        writeFileSync(join(workspace, 'visible.txt'), '')

        // 目录列表过滤隐藏条目，普通文件不受影响
        const list = await listDirectory()
        expect(list.some((e) => e.name === '.env')).toBe(false)
        expect(list.some((e) => e.name === '.hidden-dir')).toBe(false)
        expect(list.some((e) => e.name === 'visible.txt')).toBe(true)

        // 搜索过滤隐藏条目，且不向下递归隐藏目录
        const hits = await searchFiles('secret')
        expect(hits.some((h) => h.name === 'secret.txt')).toBe(false)
        const envHits = await searchFiles('env')
        expect(envHits.some((h) => h.name === '.env')).toBe(false)
    })

    it('开启显示隐藏文件后，目录列表与搜索均包含隐藏条目', async () => {
        setShowHiddenFiles(true)
        mkdirSync(join(workspace, '.hidden-dir'), { recursive: true })
        writeFileSync(join(workspace, '.env'), '')
        writeFileSync(join(workspace, '.hidden-dir', 'secret.txt'), '')

        const list = await listDirectory()
        expect(list.some((e) => e.name === '.env')).toBe(true)
        expect(list.some((e) => e.name === '.hidden-dir')).toBe(true)

        const hits = await searchFiles('secret')
        expect(hits.some((h) => h.name === 'secret.txt')).toBe(true)
    })

    it('任务标记文件（.corex-task）即使开启显示隐藏也不出现在列表与搜索', async () => {
        setShowHiddenFiles(true)
        mkdirSync(join(workspace, '任务目录'), { recursive: true })
        writeFileSync(join(workspace, '任务目录', TASK_WORKDIR_MARKER), '1')

        const list = await listDirectory()
        expect(list.some((e) => e.name === TASK_WORKDIR_MARKER)).toBe(false)
        // 任务目录本身正常展示
        expect(list.some((e) => e.name === '任务目录')).toBe(true)

        const hits = await searchFiles('corex-task')
        expect(hits.some((h) => h.name === TASK_WORKDIR_MARKER)).toBe(false)
    })

    it('Office 临时锁文件（~$ 开头）不显示在列表与搜索（即使开启显示隐藏）', async () => {
        setShowHiddenFiles(true)
        writeFileSync(join(workspace, '~$需求方案.docx'), '')
        writeFileSync(join(workspace, '需求方案.docx'), '')

        const list = await listDirectory()
        expect(list.some((e) => e.name === '~$需求方案.docx')).toBe(false)
        // 真实文档正常展示
        expect(list.some((e) => e.name === '需求方案.docx')).toBe(true)

        const hits = await searchFiles('需求方案')
        expect(hits.some((h) => h.name === '~$需求方案.docx')).toBe(false)
        expect(hits.some((h) => h.name === '需求方案.docx')).toBe(true)
    })
})
