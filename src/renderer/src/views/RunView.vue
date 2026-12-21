<!--
    运行监控视图
    启动测试运行（选流程 / 版本 / 输入 JSON）、查看运行历史、
    展开运行详情（节点进度 + 日志流）、停止进行中的运行
-->
<template>
    <div class="view-inner">
        <PageHeader
            kicker="RUN LOG"
            title="流程测试"
            sub="检查模板步骤和插件是否按预期执行；测试会实际调用插件，请先核对参数"
            icon="run"
        >
            <template #leading>
                <button class="btn ghost back-btn" @click="goBack">
                    <IconArrowLeft />
                    返回
                </button>
            </template>
        </PageHeader>

        <!-- 启动测试 -->
        <section class="launcher">
            <h2 class="launcher-title">选择要测试的流程模板</h2>
            <div class="launcher-grid">
                <label class="launcher-field">
                    <span class="launcher-label">流程模板</span>
                    <AppSelect
                        :model-value="startForm.flowId"
                        :options="flowOptions"
                        placeholder="选择流程…"
                        @update:model-value="(v) => (startForm.flowId = v as number)"
                        @change="onFlowChange"
                    />
                </label>
                <label class="launcher-field">
                    <span class="launcher-label">版本</span>
                    <AppSelect
                        :model-value="startForm.versionId"
                        :options="versionOptions"
                        @update:model-value="(v) => (startForm.versionId = v as number)"
                    />
                </label>
            </div>
            <details ref="inputOptions" class="advanced-options">
                <summary>高级测试参数 · 已填入示例数据，运行前可展开检查</summary>
                <p v-if="extraInputVars.length" class="input-required-hint">
                    当前模板还使用了 {{ extraInputVars.join('、') }}，请按插件需要补充这些参数。
                </p>
                <label class="launcher-field">
                    <span class="launcher-label">{{ inputHint }}</span>
                    <textarea
                        v-model="startForm.inputJson"
                        class="field input-editor"
                        rows="3"
                        spellcheck="false"
                        placeholder='如：{"email": "ops@corex.dev"}'
                    ></textarea>
                    <!-- 当前流程插件用到的入参变量提示（调试流程用） -->
                    <div v-if="inputVars.length" class="input-vars">
                        <span class="input-vars-title">入参变量</span>
                        <span v-for="v in inputVars" :key="v" class="var-chip">{{ v }}</span>
                    </div>
                </label>
            </details>
            <div class="launcher-actions">
                <button
                    class="btn primary"
                    :disabled="!startForm.flowId || starting"
                    @click="start"
                >
                    <IconPlay />
                    {{ starting ? '启动中…' : '开始流程测试' }}
                </button>
            </div>
        </section>

        <!-- 运行历史 -->
        <section class="runs">
            <div class="runs-head">
                <h2 class="runs-title">测试记录</h2>
                <span class="runs-count">{{ runs.length }}</span>
            </div>

            <TransitionGroup v-if="runs.length" name="list" tag="ul" class="run-list">
                <li
                    v-for="(run, index) in runs"
                    :key="run.id"
                    class="run-item card-hover"
                    :style="{ '--item-delay': `${index * 60}ms` }"
                >
                    <button class="run-main" @click="toggleDetail(run.id)">
                        <span class="run-id">#{{ run.id }}</span>
                        <span class="run-flow">{{ flowName(run.flow_id) }}</span>
                        <span class="badge" :class="run.status">{{ statusLabel(run.status) }}</span>
                        <span class="run-time">{{ run.started_at }}</span>
                        <span class="run-main-actions" @click.stop>
                            <button
                                v-if="run.status === 'running'"
                                class="btn tiny danger"
                                title="停止运行"
                                @click="stop(run)"
                            >
                                <IconSquareStop />
                                停止
                            </button>
                            <button
                                class="btn tiny danger"
                                title="删除记录"
                                @click="askDelete(run)"
                            >
                                <IconTrash />
                                删除
                            </button>
                        </span>
                        <IconChevronDown
                            class="run-chevron"
                            :class="{ 'is-open': expandedId === run.id }"
                        />
                    </button>

                    <Transition name="expand">
                        <div v-if="expandedId === run.id" class="run-detail">
                            <div v-if="runningDetail" class="run-detail-inner">
                                <div class="node-progress">
                                    <span
                                        v-for="node in runningDetail.node_runs"
                                        :key="node.id"
                                        class="node-step"
                                        :class="node.status"
                                    >
                                        {{ node.node_name }}
                                    </span>
                                </div>
                                <!-- 运行上下文：入参 + 数据袋 -->
                                <details class="context-panel advanced-options">
                                    <summary>高级诊断：测试参数与执行数据</summary>
                                    <div class="context-grid">
                                        <div class="context-block">
                                            <span class="context-label">入参 input</span>
                                            <pre class="context-json">{{
                                                jsonText(runningDetail.run.input)
                                            }}</pre>
                                        </div>
                                        <div class="context-block">
                                            <span class="context-label">上下文 context</span>
                                            <pre class="context-json">{{
                                                jsonText(runningDetail.run.context)
                                            }}</pre>
                                        </div>
                                    </div>
                                </details>
                                <ul class="log-list">
                                    <li
                                        v-for="log in runningDetail.logs"
                                        :key="log.id"
                                        class="log-line"
                                        :class="log.level"
                                    >
                                        <span class="log-level">{{ log.level }}</span>
                                        <span class="log-plugin">{{ log.plugin_key }}</span>
                                        <span class="log-message">{{ log.message }}</span>
                                        <time class="log-time">{{ log.created_at }}</time>
                                    </li>
                                </ul>
                            </div>
                            <div v-else class="detail-loading">加载详情中…</div>
                        </div>
                    </Transition>
                </li>
            </TransitionGroup>
            <EmptyState
                v-else
                title="还没有测试记录"
                sub="选择已发布的流程模板，核对参数后点击「开始流程测试」。"
            />
        </section>

        <!-- 删除运行记录确认弹窗 -->
        <Modal v-if="deletingRun" title="删除运行记录" @close="deletingRun = null">
            <p class="confirm-text">
                确定删除运行 #{{ deletingRun.id }}？节点记录与执行日志将一并清除。
            </p>
            <template #footer>
                <button class="btn ghost" @click="deletingRun = null">取消</button>
                <button class="btn danger" @click="confirmDelete">删除</button>
            </template>
        </Modal>
    </div>
