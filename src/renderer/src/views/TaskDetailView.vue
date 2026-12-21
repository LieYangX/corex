<!--
    任务详情视图
    展示任务信息 + 流程信息 + 节点轨迹游标（推进/回退）+ 操作按钮（含非必填备注）
    + 轨迹时间线 + 插件执行日志（可折叠），支持推进/回退/取消
-->
<template>
    <div class="view-inner">
        <!-- 页头：任务标题 + 状态徽章 -->
        <PageHeader
            kicker="TASK DETAIL"
            :title="task?.title ?? '任务详情'"
            :sub="task ? `#${task.id}` : ''"
            icon="task-detail"
        >
            <template #leading>
                <button class="btn ghost back-btn" @click="emit('back')">
                    <IconArrowLeft />
                    返回
                </button>
            </template>
            <span v-if="task" class="badge" :class="badgeClass(task.status)">
                {{ statusLabel(task.status) }}
            </span>
            <button v-if="task" class="btn tiny ghost" @click="openEdit">
                <IconPencil />
                编辑
            </button>
            <button v-if="task" class="btn tiny" @click="openCreateSubtask">
                <IconPlus />
                新建子任务
            </button>
            <button v-if="task" class="btn tiny ghost" @click="openTaskMemories">
                查看任务记忆
            </button>
            <button v-if="task" class="btn tiny ghost" @click="briefMode = 'context'">
                复制任务上下文
            </button>
            <button
                v-if="task?.status === 'completed'"
                class="btn tiny primary"
                @click="briefMode = 'handoff'"
            >
                任务交接
            </button>
            <button
                v-if="task?.workdir"
                class="btn tiny ghost"
                :title="
                    task?.status === 'completed'
                        ? '打开任务工作目录查看成果'
                        : '在工作空间中打开任务目录，查看和编辑文件'
                "
                @click="openWorkdir(task.workdir)"
            >
                <IconFolderOpen />
                {{ task.status === 'completed' ? '查看成果' : '打开任务文件' }}
            </button>
            <button
                v-if="task && (task.status === 'pending' || task.status === 'running')"
                class="btn tiny danger"
                @click="openCancelConfirm"
            >
                <IconBan />
                取消任务
            </button>
        </PageHeader>

        <!-- 加载中 -->
        <div v-if="!detail" class="detail-loading">加载中…</div>

        <template v-else>
            <!-- 当前步骤与主要操作：放在详情前部，先告诉用户下一步会发生什么 -->
            <section v-if="nodes.length" class="card step-card step-card-priority">
                <div class="step-summary">
                    <div>
                        <span class="step-summary-label">当前步骤</span>
                        <strong class="step-summary-name">{{ currentNodeName }}</strong>
                    </div>
                    <div class="step-summary-target">
                        <span class="step-summary-label">下一步</span>
                        <span>{{ nextNode ? nodeLabel(nextNode) : '流程已结束' }}</span>
                    </div>
                </div>
                <div class="node-stepper">
                    <template v-for="(node, idx) in nodes" :key="node.index">
                        <div class="step-block" :class="'is-' + node.state">
                            <span class="step-dot"></span>
                            <span class="step-name">{{ nodeLabel(node) }}</span>
                            <span v-if="node.state === 'current'" class="step-tag">当前</span>
                        </div>
                        <span v-if="idx < nodes.length - 1" class="step-link"></span>
                    </template>
                </div>
                <div class="move-controls">
                    <button
                        class="btn primary"
                        :disabled="!canAdvance || moving"
                        @click="openMove('advance')"
                    >
                        <IconArrowRight />
                        {{ canAdvance ? `推进到「${nodeLabel(nextNode)}」` : '已到最后一步' }}
                    </button>
                    <button
                        class="btn ghost"
                        :disabled="!canRetreat || moving"
                        @click="openMove('retreat')"
                    >
                        <IconArrowLeft />
                        {{ canRetreat ? `回退到上一步` : '无法回退' }}
                    </button>
                </div>
            </section>

            <!-- 任务信息 + 流程信息 -->
            <section class="card-grid">
                <div class="card">
                    <h3 class="card-title">任务信息</h3>
                    <div class="info-desc">
                        <span class="info-label">描述</span>
                        <p class="info-desc-text" :class="{ 'is-empty': !detail.task.description }">
                            {{ detail.task.description || '（暂无描述）' }}
                        </p>
                    </div>
                    <div class="info-row">
                        <span class="info-label">创建时间</span>
                        <span class="info-value">{{ detail.task.created_at }}</span>
                    </div>
                    <div class="info-row">
                        <span class="info-label">更新时间</span>
                        <span class="info-value">{{ detail.task.updated_at }}</span>
                    </div>
                    <div v-if="detail.task.completed_at" class="info-row">
                        <span class="info-label">完成时间</span>
                        <span class="info-value">{{ detail.task.completed_at }}</span>
                    </div>
                    <div v-if="task?.workdir" class="info-row workdir-row">
                        <span class="info-label">工作目录</span>
                        <span class="info-value workdir-list">
                            <button
                                class="workdir-link"
                                :title="`在工作空间中打开 ${task.workdir}`"
                                @click="openWorkdir(task.workdir)"
                            >
                                {{ task.workdir }}
                            </button>
                        </span>
                    </div>
                </div>

                <div class="card">
                    <h3 class="card-title">使用的流程模板</h3>
                    <div class="info-row">
                        <span class="info-label">流程</span>
                        <span class="info-value">{{ detail.task.flow_name }}</span>
                    </div>
                    <div class="info-row">
                        <span class="info-label">运行版本</span>
                        <span class="info-value">v{{ detail.task.version_no }}</span>
                    </div>
                    <div class="info-row">
                        <span class="info-label">当前步骤</span>
                        <span class="info-value">{{ currentNodeName }}</span>
                    </div>
                    <div v-if="versionNotice" class="version-notice">
                        <span>{{ versionNotice }}</span>
                        <button
                            v-if="canUpgrade"
                            class="btn tiny primary"
                            @click="upgradeOpen = true"
                        >
                            升级到 v{{ flowLatestVersion }}
                        </button>
                    </div>
                </div>
            </section>

            <!-- 父子任务 -->
            <section class="card rel-card">
                <button
                    v-if="detail.parent_task"
                    class="parent-task-link"
                    @click="emit('open', detail.parent_task!.id)"
                >
                    <IconArrowLeft class="parent-arrow" />
                    父任务：{{ detail.parent_task.title }}
                </button>
                <div class="subtask-head">
                    <h3 class="card-title">
                        <IconClipboardList class="card-title-icon" />
                        子任务
                    </h3>
                </div>
                <TransitionGroup v-if="subtasks.length" name="list" tag="ul" class="subtask-list">
                    <li
                        v-for="(st, index) in subtasks"
                        :key="st.id"
                        class="subtask-item card-hover"
                        :style="{ '--item-delay': `${index * 60}ms` }"
                        @click="emit('open', st.id)"
                    >
                        <span class="subtask-title">{{ st.title }}</span>
                        <span class="badge" :class="badgeClass(st.status)">
                            {{ statusLabel(st.status) }}
                        </span>
                        <span class="subtask-meta">{{ st.flow_name }} · v{{ st.version_no }}</span>
                        <IconArrowRight class="subtask-arrow" />
                    </li>
                </TransitionGroup>
                <p v-else class="subtask-empty">暂无子任务，点击「新建子任务」从本任务延伸。</p>
            </section>

            <!-- 轨迹时间线 -->
            <section class="card">
                <h3 class="card-title">
                    <IconClock class="card-title-icon" />
                    轨迹时间线
                </h3>
                <TransitionGroup v-if="events.length" name="list" tag="ul" class="timeline">
                    <li
                        v-for="(event, index) in events"
                        :key="event.id"
                        class="timeline-item"
                        :style="{ '--item-delay': `${index * 52}ms` }"
                    >
                        <span class="timeline-dot" :class="'is-' + event.action"></span>
                        <div class="timeline-content">
                            <div class="timeline-head">
                                <span class="timeline-action" :class="'is-' + event.action">
                                    <IconArrowRight
                                        v-if="event.action === 'advance'"
                                        class="action-icon"
                                    />
                                    <IconArrowLeft v-else class="action-icon" />
                                </span>
                                <span class="timeline-nodes">
                                    {{ event.from_node_name }} → {{ event.to_node_name }}
                                </span>
                            </div>
                            <p v-if="event.remark" class="timeline-remark">{{ event.remark }}</p>
                            <time class="timeline-time">{{ event.created_at }}</time>
                        </div>
                    </li>
                </TransitionGroup>
                <EmptyState v-else title="暂无轨迹" sub="点击「推进」开始执行流程。" />
            </section>

            <!-- 插件执行日志（可折叠） -->
            <section class="card log-card">
                <button class="log-head" @click="logsExpanded = !logsExpanded">
                    <span class="log-head-title">插件执行日志</span>
                    <span class="log-head-count">{{ logs.length }}</span>
                    <IconChevronDown class="log-chevron" :class="{ 'is-open': logsExpanded }" />
                </button>
                <Transition name="expand">
                    <div v-if="logsExpanded" class="log-body">
                        <ul v-if="logs.length" class="log-list">
                            <li
                                v-for="log in logs"
                                :key="log.id"
                                class="log-line"
                                :class="log.level"
                            >
                                <span class="log-level">{{ log.level }}</span>
                                <span class="log-node"
                                    >{{ log.node_name }} · {{ eventLabel(log.event_type) }}</span
                                >
                                <span class="log-plugin">{{ log.plugin_key }}</span>
                                <span class="log-message">{{ log.message }}</span>
                                <time class="log-time">{{ log.created_at }}</time>
                            </li>
                        </ul>
                        <p v-else class="log-empty">暂无插件执行记录</p>
                    </div>
                </Transition>
            </section>
        </template>

        <!-- 推进 / 回退弹窗 -->
        <Modal v-if="moveModalAction" :title="moveModalTitle" @close="moveModalAction = null">
            <div class="move-modal">
                <div class="move-target">
                    <span class="move-target-label">目标节点</span>
                    <span class="move-target-name">{{ nodeLabel(moveTargetNode) }}</span>
                </div>
                <label class="form-label" for="move-remark">备注（可选）</label>
                <textarea
                    id="move-remark"
                    v-model="moveRemark"
                    class="field"
                    rows="3"
                    placeholder="备注将记入流程轨迹，非必填"
                    autofocus
                ></textarea>
            </div>
            <template #footer>
                <button class="btn ghost" :disabled="moving" @click="moveModalAction = null">
                    取消
                </button>
                <button class="btn primary" :disabled="moving" @click="confirmMove">
                    {{ moving ? '处理中…' : '确定' }}
                </button>
            </template>
        </Modal>

        <!-- 升级流程版本确认弹窗 -->
        <Modal v-if="upgradeOpen" title="升级流程版本" @close="upgradeOpen = false">
            <p class="confirm-text">
                确认将任务「{{ task?.title }}」升级到 v{{ flowLatestVersion }}？
                升级后任务按新版本流程执行，当前进度将重置到启动节点。
            </p>
            <template #footer>
                <button class="btn ghost" :disabled="upgrading" @click="upgradeOpen = false">
                    取消
                </button>
                <button class="btn primary" :disabled="upgrading" @click="confirmUpgrade">
                    {{ upgrading ? '升级中…' : '升级' }}
                </button>
            </template>
        </Modal>

        <!-- 取消任务确认弹窗 -->
        <Modal v-if="cancelConfirmOpen" title="取消任务" @close="closeCancelConfirm">
            <p class="confirm-text">确定取消「{{ task?.title }}」？取消后无法继续推进或回退。</p>
            <label v-if="task?.workdir" class="confirm-option">
                <input v-model="cancelRemoveWorkdir" type="checkbox" :disabled="cancelling" />
                <span>同时删除工作目录（{{ task.workdir }}）</span>
            </label>
            <template #footer>
                <button class="btn ghost" :disabled="cancelling" @click="closeCancelConfirm">
                    继续保留
                </button>
                <button class="btn danger" :disabled="cancelling" @click="confirmCancel">
                    {{ cancelling ? '处理中…' : '确定取消任务' }}
                </button>
            </template>
        </Modal>

        <!-- 新建子任务弹窗 -->
        <Modal v-if="createSubtaskOpen" title="新建子任务" @close="createSubtaskOpen = false">
            <form
                id="create-subtask-form"
                class="move-modal"
                @submit.prevent="confirmCreateSubtask"
            >
                <label class="form-label" for="subtask-title">子任务标题</label>
                <input
                    id="subtask-title"
                    v-model="subtaskForm.title"
                    class="field"
                    maxlength="120"
                    placeholder="如：处理后续归档"
                    required
                    autofocus
                />
                <label class="form-label" for="subtask-desc">描述（可选）</label>
                <textarea
                    id="subtask-desc"
                    v-model="subtaskForm.description"
                    class="field"
                    rows="2"
                    maxlength="1000"
                    placeholder="这个子任务要做什么？"
                ></textarea>
                <label class="form-label" for="subtask-flow">流程模板（默认继承主任务）</label>
                <AppSelect
                    id="subtask-flow"
                    :model-value="subtaskForm.flowId"
                    :options="subtaskFlowOptions"
                    :disabled="!subtaskFlowOptions.length"
                    placeholder="请选择已发布的流程模板"
                    @update:model-value="(v) => (subtaskForm.flowId = v as number)"
                />
            </form>
            <template #footer>
                <button class="btn ghost" @click="createSubtaskOpen = false">取消</button>
                <button
                    class="btn primary"
                    type="submit"
                    form="create-subtask-form"
                    :disabled="!subtaskForm.title.trim() || !subtaskForm.flowId"
                >
                    创建
                </button>
            </template>
        </Modal>

        <!-- 编辑任务弹窗（标题 / 描述） -->
        <Modal v-if="editOpen" title="编辑任务" @close="closeEdit">
            <form id="edit-task-form" class="move-modal" @submit.prevent="saveEdit">
                <label class="form-label" for="edit-title">任务名称</label>
                <input
                    id="edit-title"
                    v-model="editForm.title"
                    class="field"
                    maxlength="120"
                    placeholder="输入任务名称"
                    autofocus
                />
                <label class="form-label" for="edit-desc">任务描述（可选）</label>
                <textarea
                    id="edit-desc"
                    v-model="editForm.description"
                    class="field"
                    rows="4"
                    maxlength="1000"
                    placeholder="输入任务描述"
                ></textarea>
            </form>
            <template #footer>
                <button class="btn ghost" :disabled="savingEdit" @click="closeEdit">取消</button>
                <button
                    class="btn primary"
                    type="submit"
                    form="edit-task-form"
                    :disabled="savingEdit || !editForm.title.trim()"
                >
                    {{ savingEdit ? '保存中…' : '保存' }}
                </button>
            </template>
        </Modal>
        <TaskBriefModal
            v-if="briefMode && detail && detail.task.id === taskId"
            :key="`${taskId}:${briefMode}`"
            :detail="detail"
            :handoff="briefMode === 'handoff'"
            :initial-next="briefMode === 'context' && nextNode ? nodeLabel(nextNode) : ''"
            @close="briefMode = null"
        />
    </div>
