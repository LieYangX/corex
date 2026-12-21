<!--
    内嵌插件页签工作区（二级页面）
    多个内嵌插件页面以「页签」形式同时打开，切换页签只切换显隐（iframe 不卸载），
    因此页面内的查询结果 / 表单输入 / 滚动位置等状态切换后不丢失。

    交互约定：
    - 左上角返回 = 离开工作区回插件列表；页签上的 × / 中键 = 关闭该页签（语义分离）
    - 「+」直接在工作区里挑插件开新页签，不必回列表
    - 页签支持拖拽排序、Ctrl+Tab / Ctrl+1..9 切换、Ctrl+W 关闭当前页签
    - 页签集合与激活项由 views/plugin-pages/plugin-tabs.ts 持久化，重启后自动恢复；
      重启时为省资源只加载激活页签，其余页签点开时才加载
-->
<template>
    <div class="plugin-pages" :class="{ 'is-immersive': immersive }">
        <!-- 页签栏：返回插件列表 + 插件页签 + 新建页签 + 页面操作 -->
        <div class="tabs-bar">
            <button
                class="btn ghost back-btn"
                title="返回插件列表（工作区页签会保留，下次打开插件即回到这里）"
                @click="goBack"
            >
                <IconArrowLeft />
                返回
            </button>

            <div class="tab-list" data-segmented role="tablist" aria-label="插件页面">
                <div
                    v-for="tab in tabs"
                    :key="tab.key"
                    class="plugin-tab"
                    :class="{
                        active: tab.key === activeKey,
                        dragging: dragKey === tab.key,
                        'drag-over': dragOverKey === tab.key
                    }"
                    role="tab"
                    :aria-selected="tab.key === activeKey"
                    :title="tabTitle(tab)"
                    tabindex="0"
                    draggable="true"
                    @click="selectTab(tab.key)"
                    @keydown.enter.prevent="selectTab(tab.key)"
                    @keydown.space.prevent="selectTab(tab.key)"
                    @auxclick="onAuxClick($event, tab.key)"
                    @dragstart="onDragStart($event, tab.key)"
                    @dragover="onDragOver($event, tab.key)"
                    @drop="onDrop($event, tab.key)"
                    @dragend="resetDrag"
                >
                    <span class="tab-avatar" :class="avatarClass(tab.key)">
                        {{ avatarText(tab.summary?.name ?? tab.key) }}
                    </span>
                    <span class="tab-label">{{ tab.summary?.name ?? tab.key }}</span>
                    <button
                        class="tab-close"
                        title="关闭页签"
                        aria-label="关闭页签"
                        @click.stop="closeTab(tab.key)"
                    >
                        <IconX />
                    </button>
                </div>

                <button
                    class="tab-add panel-trigger"
                    title="打开插件页面"
                    aria-label="打开插件页面"
                    @click.stop="togglePanel('picker', $event)"
                >
                    <IconPlus />
                </button>
            </div>

            <button
                class="icon-btn"
                title="刷新当前插件页面"
                aria-label="刷新当前插件页面"
                :disabled="!activeSummary"
                @click="reloadActive"
            >
                <IconRefresh />
            </button>
            <button
                class="icon-btn more-btn panel-trigger"
                title="更多操作"
                aria-label="更多操作"
                @click.stop="togglePanel('menu', $event)"
            >
                <IconDotsHorizontal />
            </button>
        </div>

        <!-- 页面区：每个页签一个常驻实例（未加载过的页签不挂 iframe），仅激活页签可见 -->
        <div class="panes">
            <div
                v-for="tab in tabs"
                v-show="tab.key === activeKey"
                :key="tab.key"
                class="pane-slot"
            >
                <PluginEmbedPane
                    v-if="tab.summary && isMounted(tab.key)"
                    :ref="(el) => setPaneRef(tab.key, el)"
                    :plugin-key="tab.key"
                    :summary="tab.summary"
                />
                <div v-else class="pane-placeholder">
                    <div class="pane-empty">
                        <EmptyState
                            :title="tab.summary ? `${tab.summary.name} 尚未加载` : '插件页面不可用'"
                            :sub="
                                tab.summary
                                    ? '页签已恢复但页面未加载，点击下方按钮加载页面内容。'
                                    : hasLoaded
                                      ? '该插件已被移除或卸载。'
                                      : '正在加载插件清单…'
                            "
                        />
                        <button v-if="tab.summary" class="btn primary" @click="mountTab(tab.key)">
                            加载页面
                        </button>
                    </div>
                </div>
            </div>

            <!-- 没有任何页签：留在工作区给入口，不把用户弹回列表 -->
            <div v-if="!tabs.length" class="pane-placeholder">
                <div class="pane-empty">
                    <EmptyState
                        title="没有打开的插件页面"
                        sub="点「+」在工作区里挑一个插件打开；可同时打开多个并在页签间切换。"
                    />
                    <div class="pane-empty-actions">
                        <button
                            class="btn primary panel-trigger"
                            @click="togglePanel('picker', $event)"
                        >
                            打开插件页面
                        </button>
                        <button class="btn ghost" @click="goBack">去插件列表</button>
                    </div>
                </div>
            </div>
        </div>

        <!-- 浮层：插件选择 / 更多操作（复用全局 .popover-panel，fixed 定位避免被页签栏裁剪） -->
        <Teleport to="body">
            <div
                v-if="renderedPanel"
                ref="panelRef"
                class="popover-panel"
                :class="{ 'is-genie-surface': genieSurface }"
                :style="{
                    left: `${panelPos.left}px`,
                    top: `${panelPos.top}px`,
                    width: `${panelPos.width}px`
                }"
            >
                <template v-if="activePanel === 'picker'">
                    <div class="popover-head">打开插件页面</div>
                    <div class="picker-list">
                        <button
                            v-for="plugin in pickerOptions"
                            :key="plugin.plugin_key"
                            class="popover-item picker-item"
                            :disabled="!plugin.enabled"
                            @click="pickPlugin(plugin)"
                        >
                            <span class="tab-avatar" :class="avatarClass(plugin.plugin_key)">
                                {{ avatarText(plugin.name) }}
                            </span>
                            <span class="picker-main">
                                <span class="picker-name">{{ plugin.name }}</span>
                                <span v-if="plugin.description" class="picker-desc">
                                    {{ plugin.description }}
                                </span>
                            </span>
                            <span class="picker-state">{{ pickerState(plugin) }}</span>
                        </button>
                        <div v-if="!pickerOptions.length" class="picker-empty">
                            没有可打开的内嵌插件
                        </div>
                    </div>
                    <div class="popover-hint">
                        按记住的方式打开，默认页签；最多 {{ MAX_PLUGIN_TABS }} 个页签
                    </div>
                </template>

                <template v-else>
                    <button
                        class="popover-item"
                        :disabled="!activeSummary?.enabled || !activeSummary?.page_url"
                        @click="actionOpen('window')"
                    >
                        新窗口打开当前插件
                    </button>
                    <button
                        class="popover-item"
                        :disabled="!activeSummary?.enabled || !activeSummary?.page_url"
                        @click="actionOpen('choose')"
                    >
                        当前插件打开方式
                    </button>
                    <button class="popover-item" :disabled="!activeKey" @click="actionReload">
                        刷新当前页面
                    </button>
                    <button
                        class="popover-item"
                        :disabled="!activeKey || tabs.length < 2"
                        @click="actionCloseOthers"
                    >
                        关闭其它页签
                    </button>
                    <button
                        class="popover-item"
                        :disabled="mountedKeys.size < 2"
                        title="卸载未激活页签的页面，释放内存；重新点击页签时再加载"
                        @click="actionReleaseOthers"
                    >
                        释放未激活页签内存（{{ Math.max(mountedKeys.size - 1, 0) }}）
                    </button>
                    <button class="popover-item" :disabled="!tabs.length" @click="actionCloseAll">
                        关闭全部页签
                    </button>
                    <button class="popover-item" @click="actionOpenList">插件管理（列表）</button>
                </template>
            </div>
        </Teleport>
    </div>
