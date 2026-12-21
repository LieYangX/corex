<!--
    待办视图
    独立轻量个人清单：新建 / 编辑 / 删除、完成勾选（记录完成时间）、
    优先级（高 / 中 / 低）与截止日期（逾期红色标记），
    支持按状态筛选与关键字搜索，列表按未完成优先 + 优先级 + 截止日期排序。
-->
<template>
    <div class="view-inner">
        <PageHeader
            kicker="TODOS"
            title="待办"
            sub="记下要做的小事，完成就勾掉；需要分步骤跟踪的工作可以建任务"
            icon="todo"
        >
            <button class="btn primary" @click="openCreate">
                <IconPlus />
                新建待办
            </button>
        </PageHeader>

        <!-- 筛选条：状态 + 关键字 -->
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
            <div class="search-wrap">
                <IconSearch class="search-icon" />
                <input
                    v-model="keyword"
                    class="field search-field"
                    type="text"
                    placeholder="搜索待办标题…"
                    @keydown.enter="load"
                />
            </div>
            <button v-if="hasFilters" class="btn tiny ghost" @click="clearFilters">清除筛选</button>
        </section>

        <!-- 待办卡片（过渡组：交错进场 + 删除/重排平滑） -->
        <TransitionGroup v-if="todos.length" name="list" tag="section" class="todo-list">
            <article
                v-for="(todo, index) in todos"
                :key="todo.id"
                class="todo-card card-hover"
                :class="{ 'is-done': todo.status === 'done' }"
                :style="{ '--item-delay': `${index * 60}ms` }"
            >
                <button
                    class="todo-check"
                    :title="todo.status === 'done' ? '标记为未完成' : '标记为已完成'"
                    :aria-label="todo.status === 'done' ? '标记为未完成' : '标记为已完成'"
                    @click="toggleDone(todo)"
                >
                    <IconCheckCircle v-if="todo.status === 'done'" class="check-icon is-done" />
                    <IconCircleOutline v-else class="check-icon" />
                </button>
                <div class="todo-main" @click="openEdit(todo)">
                    <div class="todo-title-row">
                        <span class="todo-title">{{ todo.title }}</span>
                        <span class="badge" :class="todo.status">{{
                            statusLabel(todo.status)
                        }}</span>
                    </div>
                    <p v-if="todo.description" class="todo-desc">{{ todo.description }}</p>
                    <div class="todo-meta">
                        <span class="priority-chip" :class="`is-${todo.priority}`"
                            >{{ priorityLabel(todo.priority) }}优先级</span
                        >
                        <span
                            v-if="todo.due_date"
                            class="due-chip"
                            :class="{ 'is-overdue': isOverdue(todo) }"
                        >
                            {{ dueText(todo) }}
                        </span>
                    </div>
                </div>
                <footer class="todo-actions" @click.stop>
                    <MoreActions>
                        <button
                            type="button"
                            class="popover-item is-danger"
                            @click="askDelete(todo)"
                        >
                            <IconTrash />
                            删除
                        </button>
                    </MoreActions>
                </footer>
            </article>
        </TransitionGroup>

        <!-- 空状态 -->
        <div v-else class="empty-wrap">
            <p v-if="loading" class="loading-hint">加载中…</p>
            <EmptyState
                v-else-if="loaded && hasFilters"
                rail
                title="没有匹配的待办"
                sub="当前状态或关键词下没有结果，清除筛选可查看全部待办。"
            />
            <EmptyState
                v-else-if="loaded"
                rail
                title="还没有待办"
                sub="点「新建待办」，把要做的事记下来。"
            />
            <button
                v-if="loaded && !loading && !hasFilters"
                class="btn primary"
                @click="openCreate"
            >
                <IconPlus />
                新建待办
            </button>
        </div>

        <!-- 新建 / 编辑待办弹窗 -->
        <Modal v-if="formOpen" :title="editingId ? '编辑待办' : '新建待办'" @close="closeForm">
            <form id="todo-form" class="create-form" @submit.prevent="submitForm">
                <label class="form-label" for="todo-title">标题</label>
                <input
                    id="todo-title"
                    v-model="form.title"
                    class="field"
                    maxlength="120"
                    placeholder="要做什么？"
                    required
                    autofocus
                />
                <label class="form-label" for="todo-desc">描述（可选）</label>
                <textarea
                    id="todo-desc"
                    v-model="form.description"
                    class="field"
                    rows="2"
                    maxlength="1000"
                    placeholder="补充说明…"
                ></textarea>
                <label class="form-label" for="todo-priority">优先级与截止日期</label>
                <div class="form-row">
                    <div class="form-row-item">
                        <AppSelect
                            id="todo-priority"
                            :model-value="form.priority"
                            :options="priorityOptions"
                            aria-label="优先级"
                            @update:model-value="(v) => (form.priority = v as TodoPriority)"
                        />
                    </div>
                    <div class="form-row-date">
                        <AppDatePicker
                            v-model="form.due_date"
                            placeholder="截止日期"
                            aria-label="截止日期"
                        />
                    </div>
                </div>
            </form>
            <template #footer>
                <button class="btn ghost" @click="closeForm">取消</button>
                <button
                    class="btn primary"
                    type="submit"
                    form="todo-form"
                    :disabled="!form.title.trim()"
                >
                    确定
                </button>
            </template>
        </Modal>

        <!-- 删除确认弹窗 -->
        <Modal v-if="deleting" title="删除待办" @close="deleting = null">
            <p class="confirm-text">确定删除待办「{{ deleting.title }}」？</p>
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
 * 待办视图：独立轻量个人清单
 */
