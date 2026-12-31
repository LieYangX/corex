<!--
    应用外壳
    自定义无边框标题栏切换主空间与工作空间，主空间内使用左侧图标导航。
    一级导航页全部经 KeepAlive 缓存（切换页签不丢失浏览位置与编辑内容），
    二级子页面（任务详情 / 流程编辑器 / 测试运行）为独立路由。
    —— 含主题切换（浅色 / 深色）按钮，持久化到 localStorage，默认跟随系统
    视觉规范：扁平化（见 CLAUDE.md），导航图标悬浮于画布，激活项用蓝色强调着底
-->
<template>
    <!-- 插件独立窗口路由：窗口内只显示插件内容，不渲染应用外壳 -->
    <RouterView v-if="isPluginWindow" />
    <div v-else class="shell">
        <!-- 自定义无边框标题栏：拖拽区 + 品牌 + 主题切换 + 窗口控制按钮 -->
        <header class="titlebar">
            <div class="titlebar-start">
                <div class="titlebar-brand">
                    <img class="brand-logo" :src="logoUrl" alt="CoreX" />
                    <span class="brand-name">CoreX</span>
                </div>
                <nav class="titlebar-nav" data-segmented aria-label="界面切换">
                    <button
                        type="button"
                        :aria-current="!isWorkspaceActive ? 'page' : undefined"
                        @click="switchToMain"
                    >
                        主空间
                    </button>
                    <button
                        type="button"
                        :aria-current="isWorkspaceActive ? 'page' : undefined"
                        @click="switchTab(workspaceTab)"
                    >
                        {{ workspaceTab.label }}
                    </button>
                </nav>
            </div>
            <div class="titlebar-actions">
                <button
                    class="global-search"
                    :title="`搜索全部（${shortcutLabel('searchAll')}）`"
                    @click="openFileSearch()"
                >
                    <IconBookSearch />
                    <span>搜索全部</span>
                    <kbd>{{ shortcutLabel('searchAll') }}</kbd>
                </button>
                <!-- 工作空间才显示的文件操作：作用于当前激活文件 -->
                <div v-if="isWorkspaceActive && fileActions" class="titlebar-file-actions">
                    <template v-if="fileActions.isMarkdown || fileActions.isHtml">
                        <button
                            class="icon-btn"
                            :class="{ 'is-on': fileActions.mode === 'preview' }"
                            :disabled="fileActions.isMarkdown && !fileActions.canPreview"
                            :title="
                                fileActions.isHtml
                                    ? '预览（浏览器渲染）'
                                    : fileActions.canPreview
                                      ? '预览'
                                      : '文件超过 2MB，仅支持编辑，无法预览'
                            "
                            aria-label="预览"
                            :aria-pressed="fileActions.mode === 'preview'"
                            @click="fileActions.setMode('preview')"
                        >
                            <IconEye />
                        </button>
                        <button
                            class="icon-btn"
                            :class="{ 'is-on': fileActions.mode === 'edit' }"
                            title="编辑"
                            aria-label="编辑"
                            :aria-pressed="fileActions.mode === 'edit'"
                            @click="fileActions.setMode('edit')"
                        >
                            <IconPencil />
                        </button>
                    </template>
                    <button
                        v-if="!fileActions.autoSaveEnabled"
                        class="icon-btn"
                        :disabled="!fileActions.canSave"
                        :title="`${fileActions.temp ? '另存为' : '保存'}（${shortcutLabel('save')}）`"
                        :aria-label="fileActions.temp ? '另存为' : '保存'"
                        @click="fileActions.save()"
                    >
                        <IconSave />
                    </button>
                    <button
                        class="icon-btn"
                        :class="{ 'is-on': fileActions.searchOpen }"
                        :title="`查找 / 替换（${shortcutLabel('find')}，再按一次关闭）`"
                        aria-label="查找 / 替换"
                        @click="fileActions.toggleSearch()"
                    >
                        <IconSearch />
                    </button>
                </div>
                <ThemeToggle />
                <WindowControls />
            </div>
        </header>

        <div class="body">
            <!-- 左侧单层图标导航 -->
            <nav
                v-if="!isWorkspaceActive"
                class="icon-rail"
                :class="{ 'is-expanded': navExpanded }"
                aria-label="主导航"
            >
                <button
                    class="rail-toggle"
                    :title="navExpanded ? '收起导航' : '展开导航'"
                    :aria-label="navExpanded ? '收起导航' : '展开导航'"
                    @click="toggleNav"
                >
                    <IconMenu />
                    <span v-if="navExpanded">收起</span>
                </button>
                <div class="rail-menu">
                    <section
                        v-for="group in navigationGroups"
                        :key="group.label"
                        class="rail-group"
                        :aria-label="group.label || '首页'"
                    >
                        <h2 v-if="navExpanded && group.label" class="rail-group-label">
                            {{ group.label }}
                        </h2>
                        <button
                            v-for="tab in group.tabs"
                            :key="tab.key"
                            class="rail-btn"
                            :class="{ 'is-active': isTabActive(tab) }"
                            :title="tab.label"
                            :aria-label="tab.label"
                            @click="switchTab(tab)"
                        >
                            <component :is="tab.icon" class="rail-icon" />
                            <span v-if="navExpanded" class="rail-label">{{ tab.label }}</span>
                        </button>
                    </section>
                </div>
                <!-- 底部：设置 + 关于应用 -->
                <div class="rail-bottom">
                    <button
                        v-for="tab in bottomTabs"
                        :key="tab.key"
                        class="rail-btn"
                        :class="{ 'is-active': isTabActive(tab) }"
                        :title="tab.label"
                        :aria-label="tab.label"
                        @click="switchTab(tab)"
                    >
                        <component :is="tab.icon" class="rail-icon" />
                        <span v-if="navExpanded" class="rail-label">{{ tab.label }}</span>
                    </button>
                    <button
                        class="rail-btn rail-about"
                        title="关于应用"
                        aria-label="关于应用"
                        @click="aboutOpen = true"
                    >
                        <IconInfo class="rail-icon" />
                        <span v-if="navExpanded" class="rail-label">关于应用</span>
                    </button>
                </div>
            </nav>

            <!-- 内容区：路由视图切换（一级页签与二级子页面均 KeepAlive 缓存，max 防实例无限累积） -->
            <div class="page" :class="{ 'page-workspace': isWorkspaceActive }">
                <RouterView v-slot="{ Component }">
                    <Transition name="view" mode="out-in">
                        <!--
                            key 用 route.path 而非 fullPath：query 变化不重建实例。
                            否则 /files?file=x 跳转时，FileView 的 handleRouteTarget 内 router.replace('/files')
                            清 query 会触发 key 变化 → 实例被换掉，文件打开逻辑落在被隐藏的旧实例上
                            （表现为「第一次点搜索结果打不开，第二次才行」）。
                            子页面参数（/tasks/:id、/flows/:id/edit）在 path 内，实例区分不受影响。
                        -->
                        <!--
                            max 是 LRU 上限：缓存实例 = 一级页签 + 每个访问过的二级路由（/tasks/:id、/flows/:id/edit …）。
                            给到 30 是为了不把插件页签工作区（iframe 有状态）挤掉——上限过小时，
                            多开几个任务详情 / 流程编辑器就会把工作区实例淘汰，表现为「切回来插件页签全没了」。
                        -->
                        <KeepAlive
                            include="HomeView,TaskListView,TodoView,KbView,KnowledgeMemoryView,MemoryView,FileView,FlowListView,PluginView,PluginPagesView,TransferView,SettingsView,TaskDetailView,FlowEditorView,RunView"
                            :max="30"
                        >
                            <component
                                :is="Component"
                                :key="route.path"
                                @open="handleOpen"
                                @run="handleRun"
                                @back="handleBack"
                            />
                        </KeepAlive>
                    </Transition>
                </RouterView>
            </div>
        </div>

        <!-- 关于应用弹窗 -->
        <AboutModal v-if="aboutOpen" @close="aboutOpen = false" />

        <!-- 全局文件搜索弹窗（点击结果跳转工作空间） -->
        <FileSearchModal />

        <!-- 知识库自动维护进度条（右下角，运行中展示） -->
        <KbMaintainProgress />

        <!-- 插件打开方式提示（每次从列表 / 工作区打开插件时询问） -->
        <PluginOpenModeHost />

        <!-- 全局消息提示 -->
        <ToastHost />
    </div>
    <TooltipHost />