</template>

<script setup lang="ts">
/**
 * 内嵌插件页签工作区
 *
 * 路由 /plugins/pages?key=<插件 key>：query 只表示「要激活哪个页签」，
 * 页签集合保存在本地（plugin-tabs.ts），因此多个插件可同时保持挂载。
 */

import {
    computed,
    onActivated,
    onBeforeUnmount,
    onDeactivated,
    onMounted,
    nextTick,
    reactive,
    ref,
    watch
} from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { PluginSummary } from '@shared/types'
import {
    IconArrowLeft,
    IconDotsHorizontal,
    IconPlus,
    IconRefresh,
    IconX
} from '../components/icons'
import EmptyState from '../components/EmptyState.vue'
import PluginEmbedPane from '../components/plugin/PluginEmbedPane.vue'
import { openPluginWithMode, type PluginOpenAction } from '../components/plugin/plugin-open-mode'
import { desktopApi } from '../api'
import { callApi } from '../utils/api-call'
import { showToast } from '../components/toast'
import type { GenieInstance } from 'genie-web'
import {
    createGenieSurface,
    destroyGenieSurface,
    genieSurfaceEnabled,
    hideGenieSurface
} from '../utils/genie-surface'
import {
    MAX_PLUGIN_TABS,
    activatePluginTab,
    closeAllPluginTabs,
    closeOtherPluginTabs,
    closePluginTab,
    movePluginTab,
    openPluginTab,
    pluginTabs,
    prunePluginTabs
} from './plugin-pages/plugin-tabs'

