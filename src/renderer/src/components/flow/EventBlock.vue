<!--
    事件块组件
    展示一个节点事件的插件绑定列表：绑定行展示插件名 / 参数摘要 / 失败策略，
    支持拖拽排序、删除；添加与编辑共用同一弹窗（动态参数表单 + 失败策略分段选择 + 变量提示）
-->
<template>
    <section class="event-block">
        <header class="event-head">
            <span class="event-dot" aria-hidden="true"></span>
            <h3 class="event-title">{{ title }}</h3>
            <span class="event-count">{{ bindings.length }}</span>
        </header>

        <ul
            v-if="bindings.length"
            ref="listElement"
            class="binding-list"
            @dragover="onListDragOver"
            @drop="onListDrop"
        >
            <li
                v-for="(binding, index) in bindings"
                :key="binding.id"
                class="binding-item"
                :class="{
                    'is-dragging': dragIndex === index,
                    'drop-hint':
                        dragIndex !== null && dropOverIndex === index && index !== dragIndex,
                    'drop-hint-last':
                        dragIndex !== null &&
                        dropOverIndex === index + 1 &&
                        index === bindings.length - 1 &&
                        index !== dragIndex
                }"
                :draggable="true"
                @dragstart="onStart(index, $event)"
                @dragend="onEnd"
            >
                <button class="binding-main" title="点击编辑参数" @click="openEdit(binding)">
                    <span class="binding-title">
                        <span class="binding-name">{{ pluginName(binding.plugin_key) }}</span>
                        <span class="binding-key">{{ binding.plugin_key }}</span>
                        <span class="binding-meta" :class="binding.on_error">
                            {{ onErrorLabel(binding.on_error) }}
                        </span>
                    </span>
                    <span v-if="paramsSummaryOf(binding).length" class="binding-params">
                        <code
                            v-for="item in paramsSummaryOf(binding)"
                            :key="item.label"
                            class="binding-param"
                        >
                            {{ item.label }}: {{ item.value }}
                        </code>
                    </span>
                </button>
                <button class="icon-btn danger" title="解除绑定" @click="emit('remove', binding)">
                    <IconTrash />
                </button>
            </li>
        </ul>
        <div v-else class="binding-empty">
            <IconPuzzle class="binding-empty-icon" />
            <span>暂无绑定插件</span>
        </div>

        <!-- 添加绑定 -->
        <div class="binding-add">
            <AppSelect
                :model-value="draft"
                :options="bindingOptions"
                placeholder="选择插件…"
                aria-label="选择插件"
                @update:model-value="(v) => emit('update:draft', v as string)"
            />
            <button class="btn tiny" @click="openAdd">
                <IconPlus />
                添加
            </button>
        </div>
    </section>

    <!-- 添加 / 编辑统一弹窗：参数表单 + 失败策略分段选择 -->
    <Modal
        v-if="panel"
        :title="panel.mode === 'add' ? `添加插件：${panelName}` : `编辑插件：${panelName}`"
        @close="panel = null"
    >
        <PluginParamsForm
            ref="formRef"
            :schema="panelSchema"
            :initial-values="panelInitialValues"
            id-prefix="panel"
        />
        <div class="policy-field">
            <span class="policy-label">失败策略</span>
            <div class="policy-seg" role="radiogroup" aria-label="失败策略">
                <button
                    v-for="opt in onErrorOptions"
                    :key="opt.value"
                    class="policy-opt"
                    :class="{ 'is-active': policy === opt.value }"
                    type="button"
                    @click="policy = opt.value as OnErrorPolicy"
                >
                    <span class="policy-dot" :class="opt.value"></span>
                    {{ opt.label }}
                </button>
            </div>
            <p class="policy-tip">{{ policyTip(policy) }}</p>
        </div>
        <!-- 可用上下文实时字段面板 -->
        <ContextFields :nodes="flowNodes" :plugins="plugins" />
        <template #footer>
            <button class="btn ghost" @click="panel = null">取消</button>
            <button class="btn primary" @click="confirmPanel">确定</button>
        </template>
    </Modal>
</template>

<script setup lang="ts">
/**
 * 事件块组件
 */

import { computed, ref, watch } from 'vue'
import type {
    EventBinding,
    FlowNodeDetail,
    OnErrorPolicy,
    PluginParamDef,
    PluginSummary
} from '@shared/types'
import { IconPlus, IconPuzzle, IconTrash } from '../icons'
import { ON_ERROR_LABELS } from '../../utils/flow-meta'
import { showToast } from '../toast'
import AppSelect from '../AppSelect.vue'
import Modal from '../Modal.vue'
import PluginParamsForm from './PluginParamsForm.vue'
import ContextFields from './ContextFields.vue'