</template>

<script setup lang="ts">
/**
 * 运行监控视图
 */

import { computed, onActivated, onDeactivated, onUnmounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { FlowRun, FlowSummary, FlowVersionSummary, RunDetail } from '@shared/types'
import {
    IconArrowLeft,
    IconChevronDown,
    IconPlay,
    IconSquareStop,
    IconTrash
} from '../components/icons'
import AppSelect from '../components/AppSelect.vue'
import Modal from '../components/Modal.vue'
import { desktopApi } from '../api'
import { callApi } from '../utils/api-call'
import { RUN_STATUS_LABELS } from '../utils/flow-meta'
import { showToast } from '../components/toast'
import PageHeader from '../components/PageHeader.vue'
import EmptyState from '../components/EmptyState.vue'

/** 流程列表（启动选择用） */
const flows = ref<FlowSummary[]>([])
/** 运行历史 */
const runs = ref<FlowRun[]>([])
/** 展开的运行详情 */
const expandedId = ref<number | null>(null)
/** 展开中的详情数据 */
const runningDetail = ref<RunDetail | null>(null)
/** 待删除的运行记录（非空时展示确认弹窗） */
const deletingRun = ref<FlowRun | null>(null)
/** 启动中标记 */
const starting = ref(false)
/** 入参提示文案 */
const inputHint = '入参 JSON（可选，支持 {{input.x}} 模板，默认展示任务固定参数示例）'
/** 任务系统注入流程入参的固定参数示例（调试插件模板用） */
const DEFAULT_INPUT_JSON = JSON.stringify(
    {
        taskId: 1,
        title: '任务标题',
        description: '任务描述',
        flowName: '流程名称',
        flowId: 1
    },
    null,
    2
)
/** 启动表单 */
const startForm = reactive({ flowId: 0, versionId: 0, inputJson: DEFAULT_INPUT_JSON })

/** 选中流程的版本列表 */
const versionsOfSelected = ref<FlowVersionSummary[]>([])
/** 任务系统注入流程入参的固定参数名（始终展示，提示可用参数） */
const TASK_FIXED_VARS = ['taskId', 'title', 'description', 'flowName', 'flowId'] as const
/** 高级参数面板用于在需要补充数据或修正 JSON 时展开。 */
const inputOptions = ref<HTMLDetailsElement | null>(null)
/** 当前流程可用的入参变量（任务固定参数 + 插件参数模板中用到的 input 变量） */
const inputVars = ref<string[]>([])
/** 模板所需但示例中未预置的输入参数。 */
const extraInputVars = computed(() =>
    inputVars.value.filter((name) => !TASK_FIXED_VARS.some((fixed) => fixed === name))
)
/** 运行中详情轮询定时器 */
let pollTimer: ReturnType<typeof setInterval> | null = null

/** 返回事件 */
const emit = defineEmits<{ back: [] }>()
/** 测试页继承模板列表的任务创建来源。 */
const route = useRoute()
const router = useRouter()

/**
 * 返回模板列表，并保留未完成任务的入口。
 * @author xiangwei
 */
function goBack(): void {
    if (route.query.returnTo === 'task') {
        void router.push({ path: '/flows', query: { returnTo: 'task' } })
    } else {
        emit('back')
    }
}

/** 流程下拉选项（首项为禁用占位提示） */
const flowOptions = computed(() => [
    { label: '选择流程…', value: 0, disabled: true },
    ...flows.value.map((flow) => ({ label: flow.name, value: flow.id }))
])

/** 版本下拉选项（首项为「最新版本」） */
const versionOptions = computed(() => [
    { label: '最新版本', value: 0 },
    ...versionsOfSelected.value.map((version) => ({
        label: `v${version.version_no} · ${version.publish_note || '无说明'}`,
        value: version.id
    }))
])

/**
 * 对象转格式化 JSON 文本（空对象显示 {}）
 *
 * @param value 值
 * @returns 格式化文本
 */
function jsonText(value: Record<string, unknown>): string {
    return JSON.stringify(value, null, 2)
}

/**
 * 停止运行中详情轮询
 */
function stopPolling(): void {
    if (pollTimer) {
        clearInterval(pollTimer)
        pollTimer = null
    }
}

/**
 * 启动运行中详情轮询（仅当前展开的运行处于 running 状态时）
 */
function startPolling(): void {
    stopPolling()
    if (!expandedId.value) return
    const run = runs.value.find((item) => item.id === expandedId.value)
    if (run?.status !== 'running') return
    const runId = expandedId.value
    pollTimer = setInterval(() => {
        void loadDetail(runId)
    }, 2000)
}

/** 运行状态中文标签 */
function statusLabel(status: FlowRun['status']): string {
    return RUN_STATUS_LABELS[status]
}

/**
 * 流程名称（按 ID 映射）
 *
 * @param flowId 流程 ID
 * @returns 流程名
 */
function flowName(flowId: number): string {
    return flows.value.find((flow) => flow.id === flowId)?.name ?? `流程#${flowId}`
}

/**
 * 加载流程与运行历史
 */
async function load(): Promise<void> {
    const flowList = await callApi(() => desktopApi.flow.list(), '加载流程失败')
    if (flowList) {
        flows.value = flowList
    }
    const runList = await callApi(() => desktopApi.flow.run.list(), '加载运行历史失败')
    if (runList) {
        runs.value = runList
        // 若展开中的运行状态变化，刷新详情
        if (expandedId.value) {
            await loadDetail(expandedId.value)
        }
    }
}

/**
 * 切换流程时加载其版本
 */
async function onFlowChange(): Promise<void> {
    startForm.versionId = 0
    versionsOfSelected.value = []
    // 始终展示任务固定参数，再叠加流程插件用到的 input 变量
    inputVars.value = [...TASK_FIXED_VARS]
    if (!startForm.flowId) return
    const versions = await callApi(
        () => desktopApi.flow.version.list(startForm.flowId),
        '加载版本失败'
    )
    if (versions) {
        versionsOfSelected.value = versions
        // 取最新版本快照，提取插件参数模板中的 {{input.xxx}} 变量供调试
        const latest = versions[0]
        if (latest) {
            const detail = await callApi(
                () => desktopApi.flow.version.get(latest.id),
                '加载版本详情失败'
            )
            if (detail) {
                inputVars.value = [
                    ...new Set([...TASK_FIXED_VARS, ...extractInputVars(detail.definition_json)])
                ]
                if (extraInputVars.value.length && inputOptions.value)
                    inputOptions.value.open = true
            }
        }
    }
}

/**
 * 从流程版本快照中提取插件参数模板里的入参变量
 *
 * @param definitionJson 版本快照 JSON
 * @returns 入参变量名列表（去重，按出现顺序）
 */
function extractInputVars(definitionJson: string): string[] {
    const vars = new Set<string>()
    try {
        const snapshot = JSON.parse(definitionJson) as {
            nodes?: Array<{
                events?: {
                    start?: Array<{ params?: Record<string, unknown> }>
                    end?: Array<{ params?: Record<string, unknown> }>
                }
            }>
        }
        const walk = (value: unknown): void => {
            if (typeof value === 'string') {
                for (const match of value.matchAll(/\{\{\s*input\.([\w.]+)\s*\}\}/g)) {
                    vars.add(match[1])
                }
            } else if (Array.isArray(value)) {
                value.forEach(walk)
            } else if (value !== null && typeof value === 'object') {
                Object.values(value).forEach(walk)
            }
        }
        snapshot.nodes?.forEach((node) => {
            node.events?.start?.forEach((binding) => walk(binding.params))
            node.events?.end?.forEach((binding) => walk(binding.params))
        })
    } catch {
        // 快照解析失败时忽略，不展示变量提示
    }
    return [...vars]
}

/**
 * 启动运行
 */
async function start(): Promise<void> {
    if (!startForm.flowId) {
        showToast('请先选择流程', 'info')
        return
    }
    let input: Record<string, unknown> | undefined
    const trimmed = startForm.inputJson.trim()
    if (trimmed) {
        try {
            input = JSON.parse(trimmed) as Record<string, unknown>
            if (typeof input !== 'object' || input === null || Array.isArray(input)) {
                throw new Error('入参必须是 JSON 对象')
            }
        } catch {
            if (inputOptions.value) inputOptions.value.open = true
            showToast('入参 JSON 不合法', 'error')
            return
        }
    }
    starting.value = true
    const run = await callApi(
        () =>
            desktopApi.flow.run.start({
                flow_id: startForm.flowId,
                version_id: startForm.versionId || undefined,
                input
            }),
        '启动失败'
    )
    starting.value = false
    if (run) {
        showToast(`流程测试 #${run.id} 已启动`, 'success')
        await load()
        expandedId.value = run.id
        await loadDetail(run.id)
        startPolling()
    }
}

/**
 * 停止运行
 *
 * @param run 运行实例
 */
async function stop(run: FlowRun): Promise<void> {
    const ok = await callApi(() => desktopApi.flow.run.stop(run.id), '停止失败')
    if (ok) {
        showToast(`运行 #${run.id} 已请求停止`, 'success')
        await load()
    }
}

/**
 * 弹出删除运行记录确认
 *
 * @param run 运行实例
 */
function askDelete(run: FlowRun): void {
    deletingRun.value = run
}

/**
 * 确认删除运行记录
 */
async function confirmDelete(): Promise<void> {
    const run = deletingRun.value
    if (!run) return
    const ok = await callApi(() => desktopApi.flow.run.delete(run.id), '删除失败')
    if (ok) {
        showToast(`运行 #${run.id} 已删除`, 'success')
        deletingRun.value = null
        await load()
    }
}

/**
 * 展开 / 收起运行详情
 *
 * @param runId 运行 ID
 */
async function toggleDetail(runId: number): Promise<void> {
    if (expandedId.value === runId) {
        expandedId.value = null
        runningDetail.value = null
        stopPolling()
        return
    }
    expandedId.value = runId
    await loadDetail(runId)
    startPolling()
}

/**
 * 加载运行详情
 *
 * @param runId 运行 ID
 */
async function loadDetail(runId: number): Promise<void> {
    const detail = await callApi(() => desktopApi.flow.run.get(runId), '加载运行详情失败')
    if (detail) {
        runningDetail.value = detail
        // 运行结束后停止轮询
        if (detail.run.status !== 'running') {
            stopPolling()
        }
    }
}

// 页面挂载与每次切回页签时刷新运行历史（缓存浏览位置，数据保持最新）
onActivated(load)

onUnmounted(stopPolling)

// 页面缓存期间切走停止轮询、切回若存在运行中的展开详情则恢复轮询
onDeactivated(stopPolling)

onActivated(() => {
    startPolling()
})
</script>

<style scoped>
/* ---------- 确认弹窗描述 ---------- */
.confirm-text {
    margin: 0;
    font-size: 13px;
    line-height: 1.7;
    color: var(--ink-soft);
}

/* ---------- 启动测试 ---------- */
.launcher {
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    padding: 16px;
    margin-bottom: 20px;
}

.launcher-title {
    font-size: 14px;
    font-weight: 600;
    margin: 0 0 12px;
}

.advanced-options summary {
    cursor: pointer;
    font-size: 12px;
    color: var(--ink-soft);
    line-height: 1.7;
}

.advanced-options[open] summary {
    margin-bottom: 10px;
}

.launcher-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    margin-bottom: 12px;
}