</template>

<script setup lang="ts">
/**
 * 应用外壳：图标导航 + 路由视图 + 主题切换
 */

import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { createRouteSession, isPluginWindowLocation } from './router/route-session'
import { desktopApi } from './api'
import { callApi } from './utils/api-call'
import { applyTheme, initThemeWatcher, themeMode } from './utils/theme'
import { applyEditorFontSize } from './utils/editor-font-size'
import { applyEditorPairs } from './utils/editor-pairs'
import { applyFontFamily } from './utils/font-family'
import { applyMotionEnabled, initPointerOriginTracking } from './utils/motion'
import { shortcutAction, shortcutLabel } from './utils/shortcuts'
import WindowControls from './components/WindowControls.vue'
import ThemeToggle from './components/ThemeToggle.vue'
import AboutModal from './components/AboutModal.vue'
import KbMaintainProgress from './components/KbMaintainProgress.vue'
import FileSearchModal from './components/FileSearchModal.vue'
import PluginOpenModeHost from './components/plugin/PluginOpenModeHost.vue'
import TooltipHost from './components/TooltipHost.vue'
import { openFileSearch } from './components/search-modal'
import {
    IconBookSearch,
    IconBrain,
    IconClipboardList,
    IconDatabaseSearch,
    IconEye,
    IconFlag,
    IconFormatListChecks,
    IconHome,
    IconInfo,
    IconMenu,
    IconPencil,
    IconPuzzle,
    IconSave,
    IconSearch,
    IconSettings,
    IconSwapHorizontal
} from './components/icons'
import { workspaceTitlebar } from './views/file-view/workspace-titlebar'
// 程序 logo（与应用打包图标同源 resources/logo.png）
import logoUrl from './assets/logo.png'

