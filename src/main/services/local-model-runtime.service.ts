/**
 * 本地模型运行状态聚合（首页「本地模型」卡片数据源）
 *
 * 四个模型各自独立加载 / 空闲卸载，互不影响：
 * - Laya 决策模型（utilityProcess）
 * - 知识库嵌入模型（主进程 ONNX 管道 + 向量化子进程）
 * - 知识库改写模型（utilityProcess）
 * - 知识库重排模型（utilityProcess）
 *
 * 内存口径：
 * - 子进程 → app.getAppMetrics() 的 workingSetSize（实际驻留物理内存，Electron 口径为 KB，含运行时开销）
 * - 主进程内嵌嵌入管道 → 无法单独计量，取「加载前后 RSS 增量」作估算（memoryEstimated = true）
 *
 * 状态映射与内存求和在纯函数 buildLocalModelRuntimeStatuses 中完成，本文件只负责读 Electron 进程指标。
 */

import { app } from 'electron'
import type { LocalModelRuntimeStatus } from '@shared/types'
import { getEmbedRuntimeStats, isKbModelReady } from './kb-embedder'
import { buildLocalModelRuntimeStatuses } from './local-model-runtime.build'
import { embedWorkerClient } from '../rag/embed/child'
import { getRewriteRuntimeStats, isRewriteModelReady } from '../rag/rewrite'
import { getRerankRuntimeStats, isRerankModelReady } from '../rag/rerank/model'
import { getLayaRuntimeStats } from '../laya/laya.service'

/**
 * 读取所有进程的驻留内存（字节）
 *
 * `app.getAppMetrics()` 的 workingSetSize 单位为 KB（Electron 文档口径），
 * 这里统一换算成字节；非 Electron 环境（单元测试）返回空表。
 *
 * @returns 进程号 → 工作集字节数
 */
function readProcessMemory(): Map<number, number> {
    const memoryByPid = new Map<number, number>()
    try {
        for (const metric of app.getAppMetrics()) {
            const kilobytes = metric.memory?.workingSetSize ?? 0
            if (metric.pid > 0 && kilobytes > 0) {
                memoryByPid.set(metric.pid, kilobytes * 1024)
            }
        }
    } catch {
        // 非 Electron 环境（单元测试）忽略
    }
    return memoryByPid
}

/**
 * 获取四个本地模型的运行状态（首页卡片轮询入口）
 *
 * @returns 模型运行状态列表（Laya / 嵌入 / 改写 / 重排）
 */
export function getLocalModelRuntimeStatuses(): LocalModelRuntimeStatus[] {
    const embed = getEmbedRuntimeStats()
    const embedWorker = embedWorkerClient.getRuntimeStatus()
    const rewrite = getRewriteRuntimeStats()
    const rerank = getRerankRuntimeStats()
    const laya = getLayaRuntimeStats()
    return buildLocalModelRuntimeStatuses(
        {
            embed: {
                installed: isKbModelReady(),
                active: embed.active,
                estimatedBytes: embed.estimatedBytes,
                workerRunning: embedWorker.running,
                workerPid: embedWorker.pid
            },
            rewrite: { installed: isRewriteModelReady(), ...rewrite },
            rerank: { installed: isRerankModelReady(), ...rerank },
            laya: { installed: laya.installed, state: laya.state, pid: laya.pid }
        },
        readProcessMemory()
    )
}
