<!--
    工作台首页视图（看板式布局）
    顶部 KPI 统计行（任务总数黑卡 + 待处理/进行中/已完成/已取消/流程/插件），
    下方左右两栏面板：左栏「最近任务」（点击进详情），
    右栏「待办」（汇总大数字 + 今日到期/已逾期提醒 + 可直接勾选完成的最近待办）。
-->
<template>
    <div class="view-inner home-page">
        <PageHeader
            kicker="HOME"
            title="首页"
            sub="接着处理工作，查看待办，随时搜索资料与工具"
            icon="home"
        >
        </PageHeader>

        <!-- 继续工作：把最近更新的任务和资料搜索放在首页首屏入口 -->
        <section class="continue-panel">
            <div class="continue-copy">
                <span class="section-kicker">CONTINUE</span>
                <h2 class="continue-title">继续上次工作</h2>
                <p v-if="lastWorkspaceTask" class="continue-task">
                    {{ lastWorkspaceTask.title }} ·
                    {{ lastWorkspaceTask.current_node_name || '待处理' }}
                    <template v-if="lastWorkspace?.activePath">
                        · {{ baseName(lastWorkspace.activePath) }}
                    </template>
                </p>
                <p v-else-if="continueTask" class="continue-task">
                    {{ continueTask.title }} · {{ continueTask.current_node_name || '待处理' }}
                </p>
                <p v-else class="continue-task is-empty">
                    还没有进行中的任务。可以新建任务，也可以搜索已有资料和工具。
                </p>
                <p v-if="lastWorkspace?.tabs.length" class="continue-task session-hint">
                    恢复 {{ lastWorkspace.tabs.length }} 个标签及阅读位置，不恢复未保存内容。
                </p>
                <p v-if="nextTodo" class="continue-task" :title="nextTodo.title">
                    待办：<button class="continue-todo" @click="gotoTodos">
                        {{ nextTodo.title }}
                    </button>
                    <span v-if="nextTodo.due_date"> · {{ nextTodo.due_date }} 到期</span>
                </p>
            </div>
            <div class="continue-actions">
                <button
                    v-if="lastWorkspaceTask"
                    class="btn primary"
                    :disabled="resumingWorkspace"
                    @click="resumeWorkspace"
                >
                    恢复工作现场
                </button>
                <button
                    v-if="lastWorkspaceTask"
                    class="btn ghost"
                    @click="open(lastWorkspaceTask.id)"
                >
                    查看任务
                </button>
                <button v-else-if="continueTask" class="btn primary" @click="open(continueTask.id)">
                    <IconArrowRight />
                    进入任务
                </button>
                <button class="btn ghost" @click="openCreateTask">
                    <IconClipboardList />
                    新建任务
                </button>
                <button class="btn ghost" @click="openFileSearch()">
                    <IconBookSearch />
                    搜索全部
                </button>
            </div>
        </section>

        <!-- 统计收为紧凑概览，优先留出最近任务和待办的阅读空间。 -->
        <div class="stats-grid">
            <template v-if="stats">
                <TransitionGroup name="list" tag="div" class="stats-track">
                    <article
                        v-for="(card, index) in statCards"
                        :key="card.key"
                        class="stat-card"
                        :style="{ '--item-delay': `${index * 80}ms` }"
                    >
                        <span class="stat-label">{{ card.label }}</span>
                        <span class="stat-value">{{ card.value }}</span>
                    </article>
                </TransitionGroup>
            </template>
            <p v-else class="stats-hint">{{ loading ? '正在汇总任务数据…' : '暂无数据' }}</p>
        </div>

        <!-- 快捷启动：一键打开程序（点击程序图标打开，悬浮右上角移除） -->
        <section class="launch-panel" :class="{ 'is-expanded': launchExpanded }">
            <header class="launch-head">
                <button
                    class="section-toggle"
                    :aria-expanded="launchExpanded"
                    @click="launchExpanded = !launchExpanded"
                >
                    <span class="panel-title">快捷启动</span>
                    <IconChevronDown :class="{ 'is-open': launchExpanded }" />
                </button>
                <button
                    class="icon-btn"
                    title="添加程序"
                    aria-label="添加程序"
                    @click="addProgramOpen = true"
                >
                    <IconPlus />
                </button>
            </header>
            <div v-if="launchExpanded" class="launch-list">
                <TransitionGroup
                    v-if="launchPrograms.length"
                    name="list"
                    tag="div"
                    class="launch-track"
                    appear
                >
                    <button
                        v-for="(prog, index) in launchPrograms"
                        :key="prog.id"
                        class="launch-item card-hover"
                        :style="{ '--item-delay': `${Math.min(index * 60, 420)}ms` }"
                        :title="prog.path"
                        @click="openProgram(prog)"
                    >
                        <IconApplication class="launch-icon" />
                        <span class="launch-name">{{ prog.name }}</span>
                        <span
                            class="launch-remove"
                            title="移除"
                            aria-label="移除"
                            @click.stop="removeProgram(prog.id)"
                        >
                            <IconX />
                        </span>
                    </button>
                </TransitionGroup>
                <p v-else class="launch-empty">
                    点击右上角「+」添加常用的 exe 程序，即可在首页一键启动
                </p>
            </div>
        </section>

        <!-- 添加快捷程序弹窗：已安装程序列表 / 系统选择 exe / 手动输入路径 -->
        <Modal v-if="addProgramOpen" title="添加快捷程序" @close="addProgramOpen = false">
            <div class="launch-modal">
                <button class="btn ghost" @click="loadInstalledPrograms">
                    <IconApplication />
                    从已安装程序中选择
                </button>
                <!-- 已安装程序列表（扫描开始菜单快捷方式，可输入名称过滤） -->
                <div v-if="installedOpen" class="launch-installed">
                    <p class="launch-or">
                        共 {{ installedPrograms.length }} 项
                        {{ installedLoading ? '（加载中…）' : '' }}
                    </p>
                    <input
                        v-model="installedFilter"
                        class="field launch-path"
                        placeholder="输入程序名过滤…"
                    />
                    <div class="launch-installed-list">
                        <button
                            v-for="prog in filteredInstalled"
                            :key="prog.path"
                            class="launch-pick"
                            :title="prog.path"
                            @click="pickInstalled(prog)"
                        >
                            <IconApplication class="launch-icon" />
                            <span class="launch-name">{{ prog.name }}</span>
                        </button>
                        <p v-if="!filteredInstalled.length" class="launch-empty">
                            未找到匹配的程序
                        </p>
                    </div>
                </div>
                <span class="launch-or">或用系统对话框选择 / 手动输入路径：</span>
                <button class="btn primary" @click="chooseProgram">
                    <IconFolderOpen />
                    选择 exe 程序
                </button>
                <div class="launch-manual">
                    <input
                        v-model="manualPath"
                        class="field launch-path"
                        placeholder="如 C:\Program Files\App\app.exe"
                        @keydown.enter.prevent="addByPath"
                    />
                    <button class="btn ghost" :disabled="!manualPath.trim()" @click="addByPath">
                        添加
                    </button>
                </div>
            </div>
        </Modal>

        <!-- 两栏看板：最近任务 + 待办 -->
        <div class="overview">
            <!-- 最近任务面板（多页签：最近任务 / 已完成 / 待处理） -->
            <section class="panel">
                <header class="panel-head">
                    <h2 class="panel-title">最近任务</h2>
                    <div class="panel-tabs" data-segmented role="tablist" aria-label="最近任务分类">
                        <button
                            v-for="tab in recentTabDefs"
                            :key="tab.key"
                            class="panel-tab"
                            role="tab"
                            :aria-selected="recentTab === tab.key"
                            :class="{ 'is-active': recentTab === tab.key }"
                            @click="recentTab = tab.key"
                        >
                            {{ tab.label }}
                            <span
                                v-if="!loading && recentTabCount(tab.key) > 0"
                                class="panel-count"
                                >{{ recentTabCount(tab.key) }}</span
                            >
                        </button>
                    </div>
                    <button class="btn ghost tiny panel-action" @click="gotoTasks">
                        <IconClipboardList />
                        全部任务
                    </button>
                </header>

                <p v-if="loading" class="panel-hint">加载中…</p>
                <TransitionGroup
                    v-else-if="activeRecentTasks.length"
                    name="list"
                    tag="ul"
                    class="panel-list"
                >
                    <li
                        v-for="(task, index) in activeRecentTasks"
                        :key="task.id"
                        class="panel-item card-hover"
                        :style="{ '--item-delay': `${index * 60}ms` }"
                        @click="open(task.id)"
                    >
                        <div class="item-main">
                            <span class="item-title" :title="task.title">{{ task.title }}</span>
                            <span class="item-sub">
                                {{ task.flow_name }} · {{ task.current_node_name || '待处理' }}
                            </span>
                        </div>
                        <span class="badge" :class="task.status">{{
                            statusLabel(task.status)
                        }}</span>
                        <time class="item-time">{{ task.updated_at }}</time>
                        <IconArrowRight class="item-arrow" />
                    </li>
                </TransitionGroup>
                <EmptyState
                    v-else
                    rail
                    :title="recentEmptyState.title"
                    :sub="recentEmptyState.sub"
                />
            </section>

            <!-- 待办面板 -->
            <section class="panel">
                <header class="panel-head">
                    <h2 class="panel-title">待办</h2>
                    <span v-if="todoStats" class="panel-count">{{ todoStats.todo_total }}</span>
                    <button class="btn ghost tiny panel-action" @click="gotoTodos">
                        <IconFormatListChecks />
                        去待办
                    </button>
                </header>

                <template v-if="todoStats">
                    <!-- 待办汇总大数字 -->
                    <div class="todo-hero">
                        <span class="todo-hero-num">{{ todoStats.todo_total }}</span>
                        <span class="todo-hero-meta">
                            未完成 {{ todoStats.todo_pending }} · 已完成 {{ todoStats.todo_done }}
                        </span>
                    </div>

                    <!-- 今日到期 / 已逾期提醒（无到期时隐藏） -->
                    <div
                        v-if="todoStats.todo_due_today || todoStats.todo_overdue"
                        class="todo-alerts"
                    >
                        <span v-if="todoStats.todo_due_today" class="alert-chip today">
                            <IconCalendar />
                            今日到期 {{ todoStats.todo_due_today }}
                        </span>
                        <span v-if="todoStats.todo_overdue" class="alert-chip overdue">
                            <IconClock />
                            已逾期 {{ todoStats.todo_overdue }}
                        </span>
                    </div>

                    <!-- 最近待办（可勾选完成） -->
                    <TransitionGroup
                        v-if="recentTodos.length"
                        name="list"
                        tag="ul"
                        class="panel-list"
                    >
                        <li
                            v-for="(todo, index) in recentTodos"
                            :key="todo.id"
                            class="panel-item card-hover"
                            :style="{ '--item-delay': `${index * 60}ms` }"
                            @click="gotoTodos"
                        >
                            <button
                                class="todo-check"
                                :title="todo.status === 'done' ? '标记为未完成' : '标记为已完成'"
                                :aria-label="
                                    todo.status === 'done' ? '标记为未完成' : '标记为已完成'
                                "
                                @click.stop="toggleTodo(todo)"
                            >
                                <IconCheckCircle
                                    v-if="todo.status === 'done'"
                                    class="check-icon is-done"
                                />
                                <IconCircleOutline v-else class="check-icon" />
                            </button>
                            <div class="item-main">
                                <span
                                    class="item-title"
                                    :class="{ 'is-done': todo.status === 'done' }"
                                    :title="todo.title"
                                    >{{ todo.title }}</span
                                >
                                <span class="item-sub">{{ todoMetaText(todo) }}</span>
                            </div>
                            <span v-if="todoOverdue(todo)" class="overdue-flag">已逾期</span>
                        </li>
                    </TransitionGroup>
                    <EmptyState v-else title="还没有待办" sub="去待办页记下要做的事。" />
                </template>
                <p v-else class="panel-hint">加载中…</p>
            </section>
        </div>

        <!--
            本地服务端口：程序开放了哪些端口、各自做什么用。
            卡片始终是 FluidCard（DOM 稳定，切换状态不重建：避免重建 WebGL 与布局跳变），
            运行中 → 流体流动；未运行 → 引擎暂停、流体淡出、卡片转为普通白卡外观（CSS 变量 + 过渡）。
        -->
        <section class="runtime-panel" :class="{ 'is-expanded': runtimeExpanded }">
            <header class="launch-head">
                <button
                    class="section-toggle"
                    :aria-expanded="runtimeExpanded"
                    @click="runtimeExpanded = !runtimeExpanded"
                >
                    <span class="panel-title">运行状态与资源占用</span>
                    <span class="panel-sub">服务端口、模型和内存详情</span>
                    <IconChevronDown :class="{ 'is-open': runtimeExpanded }" />
                </button>
            </header>
            <template v-if="runtimeExpanded">
                <section class="ports-section">
                    <TransitionGroup
                        v-if="servicePorts.length"
                        name="list"
                        tag="div"
                        class="ports-grid"
                        appear
                    >
                        <FluidCard
                            v-for="(item, index) in servicePorts"
                            :key="item.key"
                            class="port-card"
                            :class="item.running ? 'port-card--fluid' : 'port-card--plain'"
                            quality="low"
                            min-height="0px"
                            :paused="!item.running"
                            :style="{ '--item-delay': `${index * 60}ms` }"
                        >
                            <div class="port-head">
                                <span class="port-dot" :class="{ 'is-on': item.running }"></span>
                                <span class="port-name">{{ item.name }}</span>
                            </div>
                            <code class="port-addr">{{ item.host }}:{{ item.port }}</code>
                            <span class="port-desc">{{ item.description }}</span>
                            <span class="port-status">{{ servicePortLabel(item) }}</span>
                        </FluidCard>
                    </TransitionGroup>
                    <p v-else class="panel-hint">加载中…</p>
                </section>

                <!--
            本地模型：Laya / 知识库嵌入 / 改写 / 重排 四个模型各自独立按需加载、空闲卸载。
            运行中显示实际驻留内存：子进程取工作集（实际物理内存），
            主进程内嵌的嵌入管道无法单独计量，取加载前后 RSS 增量作估算。
        -->
                <section class="models-section">
                    <header class="models-head">
                        <h2 class="panel-title">本地模型</h2>
                        <span class="models-hint">按需加载 · 空闲自动卸载 · 每 5 秒刷新</span>
                        <span v-if="modelMemoryTotal !== null" class="models-total">
                            合计 {{ formatBytes(modelMemoryTotal) }}
                        </span>
                    </header>
                    <div v-if="modelRuntime.length" class="models-grid">
                        <article
                            v-for="model in modelRuntime"
                            :key="model.key"
                            class="model-card"
                            :class="{ 'is-active': model.active }"
                        >
                            <div class="model-top">
                                <span class="model-dot" :class="{ 'is-on': model.active }"></span>
                                <span class="model-name">{{ model.name }}</span>
                                <span class="model-state" :class="`is-${model.state}`">
                                    {{ modelStateLabel(model) }}
                                </span>
                            </div>
                            <span class="model-desc">{{ model.description }}</span>
                            <div class="model-memory">
                                <span class="model-mem-value">{{ formatModelMemory(model) }}</span>
                                <span class="model-mem-hint">{{ modelMemoryHint(model) }}</span>
                            </div>
                        </article>
                    </div>
                    <p v-else class="panel-hint">读取模型状态…</p>
                </section>
            </template>
        </section>
    </div>
