<!--
    任务列表视图
    展示全部任务（状态 / 版本 / 关联流程），支持状态筛选、流程模板筛选、关键字搜索、
    新建任务（关联已发布流程）、取消进行中的任务、删除任务，点击卡片进入详情
-->
<template>
    <div class="view-inner">
        <PageHeader
            kicker="TASKS"
            title="任务"
            sub="跟踪需要分步骤完成的工作，例如问题排查；简单事项可以记在待办里"
            icon="task"
        >
            <button class="btn primary" :disabled="creating" @click="openCreate">
                <IconPlus />
                新建任务
            </button>
        </PageHeader>

        <!-- 筛选条：状态 + 流程模板 + 关键字 -->
        <section class="filter-bar">
            <div class="filter-item">
                <AppSelect
                    :model-value="filterStatus"
                    :options="statusOptions"
                    placeholder="全部状态"
                    @update:model-value="onStatusChange"
                    @change="load"
                />
            </div>
            <div class="filter-item flow-filter">
                <AppSelect
                    :model-value="filterFlowId"
                    :options="flowFilterOptions"
                    placeholder="全部流程"
                    @update:model-value="onFlowChange"
                    @change="load"
                />
            </div>
            <div class="search-wrap">
                <IconSearch class="search-icon" />
                <input
                    v-model="keyword"
                    class="field search-field"
                    type="text"
                    placeholder="搜索任务标题、描述或工作目录…"
                    @keydown.enter="load"
                />
            </div>
            <button v-if="hasTaskFilters" class="btn tiny ghost" @click="clearTaskFilters">
                清除筛选
            </button>
        </section>

        <!-- 任务卡片（过渡组：交错进场 + 删除/重排平滑） -->
        <TransitionGroup v-if="tasks.length" name="list" tag="section" class="task-list">
            <article
                v-for="(task, index) in tasks"
                :key="task.id"
                class="task-card card-hover"
                :style="{ '--item-delay': `${index * 60}ms` }"
                @click="open(task.id)"
            >
                <header class="task-card-head">
                    <h3 class="task-title">{{ task.title }}</h3>
                    <span
                        v-if="task.parent_task_id"
                        class="subtask-flag"
                        title="子任务（挂到主任务下）"
                    >
                        子任务
                    </span>
                    <span class="badge" :class="task.status">{{ statusLabel(task.status) }}</span>
                </header>
                <p class="task-desc" :class="{ 'is-empty': !task.description }">
                    {{ task.description || '（暂无描述）' }}
                </p>
                <div class="task-meta">
                    <span v-if="task.workdir" class="meta-chip workdir-chip">{{
                        task.workdir
                    }}</span>
                    <span class="meta-chip node-chip"
                        >当前：{{ task.current_node_name || '-' }}</span
                    >
                    <span class="meta-chip">#v{{ task.version_no }}</span>
                    <span class="meta-chip">流程：{{ task.flow_name }}</span>
                    <span class="meta-chip">{{ task.updated_at }}</span>
                </div>
                <footer class="task-actions" @click.stop>
                    <MoreActions>
                        <button
                            v-if="task.status === 'pending' || task.status === 'running'"
                            type="button"
                            class="popover-item"
                            @click="askCancel(task)"
                        >
                            <IconBan />
                            取消
                        </button>
                        <button
                            type="button"
                            class="popover-item is-danger"
                            @click="askDelete(task)"
                        >
                            <IconTrash />
                            删除
                        </button>
                    </MoreActions>
                </footer>
            </article>
        </TransitionGroup>

        <!-- 空状态：区分加载中、筛选无匹配和确实没有数据 -->
        <div v-else class="empty-wrap">
            <p v-if="loading" class="loading-hint">正在加载任务…</p>
            <EmptyState
                v-else-if="loaded && hasTaskFilters"
                rail
                title="没有匹配的任务"
                sub="换个关键词或清除筛选，查看全部任务。"
            />
            <EmptyState
                v-else-if="loaded"
                rail
                title="还没有任务"
                sub="新建任务后选择流程模板，按步骤记录进展和处理文件。"
            />
        </div>

        <!-- 新建任务弹窗 -->
        <Modal v-if="createModalOpen" title="新建任务" @close="createModalOpen = false">
            <form id="create-task-form" class="create-form" @submit.prevent="submitCreate">
                <label class="form-label" for="task-title">任务标题</label>
                <input
                    id="task-title"
                    v-model="createForm.title"
                    class="field"
                    maxlength="200"
                    placeholder="如：处理异常订单"
                    required
                    autofocus
                />
                <label class="form-label" for="task-desc">描述（可选）</label>
                <textarea
                    id="task-desc"
                    v-model="createForm.description"
                    class="field"
                    rows="2"
                    maxlength="2000"
                    placeholder="这条任务要做什么？"
                ></textarea>
                <label class="form-label" for="task-workdir">工作目录（默认任务标题）</label>
                <input
                    id="task-workdir"
                    v-model="createForm.workdir"
                    class="field field-mono"
                    maxlength="200"
                    placeholder="默认与任务标题一致，可自定义"
                    @input="workdirTouched = true"
                />
                <p class="form-hint-light">
                    相对文件管理根目录：目录 = 根目录 + 工作目录，创建任务时自动创建
                </p>
                <label class="form-label" for="task-flow">流程模板</label>
                <p v-if="flowLoading" class="form-hint-light">正在加载可用流程…</p>
                <AppSelect
                    v-else
                    id="task-flow"
                    :model-value="createForm.flowId"
                    :options="flowOptions"
                    :disabled="!availableFlows.length || Boolean(flowLoadError)"
                    placeholder="请选择已发布的流程模板"
                    @update:model-value="(v) => (createForm.flowId = v as number)"
                />
                <p v-if="flowLoadError" class="form-hint form-hint-error">
                    流程加载失败，请重试。
                    <button class="inline-link" type="button" @click="loadFlows">重试</button>
                </p>
                <p
                    v-else-if="!flowLoading && !availableFlows.length"
                    class="form-hint form-hint-error"
                >
                    {{
                        publishedFlows.length
                            ? '已发布的流程模板都已停用。请先启用模板，或创建并发布其他模板；你已填写的任务会保留。'
                            : '还没有已发布的流程模板。先设置工作步骤并发布，你已填写的任务会保留。'
                    }}
                    <button class="inline-link" type="button" @click="goToFlows">
                        去设置流程模板
                    </button>
                </p>
            </form>
            <template #footer>
                <button class="btn ghost" @click="createModalOpen = false">取消</button>
                <button
                    class="btn primary"
                    type="submit"
                    form="create-task-form"
                    :disabled="!canSubmitCreate || creating"
                >
                    {{ creating ? '创建中…' : '创建' }}
                </button>
            </template>
        </Modal>

        <Modal v-if="cancellingTask" title="取消任务" @close="closeCancel">
            <p class="confirm-text">
                确定取消「{{ cancellingTask.title }}」？取消后无法继续推进或回退。
            </p>
            <label v-if="cancellingTask.workdir" class="confirm-option">
                <input v-model="cancelRemoveWorkdir" type="checkbox" :disabled="cancelling" />
                <span>同时删除工作目录（{{ cancellingTask.workdir }}）</span>
            </label>
            <template #footer>
                <button class="btn ghost" :disabled="cancelling" @click="closeCancel">
                    继续保留
                </button>
                <button class="btn danger" :disabled="cancelling" @click="confirmCancel">
                    {{ cancelling ? '处理中…' : '确定取消任务' }}
                </button>
            </template>
        </Modal>

        <!-- 删除确认弹窗 -->
        <Modal v-if="deleting" title="删除任务" @close="deleting = null">
            <p class="confirm-text">
                确定删除任务「{{ deleting.title }}」？轨迹与执行日志将一并清除。
            </p>
            <label v-if="deleting.workdir" class="confirm-option">
                <input v-model="deleteRemoveWorkdir" type="checkbox" />
                <span>同时删除工作目录（{{ deleting.workdir }}）</span>
            </label>
            <template #footer>
                <button class="btn ghost" @click="deleting = null">取消</button>
                <button class="btn danger" @click="confirmDelete">删除</button>
            </template>
        </Modal>

        <!-- 回到顶部浮动按钮：内容出现滚动条并滚下一段距离后显示 -->
        <ScrollTopButton />
    </div>