/** 面板类型：插件选择 / 更多操作 */
type PanelKind = 'picker' | 'menu'

/** 路由（query.key 表示要激活的插件；返回列表） */
const route = useRoute()
const router = useRouter()

/** 插件清单（页签标题 / 页面地址来源） */
const plugins = ref<PluginSummary[]>([])

/** 是否已完成过一次清单加载（决定占位文案与页签剔除时机） */
const hasLoaded = ref(false)

/** 清单加载中的去重 Promise（KeepAlive 激活与挂载可能同时触发） */
let loadingTask: Promise<void> | null = null

/** 已挂载过 page 内容的页签（重启恢复的页签不立即加载，切到才加载） */
const mountedKeys = reactive(new Set<string>())

/** 插件 key → 概要 */
const pluginMap = computed(
    () => new Map(plugins.value.map((plugin) => [plugin.plugin_key, plugin]))
)

/** 页签列表（key 顺序即展示顺序） */
const tabs = computed(() =>
    pluginTabs.keys.map((key) => ({ key, summary: pluginMap.value.get(key) ?? null }))
)

/** 当前激活页签 key */
const activeKey = computed(() => pluginTabs.activeKey)

/** 当前激活插件的概要 */
const activeSummary = computed(() => pluginMap.value.get(activeKey.value) ?? null)

/** 激活页签是否沉浸模式（去掉外层留白） */
const immersive = computed(() => activeSummary.value?.ui?.immersive === true)

/** 插件选择面板可选插件（内嵌且有页面入口） */
const pickerOptions = computed(() =>
    plugins.value
        .filter((plugin) => plugin.type === 'embed' && plugin.page_url)
        .sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'))
)

/** 各页签页面实例（刷新当前页签用） */
const paneRefs = new Map<string, { reload: () => void }>()

/** 当前打开的面板 */
const activePanel = ref<PanelKind | null>(null)
const renderedPanel = ref<PanelKind | null>(null)
const genieSurface = ref(false)
let genie: GenieInstance | null = null
let genieShow: Promise<void> | null = null
let panelCloseSeq = 0

/** 面板定位（fixed 视口坐标） */
const panelPos = ref({ left: 12, top: 12, width: 320 })

/** 面板节点（点击外部关闭判定） */
const panelRef = ref<HTMLElement | null>(null)

/** 拖拽中的页签 key */
const dragKey = ref('')

/** 拖拽悬停的页签 key（插入位置提示） */
const dragOverKey = ref('')

/**
 * 注册 / 注销页签页面实例
 *
 * @param key 插件 key
 * @param instance 组件实例（卸载时为 null）
 */
function setPaneRef(key: string, instance: unknown): void {
    if (instance) {
        paneRefs.set(key, instance as { reload: () => void })
    } else {
        paneRefs.delete(key)
    }
}

/**
 * 页签首字符（英文取大写首字母，中文取首字）
 *
 * @param name 展示名
 * @returns 头像字符
 */
function avatarText(name: string): string {
    const first = Array.from(name.trim())[0] ?? '?'
    return /[a-z]/i.test(first) ? first.toUpperCase() : first
}

/**
 * 页签头像配色（按插件 key 稳定哈希，同一插件颜色始终一致）
 *
 * @param key 插件 key
 * @returns 配色类名
 */
function avatarClass(key: string): string {
    let hash = 0
    for (let index = 0; index < key.length; index += 1) {
        hash = (hash * 31 + key.charCodeAt(index)) | 0
    }
    return `a${Math.abs(hash) % 5}`
}