/** 路由实例（编程式导航与当前路由） */
const route = useRoute()
const router = useRouter()

/** 原始启动路由（显式深链优先于上次会话，不能用尚未就绪的 route 代替） */
const initialLocation = window.location.hash.slice(1) || '/'
/** 启动地址是否已是插件独立窗口（路由首次解析前就能判定，避免外壳闪一下） */
const initialPluginWindow = isPluginWindowLocation(initialLocation)

/** 是否处于插件独立窗口路由（该窗口只显示插件内容，不渲染应用外壳） */
const isPluginWindow = computed(() => initialPluginWindow || route.name === 'plugin-window')

/** 标题栏的工作空间入口同时参与路由会话恢复。 */
const workspaceTab = { key: 'files', label: '工作空间', path: '/files' } as const
const isWorkspaceActive = computed(() => route.name === workspaceTab.key)

/** 工作空间当前文件的操作（由 FileView 写入，无文件时为 null） */
const fileActions = workspaceTitlebar

/** 主空间页签（path 为一级路由前缀；bottom 为 true 时渲染在导航栏底部）。 */
const tabs = [
    { key: 'home', label: '首页', icon: IconHome, path: '/', bottom: false },
    {
        key: 'task',
        label: '任务',
        icon: IconClipboardList,
        path: '/tasks',
        bottom: false
    },
    {
        key: 'todo',
        label: '待办',
        icon: IconFormatListChecks,
        path: '/todos',
        bottom: false
    },
    {
        key: 'knowledge-memory',
        label: '知识全景',
        icon: IconDatabaseSearch,
        path: '/knowledge-memory',
        bottom: false
    },
    { key: 'kb', label: '知识库', icon: IconBookSearch, path: '/kb', bottom: false },
    {
        key: 'memory',
        label: 'AI 记忆',
        icon: IconBrain,
        path: '/memories',
        bottom: false
    },
    { key: 'flow', label: '流程模板', icon: IconFlag, path: '/flows', bottom: false },
    {
        key: 'plugin',
        label: '插件',
        icon: IconPuzzle,
        path: '/plugins',
        bottom: false
    },
    {
        key: 'transfer',
        label: '传输',
        icon: IconSwapHorizontal,
        path: '/transfer',
        bottom: false
    },
    {
        key: 'settings',
        label: '设置',
        icon: IconSettings,
        path: '/settings',
        bottom: true
    }
] as const
type NavTab = (typeof tabs)[number] | typeof workspaceTab

