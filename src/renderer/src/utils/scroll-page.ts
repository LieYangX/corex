/**
 * 滚动分页列表
 *
 * 列表按页取数，配合模板底部的哨兵元素实现「滚动到底自动加载下一页」：
 * 数据量大时首屏只渲染一页（默认 50 条），避免一次创建上千个卡片造成卡顿；
 * 哨兵进入视口即追加下一页，同时保留「加载更多」按钮作为兜底（键盘 / 观察器不可用时）。
 */

import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'

/** 一页数据 */
export interface ScrollPageResult<T> {
    /** 本页数据 */
    items: T[]
    /** 数据总条数（全部页合计） */
    total: number
}

/** 取数上下文 */
export interface ScrollPageFetchOptions {
    /** 是否为本轮首屏加载（重置后 offset = 0），供调用方决定是否强制刷新数据源 */
    reset: boolean
}

/** 滚动分页配置 */
export interface ScrollPageOptions<T> {
    /** 每页条数（默认 50） */
    pageSize?: number
    /** 取数函数（offset 从 0 开始） */
    fetch: (
        offset: number,
        limit: number,
        opts: ScrollPageFetchOptions
    ) => Promise<ScrollPageResult<T> | undefined>
    /** 列表项唯一键（追加时按此去重，防止并发刷新导致重复项） */
    keyOf: (item: T) => string
}

/** 滚动分页列表状态与操作 */
export interface ScrollPage<T> {
    /** 已加载数据 */
    items: Ref<T[]>
    /** 数据总条数 */
    total: Ref<number>
    /** 是否还有下一页 */
    hasMore: Ref<boolean>
    /** 首屏 / 重置加载中 */
    loading: Ref<boolean>
    /** 追加下一页加载中 */
    loadingMore: Ref<boolean>
    /** 是否已完成过至少一次加载 */
    loaded: Ref<boolean>
    /** 底部哨兵元素（模板中绑定 ref，进入视口自动加载下一页） */
    sentinel: Ref<HTMLElement | null>
    /** 重新加载第一页（回到列表顶部语义） */
    reload: () => Promise<void>
    /** 追加下一页 */
    loadMore: () => Promise<void>
    /** 清空已加载数据（切走页签等场景） */
    clear: () => void
}

/** 哨兵提前量（像素）：距底部还有一段距离就开始预加载，滚动更顺滑 */
const PRELOAD_MARGIN = 240

/**
 * 创建滚动分页列表
 *
 * @param options 分页配置
 * @returns 列表状态与操作
 */
export function useScrollPage<T>(options: ScrollPageOptions<T>): ScrollPage<T> {
    const pageSize = options.pageSize ?? 50
    const items = ref<T[]>([]) as Ref<T[]>
    const total = ref(0)
    const loading = ref(false)
    const loadingMore = ref(false)
    const loaded = ref(false)
    const sentinel = ref<HTMLElement | null>(null)
    const hasMore = computed(() => items.value.length < total.value)

    /** 请求序号：刷新 / 重置后丢弃在途的旧响应 */
    let seq = 0
    /** 视口观察器（哨兵进入视口触发追加） */
    let observer: IntersectionObserver | null = null

    /**
     * 请求指定页并追加到列表
     *
     * @param offset 起始偏移
     * @param reset 是否为本轮首屏加载
     */
    async function load(offset: number, reset: boolean): Promise<void> {
        const token = seq
        const page = await options.fetch(offset, pageSize, { reset })
        // 已被新的加载取代（用户刷新 / 切换筛选），丢弃过期响应
        if (token !== seq || !page) return
        const seen = new Set(items.value.map(options.keyOf))
        const appended = page.items.filter((item) => !seen.has(options.keyOf(item)))
        items.value = [...items.value, ...appended]
        // 本轮没有拿到新数据（空页 / 全是重复项）说明已到末尾：
        // 把总数对齐到已加载条数，避免观察器反复触发同一次无效加载
        const stalled = appended.length === 0 && offset > 0
        total.value = stalled ? items.value.length : page.total
    }

    /** 重新加载第一页 */
    async function reload(): Promise<void> {
        seq += 1
        loading.value = true
        items.value = []
        total.value = 0
        try {
            await load(0, true)
        } finally {
            loading.value = false
            loaded.value = true
        }
        // 首屏可能不足一屏：重建观察，哨兵仍在视口内时继续预加载
        connect()
    }

    /** 追加下一页 */
    async function loadMore(): Promise<void> {
        if (loading.value || loadingMore.value || !hasMore.value) return
        loadingMore.value = true
        try {
            await load(items.value.length, false)
        } finally {
            loadingMore.value = false
        }
        // 追加后哨兵位置已变：重建观察，内容仍不足一屏时自动继续加载下一页
        connect()
    }

    /** 清空已加载数据 */
    function clear(): void {
        seq += 1
        items.value = []
        total.value = 0
        loaded.value = false
        loading.value = false
        loadingMore.value = false
    }

    /** 建立 / 重建哨兵观察 */
    function connect(): void {
        observer?.disconnect()
        observer = null
        if (!sentinel.value || typeof IntersectionObserver === 'undefined') return
        observer = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) {
                    void loadMore()
                }
            },
            { rootMargin: `0px 0px ${PRELOAD_MARGIN}px 0px` }
        )
        observer.observe(sentinel.value)
    }

    // 哨兵随 v-if / 空态切换挂载与卸载，重建观察器（列表切换页签时同样生效）
    watch(sentinel, () => connect())

    onBeforeUnmount(() => {
        observer?.disconnect()
        observer = null
    })

    return {
        items,
        total,
        hasMore,
        loading,
        loadingMore,
        loaded,
        sentinel,
        reload,
        loadMore,
        clear
    }
}
