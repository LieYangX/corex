/**
 * 本地模型运行状态组装测试（首页「本地模型」卡片数据源）
 *
 * 覆盖：状态映射（运行中 / 加载中 / 异常 / 未加载 / 未安装）、
 * 子进程内存取工作集、嵌入模型「主进程估算 + 向量化子进程实际」求和与口径标记。
 */

import { describe, expect, it } from 'vitest'
import {
    buildLocalModelRuntimeStatuses,
    type ModelRuntimeInputs
} from '../src/main/services/local-model-runtime.build'

/** 1MB（字节） */
const MB = 1024 * 1024

/**
 * 构造默认输入（四个模型均已安装、均未加载）
 *
 * @returns 运行时输入
 */
function idleInputs(): ModelRuntimeInputs {
    return {
        embed: {
            installed: true,
            active: false,
            estimatedBytes: null,
            workerRunning: false,
            workerPid: null
        },
        rewrite: { installed: true, running: false, pid: null },
        rerank: { installed: true, running: false, pid: null },
        laya: { installed: true, state: 'stopped', pid: null }
    }
}

describe('buildLocalModelRuntimeStatuses', () => {
    it('全部未加载：active 均为 false、内存为 null、按安装状态给出 stopped / unavailable', () => {
        const inputs = idleInputs()
        inputs.rewrite.installed = false
        const statuses = buildLocalModelRuntimeStatuses(inputs, new Map())
        const byKey = new Map(statuses.map((item) => [item.key, item]))

        expect(statuses.map((item) => item.key)).toEqual(['laya', 'embed', 'rewrite', 'rerank'])
        for (const item of statuses) {
            expect(item.active).toBe(false)
            expect(item.memoryBytes).toBeNull()
        }
        expect(byKey.get('rewrite')?.state).toBe('unavailable')
        expect(byKey.get('rerank')?.state).toBe('stopped')
        expect(byKey.get('laya')?.state).toBe('stopped')
        expect(byKey.get('embed')?.state).toBe('stopped')
    })

    it('子进程运行：active 为 true，内存取工作集', () => {
        const inputs = idleInputs()
        inputs.rewrite = { installed: true, running: true, pid: 11 }
        inputs.rerank = { installed: true, running: true, pid: 12 }
        const statuses = buildLocalModelRuntimeStatuses(
            inputs,
            new Map([
                [11, 120 * MB],
                [12, 300 * MB]
            ])
        )
        const rewrite = statuses.find((item) => item.key === 'rewrite')
        const rerank = statuses.find((item) => item.key === 'rerank')

        expect(rewrite).toMatchObject({
            active: true,
            state: 'ready',
            memoryBytes: 120 * MB,
            memoryEstimated: false,
            detail: '推理子进程'
        })
        expect(rerank?.memoryBytes).toBe(300 * MB)
    })

    it('嵌入：主进程估算 + 向量化子进程实际工作集求和，标记为估算', () => {
        const inputs = idleInputs()
        inputs.embed = {
            installed: true,
            active: true,
            estimatedBytes: 80 * MB,
            workerRunning: true,
            workerPid: 21
        }
        const embed = buildLocalModelRuntimeStatuses(inputs, new Map([[21, 130 * MB]])).find(
            (item) => item.key === 'embed'
        )

        expect(embed?.active).toBe(true)
        expect(embed?.memoryBytes).toBe(210 * MB)
        expect(embed?.memoryEstimated).toBe(true)
        expect(embed?.detail).toBe('主进程内 + 向量化子进程')
    })

    it('嵌入：只有向量化子进程时按实际工作集展示（不标估算）', () => {
        const inputs = idleInputs()
        inputs.embed.workerRunning = true
        inputs.embed.workerPid = 22
        const embed = buildLocalModelRuntimeStatuses(inputs, new Map([[22, 160 * MB]])).find(
            (item) => item.key === 'embed'
        )

        expect(embed?.memoryBytes).toBe(160 * MB)
        expect(embed?.memoryEstimated).toBe(false)
        expect(embed?.detail).toBe('向量化子进程')
    })

    it('Laya：加载中视为占用内存，异常状态透出', () => {
        const inputs = idleInputs()
        inputs.laya = { installed: true, state: 'loading', pid: 31 }
        const loading = buildLocalModelRuntimeStatuses(inputs, new Map([[31, 200 * MB]])).find(
            (item) => item.key === 'laya'
        )
        expect(loading?.active).toBe(true)
        expect(loading?.state).toBe('loading')
        expect(loading?.memoryBytes).toBe(200 * MB)

        inputs.laya = { installed: true, state: 'error', pid: null }
        const failed = buildLocalModelRuntimeStatuses(inputs, new Map()).find(
            (item) => item.key === 'laya'
        )
        expect(failed?.active).toBe(false)
        expect(failed?.state).toBe('error')
    })

    it('Laya 未安装且未运行：unavailable', () => {
        const inputs = idleInputs()
        inputs.laya = { installed: false, state: 'stopped', pid: null }
        const laya = buildLocalModelRuntimeStatuses(inputs, new Map()).find(
            (item) => item.key === 'laya'
        )
        expect(laya?.state).toBe('unavailable')
    })

    it('进程号存在但拿不到内存：active 仍为 true，内存为 null', () => {
        const inputs = idleInputs()
        inputs.rewrite = { installed: true, running: true, pid: 99 }
        const rewrite = buildLocalModelRuntimeStatuses(inputs, new Map()).find(
            (item) => item.key === 'rewrite'
        )
        expect(rewrite?.active).toBe(true)
        expect(rewrite?.memoryBytes).toBeNull()
    })
})
