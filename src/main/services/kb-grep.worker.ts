/**
 * 用户正则的隔离执行入口，仅接收文本，不访问磁盘或 Electron API。
 *
 * @author xiangwei
 */

import { parentPort, workerData } from 'node:worker_threads'
import { createGrepTextMatcher } from './kb-grep.match'
import type { GrepTextMatch } from './kb-grep.match'
import type { KbGrepOptions } from '@shared/types'

/** 工作线程响应；每轮搜索串行发送文本，无需维护请求队列。 */
export type GrepWorkerResponse =
    { type: 'ready' } | { type: 'result'; result: GrepTextMatch } | { type: 'error'; error: string }

/**
 * 将匹配错误转换为可跨线程传递的消息。
 *
 * @param error 原始错误
 * @author xiangwei
 */
function reportError(error: unknown): void {
    parentPort?.postMessage({
        type: 'error',
        error: error instanceof Error ? error.message : String(error)
    } satisfies GrepWorkerResponse)
}

try {
    const match = createGrepTextMatcher(workerData as KbGrepOptions)
    parentPort?.on('message', (text: string) => {
        try {
            parentPort?.postMessage({
                type: 'result',
                result: match(text)
            } satisfies GrepWorkerResponse)
        } catch (error) {
            reportError(error)
        }
    })
    parentPort?.postMessage({ type: 'ready' } satisfies GrepWorkerResponse)
} catch (error) {
    reportError(error)
}
