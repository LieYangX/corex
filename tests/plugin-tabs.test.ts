/**
 * 内嵌插件页签状态测试
 *
 * 页签集合 / 激活页签的增删与本地持久化是「切换不丢状态」的基础，
 * 这些是纯逻辑（只依赖 localStorage 与 Vue reactive），可脱离界面验证。
 */
import { describe, expect, it, vi } from 'vitest'

/** localStorage 打桩（返回底层 Map，便于复用同一份数据模拟「重启」） */
function installStorage(initial?: string): Map<string, string> {
    const store = new Map<string, string>()
    if (initial !== undefined) {
        store.set('corex-plugin-tabs', initial)
    }
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
            store.set(key, value)
        },
        removeItem: (key: string) => {
            store.delete(key)
        },
        clear: () => store.clear(),
        key: (index: number) => Array.from(store.keys())[index] ?? null,
        get length() {
            return store.size
        }
    })
    return store
}

/** 以「全新进程」方式加载模块（模块级状态在导入时从 localStorage 恢复） */
async function loadModule(): Promise<
    typeof import('../src/renderer/src/views/plugin-pages/plugin-tabs')
> {
    vi.resetModules()
    return await import('../src/renderer/src/views/plugin-pages/plugin-tabs')
}

describe('plugin-tabs', () => {
    it('初始为空状态', async () => {
        installStorage()
        const tabs = await loadModule()
        expect(tabs.pluginTabs.keys).toEqual([])
        expect(tabs.pluginTabs.activeKey).toBe('')
    })

    it('打开页签后激活，重复打开只切换激活项', async () => {
        installStorage()
        const tabs = await loadModule()
        expect(tabs.openPluginTab('a')).toBe(true)
        expect(tabs.openPluginTab('b')).toBe(true)
        expect(tabs.pluginTabs.keys).toEqual(['a', 'b'])
        expect(tabs.pluginTabs.activeKey).toBe('b')
        expect(tabs.openPluginTab('a')).toBe(true)
        expect(tabs.pluginTabs.keys).toEqual(['a', 'b'])
        expect(tabs.pluginTabs.activeKey).toBe('a')
    })

    it('超过上限拒绝打开', async () => {
        installStorage()
        const tabs = await loadModule()
        for (let index = 0; index < tabs.MAX_PLUGIN_TABS; index += 1) {
            expect(tabs.openPluginTab(`p${index}`)).toBe(true)
        }
        expect(tabs.openPluginTab('overflow')).toBe(false)
        expect(tabs.pluginTabs.keys).toHaveLength(tabs.MAX_PLUGIN_TABS)
    })

    it('关闭页签后激活相邻页签，全部关闭后无激活项', async () => {
        installStorage()
        const tabs = await loadModule()
        tabs.openPluginTab('a')
        tabs.openPluginTab('b')
        tabs.openPluginTab('c')
        tabs.closePluginTab('c')
        expect(tabs.pluginTabs.activeKey).toBe('b')
        tabs.closePluginTab('b')
        expect(tabs.pluginTabs.activeKey).toBe('a')
        tabs.closePluginTab('a')
        expect(tabs.pluginTabs.keys).toEqual([])
        expect(tabs.pluginTabs.activeKey).toBe('')
    })

    it('关闭非激活页签不影响激活项', async () => {
        installStorage()
        const tabs = await loadModule()
        tabs.openPluginTab('a')
        tabs.openPluginTab('b')
        tabs.closePluginTab('a')
        expect(tabs.pluginTabs.keys).toEqual(['b'])
        expect(tabs.pluginTabs.activeKey).toBe('b')
    })

    it('激活未打开的页签被忽略', async () => {
        installStorage()
        const tabs = await loadModule()
        tabs.openPluginTab('a')
        tabs.activatePluginTab('ghost')
        expect(tabs.pluginTabs.activeKey).toBe('a')
    })

    it('剔除失效页签并修正激活项', async () => {
        installStorage()
        const tabs = await loadModule()
        tabs.openPluginTab('a')
        tabs.openPluginTab('b')
        tabs.prunePluginTabs(['a'])
        expect(tabs.pluginTabs.keys).toEqual(['a'])
        expect(tabs.pluginTabs.activeKey).toBe('a')
    })

    it('拖拽排序调整页签顺序', async () => {
        installStorage()
        const tabs = await loadModule()
        tabs.openPluginTab('a')
        tabs.openPluginTab('b')
        tabs.openPluginTab('c')
        tabs.movePluginTab('c', 'a')
        expect(tabs.pluginTabs.keys).toEqual(['c', 'a', 'b'])
        expect(tabs.pluginTabs.activeKey).toBe('c')
        tabs.movePluginTab('c', 'b')
        expect(tabs.pluginTabs.keys).toEqual(['a', 'b', 'c'])
        // 拖到自己的位置 / 不存在的 key 一律忽略
        tabs.movePluginTab('a', 'a')
        tabs.movePluginTab('ghost', 'a')
        expect(tabs.pluginTabs.keys).toEqual(['a', 'b', 'c'])
    })

    it('关闭其它页签只保留指定项并激活', async () => {
        installStorage()
        const tabs = await loadModule()
        tabs.openPluginTab('a')
        tabs.openPluginTab('b')
        tabs.openPluginTab('c')
        tabs.closeOtherPluginTabs('a')
        expect(tabs.pluginTabs.keys).toEqual(['a'])
        expect(tabs.pluginTabs.activeKey).toBe('a')
        // 指定不存在的页签时不做任何改动
        tabs.openPluginTab('b')
        tabs.closeOtherPluginTabs('ghost')
        expect(tabs.pluginTabs.keys).toEqual(['a', 'b'])
        expect(tabs.pluginTabs.activeKey).toBe('b')
    })

    it('关闭全部页签', async () => {
        installStorage()
        const tabs = await loadModule()
        tabs.openPluginTab('a')
        tabs.openPluginTab('b')
        tabs.closeAllPluginTabs()
        expect(tabs.pluginTabs.keys).toEqual([])
        expect(tabs.pluginTabs.activeKey).toBe('')
        expect(localStorage.getItem('corex-plugin-tabs')).toBe(
            JSON.stringify({ keys: [], activeKey: '' })
        )
    })

    it('页签状态持久化，重启后自动恢复', async () => {
        const store = installStorage()
        const first = await loadModule()
        first.openPluginTab('a')
        first.openPluginTab('b')
        expect(store.get('corex-plugin-tabs')).toBe(
            JSON.stringify({ keys: ['a', 'b'], activeKey: 'b' })
        )
        const second = await loadModule()
        expect(second.pluginTabs.keys).toEqual(['a', 'b'])
        expect(second.pluginTabs.activeKey).toBe('b')
    })

    it('持久化数据损坏时回退空状态', async () => {
        installStorage('{not-json')
        const tabs = await loadModule()
        expect(tabs.pluginTabs.keys).toEqual([])
        expect(tabs.pluginTabs.activeKey).toBe('')
    })

    it('持久化数据去重并丢弃非法激活项', async () => {
        installStorage(JSON.stringify({ keys: ['a', 'a', ''], activeKey: 'ghost' }))
        const tabs = await loadModule()
        expect(tabs.pluginTabs.keys).toEqual(['a'])
        expect(tabs.pluginTabs.activeKey).toBe('a')
    })
})