import { computed, onActivated, onUnmounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { Todo, TodoPriority, TodoStatus } from '@shared/types'
import {
    IconCheckCircle,
    IconCircleOutline,
    IconPlus,
    IconSearch,
    IconTrash
} from '../components/icons'
import AppSelect from '../components/AppSelect.vue'
import type { AppSelectOption } from '../components/AppSelect.vue'
import AppDatePicker from '../components/AppDatePicker.vue'
import Modal from '../components/Modal.vue'
import PageHeader from '../components/PageHeader.vue'
import MoreActions from '../components/MoreActions.vue'
import EmptyState from '../components/EmptyState.vue'
import ScrollTopButton from '../components/ScrollTopButton.vue'
import { desktopApi } from '../api'
import { callApi } from '../utils/api-call'
import { isTodoOverdue, TODO_PRIORITY_LABELS, TODO_STATUS_LABELS, today } from '../utils/todo-meta'
import { showToast } from '../components/toast'

const route = useRoute()
const router = useRouter()

/** 待办列表 */
const todos = ref<Todo[]>([])
/** 状态筛选值（空串表示全部，默认只查未完成） */
const filterStatus = ref<TodoStatus | ''>('pending')
/** 关键字搜索词 */
const keyword = ref('')
/** 加载中标记 */
const loading = ref(false)
/** 首次加载完成标记 */
const loaded = ref(false)
/** 新建 / 编辑弹窗开关 */
const formOpen = ref(false)
/** 正在编辑的待办 ID（0 表示新建） */
const editingId = ref(0)
/** 待删除待办（非空时展示确认弹窗） */
const deleting = ref<Todo | null>(null)
/** 待办表单 */
const form = reactive({
    title: '',
    description: '',
    priority: 'medium' as TodoPriority,
    due_date: null as string | null
})
/** 关键字防抖定时器 */
let keywordTimer: ReturnType<typeof setTimeout> | null = null
/** 当前列表是否应用了状态或关键词筛选。 */
const hasFilters = computed(() => Boolean(filterStatus.value || keyword.value.trim()))

/** 状态筛选选项（首项「全部状态」） */
const statusOptions = computed<AppSelectOption[]>(() => [
    { label: '全部状态', value: '' },
    ...(Object.entries(TODO_STATUS_LABELS) as Array<[TodoStatus, string]>).map(
        ([status, label]) => ({
            label,
            value: status
        })
    )
])

/** 优先级选项 */
const priorityOptions: AppSelectOption[] = [
    { label: '高优先级', value: 'high' },
    { label: '中优先级', value: 'medium' },
    { label: '低优先级', value: 'low' }
]

/**
 * 加载待办列表（携带当前筛选与关键字）
 */
async function load(): Promise<void> {
    const params: { status?: TodoStatus; keyword?: string } = {}
    if (filterStatus.value) {
        params.status = filterStatus.value
    }
    const kw = keyword.value.trim()
    if (kw) {
        params.keyword = kw
    }
    loading.value = true
    const data = await callApi(() => desktopApi.todo.list(params), '加载待办失败')
    loading.value = false
    loaded.value = true
    if (data) {
        todos.value = data
    }
}

/**
 * 状态筛选变化
 *
 * @param value 选中值
 */
function onStatusChange(value: string | number): void {
    filterStatus.value = value as TodoStatus | ''
}

/**
 * 清除筛选并展示全部待办。
 * @author xiangwei
 */
function clearFilters(): void {
    filterStatus.value = ''
    keyword.value = ''
    void load()
}

/**
 * 打开新建弹窗（重置表单，截止日期默认今天）
 */
function openCreate(): void {
    editingId.value = 0
    form.title = ''
    form.description = ''
    form.priority = 'medium'
    form.due_date = today()
    formOpen.value = true
}

/**
 * 打开编辑弹窗（回填表单）
 *
 * @param todo 待编辑的待办
 */
function openEdit(todo: Todo): void {
    editingId.value = todo.id
    form.title = todo.title
    form.description = todo.description
    form.priority = todo.priority
    form.due_date = todo.due_date
    formOpen.value = true
}

/**
 * 关闭待办弹窗
 */
function closeForm(): void {
    formOpen.value = false
    editingId.value = 0
}

/**
 * 提交新建 / 编辑表单
 */
async function submitForm(): Promise<void> {
    const title = form.title.trim()
    if (!title) return
    const description = form.description.trim() || undefined
    const dueDate = form.due_date || null
    if (editingId.value) {
        const updated = await callApi(
            () =>
                desktopApi.todo.update(editingId.value, {
                    title,
                    description,
                    priority: form.priority,
                    due_date: dueDate
                }),
            '保存待办失败'
        )
        if (updated) {
            showToast('待办已保存', 'success')
        }
    } else {
        const created = await callApi(
            () =>
                desktopApi.todo.create({
                    title,
                    description,
                    priority: form.priority,
                    due_date: dueDate
                }),
            '创建待办失败'
        )
        if (created) {
            showToast(`待办「${created.title}」已创建`, 'success')
        }
    }
    closeForm()
    await load()
}

/**
 * 勾选切换待办完成状态（完成记录时间，取消完成清空）
 *
 * @param todo 待办
 */
async function toggleDone(todo: Todo): Promise<void> {
    const next: TodoStatus = todo.status === 'done' ? 'pending' : 'done'
    const updated = await callApi(
        () => desktopApi.todo.update(todo.id, { status: next }),
        '更新待办失败'
    )
    if (updated) {
        await load()
    }
}

/**
 * 弹出删除确认
 *
 * @param todo 待删除待办
 */
function askDelete(todo: Todo): void {
    deleting.value = todo
}

/**
 * 确认删除待办
 */
async function confirmDelete(): Promise<void> {
    const todo = deleting.value
    if (!todo) return
    const ok = await callApi(() => desktopApi.todo.delete(todo.id), '删除待办失败')
    if (ok) {
        showToast(`待办「${todo.title}」已删除`, 'success')
        deleting.value = null
        await load()
    }
}

/**
 * 待办状态中文标签
 *
 * @param status 状态
 * @returns 中文标签
 */
function statusLabel(status: TodoStatus): string {
    return TODO_STATUS_LABELS[status]
}

/**
 * 待办优先级中文标签
 *
 * @param priority 优先级
 * @returns 中文标签
 */
function priorityLabel(priority: TodoPriority): string {
    return TODO_PRIORITY_LABELS[priority]
}

/**
 * 截止日期展示文本（逾期时加「已逾期」前缀）
 *
 * @param todo 待办
 * @returns 展示文本
 */
function dueText(todo: Todo): string {
    if (!todo.due_date) return ''
    return isOverdue(todo) ? `已逾期 ${todo.due_date}` : `截止 ${todo.due_date}`
}

/**
 * 是否已逾期（未完成且截止日期早于今天）
 *
 * @param todo 待办
 * @returns 是否已逾期
 */
function isOverdue(todo: Todo): boolean {
    return isTodoOverdue(todo)
}

// 页面挂载与每次切回页签时刷新列表（缓存筛选位置，数据保持最新）
onActivated(() => {
    void load()
    handleCreateRequest()
})

/** 从全局快捷操作打开新建表单，不重置正在填写的内容。 */
function handleCreateRequest(): void {
    if (route.path !== '/todos' || route.query.create !== '1') return
    void router.replace('/todos')
    if (!formOpen.value) openCreate()
}

watch(() => route.query.create, handleCreateRequest)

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
    padding: 14px 16px;
    margin-bottom: 16px;
}