/** 参数表单组件实例类型 */
type ParamsFormInstance = InstanceType<typeof PluginParamsForm>

/** 弹窗面板状态：添加 / 编辑 */
type PanelState =
    | { mode: 'add'; plugin: PluginSummary }
    | { mode: 'edit'; binding: EventBinding; plugin: PluginSummary }

/** 组件属性 */
const props = defineProps<{
    /** 事件标题 */
    title: string
    /** 绑定列表 */
    bindings: EventBinding[]
    /** 可用插件清单 */
    plugins: PluginSummary[]
    /** 待选插件 key */
    draft: string
    /** 所属节点 ID */
    nodeId: number
    /** 事件类型 */
    eventType: string
    /** 流程节点列表（供上下文实时字段面板推导 context 字段树） */
    flowNodes: FlowNodeDetail[]
}>()

/** 失败策略下拉选项（静态） */
const onErrorOptions = [
    { label: '失败中止', value: 'abort' },
    { label: '失败继续', value: 'continue' }
]

/** 添加绑定下拉选项（仅流程插件可绑定到节点事件，首项为禁用的占位提示） */
const bindingOptions = computed(() => [
    { label: '选择插件…', value: '', disabled: true },
    ...props.plugins
        .filter((plugin) => plugin.type === 'flow')
        .map((plugin) => ({
            label: `${plugin.name}（${plugin.plugin_key}）`,
            value: plugin.plugin_key
        }))
])

/** 组件事件 */
const emit = defineEmits<{
    'update:draft': [value: string]
    /** 添加绑定（统一弹窗提交，携带参数与失败策略） */
    add: [params?: Record<string, unknown>, onError?: OnErrorPolicy]
    remove: [binding: EventBinding]
    /** 保存编辑（统一弹窗提交，携带参数与失败策略） */
    save: [binding: EventBinding, params: Record<string, unknown>, onError: OnErrorPolicy]
    /** 拖拽排序：源下标 → 目标插入下标 */
    reorder: [from: number, to: number]
}>()

/** 弹窗面板（null 表示关闭） */
const panel = ref<PanelState | null>(null)
/** 弹窗内失败策略当前值 */
const policy = ref<OnErrorPolicy>('abort')
/** 弹窗参数表单实例 */
const formRef = ref<ParamsFormInstance | null>(null)

/** 拖拽排序状态：被拖绑定下标 / 目标插入下标 */
const dragIndex = ref<number | null>(null)
const dropOverIndex = ref<number | null>(null)
/** 绑定列表容器引用（拖放落点计算用） */
const listElement = ref<HTMLElement | null>(null)

/** 弹窗标题插件名 */
const panelName = computed(() => {
    if (!panel.value) return ''
    return panel.value.mode === 'add'
        ? panel.value.plugin.name
        : pluginName(panel.value.binding.plugin_key)
})

/** 弹窗参数定义 */
const panelSchema = computed<PluginParamDef[]>(() => {
    if (!panel.value) return []
    return panel.value.mode === 'add'
        ? panel.value.plugin.params_schema
        : schemaOf(panel.value.binding)
})

/** 弹窗初始参数值：编辑用绑定已有值，添加用参数默认值 */
const panelInitialValues = computed(() => {
    if (!panel.value) return {}
    if (panel.value.mode === 'add') {
        const values: Record<string, unknown> = {}
        for (const param of panel.value.plugin.params_schema) {
            values[param.key] = param.default
        }
        return values
    }
    return initialValuesOf(panel.value.binding)
})

/**
 * 打开添加弹窗（统一弹窗：即使插件无参数也可选失败策略）
 */
function openAdd(): void {
    const plugin = props.plugins.find((item) => item.plugin_key === props.draft)
    if (!plugin) {
        showToast('请先选择插件', 'info')
        return
    }
    panel.value = { mode: 'add', plugin }
    policy.value = 'abort'
}

/**
 * 打开编辑弹窗
 *
 * @param binding 绑定
 */
function openEdit(binding: EventBinding): void {
    const plugin = props.plugins.find((item) => item.plugin_key === binding.plugin_key)
    if (!plugin) return
    panel.value = { mode: 'edit', binding, plugin }
    policy.value = binding.on_error
}

/**
 * 确认弹窗：校验通过后按模式提交（添加 / 编辑）
 */
function confirmPanel(): void {
    if (!panel.value) return
    if (!formRef.value?.validate()) {
        showToast('参数校验未通过，请检查表单', 'error')
        return
    }
    if (panel.value.mode === 'add') {
        emit('add', formRef.value.getValues(), policy.value)
    } else {
        emit('save', panel.value.binding, formRef.value.getValues(), policy.value)
    }
    panel.value = null
}

/**
 * 取绑定所属插件的参数定义
 *
 * @param binding 绑定
 * @returns 参数定义列表
 */
