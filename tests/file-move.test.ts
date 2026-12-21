/**
 * 批量移动服务测试
 *
 * 覆盖：多选批量移动到目标目录、目标已存在同名条目时单条失败不影响其余、
 * 目录不能移动到自身或子目录内、空路径条目直接计入失败。
 */

import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    renameSync,
    rmSync,
    symlinkSync,
    writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** 临时项目根目录（vi.mock 工厂内引用，惰性求值） */
let tempRoot = ''
const { trashItem, openPath, showItemInFolder } = vi.hoisted(() => ({
    trashItem: vi.fn(),
    openPath: vi.fn(),
    showItemInFolder: vi.fn()
}))

// 把 electron app 的根目录指向临时目录，避免测试触碰真实项目 data
vi.mock('electron', () => ({
    app: {
        isPackaged: false,
        getAppPath: () => tempRoot
    },
    shell: { trashItem, openPath, showItemInFolder }
}))

import { TASK_WORKDIR_MARKER } from '../src/shared/constants'
import {
    checkConflicts,
    deleteMany,
    moveMany,
    openWithSystem,
    pasteEntries,
    trashMany
} from '../src/main/services/file.service'
import { setFileRoot } from '../src/main/services/settings.service'

/** 文件移动工作区（每个用例锚定为文件根目录） */
let workspace = ''

