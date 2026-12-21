<!--
    流程编辑器视图
    单线节点轨道（启动 → 中间 → 结束）+ 节点事件配置（开始/结束事件绑定插件）
    + 发布新版本 + 版本历史与回滚
-->
<template>
    <div class="view-inner">
        <!-- 页头：流程名 + 状态 / 版本 / 操作 -->
        <PageHeader
            kicker="FLOW EDITOR"
            :title="flow?.name ?? '加载中…'"
            sub="设置任务的工作步骤；需要自动处理时，再为步骤添加插件动作"
            icon="flow-editor"
        >
            <template #leading>
                <button class="btn ghost back-btn" @click="goBack">
                    <IconArrowLeft />
                    返回
                </button>
            </template>
            <span v-if="flow" class="badge" :class="flow.status">
                {{ statusLabel(flow.status) }}
            </span>
            <span v-if="latestVersion" class="meta-chip">最新 v{{ latestVersion.version_no }}</span>
            <button class="btn ghost" @click="openRenameFlow">
                <IconPencil />
                重命名
            </button>
            <button class="btn ghost" @click="versionModal = true">
                <IconHistory />
                版本历史
            </button>
            <button class="btn primary" @click="publishModal = true">
                <IconRocket />
                发布新版本
            </button>
            <button v-if="latestVersion && flow?.enabled" class="btn ghost" @click="continueTask">
                用此模板创建任务
            </button>
        </PageHeader>

        <!-- 单线节点轨道 -->
        <section class="workflow-board" aria-label="节点链">
            <header class="board-head">
                <span class="board-title">工作步骤</span>
                <span class="board-meta"
                    >{{ flow?.nodes.length ?? 0 }} 个步骤 · 点击步骤可修改名称和动作</span
                >
            </header>
            <div ref="railElement" class="rail" @dragover="onRailDragOver" @drop="onRailDrop">
                <template v-for="(node, index) in flow?.nodes ?? []" :key="node.id">
                    <article
                        class="rail-node"
                        :class="[
                            node.node_type,
                            {
                                'is-selected': selectedId === node.id,
                                'is-dragging': draggingNodeId === node.id,
                                'drop-before': dropNodeIndex === index
                            }
                        ]"
                        :draggable="node.node_type === 'normal'"
                        @click="selectNode(node)"
                        @dragstart="onNodeDragStart(node, $event)"
                        @dragend="onNodeDragEnd"
                    >
                        <header class="rail-node-head">
                            <span class="rail-badge">
                                <IconFlag v-if="node.node_type === 'start'" class="node-mark" />
                                <IconFlagCheckered
                                    v-else-if="node.node_type === 'end'"
                                    class="node-mark"
                                />
                                <span v-else class="node-index">{{ index }}</span>
                            </span>
                            <span class="node-type">{{ typeLabel(node.node_type) }}</span>
                            <div v-if="node.node_type === 'normal'" class="rail-node-actions">
                                <button
                                    class="icon-btn tiny danger"
                                    title="删除节点"
                                    @click="askDeleteNode(node)"
                                >
                                    <IconTrash />
                                </button>
                            </div>
                        </header>
                        <h3 class="rail-node-name">{{ node.name }}</h3>
                    </article>
                    <!-- 节点间连接线 -->
                    <span
                        v-if="index < (flow?.nodes.length ?? 0) - 1"
                        class="rail-link"
                        aria-hidden="true"
                    ></span>
                </template>

                <!-- 添加中间节点（追加到末尾） -->
                <button class="rail-add" title="添加中间节点" @click="addNode">
                    <IconPlus />
                    添加步骤
                </button>
            </div>
        </section>

        <!-- 节点配置面板 -->
        <Transition name="expand">
            <section v-if="selected" class="node-panel">
                <header class="panel-head">
                    <div class="panel-id">
                        <span class="panel-type" :class="selected.node_type">
                            {{ typeLabel(selected.node_type) }}
                        </span>
                        <h2 class="panel-title">{{ selected.name }}</h2>
                    </div>
                    <div class="panel-rename">
                        <template v-if="renaming">
                            <input
                                v-model="renameForm.name"
                                class="field inline"
                                maxlength="100"
                                aria-label="节点名称"
                                @keyup.enter="renameNode"
                            />
                            <button class="btn tiny primary" @click="renameNode">保存</button>
                            <button class="btn tiny ghost" @click="renaming = false">取消</button>
                        </template>
                        <button v-else class="btn ghost" @click="toggleRename">
                            <IconPencil />
                            重命名
                        </button>
                    </div>
                </header>

                <details :key="selected.id" class="advanced-actions">
                    <summary>
                        自动执行动作（高级） ·
                        {{
                            selected.events.start.bindings.length +
                            selected.events.end.bindings.length
                        }}
                        项
                    </summary>
                    <p class="hint-text">
                        需要自动处理时，在进入或离开这一步时执行插件；手动处理的步骤可以留空。
                    </p>
                    <div class="events-grid">
                        <!-- 开始事件 -->
                        <EventBlock
                            title="进入这一步时"
                            :bindings="selected?.events.start.bindings ?? []"
                            :plugins="plugins"
                            :draft="drafts[draftKey(selected?.id ?? 0, 'start')] ?? ''"
                            :node-id="selected?.id ?? 0"
                            event-type="start"
                            :flow-nodes="flow?.nodes ?? []"
                            @update:draft="
                                (v) => (drafts[draftKey(selected?.id ?? 0, 'start')] = v)
                            "
                            @add="
                                (params, onError) =>
                                    addBinding(selected?.id ?? 0, 'start', params, onError)
                            "
                            @remove="removeBinding"
                            @save="saveBinding"
                            @reorder="
                                (from, to) => reorderBinding(selected?.id ?? 0, 'start', from, to)
                            "
                        />
                        <!-- 结束事件 -->
                        <EventBlock
                            title="离开这一步时"
                            :bindings="selected?.events.end.bindings ?? []"
                            :plugins="plugins"
                            :draft="drafts[draftKey(selected?.id ?? 0, 'end')] ?? ''"
                            :node-id="selected?.id ?? 0"
                            event-type="end"
                            :flow-nodes="flow?.nodes ?? []"
                            @update:draft="(v) => (drafts[draftKey(selected?.id ?? 0, 'end')] = v)"
                            @add="
                                (params, onError) =>
                                    addBinding(selected?.id ?? 0, 'end', params, onError)
                            "
                            @remove="removeBinding"
                            @save="saveBinding"
                            @reorder="
                                (from, to) => reorderBinding(selected?.id ?? 0, 'end', from, to)
                            "
                        />
                    </div>
                </details>
            </section>
        </Transition>

        <!-- 发布弹窗 -->
        <Modal v-if="publishModal" title="发布新版本" @close="publishModal = false">
            <p class="hint-text">
                发布后，新任务就能选择这套步骤。已有任务继续使用原来的版本，需要时再手动升级。
            </p>
            <label class="form-label" for="publish-note">版本说明（可选）</label>
            <input
                id="publish-note"
                v-model="publishNote"
                class="field"
                maxlength="500"
                placeholder="如：新增 HTTP 上报节点"
            />
            <template #footer>
                <button class="btn ghost" @click="publishModal = false">取消</button>
                <button class="btn primary" @click="confirmPublish">
                    <IconRocket />
                    发布
                </button>
            </template>
        </Modal>

        <!-- 版本历史弹窗 -->
        <Modal v-if="versionModal" title="版本历史" @close="versionModal = false">
            <ul v-if="versions.length" class="version-list">
                <li v-for="version in versions" :key="version.id" class="version-item">
                    <div class="version-main">
                        <span class="version-no">v{{ version.version_no }}</span>
                        <div class="version-info">
                            <span class="version-note">{{
                                version.publish_note || '（无说明）'
                            }}</span>
                            <span class="version-date">{{ version.published_at }}</span>
                        </div>
                    </div>
                    <button class="btn tiny ghost" @click="askRollback(version)">
                        回滚到此版本
                    </button>
                </li>
            </ul>
            <p v-else class="hint-text">
                还没有发布过版本。设置好步骤后，点击「发布新版本」即可用于任务。
            </p>
            <template #footer>
                <button class="btn primary" @click="versionModal = false">关闭</button>
            </template>
        </Modal>

        <!-- 删除节点确认 -->
        <Modal v-if="deletingNode" title="删除节点" @close="deletingNode = null">
            <p class="hint-text">
                确定删除中间节点「{{ deletingNode.name }}」？其开始 /
                结束事件与全部插件绑定将一并清除。
            </p>
            <template #footer>
                <button class="btn ghost" @click="deletingNode = null">取消</button>
                <button class="btn danger" @click="confirmDeleteNode">删除</button>
            </template>
        </Modal>

        <!-- 回滚确认 -->
        <Modal v-if="rollingBack" title="回滚版本" @close="rollingBack = null">
            <p class="hint-text">
                将 v{{ rollingBack.version_no }}
                恢复到草稿（可再编辑后发布新版本）。历史版本不会被覆盖。
            </p>
            <template #footer>
                <button class="btn ghost" @click="rollingBack = null">取消</button>
                <button class="btn danger" @click="confirmRollback">回滚</button>
            </template>
        </Modal>

        <!-- 重命名流程弹窗 -->
        <Modal v-if="renameFlowModal" title="重命名流程" @close="renameFlowModal = false">
            <form id="rename-flow-form" class="rename-form" @submit.prevent="saveRenameFlow">
                <label class="form-label" for="rename-flow-name">流程名称</label>
                <input
                    id="rename-flow-name"
                    v-model="renameFlowForm.name"
                    class="field"
                    maxlength="100"
                    placeholder="如：订单处理"
                    required
                    autofocus
                />
                <label class="form-label" for="rename-flow-desc">描述（可选）</label>
                <textarea
                    id="rename-flow-desc"
                    v-model="renameFlowForm.description"
                    class="field"
                    rows="2"
                    maxlength="500"
                    placeholder="这条流程做什么？"
                ></textarea>
            </form>
            <template #footer>
                <button class="btn ghost" @click="renameFlowModal = false">取消</button>
                <button class="btn primary" type="submit" form="rename-flow-form">保存</button>
            </template>
        </Modal>
    </div>
