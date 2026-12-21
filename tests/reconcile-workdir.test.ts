/**
 * 任务工作目录标记（.corex-task）归一化校正测试
 *
 * 覆盖：创建任务自动写标记、外部搬走 / 改名（标记随目录）→ workdir 跟随、
 * 外部删除 → 保持缓存旧值、复制目录产生歧义 → 不猜、目录在但标记缺失 → 回填自愈、
 * workdir 与标记一致 → 校正不动。
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Task } from '@shared/types'
import { TASK_WORKDIR_MARKER } from '../src/shared/constants'
import './helpers/flow-test-env'
import { addNode, createFlow, publishFlow } from '../src/main/services/flow.service'
import { setFileRoot } from '../src/main/services/settings.service'
import { createTask, getTaskDetail, reconcileWorkdirs } from '../src/main/services/task.service'

/** 临时项目根（electron mock 的 app 路径，供 settings 默认根可用） */
let tempRoot = ''

// 把 electron app 的路径指向临时目录（setFileRoot 依赖 getAppDataDir）
vi.mock('electron', () => ({
    app: {
        isPackaged: false,
        getAppPath: () => tempRoot
    }
}))

/** 每个用例独立的文件根（校正只扫描该目录，避免扫描整个项目目录） */
let root = ''

describe('任务工作目录标记（.corex-task）归一化校正', () => {
    beforeEach(() => {
        tempRoot = mkdtempSync(join(tmpdir(), 'corex-reconcile-app-'))
        root = mkdtempSync(join(tmpdir(), 'corex-reconcile-root-'))
        setFileRoot(root)
    })

    afterEach(() => {
        rmSync(root, { recursive: true, force: true })
        rmSync(tempRoot, { recursive: true, force: true })
    })

    /**
     * 创建带工作目录的任务（工作目录在文件根下自动创建并写入标记）
     *
     * @param title 任务标题
     * @param workdir 相对文件根的目录路径
     * @returns 任务
     */
    async function createWorkdirTask(title: string, workdir: string): Promise<Task> {
        const flow = createFlow({ name: `${title}流程` })
        addNode({ flow_id: flow.id, name: '环节' })
        publishFlow(flow.id, {})
        return createTask({ title, flow_id: flow.id, workdir })
    }

    it('创建任务时在工作目录写入任务标记（内容 = task_id）', async () => {
        const task = await createWorkdirTask('标记任务', '项目A')

        const marker = join(root, '项目A', TASK_WORKDIR_MARKER)
        expect(existsSync(marker)).toBe(true)
        expect(readFileSync(marker, 'utf8').trim()).toBe(String(task.id))
    })

    it('外部程序搬走工作目录（标记随目录走）时按标记校正 workdir', async () => {
        const task = await createWorkdirTask('外部移动任务', '项目A')
        // 模拟外部程序把目录连同标记一起搬到别处
        rmSync(join(root, '项目A'), { recursive: true, force: true })
        mkdirSync(join(root, '归档', '项目A'), { recursive: true })
        writeFileSync(join(root, '归档', '项目A', TASK_WORKDIR_MARKER), String(task.id))

        const count = reconcileWorkdirs()

        expect(count).toBe(1)
        expect(getTaskDetail(task.id).task.workdir).toBe('归档/项目A')
    })

    it('外部程序改名工作目录（标记内容不变）时按标记校正 workdir', async () => {
        const task = await createWorkdirTask('外部改名任务', '旧名')
        // 模拟外部程序把目录改名（标记随目录、内容不变）
        rmSync(join(root, '旧名'), { recursive: true, force: true })
        mkdirSync(join(root, '新名'), { recursive: true })
        writeFileSync(join(root, '新名', TASK_WORKDIR_MARKER), String(task.id))

        const count = reconcileWorkdirs()

        expect(count).toBe(1)
        expect(getTaskDetail(task.id).task.workdir).toBe('新名')
    })

    it('工作目录被外部删除（标记一并消失）时保持缓存旧值', async () => {
        const task = await createWorkdirTask('外部删除任务', '被删除')
        rmSync(join(root, '被删除'), { recursive: true, force: true })

        const count = reconcileWorkdirs()

        expect(count).toBe(0)
        expect(getTaskDetail(task.id).task.workdir).toBe('被删除')
    })

    it('复制出的目录带标记（同一任务多个标记）时保持原值不猜', async () => {
        const task = await createWorkdirTask('歧义任务', '原目录')
        // 模拟外部把任务目录复制了一份：两份都带同一任务的标记
        mkdirSync(join(root, '副本'), { recursive: true })
        writeFileSync(join(root, '副本', TASK_WORKDIR_MARKER), String(task.id))

        const count = reconcileWorkdirs()

        expect(count).toBe(0)
        expect(getTaskDetail(task.id).task.workdir).toBe('原目录')
    })

    it('目录仍在但标记缺失时回填标记自愈', async () => {
        const task = await createWorkdirTask('回填任务', '回填目录')
        // 手动删除标记（如开启显示隐藏后误删）
        rmSync(join(root, '回填目录', TASK_WORKDIR_MARKER), { force: true })
        expect(existsSync(join(root, '回填目录', TASK_WORKDIR_MARKER))).toBe(false)

        const count = reconcileWorkdirs()

        // workdir 未变化，但标记被回填
        expect(count).toBe(0)
        expect(getTaskDetail(task.id).task.workdir).toBe('回填目录')
        expect(existsSync(join(root, '回填目录', TASK_WORKDIR_MARKER))).toBe(true)
        expect(readFileSync(join(root, '回填目录', TASK_WORKDIR_MARKER), 'utf8').trim()).toBe(
            String(task.id)
        )
    })

    it('workdir 与标记一致时校正不动', async () => {
        const task = await createWorkdirTask('稳定任务', '稳定')

        const count = reconcileWorkdirs()

        expect(count).toBe(0)
        expect(getTaskDetail(task.id).task.workdir).toBe('稳定')
        expect(existsSync(join(root, '稳定', TASK_WORKDIR_MARKER))).toBe(true)
    })

    it('存量迁移：目录被搬动且改名成任务标题时，仅 legacySearch 校正能按标题找回', async () => {
        const task = await createWorkdirTask('139要客运营管理平台迭代', '139要客运营管理平台迭代1')
        // 模拟标记功能上线前：目录被搬进归档并改名（无标记，DB 路径已失效）
        rmSync(join(root, '139要客运营管理平台迭代1'), { recursive: true, force: true })
        mkdirSync(join(root, '归档', '139要客运营管理平台迭代'), { recursive: true })

        // 普通校正（文件变化时）不触发存量迁移
        expect(reconcileWorkdirs()).toBe(0)
        expect(getTaskDetail(task.id).task.workdir).toBe('139要客运营管理平台迭代1')

        // 启动式校正（legacySearch）按任务标题唯一匹配找回并写标记
        const count = reconcileWorkdirs({ legacySearch: true })

        expect(count).toBe(1)
        expect(getTaskDetail(task.id).task.workdir).toBe('归档/139要客运营管理平台迭代')
        expect(existsSync(join(root, '归档', '139要客运营管理平台迭代', TASK_WORKDIR_MARKER))).toBe(
            true
        )
    })

    it('存量迁移：同名目录存在多个时保持原值不猜', async () => {
        const task = await createWorkdirTask('歧义任务', '歧义目录')
        rmSync(join(root, '歧义目录'), { recursive: true, force: true })
        mkdirSync(join(root, '归档1', '歧义任务'), { recursive: true })
        mkdirSync(join(root, '归档2', '歧义任务'), { recursive: true })

        const count = reconcileWorkdirs({ legacySearch: true })

        expect(count).toBe(0)
        expect(getTaskDetail(task.id).task.workdir).toBe('歧义目录')
    })

    it('存量迁移：同名目录已带其它任务标记时不认领（防止双重认领）', async () => {
        const taskA = await createWorkdirTask('甲任务', '甲目录')
        const taskB = await createWorkdirTask('乙任务', '归档/甲目录')
        // 模拟：甲的工作目录丢失，归档下仅剩一个同名目录但它已被乙认领（带乙的标记）
        rmSync(join(root, '甲目录'), { recursive: true, force: true })

        const count = reconcileWorkdirs({ legacySearch: true })

        expect(count).toBe(0)
        expect(getTaskDetail(taskA.id).task.workdir).toBe('甲目录')
        expect(getTaskDetail(taskB.id).task.workdir).toBe('归档/甲目录')
    })
})