</template>

<script setup lang="ts">
/**
 * 任务详情视图
 */

import { computed, onActivated, onDeactivated, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type {
    FlowSummary,
    TaskDetail,
    TaskEventAction,
    TaskNodeState,
    TaskStatus
} from '@shared/types'
import {
    IconArrowLeft,
    IconArrowRight,
    IconBan,
    IconChevronDown,
    IconClipboardList,
    IconClock,
    IconFolderOpen,
    IconPencil,
    IconPlus
} from '../components/icons'
import Modal from '../components/Modal.vue'
import AppSelect from '../components/AppSelect.vue'
import type { AppSelectOption } from '../components/AppSelect.vue'
import PageHeader from '../components/PageHeader.vue'
import EmptyState from '../components/EmptyState.vue'
import TaskBriefModal from '../components/TaskBriefModal.vue'
import { fileSearchOpen } from '../components/search-modal'
import { desktopApi } from '../api'
import { callApi } from '../utils/api-call'
import { TASK_STATUS_LABELS } from '../utils/flow-meta'
import { showToast } from '../components/toast'
import { enterTaskWorkspace } from '../utils/task-workspace'

/** 路由实例（跳转文件页签打开工作目录） */
const router = useRouter()
const route = useRoute()

/** 组件属性：任务 ID */
const props = defineProps<{ taskId: number }>()

/** 组件事件：返回列表 / 打开任务（父任务或子任务） */
const emit = defineEmits<{ back: []; open: [taskId: number] }>()

/** 任务详情数据 */
const detail = ref<TaskDetail | null>(null)
const briefMode = ref<'context' | 'handoff' | null>(null)
/** 当前移动弹窗动作（advance=推进，retreat=回退），null 表示关闭 */
const moveModalAction = ref<'advance' | 'retreat' | null>(null)
/** 移动弹窗中的备注 */
const moveRemark = ref('')
/** 移动请求进行中 */
const moving = ref(false)
/** 取消任务确认弹窗开关 */
const cancelConfirmOpen = ref(false)
/** 取消确认弹窗：是否同时删除工作目录 */
const cancelRemoveWorkdir = ref(false)
/** 取消请求进行中 */
const cancelling = ref(false)
/** 升级流程版本确认弹窗开关 */
const upgradeOpen = ref(false)
/** 升级请求进行中 */
const upgrading = ref(false)
/** 插件日志展开开关 */
const logsExpanded = ref(false)
/** 流程最新已发布版本号（对比任务运行版本用） */
const flowLatestVersion = ref(0)
/** 已发布流程列表（新建子任务选流程用） */
const flows = ref<FlowSummary[]>([])
/** 新建子任务弹窗开关 */
const createSubtaskOpen = ref(false)
/** 新建子任务表单 */
const subtaskForm = ref({ title: '', description: '', flowId: 0 })
/** 编辑任务弹窗开关 */
const editOpen = ref(false)
/** 编辑任务表单（标题 / 描述） */
const editForm = ref({ title: '', description: '' })
/** 保存编辑请求进行中 */
const savingEdit = ref(false)

/** 主任务概要 */
const task = computed(() => detail.value?.task ?? null)
/** 快照节点数组 */
const nodes = computed(() => detail.value?.nodes ?? [])
/** 轨迹事件数组 */
const events = computed(() => detail.value?.events ?? [])
/** 插件日志数组 */
const logs = computed(() => detail.value?.logs ?? [])
/** 子任务列表 */
const subtasks = computed(() => detail.value?.subtasks ?? [])

/** 新建子任务的流程下拉选项（已发布流程） */
const subtaskFlowOptions = computed<AppSelectOption[]>(() =>
    flows.value
        .filter((flow) => flow.latest_version_no > 0)
        .map((flow) => ({ label: `${flow.name} · v${flow.latest_version_no}`, value: flow.id }))
)

/**
 * 版本提示：任务按创建时版本运行；流程有更新版本时提示（版本隔离）
 */
const versionNotice = computed(() => {
    const t = task.value
    if (!t || flowLatestVersion.value <= 0) return ''
    if (flowLatestVersion.value > t.version_no) {
        return `流程已更新至 v${flowLatestVersion.value}，本任务仍按 v${t.version_no} 执行`
    }
    if (flowLatestVersion.value === t.version_no) {
        return `运行最新已发布版本 v${t.version_no}`
    }
    return ''
})

/**
 * 是否需要升级按钮：流程有更新版本、且任务未完成/未取消
 */
const canUpgrade = computed(() => {
    const t = task.value
    if (!t) return false
    if (t.status === 'completed' || t.status === 'cancelled') return false
    return flowLatestVersion.value > t.version_no
})

/**
 * 判断是否可推进：未完成/未取消且未到达末节点
 */
const canAdvance = computed(() => {
    const t = task.value
    if (!t) return false
    if (t.status === 'completed' || t.status === 'cancelled') return false
    return t.current_node_index < nodes.value.length - 1
})

/**
 * 判断是否可回退：未取消且未处于首节点
 */
const canRetreat = computed(() => {
    const t = task.value
    if (!t) return false
    if (t.status === 'cancelled') return false
    return t.current_node_index > 0
})

/**
 * 当前节点显示名（优先取 state==='current'，回退到当前游标）
 */
const currentNodeName = computed(() => {
    const t = task.value
    if (!t) return '-'
    const node = nodes.value.find((n) => n.state === 'current') ?? nodes.value[t.current_node_index]
    return nodeLabel(node)
})

/** 当前节点之后的下一节点，用于页面前部的推进预告 */
const nextNode = computed<TaskNodeState | null>(() => {
    const t = task.value
    if (!t) return null
    return nodes.value[t.current_node_index + 1] ?? null
})

/** 移动弹窗标题 */
const moveModalTitle = computed(() =>
    moveModalAction.value === 'advance' ? '推进到下一个节点' : '回退到上一个节点'
)

/**
 * 移动目标节点下标
 */
const moveTargetIndex = computed(() => {
    const t = task.value
    if (!t || !moveModalAction.value) return -1
    return moveModalAction.value === 'advance' ? t.current_node_index + 1 : t.current_node_index - 1
})

/**
 * 移动目标节点
 */
const moveTargetNode = computed<TaskNodeState | null>(() => {
    const index = moveTargetIndex.value
    if (index < 0 || index >= nodes.value.length) return null
    return nodes.value[index]
})

/**
 * 加载任务详情
 */
async function load(): Promise<void> {
    const data = await callApi(() => desktopApi.task.get(props.taskId), '加载任务详情失败')
    if (data) {
        detail.value = data
        // 查询流程最新版本号，用于版本隔离提示
        const flowList = await callApi(() => desktopApi.flow.list(), '加载流程失败')
        if (flowList) {
            flows.value = flowList
            const flow = flowList.find((item) => item.id === data.task.flow_id)
            flowLatestVersion.value = flow?.latest_version_no ?? data.task.version_no
        } else {
            flowLatestVersion.value = data.task.version_no
        }
    }
}

/**
 * 在工作台中打开任务目录，查看和编辑文件。
 *
 * @param dir 相对文件管理根目录的目录路径
 */
async function openWorkdir(dir: string): Promise<void> {
    if (!dir || !task.value) return
    const dataDir = await callApi(() => desktopApi.file.dataDir(), '获取数据目录失败')
    if (!dataDir || route.path !== `/tasks/${props.taskId}` || !task.value) return
    const abs = enterTaskWorkspace(task.value, dataDir)
    if (abs) await router.push({ path: '/files', query: { dir: abs } })
}

/** 查看明确关联当前任务的记忆。 */
function openTaskMemories(): void {
    if (task.value) void router.push({ path: '/memories', query: { task: String(task.value.id) } })
}

/**
 * 打开新建子任务弹窗（默认继承主任务关联的流程）
 */
function openCreateSubtask(): void {
    const t = task.value
    subtaskForm.value = {
        title: '',
        description: '',
        flowId: t?.flow_id ?? 0
    }
    createSubtaskOpen.value = true
}

/**
 * 提交新建子任务
 */
async function confirmCreateSubtask(): Promise<void> {
    const form = subtaskForm.value
    const t = task.value
    if (!form.title.trim() || !form.flowId || !t) return
    const created = await callApi(
        () =>
            desktopApi.task.create({
                title: form.title.trim(),
                description: form.description.trim() || undefined,
                flow_id: form.flowId,
                parent_task_id: t.id
            }),
        '创建子任务失败'
    )
    if (created) {
        showToast(`子任务「${created.title}」已创建`, 'success')
        createSubtaskOpen.value = false
        await load()
    }
}

/**
 * 打开编辑任务弹窗（预填当前标题与描述）
 */
function openEdit(): void {
    const t = task.value
    if (!t) return
    editForm.value = { title: t.title, description: t.description }
    editOpen.value = true
}

/**
 * 关闭编辑弹窗（保存中不可关闭）
 */
function closeEdit(): void {
    if (savingEdit.value) return
    editOpen.value = false
}

/**
 * 保存任务编辑（标题 / 描述）
 *
 * 标题必填；描述允许清空（传空串清空数据库字段）。
 */
async function saveEdit(): Promise<void> {
    const t = task.value
    const title = editForm.value.title.trim()
    if (!t || !title) return
    const description = editForm.value.description.trim()
    // 内容无变化时直接关闭，不发请求
    if (title === t.title && description === t.description) {
        editOpen.value = false
        return
    }
    savingEdit.value = true
    const updated = await callApi(
        () => desktopApi.task.update(t.id, { title, description }),
        '保存任务失败'
    )
    savingEdit.value = false
    if (updated) {
        showToast(`任务「${updated.title}」已更新`, 'success')
        editOpen.value = false
        await load()
    }
}

/**
 * 打开移动弹窗
 *
 * @param action 移动动作
 */
function openMove(action: TaskEventAction): void {
    moveModalAction.value = action
    moveRemark.value = ''
}

/**
 * 提交推进 / 回退
 *
 * 成功与失败后都刷新详情：插件执行失败（abort 阻断）时错误日志已落库，
 * 失败后不刷新则停留在旧数据，只有重新打开详情才能看到报错日志。
 */
async function confirmMove(): Promise<void> {
    const action = moveModalAction.value
    const t = task.value
    if (!action || !t) return
    const targetName = nodeLabel(moveTargetNode.value)
    moving.value = true
    const result = await callApi(
        () =>
            desktopApi.task.move(t.id, {
                action,
                remark: moveRemark.value.trim() || undefined
            }),
        action === 'advance' ? '推进失败' : '回退失败'
    )
    moving.value = false
    await load()
    if (result) {
        showToast(
            action === 'advance' ? `已推进到「${targetName}」` : `已回退到「${targetName}」`,
            'success'
        )
        moveModalAction.value = null
        if (result.task.status === 'completed' && route.path === `/tasks/${result.task.id}`) {
            briefMode.value = 'handoff'
        }
    }
}

/**
 * 确认升级流程版本（切到最新已发布版本，进度重置到启动节点）
 */
async function confirmUpgrade(): Promise<void> {
    const t = task.value
    if (!t) return
    upgrading.value = true
    const result = await callApi(() => desktopApi.task.upgrade(t.id), '升级流程版本失败')
    upgrading.value = false
    if (result) {
        showToast(`任务已升级到 v${result.task.version_no}`, 'success')
        upgradeOpen.value = false
        await load()
    }
}

/**
 * 展示取消任务确认，并清除上次的目录删除选择。
 * @author xiangwei
 */
function openCancelConfirm(): void {
    cancelRemoveWorkdir.value = false
    cancelConfirmOpen.value = true
}

/**
 * 关闭取消确认，已提交的请求继续处理。
 * @author xiangwei
 */
function closeCancelConfirm(): void {
    cancelConfirmOpen.value = false
}

/**
 * 确认取消任务（勾选时一并删除工作目录）。
 * @author xiangwei
 */
async function confirmCancel(): Promise<void> {
    const t = task.value
    if (!t || cancelling.value) return
    cancelling.value = true
    const result = await callApi(
        () => desktopApi.task.cancel(t.id, { removeWorkdir: cancelRemoveWorkdir.value }),
        '取消任务失败'
    )
    cancelling.value = false
    if (result) {
        showToast(`任务已取消`, 'success')
        cancelConfirmOpen.value = false
        await load()
    }
}

/**
 * 节点名称显示
 * 优先展示流程定义中的节点名（含用户在编辑器里修改过的启动 / 结束节点名），
 * 名称缺失时回退为节点类型文案。
 *
 * @param node 快照节点
 * @returns 展示名
 */
function nodeLabel(node: TaskNodeState | null | undefined): string {
    if (!node) return '-'
    if (node.node_name) return node.node_name
    if (node.node_type === 'start') return '启动'
    if (node.node_type === 'end') return '结束'
    return node.node_name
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
 * 插件日志的节点事件类型中文标签
 *
 * @param type 事件类型
 * @returns 中文标签
 */
function eventLabel(type: string): string {
    if (type === 'upgrade') return '版本升级'
    return type === 'end' ? '结束事件' : '开始事件'
}

/**
 * 任务状态对应徽章样式类
 *
 * @param status 任务状态
 * @returns 徽章类名
 */
function badgeClass(status: TaskStatus): string {
    if (status === 'completed') return 'success'
    if (status === 'running') return 'running'
    if (status === 'cancelled') return 'stopped'
    return 'draft'
}

// 页面挂载与每次切回页签时刷新详情（缓存浏览位置，数据保持最新）
onActivated(load)

/** 文档级键盘监听：Enter 快捷键触发「推进」（弹窗内的确认键交给 Modal 自身处理） */
function onDocumentKeydown(event: KeyboardEvent): void {
    // 弹窗打开时由 Modal 的确认键监听接管（含文本输入的弹窗为 Ctrl / Cmd + Enter）
    if (moveModalAction.value) return
    if (cancelConfirmOpen.value) return
    if (briefMode.value || event.defaultPrevented || fileSearchOpen.value) return
    if (event.key !== 'Enter' || event.isComposing) return
    // 焦点在表单控件内时不拦截，保留原生行为（表单提交 / 文本域换行）
    const target = event.target as HTMLElement | null
    if (target?.closest('button, input, textarea, select, a, [contenteditable]')) return
    // 可从当前节点推进时才响应（与按钮 disabled 条件一致）
    if (!canAdvance.value || moving.value) return
    event.preventDefault()
    openMove('advance')
}

// 快捷键（推进 / 回退）随页面激活挂载、切换页签时移除，避免缓存期间监听器滞留
onActivated(() => {
    document.addEventListener('keydown', onDocumentKeydown)
})

onDeactivated(() => {
    briefMode.value = null
    document.removeEventListener('keydown', onDocumentKeydown)
})

onUnmounted(() => {
    document.removeEventListener('keydown', onDocumentKeydown)
})

// 任务 ID 变化（打开父任务 / 子任务 / 列表点击）时重新加载详情
watch(
    () => props.taskId,
    () => {
        briefMode.value = null
        detail.value = null
        void load()
    }
)
</script>

<style scoped>
/* ---------- 加载中 ---------- */
.detail-loading {
    font-size: 12px;
    color: var(--ink-faint);
    padding: 8px 0;
}

/* ---------- 信息卡片网格 ---------- */
.card-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 14px;
}

@media (max-width: 720px) {
    .card-grid {
        grid-template-columns: 1fr;
    }
}

/* ---------- 卡片基类 ---------- */
.card {
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    padding: 14px 16px;
    margin-bottom: 14px;
}

.card-title {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 14px;
    font-weight: 600;
    margin: 0 0 12px;
}

.card-title-icon {
    width: 15px;
    height: 15px;
    color: var(--ink-soft);
}

/* ---------- 父子任务 ---------- */
.rel-card {
    margin-bottom: 14px;
}

.parent-task-link {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    border: none;
    background: var(--accent-soft);
    border-radius: var(--radius-sm);
    padding: 8px 10px;
    margin-bottom: 12px;
    font-size: 12px;
    font-weight: 500;
    color: var(--accent);
    cursor: pointer;
    text-align: left;
    transition: background var(--dur-fast) var(--ease-motion);
}

.parent-task-link:hover {
    background: var(--accent-pale);
}

.parent-arrow {
    width: 14px;
    height: 14px;
}

.subtask-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 10px;
}