</template>

<script setup lang="ts">
/**
 * 流程编辑器视图
 */

import { computed, onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type {
    EventBinding,
    FlowDetail,
    FlowNodeDetail,
    FlowVersionSummary,
    OnErrorPolicy,
    PluginSummary
} from '@shared/types'
import {
    IconArrowLeft,
    IconFlag,
    IconFlagCheckered,
    IconHistory,
    IconPencil,
    IconPlus,
    IconRocket,
    IconTrash
} from '../components/icons'
import Modal from '../components/Modal.vue'
import PageHeader from '../components/PageHeader.vue'
import EventBlock from '../components/flow/EventBlock.vue'
import { desktopApi } from '../api'
import { callApi } from '../utils/api-call'
import { FLOW_STATUS_LABELS, NODE_TYPE_LABELS } from '../utils/flow-meta'
import { showToast } from '../components/toast'

/** 流程 ID */
const props = defineProps<{ flowId: number }>()
/** 返回列表事件 */
const emit = defineEmits<{ back: [] }>()
/** 模板编辑保留任务创建来源，避免完成设置后丢失后续入口。 */
const route = useRoute()
const router = useRouter()

/** 流程详情 */
const flow = ref<FlowDetail | null>(null)
/** 已发布版本列表 */
const versions = ref<FlowVersionSummary[]>([])
/** 插件清单（绑定选择用） */
const plugins = ref<PluginSummary[]>([])
/** 当前选中节点 ID */
const selectedId = ref<number | null>(null)
/** 重命名表单 */
const renameForm = reactive({ name: '' })
/** 是否处于重命名编辑态 */
const renaming = ref(false)
/** 各事件块待选插件 key：`nodeId:eventType` → pluginKey */
const drafts = reactive<Record<string, string>>({})
/** 节点拖拽状态：被拖节点 ID / 目标插入下标（插入到 nodes[dropNodeIndex] 之前） */
const draggingNodeId = ref<number | null>(null)
const dropNodeIndex = ref<number | null>(null)
/** 节点轨道容器引用（拖放落点计算用） */
const railElement = ref<HTMLElement | null>(null)
/** 弹窗开关 */
const publishModal = ref(false)
const versionModal = ref(false)
const publishNote = ref('')
/** 重命名流程弹窗开关 */
const renameFlowModal = ref(false)
/** 重命名流程表单 */
const renameFlowForm = reactive({ name: '', description: '' })
/** 待删除节点 / 待回滚版本 */
const deletingNode = ref<FlowNodeDetail | null>(null)
const rollingBack = ref<FlowVersionSummary | null>(null)

/** 当前选中的节点详情 */
const selected = computed(
    () => flow.value?.nodes.find((node) => node.id === selectedId.value) ?? null
)

/**
 * 选中节点并同步重命名输入框显示该节点名
 *
 * @param node 节点
 */
function selectNode(node: FlowNodeDetail): void {
    selectedId.value = node.id
    renameForm.name = node.name
    renaming.value = false
}

/**
 * 进入重命名编辑态
 */
function toggleRename(): void {
    renameForm.name = selected.value?.name ?? ''
    renaming.value = true
}

/** 最新版本 */
const latestVersion = computed(() => (versions.value.length ? versions.value[0] : null))

/**
 * 组合事件块草稿键
 *
 * @param nodeId 节点 ID
 * @param eventType 事件类型
 * @returns 键
 */
function draftKey(nodeId: number, eventType: string): string {
    return `${nodeId}:${eventType}`
}

/**
 * 加载流程详情、版本与插件清单
 */
async function load(): Promise<void> {
    const data = await callApi(() => desktopApi.flow.get(props.flowId), '加载流程失败')
    if (data) {
        flow.value = data
        if (selectedId.value === null || !data.nodes.some((n) => n.id === selectedId.value)) {
            selectedId.value = data.nodes[0]?.id ?? null
            renameForm.name = data.nodes[0]?.name ?? ''
        }
    }
    const versionList = await callApi(
        () => desktopApi.flow.version.list(props.flowId),
        '加载版本失败'
    )
    if (versionList) {
        versions.value = versionList
    }
    const pluginList = await callApi(() => desktopApi.plugin.list(), '加载插件失败')
    if (pluginList) {
        plugins.value = pluginList
    }
}

/**
 * 重命名当前节点
 */
async function renameNode(): Promise<void> {
    if (!selected.value || !renameForm.name.trim()) return
    const ok = await callApi(
        () => desktopApi.flow.node.update(selected.value!.id, { name: renameForm.name.trim() }),
        '重命名失败'
    )
    if (ok) {
        showToast('节点已重命名', 'success')
        renaming.value = false
        await load()
    }
}

/**
 * 打开重命名弹窗并回填当前流程信息
 */
function openRenameFlow(): void {
    if (!flow.value) return
    renameFlowForm.name = flow.value.name
    renameFlowForm.description = flow.value.description
    renameFlowModal.value = true
}

/**
 * 保存流程名称与描述
 */
async function saveRenameFlow(): Promise<void> {
    if (!flow.value || !renameFlowForm.name.trim()) return
    const updated = await callApi(
        () =>
            desktopApi.flow.update(flow.value!.id, {
                name: renameFlowForm.name.trim(),
                description: renameFlowForm.description
            }),
        '重命名失败'
    )
    if (updated) {
        showToast('流程已重命名', 'success')
        renameFlowModal.value = false
        await load()
    }
}

/**
 * 添加中间节点（追加到末尾）
 */
async function addNode(): Promise<void> {
    if (!flow.value) return
    const node = await callApi(
        () => desktopApi.flow.node.add({ flow_id: flow.value!.id, name: '新节点' }),
        '添加节点失败'
    )
    if (node) {
        showToast('已添加中间节点', 'success')
        await load()
        selectedId.value = node.id
        renameForm.name = node.name
    }
}

/**
 * 计算中间节点拖拽后的目标 position（1 起）
 * 将节点插入到 nodes[targetIndex] 之前，按其前方中间节点数量 + 1 换算为 position
 *
 * @param targetIndex 目标插入下标（nodes 数组）
 * @returns 目标 position
 */
function positionOfDrop(targetIndex: number): number {
    const nodes = flow.value?.nodes ?? []
    const endIndex = nodes.length - 1
    const target = Math.min(Math.max(targetIndex, 1), endIndex)
    const before = nodes.slice(0, target).filter((item) => item.node_type === 'normal').length
    return before + 1
}

/**
 * 节点拖拽开始
 *
 * @param node 节点
 * @param event 事件
 */
function onNodeDragStart(node: FlowNodeDetail, event: DragEvent): void {
    if (node.node_type !== 'normal') {
        event.preventDefault()
        return
    }
    draggingNodeId.value = node.id
    if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', String(node.id))
    }
}