.filter-item {
    width: 160px;
    flex-shrink: 0;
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

/* ---------- 待办卡片列表 ---------- */
.todo-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.todo-card {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--card);
    padding: 14px 16px;
}

/* 完成勾选按钮 */
.todo-check {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    padding: 0;
    margin-top: 1px;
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

/* 已完成：实心勾为绿色（语义色），未完成圆环用强调色弱化 */
.check-icon.is-done {
    color: var(--status-success);
}

/* ---------- 待办主体 ---------- */
.todo-main {
    flex: 1;
    min-width: 0;
    cursor: pointer;
}

.todo-title-row {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
}

.todo-title {
    font-size: 13px;
    font-weight: 500;
    color: var(--ink);
    word-break: break-word;
}

/* 已完成：标题删除线 + 淡色 */
.todo-card.is-done .todo-title {
    text-decoration: line-through;
    color: var(--ink-faint);
}

.todo-desc {
    font-size: 12px;
    color: var(--ink-soft);
    margin: 2px 0 0;
    line-height: 1.5;
    word-break: break-word;
}

.todo-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 6px;
}

/* 优先级徽章：药丸小芯片（无描边，高=红 / 中=琥珀 / 低=灰） */
.priority-chip {
    font-family: var(--font-sans);
    font-size: 11px;
    font-weight: 600;
    border-radius: 999px;
    padding: 2px 9px;
    background: var(--chip-bg);
    color: var(--ink-soft);
}