.subtask-head .card-title {
    margin: 0;
}

.subtask-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.subtask-item {
    display: flex;
    align-items: center;
    gap: 10px;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--surface-raised);
    padding: 8px 12px;
    cursor: pointer;
}

.subtask-title {
    font-size: 12px;
    font-weight: 500;
    flex: 1;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.subtask-meta {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-faint);
    flex-shrink: 0;
}

.subtask-arrow {
    width: 14px;
    height: 14px;
    color: var(--ink-faint);
    flex-shrink: 0;
}

.subtask-empty {
    margin: 0;
    font-size: 12px;
    color: var(--ink-faint);
}

/* ---------- 任务信息 ---------- */
.info-desc {
    margin-bottom: 8px;
}

.info-desc .info-label {
    display: block;
    margin-bottom: 4px;
}

.info-desc-text {
    margin: 0;
    font-size: 12px;
    line-height: 1.6;
    color: var(--ink-soft);
    /* 保留描述中的换行（输入时的多行排版原样显示） */
    white-space: pre-wrap;
    word-break: break-word;
}

.info-desc-text.is-empty {
    color: var(--ink-faint);
}

.info-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    padding: 4px 0;
    border-top: 1px solid var(--line);
}

.info-label {
    font-family: var(--font-sans);
    font-size: 11px;
    color: var(--ink-faint);
    flex-shrink: 0;
}