/**
 * 页签悬停提示（优先插件描述）
 *
 * @param tab 页签
 * @returns 提示文案
 */
function tabTitle(tab: { key: string; summary: PluginSummary | null }): string {
    return tab.summary?.description || tab.summary?.name || tab.key
}

/**
 * 插件选择面板里的状态文案
 *
 * @param plugin 插件
 * @returns 状态文案
 */
function pickerState(plugin: PluginSummary): string {
    if (!plugin.enabled) {
        return '已禁用'
    }
    if (pluginTabs.keys.includes(plugin.plugin_key)) {
        return '已打开'
    }
    return pluginTabs.keys.length >= MAX_PLUGIN_TABS ? '已达上限' : ''
}

/**
 * 页签是否已挂载页面
 *
 * @param key 插件 key
 * @returns 是否已挂载
 */
function isMounted(key: string): boolean {
    return mountedKeys.has(key)
}

/**
 * 挂载页签页面（首次激活 / 手动加载）
 *
 * @param key 插件 key
 */
function mountTab(key: string): void {
    mountedKeys.add(key)
}

/**
 * 加载插件清单并剔除已失效页签
 */
async function load(): Promise<void> {
    if (loadingTask) {
        await loadingTask
        return
    }
    loadingTask = (async () => {
        const data = await callApi(() => desktopApi.plugin.list(), '加载插件失败')
        if (!data) {
            return
        }
        plugins.value = data
        hasLoaded.value = true
        // 插件被卸载 / 删除后，对应页签不再有意义，直接移除
        prunePluginTabs(data.map((plugin) => plugin.plugin_key))
    })()
    try {
        await loadingTask
    } finally {
        loadingTask = null
    }
}

/**
 * 把路由 query 中的插件 key 同步成页签（打开或激活）
 */
function syncRouteKey(): void {
    const raw = route.query.key
    const key = typeof raw === 'string' ? raw : ''
    if (!key) {
        return
    }
    if (hasLoaded.value && !pluginMap.value.has(key)) {
        showToast(`插件不存在或已卸载：${key}`, 'error')
        void router.replace({ name: 'plugin' })
        return
    }
    if (!openPluginTab(key)) {
        showToast(`最多同时打开 ${MAX_PLUGIN_TABS} 个插件页面，请先关闭一个页签`, 'info')
    }
}

/**
 * 选中页签（挂载页面 + 同步路由 query，保证返回 / 重启后还原正确页签）
 *
 * @param key 插件 key
 */
function selectTab(key: string): void {
    activatePluginTab(key)
    mountTab(key)
    if (route.query.key !== key) {
        void router.replace({ name: 'plugin-page', query: { key } })
    }
}

/**
 * 关闭页签（关完最后一个留在工作区空态，不把用户弹回列表）
 *
 * @param key 插件 key
 */
function closeTab(key: string): void {
    paneRefs.delete(key)
    mountedKeys.delete(key)
    closePluginTab(key)
    const next = pluginTabs.activeKey
    if (next) {
        void router.replace({ name: 'plugin-page', query: { key: next } })
    } else {
        void router.replace({ name: 'plugin-page' })
    }
}

/**
 * 中键关闭页签（桌面习惯）
 *
 * @param event 鼠标事件
 * @param key 插件 key
 */
function onAuxClick(event: MouseEvent, key: string): void {
    if (event.button !== 1) {
        return
    }
    event.preventDefault()
    closeTab(key)
}

/**
 * 开始拖拽页签
 *
 * @param event 拖拽事件
 * @param key 插件 key
 */
function onDragStart(event: DragEvent, key: string): void {
    dragKey.value = key
    if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', key)
    }
}

/**
 * 拖拽经过页签（记录插入位置）
 *
 * @param event 拖拽事件
 * @param key 落点页签 key
 */
function onDragOver(event: DragEvent, key: string): void {
    if (!dragKey.value || dragKey.value === key) {
        return
    }
    event.preventDefault()
    dragOverKey.value = key
}

/**
 * 放下页签（重排顺序）
 *
 * @param event 拖拽事件
 * @param key 落点页签 key
 */
function onDrop(event: DragEvent, key: string): void {
    event.preventDefault()
    if (dragKey.value) {
        movePluginTab(dragKey.value, key)
    }
    resetDrag()
}

/** 清空拖拽状态 */
function resetDrag(): void {
    dragKey.value = ''
    dragOverKey.value = ''
}