</template>

<script setup lang="ts">
/**
 * 任务列表视图
 */

import { computed, onActivated, onUnmounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { FlowSummary, Task, TaskStatus } from '@shared/types'
import { IconBan, IconPlus, IconSearch, IconTrash } from '../components/icons'
import AppSelect from '../components/AppSelect.vue'
import type { AppSelectOption } from '../components/AppSelect.vue'
import Modal from '../components/Modal.vue'
import PageHeader from '../components/PageHeader.vue'
import MoreActions from '../components/MoreActions.vue'
import EmptyState from '../components/EmptyState.vue'
import ScrollTopButton from '../components/ScrollTopButton.vue'
import { desktopApi } from '../api'
import { callApi } from '../utils/api-call'
import { TASK_STATUS_LABELS } from '../utils/flow-meta'
import { showToast } from '../components/toast'

/** 路由实例（无流程时跳转流程定义页） */
const route = useRoute()
const router = useRouter()
/** 防止同一查询参数在页面激活期间重复打开弹窗 */
let createQueryHandled = false

/** 任务列表 */
const tasks = ref<Task[]>([])
/** 流程列表（新建任务选流程用） */
const flows = ref<FlowSummary[]>([])
/** 状态筛选值（空串表示全部，默认展示全部任务） */
const filterStatus = ref<TaskStatus | ''>('')
/** 流程模板筛选值（空串表示全部） */
const filterFlowId = ref<number | ''>('')
/** 关键字搜索词 */
const keyword = ref('')
/** 加载中标记 */
const loading = ref(false)
/** 首次加载完成标记 */
const loaded = ref(false)
/** 新建弹窗开关 */
const createModalOpen = ref(false)
/** 新建任务请求进行中，防止重复提交 */
const creating = ref(false)
/** 新建任务流程加载状态 */
const flowLoading = ref(false)
/** 新建任务流程加载错误 */
const flowLoadError = ref(false)
/** 流程加载请求，避免页面激活与弹窗打开并发请求 */
let flowLoadPromise: Promise<void> | null = null
/** 待删除任务（非空时展示确认弹窗） */
const deleting = ref<Task | null>(null)
/** 删除确认弹窗：是否同时删除工作目录 */
const deleteRemoveWorkdir = ref(false)
/** 待确认取消的任务。 */
const cancellingTask = ref<Task | null>(null)
/** 取消时是否删除任务目录。 */
const cancelRemoveWorkdir = ref(false)
/** 取消请求是否正在提交。 */
const cancelling = ref(false)
/** 新建任务表单 */
const createForm = reactive({ title: '', description: '', flowId: 0, workdir: '' })
/** 工作目录是否被用户手动编辑过（手动后不再跟随任务标题） */
const workdirTouched = ref(false)
/** 关键字防抖定时器 */
let keywordTimer: ReturnType<typeof setTimeout> | null = null

/** 状态筛选选项（首项「全部状态」） */
const statusOptions = computed<AppSelectOption[]>(() => [
    { label: '全部状态', value: '' },
    ...(Object.entries(TASK_STATUS_LABELS) as Array<[TaskStatus, string]>).map(
        ([status, label]) => ({
            label,
            value: status
        })
    )
])

/** 已发布流程（latest_version_no > 0 才可选） */
const publishedFlows = computed(() => flows.value.filter((flow) => flow.latest_version_no > 0))
/** 已发布且可用于新任务的流程模板。 */
const availableFlows = computed(() => publishedFlows.value.filter((flow) => flow.enabled))

/** 流程模板筛选选项（仅已发布流程，首项「全部流程」） */
const flowFilterOptions = computed<AppSelectOption[]>(() => [
    { label: '全部流程', value: '' },
    ...publishedFlows.value.map((flow) => ({
        label: `${flow.name} · v${flow.latest_version_no}`,
        value: flow.id
    }))
])

/** 关联流程下拉选项（标签带最新版本号，提示任务将关联的版本） */
const flowOptions = computed<AppSelectOption[]>(() =>
    publishedFlows.value.map((flow) => ({
        label: `${flow.name} · v${flow.latest_version_no}${flow.enabled ? '' : ' · 已停用'}`,
        value: flow.id,
        disabled: !flow.enabled
    }))
)

/** 是否有任务筛选条件 */
const hasTaskFilters = computed(() =>
    Boolean(filterStatus.value || filterFlowId.value || keyword.value.trim())
)
/** 是否允许提交新建任务（标题与已发布流程均需就绪） */
const canSubmitCreate = computed(
    () =>
        !!createForm.title.trim() &&
        availableFlows.value.some((flow) => flow.id === createForm.flowId) &&
        !flowLoading.value &&
        !flowLoadError.value
)

/** 打开任务详情事件 */
const emit = defineEmits<{ open: [taskId: number] }>()

/**
 * 加载任务列表（携带当前筛选与关键字）
 */
async function load(): Promise<void> {
    const params: { status?: TaskStatus; keyword?: string; flowId?: number } = {}
    if (filterStatus.value) {
        params.status = filterStatus.value
    }
    if (filterFlowId.value) {
        params.flowId = filterFlowId.value
    }
    const kw = keyword.value.trim()
    if (kw) {
        params.keyword = kw
    }
    loading.value = true
    const data = await callApi(() => desktopApi.task.list(params), '加载任务失败')
    loading.value = false
    loaded.value = true
    if (data) {
        tasks.value = data
    }
}

/**
 * 加载可用流程（新建任务选流程用）
 */
async function loadFlows(): Promise<void> {
    if (flowLoadPromise) return flowLoadPromise
    flowLoading.value = true
    flowLoadError.value = false
    flowLoadPromise = (async () => {
        const data = await callApi(() => desktopApi.flow.list(), '加载流程失败')
        if (data) {
            flows.value = data
        } else {
            flowLoadError.value = true
        }
    })().finally(() => {
        flowLoading.value = false
        flowLoadPromise = null
    })
    return flowLoadPromise
}

/**
 * 状态筛选变化
 *
 * @param value 选中值
 */
function onStatusChange(value: string | number): void {
    filterStatus.value = value as TaskStatus | ''
}

/**
 * 流程模板筛选变化
 *
 * @param value 选中值
 */
function onFlowChange(value: string | number): void {
    filterFlowId.value = typeof value === 'number' ? value : ''
}

/** 清除任务列表筛选条件并重新加载 */
function clearTaskFilters(): void {
    filterStatus.value = ''
    filterFlowId.value = ''
    keyword.value = ''
    void load()
}

/**
 * 打开任务详情
 *
 * @param taskId 任务 ID
 */
function open(taskId: number): void {
    emit('open', taskId)
}

/**
 * 保留任务草稿并进入流程模板，发布后可继续创建任务。
 * @author xiangwei
 */
function goToFlows(): void {
    createModalOpen.value = false
    void router.push({ path: '/flows', query: { returnTo: 'task' } })
}

/**
 * 打开新建任务弹窗并刷新流程列表
 * 默认关联第一个已发布流程，工作目录联动任务标题
 */
async function openCreate(): Promise<void> {
    createModalOpen.value = true
    await loadFlows()
    if (!createModalOpen.value) return
    if (!availableFlows.value.some((flow) => flow.id === createForm.flowId)) {
        createForm.flowId = availableFlows.value[0]?.id ?? 0
    }
    if (!workdirTouched.value) createForm.workdir = createForm.title.trim()
}

/**
 * 提交新建任务（工作目录默认与任务标题一致，可自定义覆盖）
 */
async function submitCreate(): Promise<void> {
    if (creating.value) return
    const title = createForm.title.trim()
    if (!title || !createForm.flowId || flowLoading.value || flowLoadError.value) return
    creating.value = true
    const created = await callApi(
        () =>
            desktopApi.task.create({
                title,
                description: createForm.description.trim() || undefined,
                flow_id: createForm.flowId,
                workdir: createForm.workdir.trim() || undefined
            }),
        '创建任务失败'
    )
    creating.value = false
    if (created) {
        showToast(`任务「${created.title}」已创建`, 'success')
        createModalOpen.value = false
        createForm.title = ''
        createForm.description = ''
        createForm.flowId = 0
        createForm.workdir = ''
        workdirTouched.value = false
        await load()
        emit('open', created.id)
    }
}

/**
 * 弹出删除确认
 *
 * @param task 待删除任务
 */
function askDelete(task: Task): void {
    deleting.value = task
    deleteRemoveWorkdir.value = false
}

/**
 * 确认删除任务（勾选时一并删除工作目录）
 */
async function confirmDelete(): Promise<void> {
    const task = deleting.value
    if (!task) return
    const ok = await callApi(
        () => desktopApi.task.delete(task.id, { removeWorkdir: deleteRemoveWorkdir.value }),
        '删除任务失败'
    )
    if (ok) {
        showToast(`任务「${task.title}」已删除`, 'success')
        deleting.value = null
        await load()
    }
}

/**
 * 展示取消任务确认，并重置删除目录选项。
 *
 * @param task 待取消任务
 * @author xiangwei
 */
function askCancel(task: Task): void {
    cancellingTask.value = task
    cancelRemoveWorkdir.value = false
}

/**
 * 关闭取消确认，已提交的请求继续处理。
 * @author xiangwei
 */
function closeCancel(): void {
    cancellingTask.value = null
}

/**
 * 确认取消任务，按明确选择处理工作目录。
 * @author xiangwei
 */
async function confirmCancel(): Promise<void> {
    const task = cancellingTask.value
    if (!task || cancelling.value) return
    cancelling.value = true
    const cancelled = await callApi(
        () => desktopApi.task.cancel(task.id, { removeWorkdir: cancelRemoveWorkdir.value }),
        '取消任务失败'
    )
    cancelling.value = false
    if (cancelled) {
        showToast(`任务「${cancelled.title}」已取消`, 'success')
        cancellingTask.value = null
        await load()
    }
}

/**
 * 任务状态中文标签
 *
 * @param status 状态
 * @returns 中文标签
 */
function statusLabel(status: TaskStatus): string {
    return TASK_STATUS_LABELS[status]
}

/** 处理首页传入的 create=1，直接打开新建任务弹窗 */
async function handleCreateQuery(): Promise<void> {
    if (route.path !== '/tasks' || route.query.create !== '1' || createQueryHandled) return
    createQueryHandled = true
    const requestedFlow = Number(route.query.flow)
    await openCreate()
    if (route.path === '/tasks' && route.query.create === '1') {
        if (Number.isSafeInteger(requestedFlow) && requestedFlow > 0 && createModalOpen.value) {
            const flow = publishedFlows.value.find(
                (item) => item.id === requestedFlow && item.enabled
            )
            createForm.flowId = flow?.id ?? 0
            if (!flow && !flowLoadError.value) showToast('所选流程已不可用，请重新选择', 'info')
        }
        await router.replace({ path: '/tasks', query: {} })
    }
}

// 页面挂载与每次切回页签时刷新列表与流程选项（缓存筛选位置，数据保持最新）
onActivated(() => {
    void load()
    void loadFlows()
    void handleCreateQuery()
})

// 页面已激活时收到查询参数，也直接打开弹窗
watch(
    () => route.query.create,
    (value) => {
        if (value === '1') {
            void handleCreateQuery()
        } else {
            createQueryHandled = false
        }
    }
)

onUnmounted(() => {
    if (keywordTimer) {
        clearTimeout(keywordTimer)
    }
})

// 关键字变化（防抖）后重新加载列表
watch(keyword, () => {
    if (keywordTimer) {
        clearTimeout(keywordTimer)
    }
    keywordTimer = setTimeout(() => {
        void load()
    }, 300)
})

// 任务标题变化时工作目录自动跟随（用户手动编辑过则不再跟随）
watch(
    () => createForm.title,
    (title) => {
        if (!workdirTouched.value) {
            createForm.workdir = title.trim()
        }
    }
)
</script>

<style scoped>
/* ---------- 筛选条 ---------- */
.filter-bar {
    display: flex;
    align-items: center;
    gap: 10px;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    padding: 14px;
    margin-bottom: 16px;
}

.filter-item {
    width: 160px;
    flex-shrink: 0;
}

/* 流程模板筛选（名称较长，稍宽） */
.flow-filter {
    width: 220px;
}

.search-wrap {
    position: relative;
    flex: 1;
    min-width: 0;
}

.search-icon {
    position: absolute;
    left: 10px;
    top: 50%;
    transform: translateY(-50%);
    width: 16px;
    height: 16px;
    color: var(--ink-faint);
    pointer-events: none;
}

.search-field {
    padding-left: 32px;
}

/* ---------- 任务卡片列表 ---------- */
.task-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.task-card {
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--card);
    padding: 14px 16px;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
        'head actions'
        'desc actions'
        'meta actions';
    align-items: center;
    gap: 3px 16px;
    cursor: pointer;
}