/**
 * 轨道上拖拽经过：按鼠标横向位置确定插入下标（节点左半插前 / 右半插后，
 * 空隙处按最近节点中心计算），保证任何落点都有有效插入位置
 *
 * @param event 事件
 */
function onRailDragOver(event: DragEvent): void {
    if (draggingNodeId.value === null) return
    event.preventDefault()
    if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'move'
    }
    const elements = railElement.value?.querySelectorAll<HTMLElement>('.rail-node') ?? []
    if (!elements.length) return
    let insert = elements.length
    for (let i = 0; i < elements.length; i++) {
        const rect = elements[i].getBoundingClientRect()
        if (event.clientX < rect.left + rect.width / 2) {
            insert = i
            break
        }
    }
    // 起 / 终节点固定不可排序：插入点只允许在首个中间节点之前（index 1）到结束节点之前（index len-1）
    dropNodeIndex.value = Math.min(Math.max(insert, 1), elements.length - 1)
}

/**
 * 判断节点移动到指定 position 后顺序是否真正变化
 * 与后端 moveNode 完全一致的模拟重排算法，避免边界（拖到起 / 终节点被 clamp）
 * 引起"未变化却提示已排序"的误报
 *
 * @param nodeId 节点 ID
 * @param toPosition 目标 position（1 起）
 * @returns 是否变化
 */
