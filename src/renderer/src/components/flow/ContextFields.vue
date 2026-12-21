<!--
    上下文字段面板
    根据流程节点与已有绑定推导运行时数据袋的可用字段树：
    - input.* 为任务入参（任务标题 / 描述 / ID / 流程名 / 流程ID）
    - context.<节点key>[<序号>].<参数key> 为上游节点插件执行时写入的参数组
    - flow.* / node.* 为流程与节点信息
    - now.* 为动态时间变量（当前日期 / 日期时间，解析时实时计算）
    点击字段复制对应模板到剪贴板，供插件参数直接粘贴使用。
-->
<template>
    <div class="ctx-panel">
        <span class="ctx-title">可用上下文字段（点击复制模板）</span>

        <!-- 任务入参 -->
        <div class="ctx-group">
            <span class="ctx-group-name">input · 任务入参</span>
            <div class="ctx-fields">
                <button
                    v-for="field in inputFields"
                    :key="field.tpl"
                    class="ctx-field"
                    type="button"
                    :title="`复制 ${field.tpl}`"
                    @click="copyTemplate(field.tpl)"
                >
                    <code class="ctx-tpl">{{ field.tpl }}</code>
                    <span class="ctx-desc">{{ field.desc }}</span>
                </button>
            </div>
        </div>

        <!-- 数据袋：按节点 key 组织 -->
        <div v-if="contextGroups.length" class="ctx-group">
            <span class="ctx-group-name">context · 上游节点数据袋</span>
            <div v-for="group in contextGroups" :key="group.key" class="ctx-node">
                <span class="ctx-node-key">
                    {{ group.key }}
                    <span class="ctx-node-name">{{ group.name }}</span>
                </span>
                <div class="ctx-fields">
                    <button
                        v-for="field in group.fields"
                        :key="field.tpl"
                        class="ctx-field"
                        type="button"
                        :title="`复制 ${field.tpl}`"
                        @click="copyTemplate(field.tpl)"
                    >
                        <code class="ctx-tpl">{{ field.tpl }}</code>
                        <span class="ctx-desc">{{ field.desc }}</span>
                    </button>
                </div>
            </div>
        </div>

        <!-- 动态时间变量 -->
        <div class="ctx-group">
            <span class="ctx-group-name">now · 动态时间变量</span>
            <div class="ctx-fields">
                <button
                    v-for="field in nowFields"
                    :key="field.tpl"
                    class="ctx-field"
                    type="button"
                    :title="`复制 ${field.tpl}`"
                    @click="copyTemplate(field.tpl)"
                >
                    <code class="ctx-tpl">{{ field.tpl }}</code>
                    <span class="ctx-desc">{{ field.desc }}</span>
                </button>
            </div>
        </div>

        <!-- 流程 / 节点信息 -->
        <div class="ctx-group">
            <span class="ctx-group-name">flow / node · 流程与节点</span>
            <div class="ctx-fields">
                <button
                    v-for="field in flowFields"
                    :key="field.tpl"
                    class="ctx-field"
                    type="button"
                    :title="`复制 ${field.tpl}`"
                    @click="copyTemplate(field.tpl)"
                >
                    <code class="ctx-tpl">{{ field.tpl }}</code>
                    <span class="ctx-desc">{{ field.desc }}</span>
                </button>
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
/**
 * 上下文字段面板
 */

import { computed } from 'vue'
import type { EventBinding, FlowNodeDetail, PluginParamDef, PluginSummary } from '@shared/types'
import { showToast } from '../toast'

/** 字段项 */
interface CtxField {
    /** 可用模板（{{...}} 形式） */
    tpl: string
    /** 中文说明 */
    desc: string
}

/** 节点上下文分组 */
interface CtxGroup {
    /** 节点 key（start / end / n{id}） */
    key: string
    /** 节点名称 */
    name: string
    /** 该节点各参数组的字段 */
    fields: CtxField[]
}

/** 组件属性 */
const props = defineProps<{
    /** 流程节点列表（用于推导 context 字段树） */
    nodes: FlowNodeDetail[]
    /** 插件清单（取参数定义） */
    plugins: PluginSummary[]
}>()

/** 任务入参静态字段 */
const inputFields: CtxField[] = [
    { tpl: '{{input.title}}', desc: '任务标题' },
    { tpl: '{{input.description}}', desc: '任务描述' },
    { tpl: '{{input.taskId}}', desc: '任务ID' },
    { tpl: '{{input.flowName}}', desc: '流程名' },
    { tpl: '{{input.flowId}}', desc: '流程ID' }
]

