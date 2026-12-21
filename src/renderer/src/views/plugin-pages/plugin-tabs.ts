/**
 * 内嵌插件页签工作区状态（模块级单例）
 *
 * 宿主以「页签」方式同时打开多个内嵌插件页面：一个页签对应一个插件（plugin_key）。
 * 所有页签的页面组件始终挂载（iframe 不卸载），切换页签只切换显隐，
 * 因此页面内的滚动位置、表单输入、查询结果等状态都不会丢失。
 *
 * 页签集合与当前激活页签持久化到 localStorage，重启后自动恢复（页面内容会重新加载）。
 */

import { reactive, readonly } from 'vue'

/** 持久化键 */
const STORAGE_KEY = 'corex-plugin-tabs'

/**
 * 同时打开的页签上限
 *
 * 每个页签是一个完整 iframe（各自跑一份插件页面脚本），过多会显著占用内存，
 * 超出时的处理由调用方提示用户先关闭一个页签。
 */
export const MAX_PLUGIN_TABS = 6

/** 页签工作区状态 */
interface PluginTabsState {
    /** 已打开的插件 key（数组顺序即页签顺序） */
    keys: string[]
    /** 当前激活的插件 key（空串表示没有激活页签） */
    activeKey: string
}

/**
 * 从 localStorage 读取状态（损坏 / 缺失时返回空状态）
 *
 * @returns 页签状态
 */
function loadState(): PluginTabsState {
    const empty: PluginTabsState = { keys: [], activeKey: '' }
    try {
        const raw = localStorage.getItem(STORAGE_KEY)
        if (!raw) {
            return empty
        }
        const saved = JSON.parse(raw) as Partial<PluginTabsState>
        const keys = Array.isArray(saved.keys)
            ? saved.keys.filter((key): key is string => typeof key === 'string' && key !== '')
            : []
        // 去重并截断到上限，防止历史数据越界
        const unique = Array.from(new Set(keys)).slice(0, MAX_PLUGIN_TABS)
        const activeKey =
            typeof saved.activeKey === 'string' && unique.includes(saved.activeKey)
                ? saved.activeKey
                : (unique[0] ?? '')
        return { keys: unique, activeKey }
    } catch {
        return empty
    }
}

/** 内部可变状态 */
const state = reactive<PluginTabsState>(loadState())

/** 把当前状态写入 localStorage（写入失败不影响会话内使用） */
function persist(): void {
    try {
        localStorage.setItem(
            STORAGE_KEY,
            JSON.stringify({ keys: state.keys, activeKey: state.activeKey })
        )
    } catch {
        // 本地存储不可用（隐私模式等）：仅会话内记忆
    }
}

/** 只读状态（组件读页签集合与激活项） */
export const pluginTabs = readonly(state)

/**
 * 打开（或激活）插件页签
 *
 * @param key 插件 key
 * @returns 是否成功打开（已存在视为成功；超过上限返回 false）
 */
export function openPluginTab(key: string): boolean {
    if (!key) {
        return false
    }
    const index = state.keys.indexOf(key)
    if (index >= 0) {
        state.activeKey = key
        persist()
        return true
    }
    if (state.keys.length >= MAX_PLUGIN_TABS) {
        return false
    }
    state.keys.push(key)
    state.activeKey = key
    persist()
    return true
}

/**
 * 激活已打开的页签（未打开时忽略）
 *
 * @param key 插件 key
 */
export function activatePluginTab(key: string): void {
    if (!state.keys.includes(key)) {
        return
    }
    state.activeKey = key
    persist()
}

/**
 * 关闭页签并激活相邻页签
 *
 * @param key 插件 key
 */
export function closePluginTab(key: string): void {
    const index = state.keys.indexOf(key)
    if (index < 0) {
        return
    }
    state.keys.splice(index, 1)
    if (state.activeKey === key) {
        state.activeKey = state.keys[Math.min(index, state.keys.length - 1)] ?? ''
    }
    persist()
}

/**
 * 调整页签顺序（拖拽排序）
 *
 * @param fromKey 被拖动的页签 key
 * @param toKey 落点页签 key（插入到它的位置）
 */
export function movePluginTab(fromKey: string, toKey: string): void {
    const from = state.keys.indexOf(fromKey)
    const to = state.keys.indexOf(toKey)
    if (from < 0 || to < 0 || from === to) {
        return
    }
    const [moved] = state.keys.splice(from, 1)
    state.keys.splice(to, 0, moved)
    persist()
}

/**
 * 关闭除指定页签外的其它页签
 *
 * @param key 保留并激活的页签 key
 */
export function closeOtherPluginTabs(key: string): void {
    if (!state.keys.includes(key)) {
        return
    }
    state.keys = [key]
    state.activeKey = key
    persist()
}

/**
 * 关闭全部页签
 */
export function closeAllPluginTabs(): void {
    state.keys = []
    state.activeKey = ''
    persist()
}

/**
 * 移除已失效的页签（插件被卸载 / 删除后）
 *
 * @param validKeys 当前仍然存在的插件 key 清单
 */
export function prunePluginTabs(validKeys: string[]): void {
    const valid = new Set(validKeys)
    const kept = state.keys.filter((key) => valid.has(key))
    if (kept.length === state.keys.length) {
        return
    }
    state.keys = kept
    if (!kept.includes(state.activeKey)) {
        state.activeKey = kept[kept.length - 1] ?? ''
    }
    persist()
}