function wouldReorder(nodeId: number, toPosition: number): boolean {
    const middleIds =
        flow.value?.nodes.filter((item) => item.node_type === 'normal').map((item) => item.id) ?? []
    const fromIndex = middleIds.indexOf(nodeId)
    if (fromIndex < 0) return false
    const ids = [...middleIds]
    const [moved] = ids.splice(fromIndex, 1)
    const targetIndex = Math.min(Math.max(toPosition - 1, 0), ids.length)
    ids.splice(targetIndex, 0, moved)
    return ids.some((id, i) => id !== middleIds[i])
}

/**
 * 轨道上放下：移动被拖节点到计算出的插入位置；顺序未变化时静默跳过
 *
 * @param event 事件
 */
async function onRailDrop(event: DragEvent): Promise<void> {
    event.preventDefault()
    if (draggingNodeId.value === null || !flow.value) return
    const node = flow.value.nodes.find((item) => item.id === draggingNodeId.value)
    const targetIndex = dropNodeIndex.value ?? flow.value.nodes.length
    draggingNodeId.value = null
    dropNodeIndex.value = null
    if (!node) return
    const toPosition = positionOfDrop(targetIndex)
    // 拖到起 / 终节点附近被 clamp 后若重排结果不变，无需调用接口
    if (!wouldReorder(node.id, toPosition)) return
    const ok = await callApi(
        () => desktopApi.flow.node.move(node.id, { to_position: toPosition }),
        '移动失败'
    )
    if (ok) {
        showToast('节点已排序', 'success')
        await load()
    }
}

