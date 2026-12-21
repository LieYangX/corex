/**
 * 路由会话回归：真实 Vue watch 与内存路由覆盖首次导航、深链及独立窗口隔离。
 * @author xiangwei
 */
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import {
    createRouteSession,
    isPluginWindowLocation,
    LAST_ROUTE_KEY,
    TABS_LAST_PATH_KEY,
    tabOfPath
} from '../src/renderer/src/router/route-session'

/** 与外壳相同的页签归属，路由使用轻量组件避免加载业务数据。 */
const tabs = [
    { key: 'home', path: '/' },
    { key: 'task', path: '/tasks' },
    { key: 'files', path: '/files' },
    { key: 'memory', path: '/memories' },
    { key: 'flow', path: '/flows' },
    { key: 'plugin', path: '/plugins' },
    { key: 'settings', path: '/settings' }
] as const
const cleanups: Array<() => void> = []

/** 路由回归使用的真实实例与存储观测点。 */
interface TestContext {
    router: ReturnType<typeof createRouter>
    session: ReturnType<typeof createRouteSession<(typeof tabs)[number]['key']>>
    store: Map<string, string>
    storage: {
        getItem: Mock<(key: string) => string | null>
        setItem: Mock<(key: string, value: string) => void>
    }
    getStorage: Mock<() => TestContext['storage']>
}

/**
 * 构造真实内存路由与可观察存储，保留初始 START_LOCATION 阶段。
 * @param initialLocation 启动地址
 * @param lastRoute 旧主窗口位置
 * @param tabPaths 旧页签位置 JSON
 * @returns 路由、会话与存储
 * @author xiangwei
 */
function setup(initialLocation = '/', lastRoute = '/tasks/7', tabPaths = '{}'): TestContext {
    const component = { render: () => null }
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [
            ...tabs.map((tab) => ({ path: tab.path, name: tab.key, component })),
            { path: '/tasks/:id', name: 'task-detail', component },
            { path: '/flows/:id/edit', name: 'flow-editor', component },
            { path: '/plugins/pages', name: 'plugin-page', component },
            { path: '/plugin-window', name: 'plugin-window', component }
        ]
    })
    const store = new Map([
        [LAST_ROUTE_KEY, lastRoute],
        [TABS_LAST_PATH_KEY, tabPaths]
    ])
    const storage = {
        getItem: vi.fn((key: string) => store.get(key) ?? null),
        setItem: vi.fn((key: string, value: string) => {
            store.set(key, value)
        })
    }
    const getStorage = vi.fn(() => storage)
    const session = createRouteSession({ router, tabs, initialLocation, storage: getStorage })
    cleanups.push(session.stop)
    return { router, store, storage, getStorage, session }
}

/**
 * 提供受控导航时机，证明异步恢复尚未完成时不会提前持久化。
 * @returns 等待信号与释放方法
 * @author xiangwei
 */
function signal(): { promise: Promise<void>; resolve: () => void } {
    let resolve!: () => void
    const promise = new Promise<void>((done) => {
        resolve = done
    })
    return { promise, resolve }
}

afterEach(() => {
    cleanups.splice(0).forEach((stop) => stop())
    vi.restoreAllMocks()
})

