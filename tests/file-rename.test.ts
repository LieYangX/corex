/**
 * 文件重命名服务测试
 *
 * 覆盖：根目录内重命名、目标同名拒绝覆盖、
 * 根目录外未登记路径拒绝、临时文件（会话内登记）改名后白名单随路径迁移
 * （仍可读写，关闭标签时能按新路径清理缓存）。
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** 临时项目根目录（vi.mock 工厂内引用，惰性求值） */
let tempRoot = ''
const showSaveDialog = vi.hoisted(() => vi.fn())

// 把 electron app 的根目录指向临时目录，避免测试触碰真实项目 data
vi.mock('electron', () => ({
    app: {
        isPackaged: false,
        getAppPath: () => tempRoot
    },
    dialog: { showSaveDialog }
}))

import {
    createTempFile,
    deletePath,
    readTextFile,
    renamePath,
    saveTextAs,
    writeTextFile
} from '../src/main/services/file.service'
import { setFileRoot } from '../src/main/services/settings.service'

/** 文件管理工作区（每个用例锚定为文件根目录） */
let workspace = ''

describe('文件重命名服务', () => {
    beforeEach(() => {
        showSaveDialog.mockReset()
        tempRoot = mkdtempSync(join(tmpdir(), 'corex-file-rename-'))
        workspace = join(tempRoot, 'workspace')
        mkdirSync(workspace, { recursive: true })
        setFileRoot(workspace)
    })

    afterEach(() => {
        rmSync(tempRoot, { recursive: true, force: true })
    })

    it('重命名根目录内文件', async () => {
        writeFileSync(join(workspace, 'a.txt'), 'a')
        expect(await renamePath(join(workspace, 'a.txt'), 'b.md')).toBe(true)
        expect(existsSync(join(workspace, 'b.md'))).toBe(true)
        expect(existsSync(join(workspace, 'a.txt'))).toBe(false)
    })

    it('目标同名时拒绝覆盖', async () => {
        writeFileSync(join(workspace, 'a.txt'), 'a')
        writeFileSync(join(workspace, 'b.txt'), 'b')
        await expect(renamePath(join(workspace, 'a.txt'), 'b.txt')).rejects.toThrow('同名')
        expect(existsSync(join(workspace, 'a.txt'))).toBe(true)
    })

    it('名称包含路径分隔符时拒绝', async () => {
        writeFileSync(join(workspace, 'a.txt'), 'a')
        await expect(renamePath(join(workspace, 'a.txt'), '../b.txt')).rejects.toThrow('分隔符')
    })

    it('根目录外未登记路径拒绝重命名', async () => {
        writeFileSync(join(tempRoot, 'outside.txt'), 'x')
        await expect(renamePath(join(tempRoot, 'outside.txt'), 'outside.md')).rejects.toThrow(
            '超出文件管理根目录'
        )
    })

    it('临时文件（会话内登记）改名后白名单随路径迁移，可继续读写与删除', async () => {
        const entry = await createTempFile()
        const renamed = join(dirname(entry.path), '临时文件.json')
        expect(await renamePath(entry.path, '临时文件.json')).toBe(true)
        expect(existsSync(renamed)).toBe(true)
        expect(existsSync(entry.path)).toBe(false)
        // 白名单已迁移：新路径可写入与读取
        expect(await writeTextFile(renamed, '内容', 'utf-8')).toBe(true)
        expect((await readTextFile(renamed)).text).toBe('内容')
        // 关闭临时标签时按新路径清理缓存
        expect(await deletePath(renamed)).toBe(true)
        expect(existsSync(renamed)).toBe(false)
    })

    it('并发新建分配独立缓存，跳过已被占用的路径，不覆盖旧缓存', async () => {
        const first = await createTempFile()
        const index = Number(first.name.match(/\d*(?=\.md$)/)?.[0])
        const occupied = join(dirname(first.path), `临时文件${index + 1}.md`)
        writeFileSync(occupied, '原有内容')
        const entries = await Promise.all(Array.from({ length: 4 }, () => createTempFile()))
        expect(new Set([first.path, ...entries.map((entry) => entry.path)]).size).toBe(5)
        expect(entries.map((entry) => entry.path)).not.toContain(occupied)
        expect(readFileSync(occupied, 'utf-8')).toBe('原有内容')
    })

    it('另存为使用建议后缀，不能以建议名称指定其他路径', async () => {
        const draft = await createTempFile()
        const target = join(workspace, '导出.json')
        await expect(saveTextAs(draft.path, '{}', workspace, '../导出.json')).rejects.toThrow(
            '另存为文件名无效'
        )
        expect(showSaveDialog).not.toHaveBeenCalled()
        showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target })
        expect(await saveTextAs(draft.path, '{}', workspace, '导出.json')).toEqual({
            saved: true,
            path: target
        })
        expect(showSaveDialog).toHaveBeenCalledWith({ title: '保存文件', defaultPath: target })
        expect(readFileSync(target, 'utf-8')).toBe('{}')
    })
})
