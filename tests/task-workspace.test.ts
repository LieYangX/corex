/** 任务工作现场的隔离和损坏数据恢复。 @author xiangwei */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Task } from '../src/shared/types'
import {
    enterTaskWorkspace,
    findTaskWorkspace,
    isWithinDirectory,
    latestActiveTaskWorkspace,
    readTaskWorkspaces,
    saveTaskWorkspace,
    taskWorkspace
} from '../src/renderer/src/utils/task-workspace'

let values: Map<string, string>

beforeEach(() => {
    values = new Map()
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value)
    })
    taskWorkspace.value = null
})
afterEach(() => vi.unstubAllGlobals())

describe('任务工作现场', () => {
    it('只保存任务目录内的文件，任务之间互不覆盖', () => {
        enterTaskWorkspace({ id: 1, title: '任务一', workdir: '任务一' } as Task, 'C:\\CoreX')
        const first = taskWorkspace.value!
        saveTaskWorkspace(
            first,
            [
                { path: 'C:\\CoreX\\任务一\\方案.md', mode: 'edit', scrollTop: 24 },
                { path: 'C:\\CoreX\\任务二\\其他.md', mode: 'edit', scrollTop: 0 }
            ],
            'C:\\CoreX\\任务一\\方案.md'
        )
        enterTaskWorkspace({ id: 2, title: '任务二', workdir: '任务二' } as Task, 'C:\\CoreX')
        const second = taskWorkspace.value!
        saveTaskWorkspace(
            second,
            [{ path: 'C:\\CoreX\\任务二\\其他.md', mode: 'preview', scrollTop: 0 }],
            null
        )

        expect(findTaskWorkspace(first)?.tabs.map((tab) => tab.path)).toEqual([
            'C:\\CoreX\\任务一\\方案.md'
        ])
        expect(findTaskWorkspace(second)?.tabs).toHaveLength(1)
        expect(findTaskWorkspace({ ...first, root: 'D:\\CoreX' })).toBeNull()
        expect(readTaskWorkspaces().map((item) => item.taskId)).toEqual([2, 1])
    })

    it('切到任务外文件后保留任务内最后激活的文件，关闭后不再恢复', () => {
        enterTaskWorkspace({ id: 1, title: '任务一', workdir: '任务一' } as Task, 'C:\\CoreX')
        const context = taskWorkspace.value!
        const first = { path: 'C:\\CoreX\\任务一\\一.md', mode: 'edit' as const, scrollTop: 0 }
        const second = { path: 'C:\\CoreX\\任务一\\二.md', mode: 'preview' as const, scrollTop: 42 }
        saveTaskWorkspace(context, [first, second], second.path)
        saveTaskWorkspace(context, [first, second], 'C:\\CoreX\\其他.md')

        enterTaskWorkspace({ id: 1, title: '任务一', workdir: '任务一' } as Task, 'C:\\CoreX')
        expect(findTaskWorkspace(taskWorkspace.value!)?.activePath).toBe(second.path)
        expect(findTaskWorkspace(taskWorkspace.value!)?.tabs[1]).toEqual(second)

        saveTaskWorkspace(taskWorkspace.value!, [first], 'C:\\CoreX\\其他.md')
        expect(findTaskWorkspace(taskWorkspace.value!)?.activePath).toBeNull()
    })

    it('工作目录改变后不继承旧目录的激活文件', () => {
        enterTaskWorkspace({ id: 1, title: '任务一', workdir: '旧目录' } as Task, 'C:\\CoreX')
        const old = taskWorkspace.value!
        const file = { path: 'C:\\CoreX\\旧目录\\一.md', mode: 'edit' as const, scrollTop: 0 }
        saveTaskWorkspace(old, [file], file.path)
        const changed = { ...old, directory: 'C:\\CoreX' }
        saveTaskWorkspace(changed, [file], null)
        expect(findTaskWorkspace(changed)?.activePath).toBeNull()
    })

    it('保存并读取需要系统应用打开的标签', () => {
        enterTaskWorkspace({ id: 1, title: '任务一', workdir: '任务一' } as Task, 'C:\\CoreX')
        const context = taskWorkspace.value!
        const file = {
            path: 'C:\\CoreX\\任务一\\附件.xlsx',
            mode: 'edit' as const,
            scrollTop: 0,
            external: true
        }
        saveTaskWorkspace(context, [file], file.path)

        expect(findTaskWorkspace(context)?.tabs).toEqual([file])
        expect(findTaskWorkspace(context)?.activePath).toBe(file.path)
    })

    it('识别目录边界和路径穿越，并忽略损坏的存储', () => {
        expect(isWithinDirectory('/任务/文件.md', '/')).toBe(true)
        expect(isWithinDirectory('/', '/')).toBe(false)
        expect(isWithinDirectory('c:/COREX/任务一/文件.md', 'C:\\CoreX\\任务一')).toBe(true)
        expect(isWithinDirectory('c:/COREX/任务一/', 'C:\\CoreX\\任务一', true)).toBe(true)
        expect(isWithinDirectory('c:/COREX/任务一/', 'C:\\CoreX\\任务一')).toBe(false)
        expect(isWithinDirectory('C:\\CoreX\\任务一2\\文件.md', 'C:\\CoreX\\任务一')).toBe(false)
        expect(
            isWithinDirectory('C:\\CoreX\\任务一\\..\\任务二\\文件.md', 'C:\\CoreX\\任务一')
        ).toBe(false)
        values.set('corex-task-workspaces-v1', '{坏数据')
        expect(readTaskWorkspaces()).toEqual([])
    })

    it('首页只恢复仍进行中且任务目录未变更的最新现场', () => {
        const active = { id: 1, title: '进行中', status: 'running', workdir: '进行中' } as Task
        const completed = { id: 2, title: '已结束', status: 'completed', workdir: '已结束' } as Task
        for (const task of [active, completed]) {
            enterTaskWorkspace(task, '/workspace')
            saveTaskWorkspace(taskWorkspace.value!, [], null)
        }
        expect(latestActiveTaskWorkspace([active, completed], '/workspace')?.task).toBe(active)
        expect(latestActiveTaskWorkspace([active, completed], '/other')).toBeNull()
        expect(latestActiveTaskWorkspace([{ ...active, workdir: '改名' }], '/workspace')).toBeNull()
        expect(enterTaskWorkspace({ ...active, workdir: '../outside' }, '/workspace')).toBeNull()
    })
})