/** 按使用目的排列现有入口，保留单层导航与各页签的工作现场。 @author xiangwei */
const navigationGroups = [
    { label: '', keys: ['home'] },
    { label: '我的工作', keys: ['task', 'todo'] },
    { label: '知识与经验', keys: ['knowledge-memory', 'kb', 'memory'] },
    { label: '工具箱', keys: ['flow', 'plugin', 'transfer'] }
].map((group) => ({
    label: group.label,
    tabs: group.keys.map((key) => tabs.find((tab) => tab.key === key)!)
}))

/** 底部页签（设置） */
const bottomTabs = tabs.filter((tab) => tab.bottom)

/** setup 先读旧位置；首次导航及恢复结束后才开始记录，避免初始 / 覆盖快照。 */
const routeSession = createRouteSession({ router, tabs: [...tabs, workspaceTab], initialLocation })
/** 各页签最后访问的完整路由位置（含 query 与二级页面）。 */
const tabLastPath = routeSession.tabLastPath

/** 主空间在本次会话内的最后位置，直接打开工作空间时可回到首页。 @author xiangwei */
let lastMainPath = '/'
watch(
    () => route.fullPath,
    (path) => {
        if (route.name && !isWorkspaceActive.value && !isPluginWindow.value) lastMainPath = path
    },
    { immediate: true }
)

/** 从工作空间返回离开前的主空间。 @author xiangwei */
function switchToMain(): void {
    if (isWorkspaceActive.value) void router.push(lastMainPath)
}

/** 关于应用弹窗开关 */
const aboutOpen = ref(false)
/** 左侧导航是否展开（新用户默认展开，状态持久化） */
const NAV_EXPANDED_KEY = 'corex-nav-expanded'
const navExpanded = ref(loadNavExpanded())

/** 读取导航展开状态；本地存储不可用时默认展开 */
function loadNavExpanded(): boolean {
    try {
        const value = localStorage.getItem(NAV_EXPANDED_KEY)
        return value === null ? true : value === 'true'
    } catch {
        return true
    }
}

/** 切换导航展开状态并持久化 */
function toggleNav(): void {
    navExpanded.value = !navExpanded.value
    try {
        localStorage.setItem(NAV_EXPANDED_KEY, String(navExpanded.value))
    } catch {
        // 本地存储不可用时保留当前会话状态
    }
}

/**
 * 判断页签是否处于激活状态
 *
 * 二级子页面（如 /tasks/1、/flows/2/edit）继承所属一级页签的高亮。
 *
 * @param tab 页签定义
 * @returns 是否激活
 */
function isTabActive(tab: NavTab): boolean {
    if (tab.path === '/') return route.path === '/'
    return route.path === tab.path || route.path.startsWith(`${tab.path}/`)
}

/**
 * 切换页签
 *
 * 恢复到该页签上次离开时的路由位置（如任务详情 / 流程编辑器 / 插件页签工作区），
 * 配合 KeepAlive 缓存直接恢复原实例状态——切走再切回，已打开的插件页签与页面内容都还在。
 *
 * @param tab 目标页签
 */
function switchTab(tab: NavTab): void {
    if (isTabActive(tab)) return
    router.push(tabLastPath[tab.key])
}

/**
 * 首次挂载启动路由会话：显式启动地址不被恢复覆盖，插件独立窗口不读写主窗口位置。
 * @author xiangwei
 */
onMounted(() => {
    void routeSession.start()
    // 记录指针按下位置：弹窗以点击处为原点缩放展开 / 收回（Dock 式动效的依据）
    initPointerOriginTracking()
    // 应用保存的编辑器字号、全局字体与界面动效开关（均随 CSS 变量 / 根元素属性即时生效，
    // 编辑器字体不受全局字体影响）
    void callApi(() => desktopApi.settings.get(), '读取设置失败').then((data) => {
        if (data) {
            applyEditorFontSize(data.editorFontSize)
            applyEditorPairs(data.editorPairs)
            applyFontFamily(data.fontFamily)
            applyMotionEnabled(data.motionEnabled)
        }
    })
})

/**
 * 处理二级页面打开事件
 *
 * open 事件语义随来源路由不同：流程列表打开的是流程编辑器，
 * 其余页面打开的是任务详情。
 *
 * @param id 任务 ID 或流程 ID
 */
function handleOpen(id: number): void {
    if (route.name === 'flow-list') {
        router.push(`/flows/${id}/edit`)
    } else {
        router.push(`/tasks/${id}`)
    }
}