describe('批量移动服务', () => {
    beforeEach(() => {
        vi.resetAllMocks()
        tempRoot = mkdtempSync(join(tmpdir(), 'corex-file-move-'))
        workspace = join(tempRoot, 'workspace')
        mkdirSync(workspace, { recursive: true })
        setFileRoot(workspace)
    })

    afterEach(() => {
        rmSync(tempRoot, { recursive: true, force: true })
    })

    it('批量移动多个条目（文件 + 目录）到目标目录', async () => {
        writeFileSync(join(workspace, 'a.txt'), 'a')
        writeFileSync(join(workspace, 'b.txt'), 'b')
        mkdirSync(join(workspace, 'docs'), { recursive: true })

        const result = await moveMany(
            [join(workspace, 'a.txt'), join(workspace, 'b.txt')],
            join(workspace, 'docs')
        )

        expect(result.moved).toHaveLength(2)
        expect(result.failed).toHaveLength(0)
        // 源已消失、目标已就位
        expect(existsSync(join(workspace, 'a.txt'))).toBe(false)
        expect(existsSync(join(workspace, 'docs', 'a.txt'))).toBe(true)
        expect(existsSync(join(workspace, 'docs', 'b.txt'))).toBe(true)
        // 返回的 from → to 映射可用于路径引用同步
        expect(result.moved.some((m) => m.to === join(workspace, 'docs', 'a.txt'))).toBe(true)
    })

    it('目标已存在同名条目时该条失败，其余仍成功移动', async () => {
        writeFileSync(join(workspace, 'a.txt'), 'a')
        writeFileSync(join(workspace, 'b.txt'), 'b')
        mkdirSync(join(workspace, 'docs'), { recursive: true })
        // 目标目录内已有同名 a.txt，移动 a 应被跳过
        writeFileSync(join(workspace, 'docs', 'a.txt'), 'existing')

        const result = await moveMany(
            [join(workspace, 'a.txt'), join(workspace, 'b.txt')],
            join(workspace, 'docs')
        )

        expect(result.moved).toHaveLength(1)
        expect(result.moved[0].from).toBe(join(workspace, 'b.txt'))
        expect(result.failed).toHaveLength(1)
        expect(result.failed[0].path).toBe(join(workspace, 'a.txt'))
        expect(result.failed[0].reason).toContain('已存在同名')
        // 源 a.txt 未被移动（保留在原地）
        expect(existsSync(join(workspace, 'a.txt'))).toBe(true)
        expect(existsSync(join(workspace, 'docs', 'b.txt'))).toBe(true)
    })

    it('目录不能移动到自身或其子目录内', async () => {
        mkdirSync(join(workspace, 'dirA', 'sub'), { recursive: true })

        const result = await moveMany([join(workspace, 'dirA')], join(workspace, 'dirA', 'sub'))

        expect(result.moved).toHaveLength(0)
        expect(result.failed).toHaveLength(1)
        expect(result.failed[0].path).toBe(join(workspace, 'dirA'))
        expect(result.failed[0].reason).toContain('自身或其子目录')
        expect(existsSync(join(workspace, 'dirA'))).toBe(true)
    })

    it('空路径条目直接计入失败，不阻断其余条目', async () => {
        writeFileSync(join(workspace, 'a.txt'), 'a')
        mkdirSync(join(workspace, 'docs'), { recursive: true })

        const result = await moveMany(['', join(workspace, 'a.txt')], join(workspace, 'docs'))

        expect(result.moved).toHaveLength(1)
        expect(result.failed).toHaveLength(1)
        expect(result.failed[0].reason).toContain('路径为空')
        expect(existsSync(join(workspace, 'docs', 'a.txt'))).toBe(true)
    })

    it('onConflict=overwrite 时覆盖目标同名条目', async () => {
        writeFileSync(join(workspace, 'a.txt'), 'new-content')
        mkdirSync(join(workspace, 'docs'), { recursive: true })
        writeFileSync(join(workspace, 'docs', 'a.txt'), 'old-content')

        const result = await moveMany([join(workspace, 'a.txt')], join(workspace, 'docs'), {
            onConflict: 'overwrite'
        })

        expect(result.moved).toHaveLength(1)
        expect(result.failed).toHaveLength(0)
        expect(result.moved[0].to).toBe(join(workspace, 'docs', 'a.txt'))
        // 源已被移动，目标内容被新内容覆盖
        expect(existsSync(join(workspace, 'a.txt'))).toBe(false)
        expect(existsSync(join(workspace, 'docs', 'a.txt'))).toBe(true)
    })

    it('onConflict=rename 时保留两者（名称追加序号）', async () => {
        writeFileSync(join(workspace, '报告.md'), 'source')
        mkdirSync(join(workspace, 'docs'), { recursive: true })
        writeFileSync(join(workspace, 'docs', '报告.md'), 'existing')

        const result = await moveMany([join(workspace, '报告.md')], join(workspace, 'docs'), {
            onConflict: 'rename'
        })

        expect(result.moved).toHaveLength(1)
        // 源被移动为「报告 (1).md」，原同名条目保留
        expect(result.moved[0].to).toBe(join(workspace, 'docs', '报告 (1).md'))
        expect(existsSync(join(workspace, 'docs', '报告.md'))).toBe(true)
        expect(existsSync(join(workspace, 'docs', '报告 (1).md'))).toBe(true)
    })

    it('checkConflicts 预检出目标目录中的同名条目', async () => {
        writeFileSync(join(workspace, 'a.txt'), 'a')
        writeFileSync(join(workspace, 'b.txt'), 'b')
        mkdirSync(join(workspace, 'docs'), { recursive: true })
        writeFileSync(join(workspace, 'docs', 'a.txt'), 'existing')

        const conflicts = await checkConflicts(
            [join(workspace, 'a.txt'), join(workspace, 'b.txt')],
            join(workspace, 'docs')
        )

        expect(conflicts).toHaveLength(1)
        expect(conflicts[0].name).toBe('a.txt')
        expect(conflicts[0].isDir).toBe(false)
    })

    it('deleteMany 批量删除成功与失败条目分开返回', async () => {
        writeFileSync(join(workspace, 'a.txt'), 'a')
        writeFileSync(join(workspace, 'b.txt'), 'b')

        const result = await deleteMany([join(workspace, 'a.txt'), join(workspace, 'b.txt')])

        expect(result.deleted).toHaveLength(2)
        expect(result.failed).toHaveLength(0)
        expect(existsSync(join(workspace, 'a.txt'))).toBe(false)
        expect(existsSync(join(workspace, 'b.txt'))).toBe(false)
    })

    it('deleteMany 删除目录时递归删除其全部内容', async () => {
        mkdirSync(join(workspace, 'dirA', 'sub'), { recursive: true })
        writeFileSync(join(workspace, 'dirA', 'x.txt'), 'x')

        const result = await deleteMany([join(workspace, 'dirA')])

        expect(result.deleted).toEqual([join(workspace, 'dirA')])
        expect(existsSync(join(workspace, 'dirA'))).toBe(false)
    })

    it('将文件和目录移入回收站，系统拒绝的文件保留原样', async () => {
        const recycled = join(tempRoot, 'recycled')
        const file = join(workspace, 'a.txt')
        const folder = join(workspace, 'docs')
        const blocked = join(workspace, 'blocked.txt')
        mkdirSync(recycled)
        mkdirSync(folder)
        writeFileSync(join(folder, 'b.txt'), 'b')
        writeFileSync(file, 'a')
        writeFileSync(blocked, 'keep')
        trashItem.mockImplementation(async (path: string) => {
            if (path === blocked) throw new Error('回收站不可用')
            renameSync(path, join(recycled, basename(path)))
        })

        const result = await trashMany([file, blocked, folder])

        expect(result).toEqual({
            deleted: [file, folder],
            failed: [{ path: blocked, reason: '回收站不可用' }]
        })
        expect(existsSync(join(recycled, 'a.txt'))).toBe(true)
        expect(existsSync(join(recycled, 'docs', 'b.txt'))).toBe(true)
        expect(existsSync(blocked)).toBe(true)
    })

    it('拒绝回收文件管理根目录和通过目录链接指向根目录外的文件', async () => {
        const external = join(tempRoot, 'external')
        const link = join(workspace, 'link')
        mkdirSync(external)
        const externalFile = join(external, 'keep.txt')
        writeFileSync(externalFile, 'keep')
        symlinkSync(external, link, 'junction')

        const result = await trashMany([workspace, externalFile, join(link, 'keep.txt')])

        expect(result.deleted).toEqual([])
        expect(result.failed).toHaveLength(3)
        expect(trashItem).not.toHaveBeenCalled()
        expect(existsSync(externalFile)).toBe(true)
    })

    it('在文件管理器中定位文件、直接打开目录，保留系统应用打开行为', async () => {
        const file = join(workspace, 'a.txt')
        writeFileSync(file, 'a')
        openPath.mockResolvedValue('')

        await expect(openWithSystem(file, true)).resolves.toBe(true)
        expect(showItemInFolder).toHaveBeenCalledExactlyOnceWith(file)
        expect(openPath).not.toHaveBeenCalled()

        await expect(openWithSystem(workspace, true)).resolves.toBe(true)
        await expect(openWithSystem(file)).resolves.toBe(true)
        expect(openPath.mock.calls).toEqual([[workspace], [file]])
        await expect(openWithSystem(join(workspace, 'missing.txt'), true)).rejects.toThrow()
        expect(showItemInFolder).toHaveBeenCalledTimes(1)
    })

    it('pasteEntries onConflict=rename 时保留两者（源保留，副本追加序号）', async () => {
        writeFileSync(join(workspace, 'a.txt'), 'source')
        mkdirSync(join(workspace, 'docs'), { recursive: true })
        writeFileSync(join(workspace, 'docs', 'a.txt'), 'existing')

        const copied = await pasteEntries(join(workspace, 'docs'), [join(workspace, 'a.txt')], {
            onConflict: 'rename'
        })

        expect(copied).toHaveLength(1)
        expect(copied[0].name).toBe('a (1).txt')
        expect(existsSync(join(workspace, 'docs', 'a (1).txt'))).toBe(true)
        // 粘贴是复制，源保留
        expect(existsSync(join(workspace, 'a.txt'))).toBe(true)
        // 原同名条目未被覆盖
        expect(existsSync(join(workspace, 'docs', 'a.txt'))).toBe(true)
    })

    it('粘贴复制目录时递归剥离任务标记（副本不是任务目录）', async () => {
        const src = join(workspace, '任务目录')
        mkdirSync(join(src, '子目录'), { recursive: true })
        writeFileSync(join(src, 'a.txt'), 'a')
        writeFileSync(join(src, TASK_WORKDIR_MARKER), '42')
        writeFileSync(join(src, '子目录', TASK_WORKDIR_MARKER), '99')
        mkdirSync(join(workspace, 'docs'), { recursive: true })

        const copied = await pasteEntries(join(workspace, 'docs'), [src])

        expect(copied).toHaveLength(1)
        // 副本内容在，但标记被剥离（含嵌套子目录）
        expect(existsSync(join(workspace, 'docs', '任务目录', 'a.txt'))).toBe(true)
        expect(existsSync(join(workspace, 'docs', '任务目录', TASK_WORKDIR_MARKER))).toBe(false)
        expect(existsSync(join(workspace, 'docs', '任务目录', '子目录', TASK_WORKDIR_MARKER))).toBe(
            false
        )
        // 源保留且标记不受影响（粘贴是复制）
        expect(existsSync(join(src, TASK_WORKDIR_MARKER))).toBe(true)
    })

    it('粘贴到源文件所在目录：自动保留两者生成副本，源文件绝不被删除', async () => {
        writeFileSync(join(workspace, 'a.txt'), 'a')

        // 即使传 overwrite（用户点了「替换」），同目录同名粘贴也不会删除源
        const copied = await pasteEntries(workspace, [join(workspace, 'a.txt')], {
            onConflict: 'overwrite'
        })

        expect(copied).toHaveLength(1)
        expect(existsSync(join(workspace, 'a.txt'))).toBe(true)
        expect(existsSync(join(workspace, 'a (1).txt'))).toBe(true)
    })

    it('移动到源文件自身所在目录（原位）时无操作且不删除源', async () => {
        writeFileSync(join(workspace, 'a.txt'), 'a')

        const result = await moveMany([join(workspace, 'a.txt')], workspace, {
            onConflict: 'overwrite'
        })

        expect(result.moved).toHaveLength(1)
        expect(result.failed).toHaveLength(0)
        expect(existsSync(join(workspace, 'a.txt'))).toBe(true)
    })

    it('checkConflicts 不把源文件自身当作冲突', async () => {
        writeFileSync(join(workspace, 'a.txt'), 'a')

        const conflicts = await checkConflicts([join(workspace, 'a.txt')], workspace)

        expect(conflicts).toHaveLength(0)
    })
})