/**
 * 开关浮层（插件选择 / 更多操作）
 *
 * @param kind 面板类型
 * @param event 触发事件（读取按钮位置做定位）
 */
function togglePanel(kind: PanelKind, event: MouseEvent): void {
    if (activePanel.value === kind) {
        closePanel()
        return
    }
    const trigger = event.currentTarget as HTMLElement | null
    if (renderedPanel.value) {
        void closePanel().then(() => openPanel(kind, trigger))
        return
    }
    openPanel(kind, trigger)
}

/** 计算位置并创建浮层 */
function openPanel(kind: PanelKind, trigger: HTMLElement | null): void {
    const rect = trigger?.getBoundingClientRect()
    const width = kind === 'picker' ? 320 : 210
    const left = rect ? Math.min(rect.left, window.innerWidth - width - 12) : 12
    panelPos.value = {
        left: Math.max(12, left),
        top: (rect?.bottom ?? 48) + 6,
        width
    }
    activePanel.value = kind
    renderedPanel.value = kind
    genieSurface.value = genieSurfaceEnabled()
    void nextTick(() => {
        const panel = panelRef.value
        if (!panel || !rect || !genieSurface.value) return
        genie = createGenieSurface({ target: panel, origin: rect, direction: 'auto' })
        if (!genie) {
            genieSurface.value = false
            return
        }
        genieShow = genie.show()
        void genieShow
            .catch((error) => {
                console.warn('插件工作区浮层 Genie 展开失败', error)
                destroyGenieSurface(genie)
                genie = null
                genieSurface.value = false
            })
            .finally(() => {
                genieShow = null
            })
    })
}

/** 关闭浮层 */
function closePanel(): Promise<void> {
    if (!renderedPanel.value || panelCloseSeq !== 0) return Promise.resolve()
    activePanel.value = null
    const seq = ++panelCloseSeq
    const instance = genie
    if (!instance) {
        renderedPanel.value = null
        panelCloseSeq = 0
        return Promise.resolve()
    }
    return (async () => {
        try {
            if (genieShow) await genieShow
            await hideGenieSurface(instance)
        } catch (error) {
            console.warn('插件工作区浮层 Genie 收回失败', error)
        } finally {
            if (seq === panelCloseSeq) {
                renderedPanel.value = null
                genieSurface.value = false
                destroyGenieSurface(instance)
                if (genie === instance) genie = null
                panelCloseSeq = 0
            }
        }
    })()
}

/**
 * 文档点击：点浮层 / 触发按钮以外区域时关闭
 *
 * @param event 鼠标事件
 */
function onDocumentClick(event: MouseEvent): void {
    if (!activePanel.value) {
        return
    }
    const target = event.target as Node
    if (panelRef.value?.contains(target)) {
        return
    }
    if ((event.target as HTMLElement | null)?.closest?.('.panel-trigger')) {
        return
    }
    closePanel()
}

/**
 * 文档按键：Esc 关闭浮层
 *
 * @param event 键盘事件
 */
function onDocumentKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && activePanel.value) {
        closePanel()
    }
}

/**
 * 插件选择面板按偏好打开，未记住时直接打开或切到页签
 *
 * @param plugin 插件
 * @param mode 一次性打开方式或主动询问
 * @author xiangwei
 */
function pickPlugin(plugin: PluginSummary, mode?: PluginOpenAction): void {
    if (!plugin.enabled || !plugin.page_url) {
        return
    }
    void closePanel().then(() =>
        openPluginWithMode({
            key: plugin.plugin_key,
            mode,
            name: plugin.name,
            tabOpened: pluginTabs.keys.includes(plugin.plugin_key),
            openInTab: () => openTabInWorkspace(plugin)
        })
    )
}

/**
 * 在工作区页签中打开插件（已打开时切到对应页签）
 *
 * @param plugin 插件
 */
function openTabInWorkspace(plugin: PluginSummary): void {
    if (openPluginTab(plugin.plugin_key)) {
        selectTab(plugin.plugin_key)
        return
    }
    showToast(`最多同时打开 ${MAX_PLUGIN_TABS} 个插件页面，请先关闭一个页签`, 'info')
}

/**
 * 刷新当前页签的插件页面（丢弃页面内状态，插件本身的状态不受影响）
 */
function reloadActive(): void {
    paneRefs.get(activeKey.value)?.reload()
}

/**
 * 菜单：为当前插件指定打开方式，保留现有页签内容
 *
 * @param mode 一次性打开方式或主动询问
 * @author xiangwei
 */
