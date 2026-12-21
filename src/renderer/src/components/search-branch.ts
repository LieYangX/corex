/**
 * 全局搜索单分支状态：复用在途请求，隔离过期响应与加载状态。
 * @author xiangwei
 */
import { reactive } from 'vue'

/** 分支的响应式加载状态与本次已完成的查询标识。 */
interface SearchBranchState {
    pending: boolean
    completedKey: string
    failed: boolean
}

/** 单个搜索分支的请求与失效操作。 */
export interface SearchBranch {
    state: SearchBranchState
    run<T>(
        key: string,
        load: () => Promise<T | undefined>,
        apply: (result: T | undefined) => void,
        force?: boolean
    ): Promise<void>
    invalidate(): void
    isFresh(key: string): boolean
}

/**
 * 创建独立搜索分支，查询标识可包含关键词及影响该分支的选项。
 * @param isCurrent 判断弹窗及查询标识是否仍有效
 * @returns 分支状态与操作；load 通过 callApi 处理错误并以 undefined 表示失败
 * @author xiangwei
 */
export function createSearchBranch(isCurrent: (key: string) => boolean): SearchBranch {
    const state = reactive<SearchBranchState>({ pending: false, completedKey: '', failed: false })
    let generation = 0
    let pendingKey = ''
    let inFlight: Promise<void> | null = null

    return {
        state,
        isFresh: (key) => Boolean(key) && state.completedKey === key && !state.failed,
        run: <T>(
            key: string,
            load: () => Promise<T | undefined>,
            apply: (result: T | undefined) => void,
            force = false
        ): Promise<void> => {
            if (!key || !isCurrent(key)) return Promise.resolve()
            if (pendingKey === key && inFlight) return inFlight
            if (!force && state.completedKey === key && !state.failed) return Promise.resolve()
            const token = ++generation
            pendingKey = key
            state.pending = true
            state.failed = false
            inFlight = Promise.resolve()
                .then(load)
                .then((result) => {
                    if (token !== generation || !isCurrent(key)) return
                    state.completedKey = key
                    state.failed = result === undefined
                    apply(result)
                })
                .finally(() => {
                    if (token !== generation || !isCurrent(key)) return
                    state.pending = false
                    pendingKey = ''
                    inFlight = null
                })
            return inFlight
        },
        invalidate: () => {
            generation++
            pendingKey = ''
            inFlight = null
            state.pending = false
            state.completedKey = ''
            state.failed = false
        }
    }
}