/**
 * 处理测试运行入口（流程列表 → 运行页）
 */
function handleRun(): void {
    router.push('/flows/run')
}

/**
 * 处理二级页面返回事件（回所属一级页面）
 */
function handleBack(): void {
    if (route.name === 'task-detail') {
        router.push('/tasks')
    } else if (route.name === 'flow-editor' || route.name === 'flow-run') {
        router.push('/flows')
    } else {
        router.back()
    }
}

/**
 * 处理主窗口的全局搜索和全屏快捷键。
 *
 * @param event 键盘事件
 */
function onGlobalKeydown(event: KeyboardEvent): void {
    // 插件独立窗口没有外壳与全局弹窗，不响应主窗口快捷键
    if (isPluginWindow.value) return
    const action = shortcutAction(event, 'app')
    if (!action || (action === 'searchAll' && document.querySelector('.modal-overlay'))) return
    event.preventDefault()
    event.stopPropagation()
    if (action === 'searchAll') openFileSearch()
    if (action === 'fullscreen') desktopApi.window.toggleFullscreen()
}

/** 窗口最大化状态订阅的取消函数（onUnmounted 清理） */
let unsubscribeMaximize: (() => void) | null = null

/** 系统主题监听取消函数（跟随系统模式下响应系统深浅色变化） */
let unsubscribeTheme: (() => void) | null = null

/** 托盘菜单页面跳转订阅的取消函数（onUnmounted 清理） */
let unsubscribeNavigate: (() => void) | null = null

/**
 * 记录窗口最大化状态（写入 <html data-window-maximized>，弹窗据此收窄宽度）
 *
 * @param maximized 是否最大化
 */
function applyWindowMaximized(maximized: boolean): void {
    document.documentElement.setAttribute('data-window-maximized', String(maximized))
}

onMounted(() => {
    // 应用当前主题模式（含跟随系统）；系统深浅色变化时自动跟随
    applyTheme(themeMode.value)
    unsubscribeTheme = initThemeWatcher()
    // 弹窗宽度随窗口最大化状态调整：订阅变化 + 查询初始状态（浏览器模式恒为 false）
    unsubscribeMaximize = desktopApi.window.onMaximizeChange(applyWindowMaximized)
    void desktopApi.window.isMaximized().then(applyWindowMaximized)
    window.addEventListener('keydown', onGlobalKeydown, true)
    // 托盘右键菜单请求跳转页面，窗口由主进程负责恢复
    unsubscribeNavigate = desktopApi.window.onNavigate((route) => {
        void router.push(route)
    })
})

onUnmounted(() => {
    routeSession.stop()
    unsubscribeMaximize?.()
    unsubscribeTheme?.()
    unsubscribeNavigate?.()
    window.removeEventListener('keydown', onGlobalKeydown, true)
})
</script>

<style scoped>
.shell {
    display: flex;
    flex-direction: column;
    height: 100%;
}

/* ---------- 自定义标题栏 ----------
   容器 / 品牌 / 右侧操作区的样式在 main.css（插件独立窗口共用同一套），
   这里只放主窗口独有的导航切换与文件操作 */
.titlebar-nav {
    display: flex;
    gap: 2px;
    padding: 2px;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    white-space: nowrap;
}

.titlebar-nav button {
    -webkit-app-region: no-drag;
    min-height: 24px;
    padding: 2px 9px;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--ink-soft);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
}

.titlebar-nav button:hover {
    background: var(--soft);
    color: var(--ink);
}

.titlebar-nav button[aria-current='page'] {
    background: var(--accent-soft);
    color: var(--accent-ink);
}

/* 工作空间文件操作：与右侧搜索/主题按钮之间留一道分隔 */
.titlebar-file-actions {
    display: flex;
    align-items: center;
    gap: 2px;
    margin-right: 8px;
    padding-right: 8px;
    border-right: 1px solid var(--line);
}

.titlebar-file-actions .icon-btn {
    width: 26px;
    height: 26px;
}

.titlebar-file-actions .icon-btn svg {
    width: 15px;
    height: 15px;
}

.titlebar-file-actions .icon-btn.is-on {
    background: var(--accent-soft);
    color: var(--accent-deep);
}

.titlebar-file-actions .icon-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
}