.info-value {
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--ink);
    text-align: right;
    word-break: break-word;
}

/* 工作目录：等宽字体，便于识别层级；点击跳转文件页定位 */
.workdir-row {
    align-items: flex-start;
}

.workdir-list {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 4px;
    min-width: 0;
}

.workdir-link {
    max-width: 100%;
    border: none;
    background: transparent;
    padding: 0;
    font-family: var(--font-mono);
    font-size: 11px;
    line-height: 1.5;
    color: var(--accent-deep);
    cursor: pointer;
    text-align: right;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    transition: color var(--dur-fast) var(--ease-motion);
}

.workdir-link:hover {
    color: var(--accent);
    text-decoration: underline;
}

/* 版本隔离提示：文案 + 升级按钮对齐 */
.version-notice {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin: 6px 0 0;
    font-size: 11px;
    line-height: 1.5;
    color: var(--status-running);
    background: var(--running-tint);
    border-radius: var(--radius-sm);
    padding: 5px 8px;
}

/* ---------- 节点轨迹 ---------- */
.step-card {
    margin-bottom: 14px;
}

.step-card-priority {
    border-color: var(--accent-soft);
    background: var(--accent-pale);
}

.step-summary {
    display: flex;
    justify-content: space-between;
    gap: 16px;
    margin-bottom: 16px;
}