/**
 * 节点拖拽结束：清空全部拖拽状态
 */
function onNodeDragEnd(): void {
    draggingNodeId.value = null
    dropNodeIndex.value = null
}

/**
 * 重排插件绑定顺序：按新顺序逐个写回 sort_order 并刷新
 *
 * @param nodeId 节点 ID
 * @param eventType 事件类型
 * @param from 源下标
 * @param to 目标插入下标
 */
async function reorderBinding(
    nodeId: number,
    eventType: string,
    from: number,
    to: number
): Promise<void> {
    const event = flow.value?.nodes.find((item) => item.id === nodeId)?.events[eventType as 'start']
    const bindings = [...(event?.bindings ?? [])]
    const [moved] = bindings.splice(from, 1)
    if (!moved) return
    bindings.splice(to > from ? to - 1 : to, 0, moved)
    // 拖放后顺序未变化（原地拖放）时静默跳过
    let unchanged = true
    for (let i = 0; i < bindings.length; i++) {
        if (bindings[i].id !== (event?.bindings ?? [])[i].id) {
            unchanged = false
            break
        }
    }
    if (unchanged) return
    for (let i = 0; i < bindings.length; i++) {
        const ok = await callApi(
            () => desktopApi.flow.event.updateBinding(bindings[i].id, { sort_order: i }),
            '保存顺序失败'
        )
        if (!ok) return
    }
    showToast('绑定顺序已保存', 'success')
    await load()
}