function actionOpen(mode: PluginOpenAction): void {
    const plugin = activeSummary.value
    if (plugin) {
        pickPlugin(plugin, mode)
    }
}

/** 菜单：刷新当前页面 */
function actionReload(): void {
    void closePanel().then(reloadActive)
}

/** 菜单：关闭其它页签 */
function actionCloseOthers(): void {
    const key = activeKey.value
    if (!key) return
    void closePanel().then(() => {
        closeOtherPluginTabs(key)
        for (const mounted of Array.from(mountedKeys)) {
            if (mounted !== key) {
                mountedKeys.delete(mounted)
                paneRefs.delete(mounted)
            }
        }
        void router.replace({ name: 'plugin-page', query: { key } })
    })
}

/** 菜单：释放未激活页签的页面内存（重新点击页签时再加载） */
function actionReleaseOthers(): void {
    void closePanel().then(() => {
        let released = 0
        for (const mounted of Array.from(mountedKeys)) {
            if (mounted !== activeKey.value) {
                mountedKeys.delete(mounted)
                paneRefs.delete(mounted)
                released += 1
            }
        }
        if (released > 0) {
            showToast(`已释放 ${released} 个未激活页签的页面内存`, 'success')
        }
    })
}

/** 菜单：关闭全部页签 */
function actionCloseAll(): void {
    void closePanel().then(() => {
        closeAllPluginTabs()
        mountedKeys.clear()
        paneRefs.clear()
        void router.replace({ name: 'plugin-page' })
    })
}

/**
 * 返回插件列表
 */
function goBack(): void {
    void router.push({ name: 'plugin' })
}

/** 菜单：去插件列表（管理 / 导入插件；工作区页签保留） */
function actionOpenList(): void {
    void closePanel().then(goBack)
}

/**
 * 工作区快捷键（仅在激活时挂载监听，避免与其它页面的 Ctrl+W 冲突）
 *
 * - Ctrl/Cmd + Tab / Shift+Tab：下一个 / 上一个页签
 * - Ctrl/Cmd + 1..9：跳到第 N 个页签
 * - Ctrl/Cmd + W：关闭当前页签
 *
 * @param event 键盘事件
 */
function onWorkspaceKeydown(event: KeyboardEvent): void {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) {
        return
    }
    const keys = pluginTabs.keys
    if (!keys.length) {
        return
    }
    if (event.key === 'Tab') {
        if (keys.length < 2) {
            return
        }
        event.preventDefault()
        const index = Math.max(keys.indexOf(pluginTabs.activeKey), 0)
        const step = event.shiftKey ? -1 : 1
        selectTab(keys[(index + step + keys.length) % keys.length])
        return
    }
    if (!event.shiftKey && /^[1-9]$/.test(event.key)) {
        const target = keys[Number(event.key) - 1]
        if (!target) {
            return
        }
        event.preventDefault()
        selectTab(target)
        return
    }
    if (!event.shiftKey && event.key.toLowerCase() === 'w' && pluginTabs.activeKey) {
        event.preventDefault()
        closeTab(pluginTabs.activeKey)
    }
}

// 激活页签变化时确保页面已挂载（路由驱动 / 页签点击 / 恢复都走这里）
watch(
    activeKey,
    (key) => {
        if (key) {
            mountTab(key)
        }
    },
    { immediate: true }
)

// 路由 query 变化（从插件列表再次打开某个插件）时打开 / 激活对应页签
watch(
    () => route.query.key,
    () => syncRouteKey()
)

onMounted(() => {
    document.addEventListener('click', onDocumentClick, true)
    document.addEventListener('keydown', onDocumentKeydown)
})

onActivated(async () => {
    window.addEventListener('keydown', onWorkspaceKeydown)
    await load()
    syncRouteKey()
})

onDeactivated(() => {
    window.removeEventListener('keydown', onWorkspaceKeydown)
    closePanel()
})

onBeforeUnmount(() => {
    window.removeEventListener('keydown', onWorkspaceKeydown)
    document.removeEventListener('click', onDocumentClick, true)
    document.removeEventListener('keydown', onDocumentKeydown)
    destroyGenieSurface(genie)
    genie = null
})
</script>

<style scoped>
/* 工作区整体铺满内容区（留白沿用全局 .view-inner 节奏） */
.plugin-pages {
    display: flex;
    flex-direction: column;
    gap: 12px;
    height: 100%;
    box-sizing: border-box;
    padding: 16px 28px 28px;
}