@media (max-width: 640px) {
    .launcher-grid {
        grid-template-columns: 1fr;
    }
}

.launcher-field {
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.launcher-label {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-soft);
}

.input-editor {
    font-size: 12px;
    line-height: 1.55;
}

.input-required-hint {
    font-size: 12px;
    line-height: 1.7;
    color: var(--ink-soft);
}

/* 入参变量提示 chips */
.input-vars {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 6px;
}

.input-vars-title {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-faint);
}

.var-chip {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--accent);
    border: none;
    border-radius: 999px;
    background: var(--accent-soft);
    padding: 2px 9px;
}

.launcher-actions {
    display: flex;
    justify-content: flex-end;
    margin-top: 12px;
}

/* ---------- 运行历史 ---------- */
.runs-head {
    display: flex;
    align-items: baseline;
    gap: 10px;
    margin-bottom: 10px;
}

.runs-title {
    font-size: 14px;
    font-weight: 600;
    margin: 0;
}

.runs-count {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-soft);
    border: none;
    border-radius: 999px;
    background: var(--soft);
    padding: 2px 9px;
}

.run-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.run-item {
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    overflow: hidden;
}

.run-main {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    border: none;
    background: transparent;
    padding: 11px 14px;
    cursor: pointer;
    text-align: left;
}

