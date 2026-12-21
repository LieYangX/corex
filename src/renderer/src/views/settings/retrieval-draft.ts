import type { KbRetrievalConfig } from '@shared/types'

/**
 * 复制检索参数，避免编辑草稿直接修改服务端快照。
 * @author xiangwei
 */
export function cloneRetrieval(config: KbRetrievalConfig): KbRetrievalConfig {
    return {
        ...config,
        weights: { ...config.weights },
        fuseWeights: { ...config.fuseWeights },
        cache: { ...config.cache }
    }
}

/**
 * 检测需要手动保存的参数；智能检索开关单独即时保存。
 * @author xiangwei
 */
export function hasRetrievalChanges(
    draft: KbRetrievalConfig | null,
    saved: KbRetrievalConfig | null
): boolean {
    if (!draft || !saved) return false
    return (
        JSON.stringify({ ...draft, smartRetrievalEnabled: false }) !==
        JSON.stringify({ ...saved, smartRetrievalEnabled: false })
    )
}

/**
 * 刷新服务端状态时保留未保存参数，只同步即时保存的开关。
 * @author xiangwei
 */
export function reconcileRetrievalDraft(
    draft: KbRetrievalConfig | null,
    previous: KbRetrievalConfig | null,
    next: KbRetrievalConfig
): KbRetrievalConfig {
    const result = cloneRetrieval(hasRetrievalChanges(draft, previous) && draft ? draft : next)
    result.smartRetrievalEnabled = next.smartRetrievalEnabled
    return result
}
