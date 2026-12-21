<!--
    流程列表视图
    展示全部流程（状态 / 版本号 / 节点数），支持新建、删除、进入编辑器
-->
<template>
    <div class="view-inner">
        <PageHeader
            kicker="FLOW LINES"
            title="流程模板"
            sub="设置一项工作要经过哪些步骤，例如排查、修复、验证；发布后即可用于任务"
            icon="flow"
        >
            <button class="btn ghost" title="从 .flow 文件导入流程" @click="importFlow">
                <IconFileImport />
                导入
            </button>
            <button class="btn ghost" title="实际执行流程插件，检查步骤和参数" @click="openTest">
                <IconPlay />
                流程测试
            </button>
            <button class="btn primary" @click="createModalOpen = true">
                <IconPlus />
                新建流程模板
            </button>
            <button v-if="returnToTask" class="btn ghost" @click="continueTask()">
                继续创建任务
            </button>
        </PageHeader>

        <!-- 流程卡片（过渡组：交错进场 + 删除/重排平滑） -->
        <TransitionGroup v-if="flows.length" name="list" tag="section" class="flow-grid">
            <article
                v-for="(flow, index) in flows"
                :key="flow.id"
                class="flow-card card-hover"
                :style="{ '--item-delay': `${index * 60}ms` }"
                @dblclick="open(flow.id)"
            >
                <header class="flow-card-head">
                    <h3 class="flow-name">{{ flow.name }}</h3>
                    <span class="badge" :class="flow.status">{{ statusLabel(flow.status) }}</span>
                </header>
                <p class="flow-desc" :class="{ 'is-empty': !flow.description }">
                    {{ flow.description || '（暂无描述）' }}
                </p>
                <div class="flow-meta">
                    <span class="meta-chip">v{{ flow.latest_version_no }}</span>
                    <span class="meta-chip">{{ flow.node_count }} 个中间节点</span>
                    <span class="meta-chip">{{ flow.updated_at }}</span>
                    <span v-if="!flow.enabled" class="meta-chip disabled">已停用</span>
                </div>
                <footer class="flow-actions">
                    <button
                        v-if="flow.latest_version_no > 0 && flow.enabled"
                        class="btn tiny primary"
                        @click="continueTask(flow.id)"
                    >
                        用于任务
                    </button>
                    <button class="btn tiny" @click="open(flow.id)">
                        <IconPencil />
                        编辑
                    </button>
                    <details class="more-actions">
                        <summary class="btn tiny ghost">更多操作</summary>
                        <div class="more-actions-menu">
                            <button class="btn tiny" @click="exportFlow(flow)">
                                <IconFileExport />
                                导出
                            </button>
                            <button class="btn tiny danger" @click="askDelete(flow)">
                                <IconTrash />
                                删除
                            </button>
                        </div>
                    </details>
                </footer>
            </article>
        </TransitionGroup>

        <!-- 空状态 -->
        <p v-if="loading && !flows.length" class="list-hint" role="status">正在加载流程模板…</p>
        <div v-else-if="loadFailed && !flows.length" class="list-hint">
            流程模板加载失败。
            <button class="btn ghost" @click="load">重新加载</button>
        </div>
        <EmptyState
            v-else-if="!flows.length"
            rail
            title="还没有流程模板"
            sub="新建模板、设置工作步骤，再发布用于任务。已有的 .flow 文件也可以直接导入。"
        />

        <!-- 新建流程弹窗 -->
        <Modal v-if="createModalOpen" title="新建流程模板" @close="createModalOpen = false">
            <form id="create-flow-form" class="create-form" @submit.prevent="submitCreate">
                <label class="form-label" for="flow-name">模板名称</label>
                <input
                    id="flow-name"
                    v-model="createForm.name"
                    class="field"
                    maxlength="100"
                    placeholder="如：订单处理"
                    required
                    autofocus
                />
                <label class="form-label" for="flow-desc">描述（可选）</label>
                <textarea
                    id="flow-desc"
                    v-model="createForm.description"
                    class="field"
                    rows="2"
                    maxlength="500"
                    placeholder="这套步骤适合处理什么工作？"
                ></textarea>
            </form>
            <template #footer>
                <button class="btn ghost" @click="createModalOpen = false">取消</button>
                <button
                    class="btn primary"
                    type="submit"
                    form="create-flow-form"
                    :disabled="creating || !createForm.name.trim()"
                >
                    {{ creating ? '创建中…' : '创建并设置步骤' }}
                </button>
            </template>
        </Modal>

        <!-- 删除确认弹窗 -->
        <Modal v-if="deleting" title="删除流程" @close="deleting = null">
            <p class="confirm-text">
                确定删除「{{
                    deleting.name
                }}」？节点、事件绑定与全部版本快照将一并清除，运行历史保留。
            </p>
            <template #footer>
                <button class="btn ghost" @click="deleting = null">取消</button>
                <button class="btn danger" @click="confirmDelete">删除</button>
            </template>
        </Modal>
    </div>
</template>

<script setup lang="ts">
/**
 * 流程列表视图
 */