.step-summary-label {
    display: block;
    margin-bottom: 4px;
    color: var(--ink-faint);
    font-size: 11px;
}

.step-summary-name {
    font-size: 18px;
    color: var(--ink);
}

.step-summary-target {
    color: var(--ink-soft);
    font-size: 12px;
    text-align: right;
}

@media (max-width: 560px) {
    .step-summary {
        flex-direction: column;
    }

    .step-summary-target {
        text-align: left;
    }
}

.node-stepper {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    row-gap: 12px;
}

.step-block {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 6px 12px;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--chip-bg);
    color: var(--ink-soft);
    font-size: 11px;
    white-space: nowrap;
    transition:
        border-color var(--dur-base) var(--ease-motion),
        background var(--dur-base) var(--ease-motion);
}

.step-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    border: 2px solid var(--line-strong);
    background: transparent;
    flex-shrink: 0;
}

.step-name {
    flex-shrink: 0;
}

.step-tag {
    font-size: 10px;
    font-weight: 600;
    padding: 0 7px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
}

/* 连接线：细而轻盈，留出呼吸节奏 */
.step-link {
    width: 28px;
    height: 2px;
    background: var(--line);
    opacity: 0.55;
    border-radius: 999px;
    flex-shrink: 0;
    margin: 0 3px;
}