.run-id {
    font-family: var(--font-mono);
    font-weight: 600;
    color: var(--accent);
}

.run-flow {
    font-size: 13px;
    font-weight: 500;
    flex: 1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.run-time {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-faint);
}

.run-chevron {
    width: 16px;
    height: 16px;
    color: var(--ink-faint);
    transition: transform var(--dur-base) var(--ease-motion);
    flex-shrink: 0;
}

.run-chevron.is-open {
    transform: rotate(180deg);
}

/* 记录标题行右侧操作（停止 / 删除），始终可见 */
.run-main-actions {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
}

/* ---------- 展开详情 ---------- */
.run-detail {
    border-top: 1px solid var(--line);
    background: var(--card);
    padding: 12px 14px;
}
.node-progress {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    margin-bottom: 12px;
}

.node-step {
    font-family: var(--font-mono);
    font-size: 11px;
    padding: 2px 10px;
    border-radius: 999px;
    border: none;
    background: var(--chip-bg);
    color: var(--ink-soft);
}

.node-step.success {
    color: var(--status-success);
    background: var(--success-tint);
}

.node-step.failed {
    color: var(--danger);
    background: var(--danger-tint);
}

.node-step.skipped {
    color: var(--ink-faint);
    background: var(--chip-bg);
    text-decoration: line-through;
}

.node-step.running {
    color: var(--status-running);
    background: var(--running-tint);
}

/* ---------- 运行上下文 ---------- */
.context-panel {
    margin-bottom: 12px;
}

.context-title {
    margin: 0 0 8px;
    font-size: 12px;
    color: var(--ink-soft);
}

.context-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
}

@media (max-width: 640px) {
    .context-grid {
        grid-template-columns: 1fr;
    }
}

.context-block {
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--card);
    padding: 10px 12px;
}

.context-label {
    display: block;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--accent);
    margin-bottom: 6px;
}

.context-json {
    margin: 0;
    font-family: var(--font-mono);
    font-size: 11px;
    line-height: 1.6;
    color: var(--ink);
    white-space: pre-wrap;
    word-break: break-word;
    max-height: 240px;
    overflow-y: auto;
}

.log-list {
    list-style: none;
    margin: 0;
    padding: 0;
    max-height: 260px;
    overflow-y: auto;
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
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

.detail-loading {
    font-size: 12px;
    color: var(--ink-faint);
    padding: 8px 0;
}
</style>