.task-card-head {
    grid-area: head;
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
}

/* 子任务标识 */
.subtask-flag {
    font-size: 11px;
    font-weight: 500;
    color: var(--accent);
    background: var(--accent-soft);
    border-radius: 999px;
    padding: 2px 9px;
    flex-shrink: 0;
}

.task-title {
    font-size: 14px;
    font-weight: 600;
    margin: 0;
    word-break: break-word;
}

.task-desc {
    grid-area: desc;
    font-size: 12px;
    color: var(--ink-soft);
    margin: 0;
    line-height: 1.5;
    /* 保留描述中的换行（输入时的多行排版原样显示） */
    white-space: pre-wrap;
    word-break: break-word;
}

.task-desc.is-empty {
    color: var(--ink-faint);
}

.task-meta {
    grid-area: meta;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 2px;
}

.meta-chip {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-faint);
    border: 1px solid var(--line);
    border-radius: 999px;
    background: var(--chip-bg);
    padding: 1px 8px;
}

/* 当前节点 chip（列表重点信息） */
.node-chip {
    color: var(--accent);
    border-color: var(--accent);
    background: var(--accent-soft);
}

/* 工作目录 chip（等宽字体，目录名较长时允许横向裁剪） */
.workdir-chip {
    font-family: var(--font-mono);
    color: var(--ink-soft);
    max-width: 260px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

/* 操作入口保持可见，低频操作放在展开菜单中。 */
.task-actions {
    grid-area: actions;
    display: flex;
    align-items: center;
    gap: 6px;
}

/* ---------- 状态徽章语义（复用全局 .badge 药丸底 + 状态点，无描边） ---------- */
.badge.pending {
    color: var(--ink-faint);
    background: var(--chip-bg);
}

.badge.completed {
    color: var(--status-success);
    background: var(--success-tint);
}

.badge.cancelled {
    color: var(--danger);
    background: var(--danger-tint);
}

/* ---------- 加载 / 空状态 ---------- */
.loading-hint {
    text-align: center;
    font-size: 12px;
    color: var(--ink-faint);
    padding: 40px 0;
}

/* ---------- 新建表单 ---------- */
.create-form {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.form-label {
    font-size: 12px;
    font-weight: 500;
    color: var(--ink-soft);
    margin-top: 4px;
}

.form-hint {
    font-size: 11px;
    color: var(--danger);
    margin: 2px 0 0;
}

.form-hint-light {
    font-size: 11px;
    color: var(--ink-faint);
    margin: 2px 0 0;
}

.form-hint-error {
    line-height: 1.6;
}

.inline-link {
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--accent);
    font: inherit;
    cursor: pointer;
    text-decoration: underline;
    text-underline-offset: 2px;
}

/* 工作目录输入框：等宽字体，便于识别路径 */
.field-mono {
    font-family: var(--font-mono);
}

/* 删除确认弹窗：勾选行（目录名等宽字体） */
.confirm-option {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 12px;
    font-size: 12px;
    color: var(--ink);
    cursor: pointer;
}

.confirm-option input {
    accent-color: var(--accent);
}

.confirm-option span {
    font-family: var(--font-mono);
}

.confirm-text {
    margin: 0;
    font-size: 13px;
    line-height: 1.7;
    color: var(--ink-soft);
}
</style>