.step-block.is-done {
    color: var(--status-success);
    border-color: var(--success-border);
    background: var(--success-tint);
}

.step-block.is-done .step-dot {
    background: var(--status-success);
    border-color: var(--status-success);
}

/* 当前节点：呼吸光晕 */
.step-block.is-current {
    color: var(--accent);
    border-color: var(--accent);
    background: var(--accent-soft);
    animation: step-breathe 2.2s var(--ease-motion) infinite;
}

@keyframes step-breathe {
    0%,
    100% {
        box-shadow: 0 0 0 3px var(--focus-ring);
    }
    50% {
        box-shadow: 0 0 0 7px var(--accent-soft);
    }
}

.step-block.is-current .step-dot {
    background: var(--accent);
    border-color: var(--accent);
}

.step-block.is-upcoming {
    color: var(--ink-faint);
    border-color: var(--line);
}

.step-block.is-upcoming .step-dot {
    border-color: var(--line-strong);
}

/* ---------- 推进 / 回退 ---------- */
.move-controls {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 14px;
    padding-top: 12px;
    border-top: 1px solid var(--line);
}

.move-controls .btn svg {
    width: 16px;
    height: 16px;
}

/* 快捷键提示 chip（按钮内嵌，mono 字体小标签） */
.key-hint {
    font-family: var(--font-mono);
    font-size: 10px;
    font-weight: 500;
    line-height: 1;
    padding: 3px 6px;
    border-radius: var(--radius-sm);
    background: var(--accent-soft);
    color: var(--accent);
}