function schemaOf(binding: EventBinding): PluginParamDef[] {
    return (
        props.plugins.find((plugin) => plugin.plugin_key === binding.plugin_key)?.params_schema ??
        []
    )
}

/**
 * 构建绑定编辑的初始参数值：绑定已有值优先，缺省回退参数默认值
 *
 * @param binding 绑定
 * @returns 初始参数值
 */
function initialValuesOf(binding: EventBinding): Record<string, unknown> {
    const values: Record<string, unknown> = {}
    for (const param of schemaOf(binding)) {
        const current = (binding.params ?? {})[param.key]
        values[param.key] = current !== undefined ? current : param.default
    }
    return values
}

/**
 * 提取绑定参数摘要（取前 2 个参数的 label: value 展示）
 *
 * @param binding 绑定
 * @returns 摘要项列表
 */
function paramsSummaryOf(binding: EventBinding): { label: string; value: string }[] {
    return schemaOf(binding)
        .slice(0, 2)
        .map((param) => ({
            label: param.label,
            value: String((binding.params ?? {})[param.key] ?? param.default ?? '')
        }))
}

/**
 * 失败策略的中文说明
 *
 * @param policy 策略
 * @returns 说明文案
 */
function policyTip(policy: OnErrorPolicy): string {
    return policy === 'abort'
        ? '插件执行失败时中止当前运行，节点标记为失败'
        : '插件执行失败时记录错误并继续执行后续插件'
}

/**
 * 插件中文名（找不到时回退为 key）
 *
 * @param key 插件 key
 * @returns 显示名
 */
function pluginName(key: string): string {
    return props.plugins.find((plugin) => plugin.plugin_key === key)?.name ?? key
}

/**
 * 失败策略中文标签
 *
 * @param policy 策略
 * @returns 中文标签
 */
function onErrorLabel(policy: OnErrorPolicy): string {
    return ON_ERROR_LABELS[policy]
}

/**
 * 记录拖拽开始的绑定下标
 *
 * @param index 绑定下标
 * @param event 事件
 */
function onStart(index: number, event: DragEvent): void {
    dragIndex.value = index
    dropOverIndex.value = index
    if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', String(index))
    }
}

/**
 * 列表上拖拽经过：按鼠标纵向位置确定目标插入下标（左半插前 / 右半插后，
 * 空隙处按最近项中心计算），保证任何落点都有有效插入位置
 *
 * @param event 事件
 */
function onListDragOver(event: DragEvent): void {
    if (dragIndex.value === null) return
    event.preventDefault()
    if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'move'
    }
    const elements = listElement.value?.querySelectorAll<HTMLElement>('.binding-item') ?? []
    if (!elements.length) return
    let insert = elements.length
    for (let i = 0; i < elements.length; i++) {
        const rect = elements[i].getBoundingClientRect()
        if (event.clientY < rect.top + rect.height / 2) {
            insert = i
            break
        }
    }
    dropOverIndex.value = insert
}

/**
 * 列表上放下：以插入下标通知父组件重排
 *
 * @param event 事件
 */
function onListDrop(event: DragEvent): void {
    event.preventDefault()
    if (dragIndex.value === null) return
    emit('reorder', dragIndex.value, dropOverIndex.value ?? props.bindings.length)
    dragIndex.value = null
    dropOverIndex.value = null
}

/**
 * 拖拽结束：清空状态
 */
function onEnd(): void {
    dragIndex.value = null
    dropOverIndex.value = null
}

// 弹窗关闭时重置表单实例引用
watch(panel, (value) => {
    if (!value) formRef.value = null
})
</script>

<style scoped>
.event-block {
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--card);
    padding: 14px;
    display: flex;
    flex-direction: column;
    /* 作为网格项时默认 min-width: auto 会按内容最小宽度撑开，长参数串会顶破列宽 */
    min-width: 0;
}

.event-head {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 12px;
}

.event-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--accent);
    flex-shrink: 0;
}

.event-title {
    font-size: 13px;
    font-weight: 600;
    margin: 0;
}

.event-count {
    font-family: var(--font-sans);
    font-size: 11px;
    color: var(--ink-faint);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--soft);
    padding: 0 7px;
}

/* ---------- 绑定列表 ---------- */
.binding-list {
    list-style: none;
    margin: 0 0 12px;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.binding-item {
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--surface-raised);
    display: flex;
    align-items: stretch;
    position: relative;
    cursor: grab;
    transition:
        background var(--dur-fast) var(--ease-motion),
        border-color var(--dur-fast) var(--ease-motion);
}

/* 与其他列表卡片一致的 hover：整行灰底 + 描边加深 */
.binding-item:hover {
    background: var(--on-surface-hover);
    border-color: var(--line-strong);
}