</template>

<script setup lang="ts">
/**
 * 工作台首页视图：KPI 统计 + 最近任务 / 待办 双栏看板
 */

import { computed, onActivated, onDeactivated, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { openFileSearch } from '../components/search-modal'
import type {
    HomeStats,
    LocalModelRuntimeStatus,
    ServicePortStatus,
    Task,
    TaskStatus,
    Todo,
    TodoStats,
    TodoStatus
} from '@shared/types'
import {
    IconApplication,
    IconArrowRight,
    IconBookSearch,
    IconCalendar,
    IconCheckCircle,
    IconCircleOutline,
    IconClipboardList,
    IconChevronDown,
    IconClock,
    IconFolderOpen,
    IconFormatListChecks,
    IconPlus,
    IconX
} from '../components/icons'
import PageHeader from '../components/PageHeader.vue'
import EmptyState from '../components/EmptyState.vue'
import Modal from '../components/Modal.vue'
import FluidCard from '../components/fluid/FluidCard.vue'
import { showToast } from '../components/toast'
import { desktopApi } from '../api'
import { callApi } from '../utils/api-call'
import { TASK_STATUS_LABELS } from '../utils/flow-meta'
import { isTodoOverdue, TODO_PRIORITY_LABELS } from '../utils/todo-meta'
import { baseName } from '../utils/file-util'
import {
    enterTaskWorkspace,
    latestActiveTaskWorkspace,
    taskWorkspaceDirectory,
    type TaskWorkspaceSnapshot
} from '../utils/task-workspace'

/** 路由实例（跳转待办 / 任务列表页用） */
const router = useRouter()

/** 快捷启动程序条目（首页「一键打开程序」，SQLite 数据库持久化） */
interface LaunchProgram {
    /** 自增主键 */
    id: number
    /** 展示名称 */
    name: string
    /** 程序绝对路径 */
    path: string
}

/** 已添加的快捷启动程序（数据库持久化，重启不丢） */
const launchPrograms = ref<LaunchProgram[]>([])
/** 添加弹窗开关 */
const addProgramOpen = ref(false)
/** 快捷启动面板是否展开 */
const launchExpanded = ref(false)

/** 运行状态面板是否展开（与快捷启动同一套收起样式） */
const runtimeExpanded = ref(false)
/** 添加弹窗手动输入的程序路径 */
const manualPath = ref('')

/**
 * 重新加载快捷启动程序列表（数据库查询）
 */
async function reloadLaunchPrograms(): Promise<void> {
    const list = await callApi(() => desktopApi.app.listLaunchPrograms(), '读取快捷启动失败')
    if (list) {
        launchPrograms.value = list
    }
}

/**
 * 取路径末段作为显示名（跨平台分隔符，.lnk 去掉后缀）
 *
 * @param path 绝对路径
 * @returns 文件名
 */
function programBaseName(path: string): string {
    const trimmed = path.trim().replace(/[\\/]+$/, '')
    return (
        trimmed
            .split(/[\\/]/)
            .pop()
            ?.replace(/\.lnk$/i, '') ?? trimmed
    )
}

/**
 * 添加快捷启动程序（写入数据库，path 重复时幂等）
 *
 * @param path 程序绝对路径
 * @param name 展示名（缺省取路径末段）
 * @returns 是否添加成功
 */
async function addLaunchProgram(path: string, name = programBaseName(path)): Promise<boolean> {
    const trimmed = path.trim()
    if (!trimmed) return false
    const created = await callApi(
        () => desktopApi.app.addLaunchProgram(name, trimmed),
        '添加快捷启动失败'
    )
    if (created) {
        await reloadLaunchPrograms()
        launchExpanded.value = true
        return true
    }
    return false
}

/**
 * 「选择 exe 程序」：系统对话框选择后直接添加
 */
async function chooseProgram(): Promise<void> {
    const path = await callApi(() => desktopApi.app.chooseExecutable(), '选择程序失败')
    if (!path) return
    if (await addLaunchProgram(path)) {
        addProgramOpen.value = false
        showToast('已添加快捷程序', 'success')
    }
}

/** 已安装程序列表（弹窗展开时从开始菜单扫描） */
const installedPrograms = ref<Array<{ name: string; path: string }>>([])
/** 已安装程序展开标记 */
const installedOpen = ref(false)
/** 已安装程序加载中标记 */
const installedLoading = ref(false)
/** 已安装程序过滤关键字 */
const installedFilter = ref('')
/** 过滤后的已安装程序（空关键字显示全部） */
const filteredInstalled = computed(() => {
    const kw = installedFilter.value.trim().toLowerCase()
    if (!kw) {
        return installedPrograms.value
    }
    return installedPrograms.value.filter((prog) => prog.name.toLowerCase().includes(kw))
})

/**
 * 「从已安装程序中选择」：扫描系统开始菜单快捷方式并展开列表（重复点击不重扫）
 */
async function loadInstalledPrograms(): Promise<void> {
    installedOpen.value = true
    if (installedPrograms.value.length || installedLoading.value) return
    installedLoading.value = true
    const list = await callApi(() => desktopApi.app.listInstalledPrograms(), '读取已安装程序失败')
    installedLoading.value = false
    if (list) {
        installedPrograms.value = list
    }
}

/**
 * 选择已安装程序并添加（快捷方式名作展示名，启动经 shell 解析）
 *
 * @param prog 已安装程序条目
 */
async function pickInstalled(prog: { name: string; path: string }): Promise<void> {
    if (await addLaunchProgram(prog.path, prog.name)) {
        addProgramOpen.value = false
        installedOpen.value = false
        showToast('已添加快捷程序', 'success')
    }
}

/**
 * 「手动输入路径」添加
 */
async function addByPath(): Promise<void> {
    const path = manualPath.value.trim()
    if (!path) return
    if (await addLaunchProgram(path)) {
        manualPath.value = ''
        addProgramOpen.value = false
        showToast('已添加快捷程序', 'success')
    }
}

/**
 * 移除快捷启动程序（数据库删除）
 *
 * @param id 条目 id
 */
async function removeProgram(id: number): Promise<void> {
    const ok = await callApi(() => desktopApi.app.removeLaunchProgram(id), '移除快捷启动失败')
    if (ok) {
        launchPrograms.value = launchPrograms.value.filter((prog) => prog.id !== id)
    }
}

/**
 * 一键启动程序（失败时提示原因）
 *
 * @param prog 启动条目
 */
async function openProgram(prog: LaunchProgram): Promise<void> {
    const result = await callApi(() => desktopApi.app.launchProgram(prog.path), '启动失败')
    if (result && !result.ok) {
        showToast(`启动失败：${result.error ?? '未知原因'}`, 'error')
    }
}

/** 首页统计数据（加载完成后为 null 前的占位） */
const stats = ref<HomeStats | null>(null)
/** 首页待办统计（右侧面板数据源） */
const todoStats = ref<TodoStats | null>(null)
/** 加载中标记 */
const loading = ref(true)
/** 最近可恢复的工作现场及对应任务 */
const lastWorkspace = ref<TaskWorkspaceSnapshot | null>(null)
const lastWorkspaceTask = ref<Task | null>(null)
const resumingWorkspace = ref(false)

/** 本地服务端口状态（底部卡片：开放了哪些端口、做什么用） */
const servicePorts = ref<ServicePortStatus[]>([])

/** 本地模型运行状态（四个模型：Laya / 嵌入 / 改写 / 重排） */
const modelRuntime = ref<LocalModelRuntimeStatus[]>([])

/** 模型状态轮询定时器（仅首页可见时运行） */
let modelRuntimeTimer: ReturnType<typeof setInterval> | null = null

/** 已加载模型的内存合计（字节；无任何可测量模型时为 null） */
const modelMemoryTotal = computed<number | null>(() => {
    let total = 0
    let measured = false
    for (const model of modelRuntime.value) {
        if (model.memoryBytes !== null) {
            total += model.memoryBytes
            measured = true
        }
    }
    return measured ? total : null
})

/** 最近任务页签 key：recent 最近任务（不含已完成）/ completed 已完成 / pending 待处理 */
type RecentTabKey = 'recent' | 'completed' | 'pending'

/** 最近任务面板当前页签 */
const recentTab = ref<RecentTabKey>('recent')
/** 最近任务面板页签定义（key + 中文标签） */
const recentTabDefs: Array<{ key: RecentTabKey; label: string }> = [
    { key: 'recent', label: '最近任务' },
    { key: 'completed', label: '已完成' },
    { key: 'pending', label: '待处理' }
]

/** 最近任务列表（取自统计接口的 recent_tasks，后端已排除已完成与已取消） */
const recentTasks = computed(() => stats.value?.recent_tasks ?? [])
/** 继续工作任务：前端兜底只接受待处理或进行中的任务 */
const continueTask = computed(() =>
    recentTasks.value.find((task) => task.status === 'pending' || task.status === 'running')
)
/** 最近已完成的任务（取自统计接口 recent_completed） */
const recentCompleted = computed(() => stats.value?.recent_completed ?? [])
/** 最近待处理的任务（取自统计接口 recent_pending） */
const recentPending = computed(() => stats.value?.recent_pending ?? [])
/** 当前页签展示的任务列表 */
const activeRecentTasks = computed(() => {
    if (recentTab.value === 'completed') return recentCompleted.value
    if (recentTab.value === 'pending') return recentPending.value
    return recentTasks.value
})
/** 各页签任务数量（页签角标） */
function recentTabCount(key: RecentTabKey): number {
    if (key === 'completed') return recentCompleted.value.length
    if (key === 'pending') return recentPending.value.length
    return recentTasks.value.length
}
/** 各页签空状态文案（随当前页签切换） */
const recentEmptyState = computed(() => {
    switch (recentTab.value) {
        case 'completed':
            return { title: '还没有已完成的任务', sub: '任务完成后会出现在这里。' }
        case 'pending':
            return { title: '没有待处理的任务', sub: '新建的任务会以待处理状态出现在这里。' }
        default:
            return { title: '还没有任务', sub: '前往任务页创建第一条任务。' }
    }
})

/** 最近待办列表（取自待办统计接口的 recent_todos） */
const recentTodos = computed(() => todoStats.value?.recent_todos ?? [])
const nextTodo = computed(() => recentTodos.value.find((todo) => todo.status === 'pending'))

/** 任务与工具数量沿用原统计，使用紧凑概览展示。 @author xiangwei */
const statCards = computed(() => {
    const s = stats.value ?? {
        task_total: '-',
        task_pending: '-',
        task_running: '-',
        task_completed: '-',
        task_cancelled: '-',
        flow_total: '-',
        plugin_total: '-'
    }
    return [
        { key: 'total', label: '任务总数', value: s.task_total },
        { key: 'pending', label: '待处理', value: s.task_pending },
        { key: 'running', label: '进行中', value: s.task_running },
        { key: 'completed', label: '已完成', value: s.task_completed },
        { key: 'cancelled', label: '已取消', value: s.task_cancelled },
        { key: 'flow', label: '流程模板', value: s.flow_total },
        { key: 'plugin', label: '插件', value: s.plugin_total }
    ]
})

/** 组件事件：打开指定任务 */
const emit = defineEmits<{ open: [taskId: number] }>()

/**
 * 加载工作台统计
 */
async function load(): Promise<void> {
    loading.value = true
    const data = await callApi(() => desktopApi.task.stats(), '加载统计失败')
    if (data) {
        stats.value = data
    }
    loading.value = false
}

/** 读取仍可访问的任务现场，任务状态以当前数据为准。 */
async function loadLastWorkspace(): Promise<void> {
    const [tasks, root] = await Promise.all([
        callApi(() => desktopApi.task.list(), '加载任务失败'),
        callApi(() => desktopApi.file.dataDir(), '获取数据目录失败')
    ])
    const latest = tasks && root ? latestActiveTaskWorkspace(tasks, root) : null
    lastWorkspace.value = latest?.snapshot ?? null
    lastWorkspaceTask.value = latest?.task ?? null
}

/** 打开最近任务并恢复其工作台文件。 */
async function resumeWorkspace(): Promise<void> {
    const snapshot = lastWorkspace.value
    if (!snapshot || resumingWorkspace.value) return
    resumingWorkspace.value = true
    try {
        const [detail, root] = await Promise.all([
            callApi(() => desktopApi.task.get(snapshot.taskId), '任务已不可用'),
            callApi(() => desktopApi.file.dataDir(), '获取数据目录失败')
        ])
        if (!detail || !root || router.currentRoute.value.path !== '/') return
        if (
            ['completed', 'cancelled'].includes(detail.task.status) ||
            snapshot.root !== root ||
            taskWorkspaceDirectory(detail.task, root) !== snapshot.directory
        ) {
            showToast('任务状态或工作目录已变更，无法恢复这个现场', 'info')
            void loadLastWorkspace()
            return
        }
        const directory = enterTaskWorkspace(detail.task, root)
        if (directory) await router.push({ path: '/files', query: { dir: directory } })
    } finally {
        resumingWorkspace.value = false
    }
}

/**
 * 打开指定任务
 *
 * @param taskId 任务 ID
 */
function open(taskId: number): void {
    emit('open', taskId)
}

/**
 * 任务状态中文标签
 *
 * @param status 任务状态
 * @returns 中文标签
 */
function statusLabel(status: TaskStatus): string {
    return TASK_STATUS_LABELS[status]
}

/**
 * 加载首页待办统计（右侧面板数据源）
 */
async function loadTodoStats(): Promise<void> {
    const data = await callApi(() => desktopApi.todo.stats(), '加载待办统计失败')
    if (data) {
        todoStats.value = data
    }
}

/** 加载本地服务端口状态（底部卡片：开放了哪些端口、做什么用） */
async function loadServicePorts(): Promise<void> {
    const list = await callApi(() => desktopApi.app.serverStatus(), '读取服务端口状态失败')
    if (list) {
        servicePorts.value = list
    }
}

/**
 * 加载本地模型运行状态（轮询，失败静默：避免每 5 秒弹一次 Toast）
 */
async function loadModelRuntime(): Promise<void> {
    try {
        modelRuntime.value = await desktopApi.app.localModelRuntime()
    } catch (error: unknown) {
        console.error('[home:model-runtime]', error)
    }
}

/** 启动模型状态轮询（立即刷新一次，之后每 5 秒） */
function startModelRuntimePolling(): void {
    stopModelRuntimePolling()
    void loadModelRuntime()
    modelRuntimeTimer = setInterval(() => {
        void loadModelRuntime()
    }, 5000)
}

/** 停止模型状态轮询（切走页签 / 卸载时） */
function stopModelRuntimePolling(): void {
    if (modelRuntimeTimer !== null) {
        clearInterval(modelRuntimeTimer)
        modelRuntimeTimer = null
    }
}

/**
 * 模型状态文案
 *
 * @param model 模型运行状态
 * @returns 中文状态
 */
function modelStateLabel(model: LocalModelRuntimeStatus): string {
    switch (model.state) {
        case 'ready':
            return '运行中'
        case 'loading':
            return '加载中'
        case 'error':
            return '异常'
        case 'unavailable':
            return '未安装'
        default:
            return '未加载'
    }
}

/**
 * 字节数格式化（MB / GB）
 *
 * @param bytes 字节数
 * @returns 展示文本
 */
function formatBytes(bytes: number): string {
    const mb = bytes / 1024 / 1024
    if (mb >= 1024) {
        return `${(mb / 1024).toFixed(2)} GB`
    }
    return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`
}

/**
 * 模型内存展示值
 *
 * @param model 模型运行状态
 * @returns 内存文本（未运行显示 —）
 */
function formatModelMemory(model: LocalModelRuntimeStatus): string {
    if (!model.active || model.memoryBytes === null) {
        return '—'
    }
    return formatBytes(model.memoryBytes)
}

/**
 * 模型内存口径说明
 *
 * @param model 模型运行状态
 * @returns 说明文本
 */
function modelMemoryHint(model: LocalModelRuntimeStatus): string {
    if (!model.active) {
        return model.installed ? '未占用内存' : '未安装'
    }
    if (model.memoryBytes === null) {
        return '暂不可测'
    }
    return model.memoryEstimated ? '估算' : '实际工作集'
}

/**
 * 服务状态文案（区分「运行中」「已开启未运行」与「已关闭」）
 *
 * @param item 服务端口状态
 * @returns 状态文案
 */
function servicePortLabel(item: ServicePortStatus): string {
    if (item.running) {
        return '运行中'
    }
    return item.enabled ? '已开启未运行' : '已关闭'
}

/**
 * 勾选切换待办完成状态（完成记录时间，取消完成清空）
 *
 * @param todo 待办
 */
async function toggleTodo(todo: Todo): Promise<void> {
    const next: TodoStatus = todo.status === 'done' ? 'pending' : 'done'
    const updated = await callApi(
        () => desktopApi.todo.update(todo.id, { status: next }),
        '更新待办失败'
    )
    if (updated) {
        await loadTodoStats()
    }
}

/**
 * 跳转到任务列表页
 */
function gotoTasks(): void {
    router.push('/tasks')
}

/** 打开任务列表并直接展示新建任务弹窗 */
function openCreateTask(): void {
    void router.push({ path: '/tasks', query: { create: '1' } })
}

/**
 * 跳转到待办页
 */
function gotoTodos(): void {
    router.push('/todos')
}

/**
 * 待办是否已逾期
 *
 * @param todo 待办
 * @returns 是否已逾期
 */
function todoOverdue(todo: Todo): boolean {
    return isTodoOverdue(todo)
}

/**
 * 最近待办副信息文本（优先级 + 截止日期）
 *
 * @param todo 待办
 * @returns 展示文本
 */
function todoMetaText(todo: Todo): string {
    const due = todo.due_date ? ` · 截止 ${todo.due_date}` : ''
    return `${TODO_PRIORITY_LABELS[todo.priority]}优先级${due}`
}

// 页面挂载与每次切回页签时刷新统计与快捷启动（KeepAlive 缓存位置，数据保持最新）
onActivated(() => {
    void load()
    void loadLastWorkspace()
    void loadTodoStats()
    void reloadLaunchPrograms()
    void loadServicePorts()
    startModelRuntimePolling()
})

// 切走页签 / 卸载时停止轮询（缓存页面不能用 onUnmounted 清理全局副作用）
onDeactivated(stopModelRuntimePolling)
onUnmounted(stopModelRuntimePolling)
</script>

<style scoped>
/* ---------- 首页信息顺序 ---------- */
.view-inner {
    display: flex;
    flex-direction: column;
    row-gap: 16px;
}

.continue-panel {
    order: 1;

    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 18px;
    padding: 18px 20px;
    margin-bottom: 0;
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--card);
}

.continue-copy {
    min-width: 0;
}

.section-kicker {
    display: block;
    margin-bottom: 5px;
    color: var(--accent);
    font-family: var(--font-mono);
    font-size: 10px;
    letter-spacing: 0.12em;
}

.continue-title {
    margin: 0;
    font-size: 18px;
}

.continue-task {
    margin: 6px 0 0;
    color: var(--ink-soft);
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.continue-task.is-empty {
    color: var(--ink-faint);
    white-space: normal;
}

.session-hint {
    white-space: normal;
}

.continue-todo {
    padding: 0;
    border: 0;
    background: none;
    color: var(--accent);
    font: inherit;
    text-decoration: underline;
    cursor: pointer;
}

.continue-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
    flex-shrink: 0;
}

@media (max-width: 720px) {
    .continue-panel {
        align-items: flex-start;
        flex-direction: column;
    }

    .continue-actions {
        justify-content: flex-start;
    }
}

/* ---------- KPI 统计卡片 ---------- */
.stats-grid {
    order: 2;
    margin: 0;
    padding: 10px 14px;
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--card);
}

/* 统计自然换行，避免窄屏下七张大卡片挤压工作入口。 */
.stats-track {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 18px;
}

.stats-hint {
    grid-column: 1 / -1;
    margin: 0;
    font-size: 12px;
    color: var(--ink-faint);
}

.stat-card {
    min-width: 0;
    display: flex;
    align-items: baseline;
    gap: 8px;
    padding: 4px 0;
}

.stat-value {
    font-family: var(--font-mono);
    font-size: 14px;
    font-weight: 600;
    letter-spacing: -0.03em;
    line-height: 1.1;
    color: var(--ink);
}

.stat-label {
    font-size: 12px;
    color: var(--ink-soft);
}

.runtime-panel {
    order: 6;
    margin: 0;
    padding: 12px 14px;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
}

.runtime-panel.is-expanded .launch-head {
    margin-bottom: 12px;
}

/* 标题右侧的说明文字：与标题同排，弱化显示 */
.panel-sub {
    color: var(--ink-faint);
    font-size: 11px;
    font-weight: 400;
}

/* ---------- 本地服务端口（每个服务一张流体卡） ---------- */
.ports-section {
    margin-top: 0;
}

.ports-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
    gap: 12px;
}

/*
 * 卡片本体：始终是 FluidCard 的根元素，靠状态类换肤。
 * 边框常驻（未运行时才着色）——避免切换时尺寸跳动；颜色/背景走过渡，切换丝滑不闪。
 */
.port-card {
    --fluid-card-padding: 16px 18px;

    /*
     * 用 outline 而不是 border 描边：canvas 是 `absolute; inset: 0`，只铺满 padding box，
     * border 区会露出卡片底色——流体（黑底）状态下就是一圈黑边。outline 画在内侧、不占布局、
     * 也不影响 canvas 覆盖范围；常驻透明描边保证切换状态时尺寸不跳动。
     */
    outline: 1px solid transparent;
    outline-offset: -1px;
    transition:
        background var(--dur-fast) var(--ease-motion),
        outline-color var(--dur-fast) var(--ease-motion);
}

/* 未运行：流体淡出、底色转白、文字转深色（覆盖 FluidCard 的两个主题变量即可换肤） */
.port-card--plain {
    --black-card: var(--card);
    --btn-primary-text: var(--ink);

    outline-color: var(--line);
}

/* 流体画面淡入淡出（切换时"流体渐渐退去、卡片变白"，而不是瞬间跳变） */
.port-card :deep(.fluid-card__canvas) {
    transition: opacity var(--dur-base) var(--ease-motion);
}

.port-card--plain :deep(.fluid-card__canvas) {
    opacity: 0;
}

/* 白卡外观下不需要压底阴影（原阴影是给流体亮部兜底可读性的） */
.port-card--plain :deep(.fluid-card__body) {
    text-shadow: none;
}

.port-head {
    display: flex;
    align-items: center;
    gap: 8px;
}

/* 监听状态指示点（运行中绿色；未运行淡化） */
.port-dot {
    flex-shrink: 0;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--btn-primary-text);
    opacity: 0.35;
    transition:
        background var(--dur-fast) var(--ease-motion),
        opacity var(--dur-fast) var(--ease-motion);
}

.port-dot.is-on {
    background: var(--success);
    opacity: 1;
}

.port-name {
    font-size: 13px;
    font-weight: 600;
    color: var(--btn-primary-text);
    transition: color var(--dur-fast) var(--ease-motion);
}

/* 监听地址（等宽） */
.port-addr {
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--btn-primary-text);
    opacity: 0.85;
    transition: color var(--dur-fast) var(--ease-motion);
}

.port-desc {
    font-size: 11px;
    line-height: 1.6;
    color: var(--btn-primary-text);
    opacity: 0.72;
    transition: color var(--dur-fast) var(--ease-motion);
}

/* 状态贴底（多卡等高时对齐） */
.port-status {
    margin-top: auto;
    padding-top: 6px;
    font-size: 11px;
    color: var(--btn-primary-text);
    opacity: 0.85;
    transition: color var(--dur-fast) var(--ease-motion);
}

/* 普通卡：浅色面用常规文字层级（颜色随 --btn-primary-text 已转深，这里只收不透明度） */
.port-card--plain .port-dot {
    opacity: 1;
}

.port-card--plain .port-addr {
    color: var(--ink-soft);
    opacity: 1;
}

.port-card--plain .port-desc {
    color: var(--ink-faint);
    opacity: 1;
}

.port-card--plain .port-status {
    color: var(--ink-faint);
    opacity: 1;
}

/* ---------- 本地模型（四个模型各一张白卡：状态 + 实际占用内存） ---------- */
.models-section {
    margin-top: 16px;
}

.models-head {
    display: flex;
    align-items: baseline;
    gap: 10px;
    padding: 0 4px;
    margin-bottom: 10px;
}

.models-hint {
    font-size: 11px;
    color: var(--ink-faint);
}

/* 已加载模型内存合计（推右，等宽数据文本） */
.models-total {
    margin-left: auto;
    font-family: var(--font-mono);
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-soft);
}

.models-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 12px;
}

/* 模型卡：加载中的卡片描边转强调色，未加载保持细分隔线 */
.model-card {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 14px 16px;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    transition: border-color var(--dur-fast) var(--ease-motion);
}

.model-card.is-active {
    border-color: var(--accent-soft);
}

.model-top {
    display: flex;
    align-items: center;
    gap: 8px;
}

/* 模型状态指示点（已加载绿色；未加载淡化） */
.model-dot {
    flex-shrink: 0;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--ink-faint);
    opacity: 0.5;
    transition:
        background var(--dur-fast) var(--ease-motion),
        opacity var(--dur-fast) var(--ease-motion);
}

.model-dot.is-on {
    background: var(--success);
    opacity: 1;
}

.model-name {
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
}

/* 状态文案贴右 */
.model-state {
    margin-left: auto;
    font-size: 11px;
    color: var(--ink-faint);
}

.model-state.is-ready {
    color: var(--success);
}

.model-state.is-loading {
    color: var(--running);
}

.model-state.is-error {
    color: var(--danger);
}

.model-desc {
    font-size: 11px;
    line-height: 1.6;
    color: var(--ink-soft);
}

/* 内存读数贴底（多卡等高时对齐） */
.model-memory {
    display: flex;
    align-items: baseline;
    gap: 6px;
    margin-top: auto;
    padding-top: 2px;
}

.model-mem-value {
    font-family: var(--font-mono);
    font-size: 16px;
    font-weight: 600;
    color: var(--ink);
}

.model-mem-hint {
    font-size: 10px;
    color: var(--ink-faint);
}

/* ---------- 双栏看板 ---------- */
.overview {
    order: 3;
    display: grid;
    grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr);
    gap: 16px;
    margin-bottom: 0;
    align-items: start;
}

@media (max-width: 1080px) {
    .overview {
        grid-template-columns: 1fr;
    }
}

/* 面板容器 */
.panel {
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    padding: 18px 18px 14px;
}

.panel-head {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 4px;
    margin-bottom: 8px;
}

.panel-title {
    font-size: 14px;
    font-weight: 600;
    margin: 0;
}

.panel-count {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-faint);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--chip-bg);
    padding: 0 6px;
}

/* 最近任务面板页签（软底药丸 + 激活白卡，与知识库页签同风格） */
.panel-tabs {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    background: var(--soft);
    border-radius: var(--radius-sm);
    padding: 2px;
    margin-left: 4px;
}

.panel-tab {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    border: none;
    border-radius: var(--radius-sm);
    padding: 4px 10px;
    font-size: 11px;
    font-weight: 500;
    color: var(--ink-soft);
    background: transparent;
    cursor: pointer;
    transition:
        background var(--dur-fast) var(--ease-motion),
        color var(--dur-fast) var(--ease-motion);
}

.panel-tab:hover {
    color: var(--ink);
}

.panel-tab.is-active {
    background: var(--card);
    color: var(--ink);
}

/* 面板右上角动作按钮（全部任务 / 去待办） */
.panel-action {
    margin-left: auto;
}

.panel-hint {
    margin: 20px 0;
    font-size: 12px;
    color: var(--ink-faint);
    text-align: center;
}

/* ---------- 面板内列表 ---------- */
/* 相对定位：作为列表项 absolute 离场的包含块 */
.panel-list {
    position: relative;
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
}

/* 整表切换（页签：最近任务 / 已完成 / 待处理）时，离开项脱离文档流原位淡出。
   否则新旧项共存导致容器高度翻倍、切换结束后新项瞬间上移回弹（「直接冲上去」） */
.panel-list :deep(.list-leave-active) {
    position: absolute;
    left: 0;
    right: 0;
}

.panel-item {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 9px 11px;
    border: 1px solid transparent;
    border-radius: var(--radius);
    cursor: pointer;
}

.item-main {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
    gap: 2px;
}

.item-title {
    font-size: 13px;
    font-weight: 500;
    color: var(--ink);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

/* 已完成待办：标题删除线 + 淡色 */
.item-title.is-done {
    text-decoration: line-through;
    color: var(--ink-faint);
}

.item-sub {
    font-size: 11px;
    color: var(--ink-faint);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.item-time {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-faint);
    white-space: nowrap;
    flex-shrink: 0;
}

.item-arrow {
    width: 16px;
    height: 16px;
    color: var(--ink-faint);
    flex-shrink: 0;
}

/* 状态徽章（补充任务状态分类色，与全局 .badge 复用） */
.badge.pending {
    color: var(--ink-faint);
    background: var(--chip-bg);
    border-color: var(--line);
}

.badge.completed {
    color: var(--status-success);
    background: var(--success-tint);
    border-color: var(--success-border);
}

.badge.cancelled {
    color: var(--danger);
    background: var(--danger-tint);
    border-color: var(--danger-border);
}

/* ---------- 待办面板 ---------- */
/* 汇总大数字 */
.todo-hero {
    display: flex;
    align-items: baseline;
    gap: 12px;
    padding: 8px 12px 12px;
    border-bottom: 1px solid var(--line);
    margin-bottom: 10px;
}

.todo-hero-num {
    font-family: var(--font-mono);
    font-size: 36px;
    font-weight: 600;
    letter-spacing: -0.03em;
    line-height: 1;
    color: var(--accent);
}

.todo-hero-meta {
    font-size: 11px;
    color: var(--ink-faint);
}

/* 今日到期 / 已逾期提醒 */
.todo-alerts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    padding: 0 12px 10px;
}

.alert-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-family: var(--font-sans);
    font-size: 11px;
    font-weight: 500;
    border-radius: var(--radius-sm);
    padding: 2px 9px;
}

.alert-chip.today {
    color: var(--status-running);
    background: var(--running-tint);
    border: 1px solid var(--running-border);
}

.alert-chip.overdue {
    color: var(--danger);
    background: var(--danger-tint);
    border: 1px solid var(--danger-border);
}

.alert-chip svg {
    width: 13px;
    height: 13px;
}

/* 待办完成勾选按钮 */
.todo-check {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: transparent;
    color: var(--ink-faint);
    cursor: pointer;
    flex-shrink: 0;
    transition:
        background var(--dur-fast) var(--ease-motion),
        color var(--dur-fast) var(--ease-motion);
}

.todo-check:hover {
    background: var(--soft);
    color: var(--accent);
}

.check-icon {
    width: 20px;
    height: 20px;
}

/* 完成实心勾为绿色（语义色） */
.check-icon.is-done {
    color: var(--status-success);
}

/* 已逾期标记 */
.overdue-flag {
    font-family: var(--font-sans);
    font-size: 11px;
    font-weight: 500;
    color: var(--danger);
    background: var(--danger-tint);
    border: 1px solid var(--danger);
    border-radius: var(--radius-sm);
    padding: 1px 7px;
    flex-shrink: 0;
}
</style>

<style scoped>
/* 快捷启动模块（首页 KPI 与看板之间）：白面板 + 程序小卡列表 */
.launch-panel {
    order: 5;
    margin: 0;
    padding: 12px 14px;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
}

.launch-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    /* 两张收起卡片高度一致：头部高度锁定，图标按钮与纯标题同高 */
    min-height: 25px;
}

.launch-panel.is-expanded .launch-head {
    margin-bottom: 12px;
}

.section-toggle {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--ink);
    cursor: pointer;
}

.section-toggle svg {
    width: 15px;
    height: 15px;
    color: var(--ink-faint);
    transition: transform var(--dur-fast) var(--ease-motion);
}

.section-toggle svg.is-open {
    transform: rotate(180deg);
}

.launch-list {
    min-height: 44px;
}

.launch-track {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
}

/* 程序小卡：图标 + 名称，悬浮时右上角出现移除按钮 */
.launch-item {
    position: relative;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 14px 8px 10px;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--soft);
    cursor: pointer;
}

.launch-icon {
    color: var(--accent);
    flex-shrink: 0;
}

.launch-name {
    font-size: 12px;
    color: var(--ink);
    max-width: 180px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

/* 移除按钮：默认隐藏，悬浮条目时显示（小圆片，红色悬停） */
.launch-remove {
    position: absolute;
    top: -7px;
    right: -7px;
    display: none;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    border-radius: 999px;
    background: var(--surface-raised);
    border: 1px solid var(--line-strong);
    color: var(--ink-faint);
    transition:
        color var(--dur-fast) var(--ease-motion),
        border-color var(--dur-fast) var(--ease-motion);
}

.launch-remove svg {
    width: 10px;
    height: 10px;
}

.launch-item:hover .launch-remove {
    display: flex;
}

.launch-remove:hover {
    color: #fff;
    background: #e81123;
    border-color: #e81123;
}

.launch-empty {
    margin: 8px 0 4px;
    font-size: 12px;
    color: var(--ink-faint);
}

/* 添加弹窗：选择按钮 + 手动路径输入 */
.launch-modal {
    display: flex;
    flex-direction: column;
    gap: 10px;
}

.launch-or {
    font-size: 12px;
    color: var(--ink-soft);
}

.launch-manual {
    display: flex;
    align-items: center;
    gap: 8px;
}

.launch-path {
    flex: 1;
    min-width: 0;
}

/* 已安装程序列表（弹窗内）：过滤框 + 可滚动选择列表 */
.launch-installed {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.launch-installed-list {
    max-height: 220px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 6px;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--soft);
}

.launch-pick {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 6px 10px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--ink);
    text-align: left;
    cursor: pointer;
    transition: background var(--dur-fast) var(--ease-motion);
}

.launch-pick:hover {
    background: var(--accent-pale);
}

.launch-pick .launch-name {
    color: var(--ink);
}

.launch-pick .launch-icon {
    width: 16px;
    height: 16px;
}
</style>