/**
 * 弹出删除节点确认
 *
 * @param node 节点
 */
function askDeleteNode(node: FlowNodeDetail): void {
    deletingNode.value = node
}

/**
 * 确认删除节点
 */
async function confirmDeleteNode(): Promise<void> {
    const node = deletingNode.value
    if (!node) return
    const ok = await callApi(() => desktopApi.flow.node.delete(node.id), '删除节点失败')
    if (ok) {
        showToast('节点已删除', 'success')
        deletingNode.value = null
        await load()
    }
}

/**
 * 添加插件绑定
 *
 * @param nodeId 节点 ID
 * @param eventType 事件类型
 * @param params 插件参数（统一弹窗中填写）
 * @param onError 失败策略
 */
async function addBinding(
    nodeId: number,
    eventType: string,
    params?: Record<string, unknown>,
    onError?: OnErrorPolicy
): Promise<void> {
    const pluginKey = drafts[draftKey(nodeId, eventType)]
    if (!pluginKey) {
        showToast('请先选择插件', 'info')
        return
    }
    const event = flow.value?.nodes.find((item) => item.id === nodeId)?.events[eventType as 'start']
    if (!event || !event.event_id) {
        showToast('事件不存在', 'error')
        return
    }
    const binding = await callApi(
        () =>
            desktopApi.flow.event.bindPlugin({
                event_id: event.event_id,
                plugin_key: pluginKey,
                params,
                on_error: onError
            }),
        '绑定插件失败'
    )
    if (binding) {
        showToast('已绑定插件', 'success')
        drafts[draftKey(nodeId, eventType)] = ''
        await load()
    }
}

/**
 * 解除插件绑定
 *
 * @param binding 绑定
 */
async function removeBinding(binding: EventBinding): Promise<void> {
    const ok = await callApi(() => desktopApi.flow.event.unbindPlugin(binding.id), '解除绑定失败')
    if (ok) {
        showToast('已解除绑定', 'success')
        await load()
    }
}

/**
 * 保存绑定编辑
 *
 * @param binding 绑定
 * @param params 参数
 * @param onError 失败策略
 */
async function saveBinding(
    binding: EventBinding,
    params: Record<string, unknown>,
    onError: OnErrorPolicy
): Promise<void> {
    const ok = await callApi(
        () => desktopApi.flow.event.updateBinding(binding.id, { params, on_error: onError }),
        '保存绑定失败'
    )
    if (ok) {
        showToast('绑定已保存', 'success')
        await load()
    }
}

/**
 * 返回模板列表，保留未完成的任务创建路径。
 * @author xiangwei
 */
function goBack(): void {
    if (route.query.returnTo === 'task') {
        void router.push({ path: '/flows', query: { returnTo: 'task' } })
    } else {
        emit('back')
    }
}

/**
 * 使用当前已发布模板继续创建任务。
 * @author xiangwei
 */
function continueTask(): void {
    void router.push({ path: '/tasks', query: { create: '1', flow: String(props.flowId) } })
}