.binding-item:active {
    cursor: grabbing;
}

.binding-item.is-dragging {
    opacity: 0.35;
    border-style: dashed;
    border-color: var(--accent);
}

/* 拖拽时的插入指示线：顶部（drop-hint）/ 底部（drop-hint-last） */
.binding-item.drop-hint::before,
.binding-item.drop-hint-last::after {
    content: '';
    position: absolute;
    left: 6px;
    right: 6px;
    height: 3px;
    border-radius: 2px;
    background: var(--accent);
    pointer-events: none;
}

.binding-item.drop-hint::before {
    top: -2px;
}

.binding-item.drop-hint-last::after {
    bottom: -2px;
}

.binding-main {
    display: flex;
    align-items: center;
    gap: 4px 12px;
    flex: 1;
    min-width: 0;
    border: none;
    background: transparent;
    padding: 9px 12px;
    cursor: pointer;
    text-align: left;
    border-radius: var(--radius-sm);
    flex-wrap: wrap;
}

/* 标题行：插件名 + key + 失败策略徽章，单行不换行 */
.binding-title {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
    min-width: 0;
}

.binding-name {
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    flex-shrink: 0;
}

.binding-key {
    font-family: var(--font-sans);
    font-size: 11px;
    color: var(--ink-faint);
    flex-shrink: 0;
}

/* 失败策略徽章：语义色（abort 红 / continue 绿） */
.binding-meta {
    font-family: var(--font-sans);
    font-size: 11px;
    padding: 1px 7px;
    border-radius: var(--radius-sm);
    flex-shrink: 0;
    margin-left: auto;
}

/* 参数摘要 chips：换行时独占一行 */
.binding-params {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: 1 1 100%;
    min-width: 0;
    overflow: hidden;
}

.binding-param {
    font-family: var(--font-sans);
    font-size: 11px;
    color: var(--ink-soft);
    background: var(--soft);
    border-radius: var(--radius-sm);
    padding: 1px 6px;
    white-space: nowrap;
    /* nowrap 文本的 min-width 默认取内容宽度，不归零则省略号永不生效、还会顶破列宽 */
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
}

@media (min-width: 1024px) {
    .binding-params {
        flex: 1 1 auto;
    }

    .binding-meta {
        margin-left: auto;
    }
}

.binding-meta.abort {
    color: var(--danger);
    background: color-mix(in srgb, var(--danger) 12%, transparent);
    border: 1px solid color-mix(in srgb, var(--danger) 30%, transparent);
}

.binding-meta.continue {
    color: var(--success);
    background: color-mix(in srgb, var(--success) 12%, transparent);
    border: 1px solid color-mix(in srgb, var(--success) 30%, transparent);
}

.binding-item .icon-btn {
    height: auto;
    align-self: center;
    margin-right: 4px;
}

/* ---------- 空态：虚线占位 ---------- */
.binding-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    border: 1px dashed var(--line-strong);
    border-radius: var(--radius-sm);
    padding: 16px 12px;
    margin-bottom: 12px;
    font-size: 12px;
    color: var(--ink-faint);
}

.binding-empty-icon {
    width: 16px;
    height: 16px;
    color: var(--ink-faint);
    flex-shrink: 0;
}

/* ---------- 添加绑定：底部区块 ---------- */
.binding-add {
    display: flex;
    gap: 8px;
    align-items: center;
    margin-top: auto;
    padding-top: 12px;
    border-top: 1px dashed var(--line);
}

.binding-add .app-select {
    flex: 1;
    min-width: 0;
}

@media (max-width: 480px) {
    .binding-add {
        flex-direction: column;
        align-items: stretch;
    }

    .binding-add .btn {
        justify-content: center;
    }
}

/* ---------- 弹窗：失败策略分段选择 ---------- */
.policy-field {
    margin-top: 14px;
}

.policy-label {
    display: block;
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-soft);
    margin-bottom: 8px;
}

.policy-seg {
    display: flex;
    gap: 4px;
    background: var(--soft);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    padding: 3px;
}

.policy-opt {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    border: none;
    background: transparent;
    color: var(--ink-soft);
    font-size: 12px;
    padding: 7px 10px;
    border-radius: var(--radius-sm);
    cursor: pointer;
    transition:
        background var(--dur-fast) var(--ease-motion),
        color var(--dur-fast) var(--ease-motion);
}

.policy-opt.is-active {
    background: var(--card);
    color: var(--ink);
    font-weight: 500;
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08);
}

.policy-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
}

.policy-dot.abort {
    background: var(--danger);
}

.policy-dot.continue {
    background: var(--success);
}

.policy-tip {
    margin: 8px 0 0;
    font-size: 11px;
    color: var(--ink-faint);
}
</style>
