/**
 * 插件打开入口测试：默认页签、按插件记住、主动覆盖与取消
 * @author xiangwei
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { openWindow, callApi } = vi.hoisted(() => ({
    openWindow: vi.fn(async () => undefined),
    callApi: vi.fn(async (action: () => Promise<unknown>) => action())
}))
vi.mock('../src/renderer/src/api', () => ({ desktopApi: { plugin: { openWindow } } }))
vi.mock('../src/renderer/src/utils/api-call', () => ({ callApi }))

/** 持久化键与模拟存储 */
const storageKey = 'corex-plugin-open-mode:demo'
let store: Map<string, string>

/**
 * 加载入口并构造插件参数
 * @returns 入口模块与可观察的页签打开动作
 * @author xiangwei
 */
async function setup(): Promise<{
    mode: typeof import('../src/renderer/src/components/plugin/plugin-open-mode')
    params: Parameters<
        typeof import('../src/renderer/src/components/plugin/plugin-open-mode').openPluginWithMode
    >[0]
    openInTab: ReturnType<typeof vi.fn>
}> {
    const mode = await import('../src/renderer/src/components/plugin/plugin-open-mode')
    const openInTab = vi.fn()
    const params = { key: 'demo', name: '演示插件', tabOpened: false, openInTab }
    return { mode, params, openInTab }
}

beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    store = new Map()
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
        removeItem: (key: string) => store.delete(key)
    })
})
afterEach(() => vi.unstubAllGlobals())

describe('plugin-open-mode', () => {
    it('无偏好直接打开页签，不弹窗或调用独立窗口', async () => {
        const { mode, params, openInTab } = await setup()
        await mode.openPluginWithMode(params)
        expect(openInTab).toHaveBeenCalledOnce()
        expect(openWindow).not.toHaveBeenCalled()
        expect(mode.pluginOpenModeRequest.value).toBeNull()
    })

    it('记住新窗口后重复打开免询问，其他插件仍默认页签，重载模块后仍生效', async () => {
        const { mode, params, openInTab } = await setup()
        const pending = mode.openPluginWithMode({ ...params, mode: 'choose' })
        expect(mode.pluginOpenModeRequest.value?.pluginKey).toBe('demo')
        mode.answerPluginOpenMode('window', true)
        await pending
        expect(store.get(storageKey)).toBe('window')
        await mode.openPluginWithMode(params)
        await mode.openPluginWithMode({ ...params, key: 'other' })
        expect(openWindow).toHaveBeenCalledTimes(2)
        expect(openInTab).toHaveBeenCalledOnce()
        vi.resetModules()
        const restored = await setup()
        await restored.mode.openPluginWithMode(restored.params)
        expect(openWindow).toHaveBeenLastCalledWith('demo')
        expect(openWindow).toHaveBeenCalledTimes(3)
    })

    it('一次性新窗口入口不覆盖记住的页签方式', async () => {
        store.set(storageKey, 'tab')
        const { mode, params, openInTab } = await setup()
        await mode.openPluginWithMode({ ...params, mode: 'window' })
        expect(openWindow).toHaveBeenCalledWith('demo')
        expect(callApi).toHaveBeenCalledWith(expect.any(Function), '打开插件窗口失败')
        expect(store.get(storageKey)).toBe('tab')
        await mode.openPluginWithMode(params)
        expect(openInTab).toHaveBeenCalledOnce()
    })

    it('主动选择页签并记住可覆盖旧的新窗口偏好', async () => {
        store.set(storageKey, 'window')
        const { mode, params, openInTab } = await setup()
        const pending = mode.openPluginWithMode({ ...params, mode: 'choose' })
        mode.answerPluginOpenMode('tab', true)
        await pending
        expect(store.get(storageKey)).toBe('tab')
        await mode.openPluginWithMode(params)
        expect(openInTab).toHaveBeenCalledTimes(2)
        expect(openWindow).not.toHaveBeenCalled()
    })

    it('未勾选记住时仅本次生效并清除旧偏好，下次恢复页签', async () => {
        store.set(storageKey, 'window')
        const { mode, params, openInTab } = await setup()
        const pending = mode.openPluginWithMode({ ...params, mode: 'choose' })
        mode.answerPluginOpenMode('window', false)
        await pending
        expect(store.has(storageKey)).toBe(false)
        await mode.openPluginWithMode(params)
        expect(openWindow).toHaveBeenCalledOnce()
        expect(openInTab).toHaveBeenCalledOnce()
    })

    it('取消不打开任何页面且保留原偏好', async () => {
        store.set(storageKey, 'window')
        const { mode, params, openInTab } = await setup()
        const pending = mode.openPluginWithMode({ ...params, mode: 'choose' })
        mode.answerPluginOpenMode('cancel', false)
        await pending
        expect(store.get(storageKey)).toBe('window')
        expect(openWindow).not.toHaveBeenCalled()
        expect(openInTab).not.toHaveBeenCalled()
    })

    it('损坏的偏好回退页签，存储读写抛错也不影响本次选择', async () => {
        store.set(storageKey, 'invalid')
        const { mode, params, openInTab } = await setup()
        await mode.openPluginWithMode(params)
        vi.stubGlobal('localStorage', {
            getItem: () => {
                throw new Error('存储不可用')
            },
            setItem: () => {
                throw new Error('存储不可用')
            }
        })
        await mode.openPluginWithMode(params)
        const pending = mode.openPluginWithMode({ ...params, mode: 'choose' })
        mode.answerPluginOpenMode('window', true)
        await pending
        expect(openInTab).toHaveBeenCalledTimes(2)
        expect(openWindow).toHaveBeenCalledOnce()
    })

    it('后续询问取消旧请求，不遗留挂起的打开动作', async () => {
        const { mode, params, openInTab } = await setup()
        const previous = mode.openPluginWithMode({ ...params, mode: 'choose' })
        const next = mode.openPluginWithMode({ ...params, key: 'other', mode: 'choose' })
        mode.answerPluginOpenMode('tab', true)
        await Promise.all([previous, next])
        expect(openInTab).toHaveBeenCalledOnce()
        expect(store.has(storageKey)).toBe(false)
        expect(store.get('corex-plugin-open-mode:other')).toBe('tab')
        expect(mode.pluginOpenModeRequest.value).toBeNull()
    })
})
