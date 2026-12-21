/**
 * 文件版本控制服务测试
 *
 * 依赖系统真实 git：初始化版本库、提交更改、版本历史、回退、关闭移除。
 * 系统未安装 git 时整组跳过（开发机已安装 git 2.54）。
 */

import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setTimeout as delay } from 'node:timers/promises'
import {
    commitChanges,
    ensureRepo,
    getGitStatus,
    isGitAvailable,
    listVersions,
    removeRepo,
    rollbackTo
} from '../src/main/services/git.service'

/** 当前测试根目录（临时目录） */
let root = ''

/** 系统 git 是否可用（不可用时跳过整组用例） */
const skip = !(await isGitAvailable())

/** 写入测试文件 */
function writeTestFile(name: string, content: string): void {
    writeFileSync(join(root, name), content, 'utf-8')
}

// 真实 git 调用在受限环境（杀软 / 磁盘同步 / 并行跑测）下可能超过默认 5s，放宽到 30s
describe.skipIf(skip)('git 版本控制服务', { timeout: 30000 }, () => {
    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), 'corex-git-'))
    })

    afterEach(async () => {
        // Windows 上 git 进程句柄释放存在延迟，删除失败时短暂重试
        for (let attempt = 0; attempt < 5; attempt++) {
            try {
                rmSync(root, { recursive: true, force: true })
                return
            } catch {
                await delay(200)
            }
        }
    })

    it('ensureRepo 初始化版本库并建立初始版本', async () => {
        const status = await ensureRepo(root)
        expect(status.initialized).toBe(true)
        expect(status.commitCount).toBe(1)
        expect(status.dirty).toBe(false)
        expect(status.headHash.length).toBeGreaterThan(0)
        expect(existsSync(join(root, '.git'))).toBe(true)
    })

    it('未初始化目录的 status 返回未初始化状态', async () => {
        const status = await getGitStatus(root)
        expect(status.initialized).toBe(false)
        expect(status.commitCount).toBe(0)
    })

    it('提交更改后状态变干净，历史新增一条且新版本在前', async () => {
        await ensureRepo(root)
        writeTestFile('a.txt', '第一版内容')
        const first = await commitChanges(root, '新增 a.txt')
        expect(first.commitCount).toBe(2)
        expect(first.dirty).toBe(false)

        const versions = await listVersions(root)
        expect(versions.length).toBe(2)
        // 新版本在前且为当前 HEAD
        expect(versions[0].subject).toBe('新增 a.txt')
        expect(versions[0].isHead).toBe(true)
        expect(versions[1].subject).toBe('初始化版本库')
        expect(versions[1].isHead).toBe(false)
    })

    it('中文文件名在状态中显示真实名称且列对齐不丢字符', async () => {
        await ensureRepo(root)
        writeTestFile('新建文件.md', '第一版内容')
        await commitChanges(root, '新增文件')
        writeTestFile('新建文件.md', '修改后内容')
        const status = await getGitStatus(root)
        // 工作区修改行首列为空格（" M"），路径须完整保留：既不能八进制转义，也不能被 trim 破坏对齐
        expect(status.changes).toContain(' M 新建文件.md')
    })

    it('无更改时提交抛错', async () => {
        await ensureRepo(root)
        await expect(commitChanges(root, '空提交')).rejects.toThrow('没有可提交的更改')
    })

    it('回退到初始版本后工作区内容被重置', async () => {
        await ensureRepo(root)
        writeTestFile('a.txt', '第一版内容')
        await commitChanges(root, '新增 a.txt')
        const initial = (await listVersions(root))[1]

        const after = await rollbackTo(root, initial.hash)
        expect(after.commitCount).toBe(1)
        expect(existsSync(join(root, 'a.txt'))).toBe(false)
        // 回退后历史只剩初始版本
        const versions = await listVersions(root)
        expect(versions.length).toBe(1)
        expect(versions[0].hash).toBe(initial.hash)
    })

    it('回退到不存在的版本抛错', async () => {
        await ensureRepo(root)
        await expect(rollbackTo(root, 'deadbeef')).rejects.toThrow()
    })

    it('removeRepo 删除 .git，状态回到未初始化', async () => {
        await ensureRepo(root)
        removeRepo(root)
        expect(existsSync(join(root, '.git'))).toBe(false)
        const status = await getGitStatus(root)
        expect(status.initialized).toBe(false)
    })
})