/**
 * 发布当前模板，从任务创建进入时接回原表单。
 * @author xiangwei
 */
async function confirmPublish(): Promise<void> {
    const ok = await callApi(
        () => desktopApi.flow.publish(props.flowId, { note: publishNote.value }),
        '发布失败'
    )
    if (ok) {
        showToast(`已发布 v${ok.version_no}`, 'success')
        publishModal.value = false
        publishNote.value = ''
        await load()
        if (route.query.returnTo === 'task') continueTask()
    }
}

/**
 * 弹出回滚确认
 *
 * @param version 版本
 */
function askRollback(version: FlowVersionSummary): void {
    rollingBack.value = version
}

/**
 * 确认回滚
 */
async function confirmRollback(): Promise<void> {
    const version = rollingBack.value
    if (!version) return
    const ok = await callApi(
        () => desktopApi.flow.version.rollback(props.flowId, { version_id: version.id }),
        '回滚失败'
    )
    if (ok) {
        showToast(`已回滚到 v${version.version_no}`, 'success')
        rollingBack.value = null
        versionModal.value = false
        await load()
    }
}

/**
 * 流程状态中文标签
 *
 * @param status 状态
 * @returns 中文标签
 */
function statusLabel(status: FlowDetail['status']): string {
    return FLOW_STATUS_LABELS[status]
}

/**
 * 节点类型中文标签
 *
 * @param type 类型
 * @returns 中文标签
 */
function typeLabel(type: FlowNodeDetail['node_type']): string {
    return NODE_TYPE_LABELS[type]
}

onMounted(load)
</script>

<style scoped>
/* ---------- 版本 chip ---------- */
.meta-chip {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-soft);
    border: none;
    border-radius: 999px;
    background: var(--soft);
    padding: 2px 9px;
}

/* ---------- 节点链板 ---------- */
.workflow-board {
    background: var(--soft);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    padding: 14px 12px 16px 14px;
    margin-bottom: 20px;
}

.board-head {
    display: flex;
    align-items: baseline;
    gap: 10px;
    padding: 0 6px;
    margin-bottom: 12px;
}

.board-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--ink);
}

.board-meta {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-faint);
}

/* ---------- 节点轨道 ---------- */
.rail {
    display: flex;
    align-items: stretch;
    gap: 8px;
    overflow-x: auto;
    padding: 4px 2px 8px;
}

.rail-node {
    position: relative;
    min-width: 150px;
    max-width: 150px;
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--card);
    padding: 10px 12px 11px;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 7px;
    transition:
        border-color var(--dur-base) var(--ease-motion),
        box-shadow var(--dur-base) var(--ease-motion);
    flex-shrink: 0;
}

.rail-node:hover {
    border-color: var(--line-strong);
}

/* 中间节点可拖拽，起 / 终节点固定不可拖 */
.rail-node.normal {
    cursor: grab;
}

.rail-node.normal:active {
    cursor: grabbing;
}

.rail-node.start,
.rail-node.end {
    cursor: default;
}

.rail-node.is-selected {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--focus-ring);
}

.rail-node-head {
    display: flex;
    align-items: center;
    gap: 7px;
}

.rail-badge {
    width: 26px;
    height: 26px;
    border-radius: var(--radius-sm);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--soft);
    color: var(--accent);
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 600;
    flex-shrink: 0;
}

.rail-node.start .rail-badge,
.rail-node.end .rail-badge {
    background: var(--accent-soft);
    color: var(--accent-ink);
}

.node-mark {
    width: 14px;
    height: 14px;
}

.node-index {
    font-family: var(--font-mono);
    font-size: 11px;
}

.node-type {
    font-family: var(--font-mono);
    font-size: 10px;
    letter-spacing: 0.1em;
    color: var(--ink-faint);
    text-transform: uppercase;
}

.rail-node-name {
    font-size: 13px;
    font-weight: 600;
    line-height: 1.4;
    margin: 0;
    word-break: break-word;
}

/* 节点操作按钮：hover 时淡入卡片右上角 */
.rail-node-actions {
    position: absolute;
    top: 7px;
    right: 7px;
    display: flex;
    gap: 2px;
    opacity: 0;
    transition: opacity var(--dur-fast) var(--ease-motion);
}