.priority-chip.is-high {
    color: var(--danger);
    background: var(--danger-tint);
}

.priority-chip.is-medium {
    color: var(--status-running);
    background: var(--running-tint);
}

.priority-chip.is-low {
    color: var(--ink-soft);
}

/* 截止日期 chip：药丸、等宽数字，逾期红色 */
.due-chip {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-soft);
    border-radius: 999px;
    background: var(--chip-bg);
    padding: 2px 9px;
}

.due-chip.is-overdue {
    color: var(--danger);
    background: var(--danger-tint);
}

/* 管理操作的入口保持可见。 */
.todo-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
}

/* ---------- 状态徽章语义（无描边药丸，状态点跟随文字色） ---------- */
.badge.pending {
    color: var(--ink-soft);
}

.badge.done {
    color: var(--status-success);
    background: var(--success-tint);
}

/* ---------- 加载 / 空状态 ---------- */
.loading-hint {
    text-align: center;
    font-size: 12px;
    color: var(--ink-faint);
    padding: 40px 0;
}

.empty-wrap {
    min-height: 120px;
    display: flex;
    flex-direction: column;
    align-items: center;
}

.empty-wrap :deep(.empty-state) {
    padding: 46px 20px 22px;
}

.empty-wrap > .btn {
    margin-bottom: 20px;
}

/* ---------- 待办表单 ---------- */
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

.form-row {
    display: flex;
    align-items: center;
    gap: 10px;
}

.form-row-item {
    width: 140px;
    flex-shrink: 0;
}

.form-row-date {
    flex: 1;
    min-width: 0;
}

.confirm-text {
    margin: 0;
    font-size: 13px;
    line-height: 1.7;
    color: var(--ink-soft);
}
</style>