/* 沉浸模式：去掉外层留白，页面直接坐在画布上 */
.plugin-pages.is-immersive {
    padding: 0;
    gap: 0;
}

.plugin-pages.is-immersive .tabs-bar {
    padding: 8px 10px;
}

.back-btn {
    flex: none;
}

/* ---------- 页签栏 ---------- */
.tabs-bar {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
    min-width: 0;
}

.tab-list {
    display: flex;
    align-items: center;
    gap: 3px;
    flex: 1;
    min-width: 0;
    overflow-x: auto;
    overflow-y: hidden;
    padding-bottom: 2px;
}

/* 页签（高度统一 30px，与页面外壳形态无关） */
.plugin-tab {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: none;
    max-width: 210px;
    height: 30px;
    padding: 0 5px 0 6px;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--ink-soft);
    font-size: 12.5px;
    cursor: pointer;
    user-select: none;
    transition:
        background var(--dur-fast) var(--ease-motion),
        color var(--dur-fast) var(--ease-motion),
        border-color var(--dur-fast) var(--ease-motion),
        opacity var(--dur-fast) var(--ease-motion);
}

.plugin-tab:hover {
    background: var(--on-surface-hover);
}

.plugin-tab.active {
    background: var(--accent-pale);
    border-color: var(--accent-soft);
    color: var(--accent);
}

.plugin-tab.dragging {
    opacity: 0.45;
}

/* 拖拽插入位置提示：左侧强调条 */
.plugin-tab.drag-over {
    box-shadow: inset 2px 0 0 var(--accent);
}

.tab-label {
    min-width: 0;
    max-width: 150px;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
}

/* 页签头像：插件首字符 + 稳定配色，多个页签一眼区分 */
.tab-avatar {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    flex: none;
    border-radius: 6px;
    font-size: 11px;
    font-weight: 600;
    line-height: 1;
}

.tab-avatar.a0 {
    background: var(--accent-pale);
    color: var(--accent);
}

.tab-avatar.a1 {
    background: var(--success-tint);
    color: var(--success);
}

.tab-avatar.a2 {
    background: var(--running-tint);
    color: var(--running);
}

.tab-avatar.a3 {
    background: var(--danger-tint);
    color: var(--danger);
}

.tab-avatar.a4 {
    background: var(--soft);
    color: var(--ink-soft);
}

.tab-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    flex: none;
    padding: 0;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: inherit;
    opacity: 0.55;
    cursor: pointer;
}

.tab-close:hover {
    background: var(--on-surface-hover);
    opacity: 1;
}

.tab-close svg {
    width: 12px;
    height: 12px;
}

/* 新建页签 */
.tab-add {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    flex: none;
    border: 1px dashed var(--line-strong);
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--ink-soft);
    cursor: pointer;
    transition:
        background var(--dur-fast) var(--ease-motion),
        color var(--dur-fast) var(--ease-motion),
        border-color var(--dur-fast) var(--ease-motion);
}

.tab-add:hover {
    background: var(--on-surface-hover);
    border-color: var(--accent-soft);
    color: var(--accent);
}

.tab-add svg {
    width: 14px;
    height: 14px;
}

/* ---------- 页面区 ---------- */
.panes {
    position: relative;
    flex: 1;
    min-height: 0;
}

.pane-slot {
    position: absolute;
    inset: 0;
}

.pane-placeholder {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
}

.pane-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
}

.pane-empty-actions {
    display: flex;
    align-items: center;
    gap: 8px;
}

/* ---------- 浮层内容（外壳走全局 .popover-panel / .popover-item） ---------- */
.picker-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    max-height: 320px;
    overflow-y: auto;
}

/* 插件候选是两行信息，高度随内容（其余样式继承 .popover-item） */
.picker-item {
    height: auto;
    padding: 7px 10px;
}

.picker-main {
    display: flex;
    flex-direction: column;
    gap: 1px;
    flex: 1;
    min-width: 0;
}

.picker-name {
    font-size: 12.5px;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
}

.picker-desc {
    font-size: 11px;
    color: var(--ink-faint);
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
}

.picker-state {
    flex: none;
    font-size: 11px;
    color: var(--ink-faint);
}

.picker-empty {
    padding: 14px 8px;
    text-align: center;
    font-size: 12px;
    color: var(--ink-faint);
}
</style>
