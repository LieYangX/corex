/**
 * 本地模型运行状态组装（纯函数，零 Electron 依赖，便于单元测试）
 *
 * 四个模型各自独立加载 / 空闲卸载：
 * - Laya 决策模型（utilityProcess）
 * - 知识库嵌入模型（主进程 ONNX 管道 + 向量化子进程）
 * - 知识库改写模型（utilityProcess）
 * - 知识库重排模型（utilityProcess）
 */

import type { LocalModelRuntimeStatus } from '@shared/types'

/** 模型运行状态（与 Laya 状态机取值一致） */
export type ModelRuntimeState = 'stopped' | 'loading' | 'ready' | 'error'

/** 聚合所需的各模型运行时输入（与进程 / Electron 解耦） */
export interface ModelRuntimeInputs {
    /** 知识库嵌入（主进程管道 + 向量化子进程） */
    embed: {
        installed: boolean
        /** 主进程嵌入管道是否已加载 */
        active: boolean
        /** 主进程管道估算内存（null = 无法测量） */
        estimatedBytes: number | null
        /** 向量化子进程是否存活 */
        workerRunning: boolean
        /** 向量化子进程号 */
        workerPid: number | null
    }
    /** 知识库改写子进程 */
    rewrite: { installed: boolean; running: boolean; pid: number | null }
    /** 知识库重排子进程 */
    rerank: { installed: boolean; running: boolean; pid: number | null }
    /** Laya 推理进程 */
    laya: { installed: boolean; state: ModelRuntimeState; pid: number | null }
}

/**
 * 读取进程号对应的工作集内存
 *
 * @param memoryByPid 进程号 → 字节数
 * @param pid 进程号（null 表示进程未启动）
 * @returns 字节数（未知 / 非正数返回 null）
 */
function pidMemory(memoryByPid: ReadonlyMap<number, number>, pid: number | null): number | null {
    if (pid === null) {
        return null
    }
    const bytes = memoryByPid.get(pid)
    return typeof bytes === 'number' && bytes > 0 ? bytes : null
}

/**
 * 组装嵌入模型状态（主进程管道 + 向量化子进程可能同时存在两个副本）
 *
 * @param embed 嵌入模型输入
 * @param memoryByPid 进程号 → 工作集字节数
 * @returns 嵌入模型运行状态
 */
function embedStatus(
    embed: ModelRuntimeInputs['embed'],
    memoryByPid: ReadonlyMap<number, number>
): LocalModelRuntimeStatus {
    const workerBytes = pidMemory(memoryByPid, embed.workerPid)
    const parts: number[] = []
    if (embed.active && embed.estimatedBytes !== null) {
        parts.push(embed.estimatedBytes)
    }
    if (workerBytes !== null) {
        parts.push(workerBytes)
    }
    const active = embed.active || embed.workerRunning
    const where: string[] = []
    if (embed.active) {
        where.push('主进程内')
    }
    if (embed.workerRunning) {
        where.push('向量化子进程')
    }
    return {
        key: 'embed',
        name: '嵌入模型',
        description: '向量检索 / 语义校验 / 记忆召回',
        installed: embed.installed,
        active,
        state: active ? 'ready' : embed.installed ? 'stopped' : 'unavailable',
        memoryBytes: parts.length ? parts.reduce((sum, value) => sum + value, 0) : null,
        // 主进程内管道只能按 RSS 增量估算（子进程部分是实际工作集）
        memoryEstimated: embed.active,
        ...(where.length ? { detail: where.join(' + ') } : {})
    }
}

/**
 * 组装子进程型模型状态（改写 / 重排）
 *
 * @param key 模型键
 * @param name 展示名称
 * @param description 用途说明
 * @param installed 是否已安装
 * @param running 子进程是否存活
 * @param pid 子进程号
 * @param memoryByPid 进程号 → 工作集字节数
 * @returns 模型运行状态
 */
function workerStatus(
    key: 'rewrite' | 'rerank',
    name: string,
    description: string,
    installed: boolean,
    running: boolean,
    pid: number | null,
    memoryByPid: ReadonlyMap<number, number>
): LocalModelRuntimeStatus {
    return {
        key,
        name,
        description,
        installed,
        active: running,
        state: running ? 'ready' : installed ? 'stopped' : 'unavailable',
        memoryBytes: running ? pidMemory(memoryByPid, pid) : null,
        memoryEstimated: false,
        ...(running ? { detail: '推理子进程' } : {})
    }
}

/**
 * 组装 Laya 模型状态（状态机区分加载中 / 已就绪 / 异常 / 未安装）
 *
 * @param laya Laya 模型输入
 * @param memoryByPid 进程号 → 工作集字节数
 * @returns Laya 模型运行状态
 */
function layaStatus(
    laya: ModelRuntimeInputs['laya'],
    memoryByPid: ReadonlyMap<number, number>
): LocalModelRuntimeStatus {
    const active = laya.state === 'ready' || laya.state === 'loading'
    let state: LocalModelRuntimeStatus['state'] = 'stopped'
    if (laya.state === 'error') {
        state = 'error'
    } else if (laya.state === 'loading') {
        state = 'loading'
    } else if (laya.state === 'ready') {
        state = 'ready'
    } else if (!laya.installed) {
        state = 'unavailable'
    }
    return {
        key: 'laya',
        name: 'Laya 决策模型',
        description: '原生问答推理（选择 / 打分 / 是否判定）',
        installed: laya.installed,
        active,
        state,
        memoryBytes: active ? pidMemory(memoryByPid, laya.pid) : null,
        memoryEstimated: false,
        ...(active ? { detail: '推理子进程' } : {})
    }
}

/**
 * 组装四个模型的运行状态
 *
 * @param inputs 各模型运行时输入
 * @param memoryByPid 进程号 → 工作集字节数
 * @returns 四个模型的运行状态（Laya / 嵌入 / 改写 / 重排）
 */
export function buildLocalModelRuntimeStatuses(
    inputs: ModelRuntimeInputs,
    memoryByPid: ReadonlyMap<number, number>
): LocalModelRuntimeStatus[] {
    return [
        layaStatus(inputs.laya, memoryByPid),
        embedStatus(inputs.embed, memoryByPid),
        workerStatus(
            'rewrite',
            '查询改写模型',
            '长查询 / 口语化查询改写',
            inputs.rewrite.installed,
            inputs.rewrite.running,
            inputs.rewrite.pid,
            memoryByPid
        ),
        workerStatus(
            'rerank',
            '结果重排模型',
            '交叉编码器候选打分',
            inputs.rerank.installed,
            inputs.rerank.running,
            inputs.rerank.pid,
            memoryByPid
        )
    ]
}
