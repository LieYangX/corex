/**
 * 路由会话：先读取启动快照，恢复完成后再记录主窗口位置。
 * @author xiangwei
 */
import { watch } from 'vue'
import type { Router } from 'vue-router'

/** 各页签最后访问的完整路由。 */
export const TABS_LAST_PATH_KEY = 'corex-tabs-last-path'
/** 主窗口最后停留的完整路由。 */
export const LAST_ROUTE_KEY = 'corex-last-route'

/** 导航页签的最小定义，与外壳共用同一份导航表。 */
interface RouteTab<Key extends string> {
    key: Key
    path: string
}

/** 路由会话只需要读取与写入字符串，不依赖浏览器其余存储接口。 */
interface RouteStorage {
    getItem(key: string): string | null
    setItem(key: string, value: string): void
}

/** 路由会话依赖；存储使用惰性访问，独立插件窗口不会触碰主窗口位置。 */
interface RouteSessionOptions<Key extends string> {
    router: Router
    tabs: readonly RouteTab<Key>[]
    initialLocation: string
    storage?: () => RouteStorage
}

/** 外壳持有的页签位置与启动、销毁操作。 */
interface RouteSession<Key extends string> {
    tabLastPath: Record<Key, string>
    start(): Promise<void>
    stop(): void
}

/**
 * 按路径归属页签，查询参数与页内锚点不参与前缀判断。
 * @param tabs 导航页签
 * @param fullPath 完整路由
 * @returns 所属页签，外壳以外的路由返回 undefined
 * @author xiangwei
 */
export function tabOfPath<Key extends string>(
    tabs: readonly RouteTab<Key>[],
    fullPath: string
): Key | undefined {
    const path = fullPath.split(/[?#]/, 1)[0]
    return tabs.find(
        (tab) => path === tab.path || (tab.path !== '/' && path.startsWith(`${tab.path}/`))
    )?.key
}

/**
 * 在首次路由解析前识别插件独立窗口，避免读取或覆盖主窗口会话。
 * @param fullPath 启动地址中的路由部分
 * @returns 是否为插件独立窗口
 * @author xiangwei
 */
export function isPluginWindowLocation(fullPath: string): boolean {
    return /^\/plugin-window\/?$/i.test(fullPath.split(/[?#]/, 1)[0])
}

/**
 * 校验存储地址确实匹配已注册路由，并限制在主窗口导航范围内。
 * @param router 路由实例
 * @param tabs 导航页签
 * @param value 待校验存储值
 * @returns 合法完整路由与所属页签，非法值返回 null
 * @author xiangwei
 */
function resolveSavedRoute<Key extends string>(
    router: Router,
    tabs: readonly RouteTab<Key>[],
    value: unknown
): { key: Key; fullPath: string } | null {
    if (typeof value !== 'string' || !/^\/(?!\/)/.test(value)) return null
    try {
        const resolved = router.resolve(value)
        if (!resolved.matched.length || resolved.name === 'plugin-window') return null
        // 当前详情路由的 id 都是正整数，避免损坏数据进入 NaN / 非法对象页。
        if (
            resolved.params.id !== undefined &&
            (!/^[1-9]\d*$/.test(String(resolved.params.id)) ||
                !Number.isSafeInteger(Number(resolved.params.id)))
        ) {
            return null
        }
        const key = tabOfPath(tabs, resolved.path)
        return key === undefined ? null : { key, fullPath: resolved.fullPath }
    } catch {
        return null
    }
}

/**
 * 读取启动快照；单个坏页签或损坏 JSON 均不影响其它合法位置。
 * @param options 路由、导航与存储依赖
 * @param tabLastPath 待填充的默认页签位置
 * @returns 上次主窗口位置
 * @author xiangwei
 */
function readSnapshot<Key extends string>(
    options: RouteSessionOptions<Key>,
    tabLastPath: Record<Key, string>
): string | null {
    let lastRoute: string | null = null
    try {
        const storage = options.storage?.() ?? localStorage
        lastRoute =
            resolveSavedRoute(options.router, options.tabs, storage.getItem(LAST_ROUTE_KEY))
                ?.fullPath ?? null
        const saved: unknown = JSON.parse(storage.getItem(TABS_LAST_PATH_KEY) ?? '{}')
        if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return lastRoute
        for (const tab of options.tabs) {
            const location = resolveSavedRoute(
                options.router,
                options.tabs,
                (saved as Record<string, unknown>)[tab.key]
            )
            if (location?.key === tab.key) tabLastPath[tab.key] = location.fullPath
        }
    } catch {
        // 本地存储不可用或 JSON 损坏时保留默认值及已读到的合法位置。
    }
    return lastRoute
}

/**
 * 创建主窗口路由会话；调用方在 setup 创建、挂载后启动、卸载时停止。
 * @param options 路由、导航、原始启动地址与可选存储
 * @returns 页签位置及会话生命周期
 * @author xiangwei
 */
export function createRouteSession<Key extends string>(
    options: RouteSessionOptions<Key>
): RouteSession<Key> {
    const { router, tabs, initialLocation } = options
    const tabLastPath = Object.fromEntries(tabs.map((tab) => [tab.key, tab.path])) as Record<
        Key,
        string
    >
    const pluginWindow =
        isPluginWindowLocation(initialLocation) ||
        router.currentRoute.value.name === 'plugin-window'
    const savedRoute = pluginWindow ? null : readSnapshot(options, tabLastPath)
    let recording = false
    let disposed = false
    let starting: Promise<void> | null = null

    /** 仅在启动恢复结束后持久化当前主窗口位置。 @author xiangwei */
    function record(): void {
        if (!recording || disposed || pluginWindow) return
        const location = resolveSavedRoute(router, tabs, router.currentRoute.value.fullPath)
        if (!location) return
        tabLastPath[location.key] = location.fullPath
        try {
            const storage = options.storage?.() ?? localStorage
            storage.setItem(TABS_LAST_PATH_KEY, JSON.stringify(tabLastPath))
            storage.setItem(LAST_ROUTE_KEY, location.fullPath)
        } catch {
            // 存储不可用时仍保留本次会话内的页签位置。
        }
    }

    const stopWatching = watch(() => router.currentRoute.value.fullPath, record, { flush: 'sync' })

    /** 等待首次导航，显式深链优先；默认首页才使用旧会话。 @author xiangwei */
    async function restore(): Promise<void> {
        if (pluginWindow || disposed) return
        await router.isReady()
        if (disposed || router.currentRoute.value.name === 'plugin-window') return
        if (
            (!initialLocation || initialLocation === '/') &&
            router.currentRoute.value.fullPath === '/' &&
            savedRoute &&
            savedRoute !== '/'
        ) {
            await router.replace(savedRoute)
        }
        recording = true
        record()
    }

    return {
        tabLastPath,
        start: () => (starting ??= restore()),
        stop: () => {
            disposed = true
            stopWatching()
        }
    }
}
