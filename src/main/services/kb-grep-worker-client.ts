/**
 * 每轮正则搜索独占一个可终止工作线程，启动与单文件匹配均有硬超时。
 *
 * electron-vite 的 nodeWorker 导入会自动生成独立入口及产物相对路径，开发与打包共用。
 *
 * @author xiangwei
 */

import createWorker from './kb-grep.worker?nodeWorker'
import type { Worker } from 'node:worker_threads'
import type { KbGrepOptions } from '@shared/types'
import type { GrepTextMatch } from './kb-grep.match'
import type { GrepWorkerResponse } from './kb-grep.worker'

/** 单次初始化或单文件匹配最多耗时，防止灾难性回溯占住线程。 */
const REGEX_STEP_TIMEOUT_MS = 2000
/** 跨文件匹配的总时间预算，每次匹配前扣除已用时间，防止大量慢文件叠加。 */
const REGEX_SEARCH_TIMEOUT_MS = 15000
/** 超时提示由主线程生成，不依赖被卡住的工作线程响应。 */
const REGEX_TIMEOUT_MESSAGE = '正则匹配超时，请简化表达式或缩小搜索范围'

/** 搜索调用方持有的工作线程句柄，必须在 finally 中释放。 */
export interface GrepRegexMatcher {
    /** 串行匹配一份文本，文件名模式同样隔离。 */
    match: (text: string) => Promise<GrepTextMatch>
    /** 停止线程并等待其退出。 */
    dispose: () => Promise<void>
}

/** 当前搜索的线程状态，无跨搜索共享队列。 */
interface RegexSession {
    /** 专属工作线程。 */
    worker: Worker
    /** 本轮搜索最迟结束时间。 */
    deadline: number
    /** 首个失败原因，失败后不再接受匹配。 */
    failure?: Error
    /** 当前等待的响应回调。 */
    pending?: (error?: Error, response?: GrepWorkerResponse) => void
    /** 幂等终止过程，调用方可等待实际退出。 */
    termination?: Promise<number>
}

/**
 * 创建并编译正则，非法表达式即使在空目录中也会立即报错。
 *
 * @param options 查询选项
 * @returns 可异步匹配和回收的线程句柄
 * @author xiangwei
 */
export async function createGrepRegexMatcher(options: KbGrepOptions): Promise<GrepRegexMatcher> {
    const session: RegexSession = {
        worker: createWorker({ workerData: options }),
        deadline: Date.now() + REGEX_SEARCH_TIMEOUT_MS
    }
    session.worker.on('message', (response: GrepWorkerResponse) => {
        session.pending?.(undefined, response)
    })
    // 持续监听异常，避免文件读取期间线程退出造成未处理的 error 事件。
    session.worker.on('error', (error) => failSession(session, error))
    session.worker.on('exit', (code) => {
        failSession(session, new Error(`正则匹配线程已退出（${code}）`))
    })
    try {
        const ready = await waitForResponse(session)
        if (ready.type !== 'ready') throw new Error('正则匹配线程初始化失败')
    } catch (error) {
        await stopSession(session)
        throw error
    }
    return {
        match: async (text) => {
            const response = await waitForResponse(session, text)
            if (response.type !== 'result') throw new Error('正则匹配线程返回了无效响应')
            return response.result
        },
        dispose: () => stopSession(session)
    }
}

/**
 * 记录线程失败并通知当前等待者，后续调用沿用首个错误。
 *
 * @param session 线程会话
 * @param error 失败原因
 * @author xiangwei
 */
function failSession(session: RegexSession, error: Error): void {
    session.failure ??= error
    session.pending?.(session.failure)
}

/**
 * 幂等地强制结束线程，等待实际退出以确保回溯已经停止。
 *
 * @param session 线程会话
 * @author xiangwei
 */
async function stopSession(session: RegexSession): Promise<void> {
    failSession(session, new Error('正则匹配已结束'))
    session.termination ??= session.worker.terminate()
    await session.termination
}

/**
 * 等待启动或匹配响应；超时先拒绝请求，再立即强制终止工作线程。
 *
 * @param session 线程会话
 * @param text 待匹配文本，省略时等待初始化响应
 * @returns 工作线程响应
 * @author xiangwei
 */
function waitForResponse(session: RegexSession, text?: string): Promise<GrepWorkerResponse> {
    if (session.failure) return Promise.reject(session.failure)
    if (session.pending) return Promise.reject(new Error('正则匹配不能并发提交到同一线程'))
    const remaining = session.deadline - Date.now()
    return new Promise((resolve, reject) => {
        const timer = setTimeout(
            () => {
                failSession(session, new Error(REGEX_TIMEOUT_MESSAGE))
                session.termination ??= session.worker.terminate()
            },
            Math.max(0, Math.min(REGEX_STEP_TIMEOUT_MS, remaining))
        )
        session.pending = (error, response) => {
            clearTimeout(timer)
            session.pending = undefined
            if (error) reject(error)
            else if (response?.type === 'error') reject(new Error(response.error))
            else if (response) resolve(response)
        }
        if (remaining <= 0) {
            failSession(session, new Error(REGEX_TIMEOUT_MESSAGE))
            session.termination ??= session.worker.terminate()
        } else if (text !== undefined) {
            try {
                session.worker.postMessage(text)
            } catch (error) {
                failSession(session, error instanceof Error ? error : new Error(String(error)))
            }
        }
    })
}