.rail-node:hover .rail-node-actions,
.rail-node.is-selected .rail-node-actions {
    opacity: 1;
}

/* 节点间连接线 */
.rail-link {
    align-self: center;
    width: 30px;
    height: 2px;
    background: transparent;
    border-top: 2px dotted var(--line-strong);
    position: relative;
    flex-shrink: 0;
}

.rail-link::before {
    content: '';
    position: absolute;
    left: 50%;
    top: -2.5px;
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background: var(--accent-soft);
    transform: translateX(-50%);
}

.rail-link::after {
    content: '';
    position: absolute;
    right: -5px;
    top: -3.5px;
    border: 4.5px solid transparent;
    border-left: 7px solid var(--accent);
}

/* 添加节点按钮 */
.rail-add {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    border: 1px dashed var(--line-strong);
    border-radius: var(--radius-card);
    background: transparent;
    color: var(--ink-soft);
    font-size: 12px;
    padding: 10px 18px;
    cursor: pointer;
    transition:
        color var(--dur-base) var(--ease-motion),
        border-color var(--dur-base) var(--ease-motion),
        background var(--dur-base) var(--ease-motion);
    flex-shrink: 0;
    align-self: stretch;
}

.rail-add:hover {
    color: var(--accent);
    border-color: var(--accent);
    background: var(--accent-soft);
}

/* ---------- 节点配置面板 ---------- */
.node-panel {
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    padding: 18px;
}

.panel-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    margin-bottom: 16px;
    padding-bottom: 14px;
    border-bottom: 1px solid var(--line);
}

.panel-id {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
}

.panel-type {
    font-family: var(--font-mono);
    font-size: 10px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    padding: 3px 10px;
    border-radius: 999px;
    background: var(--soft);
    color: var(--ink-soft);
    flex-shrink: 0;
}

.panel-type.start,
.panel-type.end {
    background: var(--accent-soft);
    color: var(--accent-ink);
}

.panel-title {
    font-size: 14px;
    font-weight: 600;
    margin: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.panel-meta {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-faint);
    flex-shrink: 0;
}

.panel-rename {
    display: flex;
    gap: 8px;
    align-items: center;
}

.field.inline {
    width: 180px;
    padding: 4px 10px;
    font-size: 12px;
}

/*
 * 两列等宽：必须用 minmax(0, 1fr) 而不是 1fr。
 * 1fr 的最小值取 min-content，而绑定参数摘要是 nowrap 的长文本（模板变量串很长），
 * 一旦某条参数太长，该列会被撑到内容宽度（实测 2303px），整块面板横向溢出。
 */
.events-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 16px;
}

.advanced-actions summary {
    cursor: pointer;
    color: var(--ink-soft);
    font-size: 13px;
    font-weight: 600;
}

.advanced-actions[open] summary {
    margin-bottom: 12px;
}

/* 双列太窄时事件块内容挤压换行，抬高中断点让模块提前上下堆叠保持全宽 */
@media (max-width: 1024px) {
    .events-grid {
        grid-template-columns: 1fr;
    }
}

/* ---------- 弹窗内容 ---------- */
.hint-text {
    font-size: 12px;
    line-height: 1.7;
    color: var(--ink-soft);
    margin: 0 0 12px;
}

/* 重命名流程表单：上下堆叠 */
.rename-form {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.form-label {
    display: block;
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-soft);
    margin: 8px 0 6px;
}

.version-list {
    list-style: none;
    margin: 0;
    padding: 0;
}

.version-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 4px;
    border-bottom: 1px solid var(--line);
}

.version-item:last-child {
    border-bottom: none;
}

.version-main {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
}

.version-no {
    font-family: var(--font-mono);
    font-weight: 600;
    color: var(--accent);
    font-size: 12px;
}

.version-info {
    display: flex;
    flex-direction: column;
    min-width: 0;
}

.version-note {
    font-size: 12px;
    word-break: break-word;
}

.version-date {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-faint);
}
</style>