describe('route-session', () => {
    it('先保留 /tasks/7，等待默认首页与恢复导航完成后才记录', async () => {
        const { router, session, store, storage } = setup()
        const restoring = signal()
        const release = signal()
        router.beforeEach(async (to) => {
            if (to.path !== '/tasks/7') return
            restoring.resolve()
            await release.promise
        })
        const started = session.start()
        expect(store.get(LAST_ROUTE_KEY)).toBe('/tasks/7')
        expect(storage.setItem).not.toHaveBeenCalled()
        await router.push('/')
        await restoring.promise
        expect(router.currentRoute.value.fullPath).toBe('/')
        expect(storage.setItem).not.toHaveBeenCalled()
        release.resolve()
        await started
        expect(router.currentRoute.value.fullPath).toBe('/tasks/7')
        expect(store.get(LAST_ROUTE_KEY)).toBe('/tasks/7')
        expect(session.tabLastPath.task).toBe('/tasks/7')
        expect(storage.setItem.mock.calls.filter(([key]) => key === LAST_ROUTE_KEY)).toEqual([
            [LAST_ROUTE_KEY, '/tasks/7']
        ])
        await router.push('/tasks/8?tab=logs#recent')
        await nextTick()
        expect(store.get(LAST_ROUTE_KEY)).toBe('/tasks/8?tab=logs#recent')
        expect(session.tabLastPath.task).toBe('/tasks/8?tab=logs#recent')
    })

    it('插件独立窗口在初始 / 阶段及就绪后均不读写主窗口位置', async () => {
        const location = '/plugin-window?key=demo'
        const { router, session, store, storage, getStorage } = setup(location)
        await session.start()
        await router.push(location)
        await nextTick()
        expect(router.currentRoute.value.fullPath).toBe(location)
        expect(getStorage).not.toHaveBeenCalled()
        expect(storage.getItem).not.toHaveBeenCalled()
        expect(storage.setItem).not.toHaveBeenCalled()
        expect(store.get(LAST_ROUTE_KEY)).toBe('/tasks/7')
        // 即使窗口内导航改变，也不能开始持久化主窗口会话。
        await router.push('/settings')
        expect(storage.setItem).not.toHaveBeenCalled()
    })

    it.each([
        '/settings?tab=memory#advanced',
        '/memories?task=7',
        '/files?file=C%3A%5Cnotes.md',
        '/?tab=home#summary'
    ])('显式启动地址 %s 优先于旧任务会话，并保留 query/hash', async (location) => {
        const { router, session, store } = setup(location)
        const started = session.start()
        await router.push(location)
        await started
        expect(router.currentRoute.value.fullPath).toBe(location)
        expect(store.get(LAST_ROUTE_KEY)).toBe(location)
        const key = tabOfPath(tabs, location)!
        expect(session.tabLastPath[key]).toBe(location)
    })

    it('恢复等待期间用户打开新深链，最终记录用户选择', async () => {
        const { router, session, store } = setup()
        const restoring = signal()
        const release = signal()
        router.beforeEach(async (to) => {
            if (to.path !== '/tasks/7') return
            restoring.resolve()
            await release.promise
        })
        const started = session.start()
        await router.push('/')
        await restoring.promise
        await router.push('/settings?tab=memory')
        release.resolve()
        await started
        expect(router.currentRoute.value.fullPath).toBe('/settings?tab=memory')
        expect(store.get(LAST_ROUTE_KEY)).toBe('/settings?tab=memory')
    })

    it.each([
        '/tasks/7/missing',
        '/unknown',
        'https://example.test/tasks/7',
        '//example.test/tasks/7',
        '/plugin-window?key=demo',
        '/tasks/not-a-number',
        '/tasks/0',
        '/flows/-1/edit'
    ])('非法旧位置 %s 回退首页，不进入无匹配或非法详情页', async (saved) => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const { router, session, store } = setup('/', saved)
        const started = session.start()
        await router.push('/')
        await started
        expect(router.currentRoute.value.fullPath).toBe('/')
        expect(store.get(LAST_ROUTE_KEY)).toBe('/')
    })

    it('逐项校验页签地址，拒绝不存在的子路由及跨页签位置', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const { router, session, store } = setup(
            '/',
            '/',
            JSON.stringify({
                task: '/tasks/7/missing',
                files: '/memories?task=7',
                flow: 42,
                memory: '/memories?task=7#details',
                plugin: '/plugins/pages?key=demo'
            })
        )
        expect(session.tabLastPath.task).toBe('/tasks')
        expect(session.tabLastPath.files).toBe('/files')
        expect(session.tabLastPath.flow).toBe('/flows')
        expect(session.tabLastPath.memory).toBe('/memories?task=7#details')
        expect(session.tabLastPath.plugin).toBe('/plugins/pages?key=demo')
        const started = session.start()
        await router.push('/')
        await started
        expect(JSON.parse(store.get(TABS_LAST_PATH_KEY)!)).toEqual(session.tabLastPath)
    })

    it.each(['{broken', 'null', '[]', 'false'])(
        '页签存储 %s 损坏不妨碍合法上次位置恢复',
        async (saved) => {
            const { router, session } = setup('/', '/tasks/7', saved)
            const started = session.start()
            await router.push('/')
            await started
            expect(router.currentRoute.value.fullPath).toBe('/tasks/7')
            expect(session.tabLastPath.settings).toBe('/settings')
        }
    )

    it('存储不可用时仍能导航并保持当前会话的页签位置', async () => {
        const { router } = setup()
        const session = createRouteSession({
            router,
            tabs,
            initialLocation: '/',
            storage: () => {
                throw new Error('存储不可用')
            }
        })
        cleanups.push(session.stop)
        const started = session.start()
        await router.push('/')
        await started
        await router.push('/memories?task=7')
        expect(session.tabLastPath.memory).toBe('/memories?task=7')
    })

    it('卸载后不恢复或记录，避免挂起导航继续污染会话', async () => {
        const { router, session, storage } = setup()
        const started = session.start()
        session.stop()
        await router.push('/')
        await started
        await router.push('/tasks/8')
        await nextTick()
        expect(storage.setItem).not.toHaveBeenCalled()
    })

    it('页签归属忽略 query/hash，插件窗口识别不误伤相似前缀', () => {
        expect(tabOfPath(tabs, '/settings?tab=memory#advanced')).toBe('settings')
        expect(tabOfPath(tabs, '/?tab=home#summary')).toBe('home')
        expect(tabOfPath(tabs, '/tasks/7?tab=logs')).toBe('task')
        expect(tabOfPath(tabs, '/taskstuff')).toBeUndefined()
        expect(isPluginWindowLocation('/plugin-window?key=demo')).toBe(true)
        expect(isPluginWindowLocation('/plugin-window/#details')).toBe(true)
        expect(isPluginWindowLocation('/plugin-window-extra')).toBe(false)
    })
})