/** 流程 / 节点信息静态字段 */
const flowFields: CtxField[] = [
    { tpl: '{{flow.name}}', desc: '流程名称' },
    { tpl: '{{flow.id}}', desc: '流程 ID' },
    { tpl: '{{flow.versionNo}}', desc: '运行版本号' },
    { tpl: '{{node.name}}', desc: '当前节点名称' },
    { tpl: '{{node.key}}', desc: '当前节点 key' }
]

/** 动态时间变量静态字段（解析时实时取当前时间） */
const nowFields: CtxField[] = [
    { tpl: '{{now.date}}', desc: '当前日期（如 2026-08-24）' },
    { tpl: '{{now.datetime}}', desc: '当前日期时间（如 2026-08-24 15:20:00）' }
]

/**
 * 节点 key 推导规则（与主进程 snapshotKey 一致）
 *
 * @param node 节点
 * @returns key
 */
function nodeKeyOf(node: FlowNodeDetail): string {
    if (node.node_type === 'start') return 'start'
    if (node.node_type === 'end') return 'end'
    return `n${node.id}`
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
 * 取插件中文名（找不到时回退为 key）
 *
 * @param key 插件 key
 * @returns 显示名
 */
function pluginName(key: string): string {
    return props.plugins.find((plugin) => plugin.plugin_key === key)?.name ?? key
}

/**
 * 按节点 x 事件 x 绑定推导 context 字段树：
 * 每个绑定按 sort_order 编号，写入 {{context.<key>[<序号>].<参数label>}}
 *
 * @returns 分组列表
 */
const contextGroups = computed<CtxGroup[]>(() =>
    props.nodes
        .map((node) => {
            const key = nodeKeyOf(node)
            const fields: CtxField[] = []
            ;(['start', 'end'] as const).forEach((eventType) => {
                const bindings = node.events[eventType].bindings
                bindings.forEach((binding, index) => {
                    const schema = schemaOf(binding)
                    if (!schema.length) return
                    const seq = `${index + 1}`
                    schema.forEach((param) => {
                        fields.push({
                            tpl: `{{context.${key}[${seq}].${param.key}}}`,
                            desc: `${eventType === 'start' ? '开始' : '结束'}事件 · ${pluginName(binding.plugin_key)} · ${param.label}`
                        })
                    })
                })
            })
            return { key, name: node.name, fields }
        })
        .filter((group) => group.fields.length > 0)
)

/**
 * 复制模板到剪贴板
 *
 * @param tpl 模板字符串
 */
function copyTemplate(tpl: string): void {
    navigator.clipboard
        .writeText(tpl)
        .then(() => showToast('模板已复制', 'success'))
        .catch(() => showToast('复制失败，请手动复制', 'error'))
}
</script>

<style scoped>
.ctx-panel {
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--surface-inset);
    padding: 10px 12px;
    margin-top: 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
}

.ctx-title {
    display: block;
    font-size: 11px;
    font-family: var(--font-sans);
    color: var(--ink-faint);
}

.ctx-group {
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.ctx-group-name {
    font-size: 11px;
    color: var(--ink-soft);
    font-family: var(--font-sans);
}

.ctx-node {
    display: flex;
    flex-direction: column;
    gap: 4px;
}

.ctx-node-key {
    font-size: 11px;
    color: var(--ink);
    font-family: var(--font-sans);
}

.ctx-node-name {
    color: var(--ink-faint);
    font-size: 11px;
    margin-left: 6px;
}

.ctx-fields {
    display: flex;
    flex-direction: column;
    gap: 4px;
}

.ctx-field {
    display: flex;
    align-items: center;
    gap: 8px;
    border: none;
    background: transparent;
    padding: 2px 0;
    cursor: pointer;
    text-align: left;
    border-radius: var(--radius-sm);
    transition: background var(--dur-fast) var(--ease-motion);
}

.ctx-field:hover {
    background: var(--accent-pale);
}

.ctx-tpl {
    font-family: var(--font-sans);
    font-size: 11px;
    color: var(--accent);
    background: var(--accent-soft);
    border-radius: var(--radius-sm);
    padding: 0 5px;
    flex-shrink: 0;
}

.ctx-desc {
    color: var(--ink-soft);
    font-size: 11px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
</style>