/* ---------- 轨迹时间线 ---------- */
.timeline {
    list-style: none;
    margin: 0;
    padding: 0;
    position: relative;
}

.timeline::before {
    content: '';
    position: absolute;
    left: 5px;
    top: 6px;
    bottom: 6px;
    width: 1px;
    background: var(--line);
}

.timeline-item {
    position: relative;
    padding: 0 0 18px 24px;
}

.timeline-item:last-child {
    padding-bottom: 0;
}

.timeline-dot {
    position: absolute;
    left: 0;
    top: 2px;
    width: 11px;
    height: 11px;
    border-radius: 50%;
    border: 2px solid var(--line-strong);
    background: var(--card);
}

.timeline-dot.is-advance {
    border-color: var(--accent);
    background: var(--accent);
}

.timeline-dot.is-retreat {
    border-color: var(--status-running);
    background: var(--status-running);
}

/* 最新轨迹：呼吸光晕（与节点轨迹当前节点的呼吸节奏一致） */
.timeline-item:last-child .timeline-dot {
    --breathe-from: var(--focus-ring);
    --breathe-to: var(--accent-soft);
    animation: timeline-breathe 2.2s var(--ease-motion) infinite;
}

.timeline-item:last-child .timeline-dot.is-retreat {
    --breathe-from: var(--running-border);
    --breathe-to: var(--running-tint);
}

