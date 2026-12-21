/**
 * 窗口最大化状态订阅工具
 */

export interface MaximizeStateSource {
    /** 查询当前最大化状态 */
    getCurrent: () => Promise<boolean | undefined>
    /** 订阅状态变化，返回取消订阅函数 */
    subscribe: (listener: (maximized: boolean) => void) => () => void
}

/**
 * 同步初始最大化状态并持续监听变化
 *
 * 先订阅（避免错过事件），再查询初始值兜底，防止初始值被事件覆盖。
 *
 * @param source 最大化状态来源
 * @param onChange 状态更新回调
 * @returns 取消订阅函数
 */
export function observeMaximizeState(
    source: MaximizeStateSource,
    onChange: (maximized: boolean) => void
): () => void {
    let active = true
    let receivedChange = false

    const stop = source.subscribe((maximized) => {
        if (!active) return
        receivedChange = true
        onChange(maximized)
    })

    void source
        .getCurrent()
        .then((maximized) => {
            if (!active || receivedChange || maximized === undefined) return
            onChange(maximized)
        })
        .catch(() => undefined)

    return () => {
        if (!active) return
        active = false
        stop()
    }
}