.global-search {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    margin-right: 12px;
    padding: 5px 9px;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    color: var(--ink-soft);
    background: var(--card);
    font-size: 12px;
    cursor: pointer;
}

.global-search:hover {
    color: var(--ink);
    border-color: var(--line-strong);
}

.global-search svg {
    width: 16px;
    height: 16px;
}

.global-search kbd {
    color: var(--ink-faint);
    font-family: var(--font-mono);
    font-size: 10px;
}

/* ---------- 主体：图标导航 + 内容 ---------- */
.body {
    display: flex;
    flex: 1;
    overflow: hidden;
}

/* ---------- 左侧可展开导航 ---------- */
.icon-rail {
    width: 64px;
    transition: width var(--dur-base) var(--ease-motion);

    flex-shrink: 0;
    background: var(--bg);
    padding: 16px 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    -webkit-app-region: no-drag;
}

.icon-rail.is-expanded {
    width: 172px;
    align-items: stretch;
    padding-left: 10px;
    padding-right: 10px;
}

.rail-toggle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    width: 42px;
    min-height: 32px;
    align-self: center;
    margin-bottom: 10px;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--ink-faint);
    font-size: 11px;
    cursor: pointer;
}

.rail-toggle:hover {
    color: var(--ink);
    background: var(--soft);
}

.icon-rail.is-expanded .rail-toggle {
    width: 100%;
    justify-content: flex-start;
    padding: 0 12px;
}

.rail-menu {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    width: 100%;
    min-height: 0;
    overflow-y: auto;
    padding-bottom: 10px;
}

.rail-group {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
    width: 100%;
}

.rail-group + .rail-group {
    border-top: 1px solid var(--line);
    padding-top: 8px;
}

.rail-group-label {
    align-self: flex-start;
    margin: 0 12px 4px;
    color: var(--ink-faint);
    font-size: 10px;
    font-weight: 500;
}

.rail-btn {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 42px;
    height: 42px;
    gap: 10px;
    border: none;
    border-radius: 11px;
    background: transparent;
    color: var(--ink-soft);
    cursor: pointer;
    transition:
        background var(--dur-fast) var(--ease-motion),
        color var(--dur-fast) var(--ease-motion),
        transform var(--dur-fast) var(--ease-motion);
}

.rail-btn:hover {
    color: var(--ink);
    background: var(--soft);
}

.rail-btn:active {
    transform: scale(0.95);
}

.rail-btn.is-active {
    color: var(--on-accent);
    background: var(--accent);
}

.icon-rail.is-expanded .rail-btn {
    width: 100%;
    justify-content: flex-start;
    padding: 0 12px;
}

.rail-label {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.rail-icon {
    width: 18px;
    height: 18px;
}

/* 底部页签组（设置 / 关于）沉底到导航栏最下方 */
.rail-bottom {
    margin-top: auto;
    width: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
}

/* ---------- 内容区：白色圆角面板悬浮在画布上 ---------- */
.page {
    flex: 1;
    overflow-y: auto;
    /* 常驻预留滚动条槽位：滚动条出现 / 消失不再引起内容宽度变化（防页面抖动） */
    scrollbar-gutter: stable;
    background: var(--board);
    min-width: 0;
    margin: 12px 12px 12px 12px;
    border-radius: var(--radius-board);
    box-shadow: var(--shadow-card);
    /* 底部预留 8px：吸收视图进场动画（view-enter-from 的 translateY(8px)）位移。
       精确铺满的页面（如工作空间 height: 100%）动画期间会整体下移 8px 撑出滚动条，
       闪现一下又消失；预留空间让位移落在 padding 内，长页面滚动不受影响 */
    padding-bottom: 8px;
}

/* 滚动条贴边绘制，但 thumb 上下缩进 16px：25px 圆角弧区在该横向位置需 ≥15.2px 间隙，
   缩进后 thumb 两端刚好接上圆角弧线，既不悬浮又不顶出圆角 */
.page::-webkit-scrollbar-thumb {
    border-width: 16px 2px;
    background-clip: padding-box;
}

.page::-webkit-scrollbar-thumb:hover {
    border-width: 16px 2px;
}

.page-workspace {
    overflow: hidden;
    scrollbar-gutter: auto;
    margin: 0 6px;
    padding: 0;
    background: transparent;
    box-shadow: none;
    border-radius: 0;
}
</style>