import { computed, onActivated, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { FlowSummary } from '@shared/types'
import {
    IconFileExport,
    IconFileImport,
    IconPencil,
    IconPlay,
    IconPlus,
    IconTrash
} from '../components/icons'
import Modal from '../components/Modal.vue'
import PageHeader from '../components/PageHeader.vue'
import EmptyState from '../components/EmptyState.vue'
import { desktopApi } from '../api'
import { callApi } from '../utils/api-call'
import { FLOW_STATUS_LABELS } from '../utils/flow-meta'
import { showToast } from '../components/toast'

/** 流程列表 */
const flows = ref<FlowSummary[]>([])
/** 新建弹窗开关 */
const createModalOpen = ref(false)
/** 待删除流程（非空时展示确认弹窗） */
const deleting = ref<FlowSummary | null>(null)
/** 新建表单 */
const createForm = reactive({ name: '', description: '' })
/** 流程列表的加载状态。 */
const loading = ref(false)
const loadFailed = ref(false)
/** 创建模板是否正在提交。 */
const creating = ref(false)
/** 来源为未完成的任务创建时，沿用同一条返回路径。 */
const route = useRoute()
const router = useRouter()
const returnToTask = computed(() => route.query.returnTo === 'task')

/** 打开编辑器事件 */
const emit = defineEmits<{ open: [flowId: number]; run: [] }>()

/**
 * 加载流程列表
 */
async function load(): Promise<void> {
    loading.value = true
    const data = await callApi(() => desktopApi.flow.list(), '加载流程失败')
    loading.value = false
    loadFailed.value = !data
    if (data) {
        flows.value = data
    }
}

/**
 * 打开流程编辑器
 *
 * @param flowId 流程 ID
 */
function open(flowId: number): void {
    if (returnToTask.value) {
        void router.push({ path: `/flows/${flowId}/edit`, query: { returnTo: 'task' } })
    } else {
        emit('open', flowId)
    }
}

/**
 * 打开流程测试并保留任务创建来源。
 * @author xiangwei
 */
function openTest(): void {
    if (returnToTask.value) {
        void router.push({ path: '/flows/run', query: { returnTo: 'task' } })
    } else {
        emit('run')
    }
}

/**
 * 返回现有的新建任务表单，可预选指定模板。
 * @param flowId 已发布的流程模板编号
 * @author xiangwei
 */
function continueTask(flowId?: number): void {
    void router.push({
        path: '/tasks',
        query: { create: '1', ...(flowId ? { flow: String(flowId) } : {}) }
    })
}

/**
 * 提交新建流程
 */
async function submitCreate(): Promise<void> {
    if (!createForm.name.trim() || creating.value) return
    creating.value = true
    const created = await callApi(
        () =>
            desktopApi.flow.create({
                name: createForm.name.trim(),
                description: createForm.description
            }),
        '创建流程失败'
    )
    creating.value = false
    if (created) {
        showToast(`流程「${created.name}」已创建`, 'success')
        createModalOpen.value = false
        createForm.name = ''
        createForm.description = ''
        await load()
        open(created.id)
    }
}

/**
 * 弹出删除确认
 *
 * @param flow 待删除流程
 */
function askDelete(flow: FlowSummary): void {
    deleting.value = flow
}

/**
 * 导入流程：主进程弹文件选择框，导入后刷新列表
 */
async function importFlow(): Promise<void> {
    const imported = await callApi(() => desktopApi.flow.importFile(), '导入流程失败')
    if (imported) {
        showToast(`流程「${imported.name}」已导入`, 'success')
        await load()
    }
}

/**
 * 导出流程：主进程弹保存对话框，写入 .flow 文件
 *
 * @param flow 待导出流程
 */
async function exportFlow(flow: FlowSummary): Promise<void> {
    const filePath = await callApi(() => desktopApi.flow.exportFile(flow.id), '导出流程失败')
    if (filePath) {
        showToast(`流程「${flow.name}」已导出：${filePath}`, 'success')
    }
}

/**
 * 确认删除流程
 */
async function confirmDelete(): Promise<void> {
    const flow = deleting.value
    if (!flow) return
    const ok = await callApi(() => desktopApi.flow.delete(flow.id), '删除流程失败')
    if (ok) {
        showToast(`流程「${flow.name}」已删除`, 'success')
        deleting.value = null
        await load()
    }
}

/**
 * 流程状态中文标签
 *
 * @param status 状态
 * @returns 中文标签
 */
function statusLabel(status: FlowSummary['status']): string {
    return FLOW_STATUS_LABELS[status]
}

// 页面挂载与每次切回页签时刷新流程列表（缓存浏览位置，数据保持最新）
onActivated(load)
</script>

<style scoped>
/* ---------- 流程卡片网格（原型 v1：三列卡片） ---------- */
.flow-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 14px;
}

@media (max-width: 1180px) {
    .flow-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }
}

@media (max-width: 760px) {
    .flow-grid {
        grid-template-columns: 1fr;
    }
}

.flow-card {
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--card);
    padding: 16px;
    display: grid;
    grid-template-columns: 1fr;
    grid-template-areas:
        'head'
        'desc'
        'meta'
        'actions';
    align-items: start;
    gap: 10px;
    cursor: pointer;
}

.flow-card-head {
    grid-area: head;
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
}

.flow-name {
    font-size: 14px;
    font-weight: 600;
    margin: 0;
    word-break: break-word;
}

.flow-desc {
    grid-area: desc;
    font-size: 12px;
    color: var(--ink-soft);
    margin: 0;
    line-height: 1.6;
    word-break: break-word;
}

.flow-desc.is-empty {
    color: var(--ink-faint);
}

.flow-meta {
    grid-area: meta;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}

/* 元数据芯片：药丸形，数值 / 版本用等宽字体 */
.meta-chip {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-soft);
    border: none;
    border-radius: 999px;
    background: var(--soft);
    padding: 2px 9px;
}

.meta-chip.disabled {
    color: var(--danger);
    background: var(--danger-tint);
}

/* 常用操作直接展示，管理操作按需展开。 */
.flow-actions {
    grid-area: actions;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
}

/* ---------- 新建表单 ---------- */
.create-form {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.form-label {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-soft);
    margin-top: 4px;
}

.confirm-text {
    margin: 0;
    font-size: 13px;
    line-height: 1.7;
    color: var(--ink-soft);
}

.list-hint {
    padding: 32px 0;
    text-align: center;
    color: var(--ink-soft);
}
</style>