@keyframes timeline-breathe {
    0%,
    100% {
        box-shadow: 0 0 0 3px var(--breathe-from);
    }
    50% {
        box-shadow: 0 0 0 7px var(--breathe-to);
    }
}

.timeline-head {
    display: flex;
    align-items: center;
    gap: 8px;
}

.timeline-action {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    font-weight: 600;
}

.timeline-action.is-advance {
    color: var(--accent);
}

.timeline-action.is-retreat {
    color: var(--status-running);
}

.action-icon {
    width: 14px;
    height: 14px;
}

.timeline-nodes {
    font-family: var(--font-sans);
    font-size: 12px;
    color: var(--ink-soft);
    word-break: break-word;
}

.timeline-remark {
    margin: 4px 0 0;
    font-family: var(--font-sans);
    font-size: 11px;
    line-height: 1.5;
    color: var(--ink-soft);
    word-break: break-word;
}

.timeline-time {
    display: block;
    margin-top: 4px;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-faint);
}

/* ---------- 插件执行日志 ---------- */
.log-card {
    margin-bottom: 0;
}

.log-head {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    border: none;
    background: transparent;
    padding: 0;
    cursor: pointer;
    color: var(--ink);
}

.log-head-title {
    font-size: 14px;
    font-weight: 600;
}

.log-head-count {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-faint);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--chip-bg);
    padding: 0 6px;
}

.log-chevron {
    width: 16px;
    height: 16px;
    color: var(--ink-faint);
    transition: transform var(--dur-base) var(--ease-motion);
}

.log-chevron.is-open {
    transform: rotate(180deg);
}

.log-body {
    margin-top: 12px;
}

.log-list {
    list-style: none;
    margin: 0;
    padding: 0;
    max-height: 300px;
    overflow-y: auto;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--surface-inset);
}

.log-line {
    display: flex;
    align-items: baseline;
    gap: 10px;
    padding: 5px 12px;
    font-family: var(--font-mono);
    font-size: 11px;
    border-bottom: 1px solid var(--line);
}

.log-line:last-child {
    border-bottom: none;
}

.log-line.error {
    background: var(--danger-tint);
}

.log-level {
    width: 42px;
    flex-shrink: 0;
    color: var(--ink-faint);
    text-transform: uppercase;
}

.log-line.error .log-level {
    color: var(--danger);
}

.log-node {
    color: var(--ink-soft);
    flex-shrink: 0;
}

.log-plugin {
    color: var(--accent);
    flex-shrink: 0;
}

.log-message {
    color: var(--ink);
    word-break: break-word;
    flex: 1;
}

.log-time {
    color: var(--ink-faint);
    flex-shrink: 0;
    font-size: 11px;
}

.log-empty {
    margin: 0;
    font-size: 12px;
    color: var(--ink-faint);
    text-align: center;
    padding: 20px 0;
}

/* ---------- 弹窗表单 ---------- */
.move-modal {
    display: flex;
    flex-direction: column;
    gap: 10px;
}

.move-target {
    display: flex;
    align-items: center;
    gap: 10px;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--surface-inset);
    padding: 10px 12px;
}

.move-target-label {
    font-family: var(--font-sans);
    font-size: 11px;
    color: var(--ink-faint);
    flex-shrink: 0;
}

.move-target-name {
    font-size: 13px;
    font-weight: 600;
    color: var(--accent);
}

.form-label {
    font-size: 12px;
    font-weight: 500;
    color: var(--ink-soft);
    margin-top: 4px;
}

.confirm-text {
    margin: 0;
    font-size: 13px;
    line-height: 1.7;
    color: var(--ink-soft);
}

/* 取消确认弹窗：勾选行（目录名等宽字体） */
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
</style>
