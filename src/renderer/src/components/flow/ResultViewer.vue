<!--
    插件执行结果统一查看器（显示规范化）
    按插件返回的 present 声明渲染：table / kv / list / json / text；
    未声明 present 时按 data 形态自动推断（对象数组 → 表格、纯数组 → 列表、
    纯对象 → 键值、标量 → 文本、含 items/skipped → 结果列表）。
    单元格中的 http(s) 链接自动渲染为可点击链接。
    双主题走 COREX 设计令牌。
-->
<template>
    <div class="result-viewer">
        <!-- 表格 -->
        <table v-if="kind === 'table'" class="result-table">
            <caption v-if="title" class="result-title">
                {{
                    title
                }}
            </caption>
            <thead>
                <tr>
                    <th v-for="col in columns" :key="col.key" :class="col.align">
                        {{ col.label }}
                    </th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="(row, index) in tableRows" :key="index">
                    <td v-for="col in columns" :key="col.key" :class="col.align">
                        <a
                            v-if="isUrl(row[col.key])"
                            :href="String(row[col.key])"
                            target="_blank"
                            rel="noopener"
                            class="result-link"
                        >
                            <IconOpenInNew />
                            {{ row[col.key] }}
                        </a>
                        <template v-else>{{ displayValue(row[col.key]) }}</template>
                    </td>
                </tr>
            </tbody>
        </table>

        <!-- 键值 -->
        <dl v-else-if="kind === 'kv'" class="result-kv">
            <template v-for="(value, key) in kvEntries" :key="key">
                <dt>{{ key }}</dt>
                <dd>
                    <a
                        v-if="isUrl(value)"
                        :href="String(value)"
                        target="_blank"
                        rel="noopener"
                        class="result-link"
                    >
                        <IconOpenInNew />
                        {{ value }}
                    </a>
                    <template v-else>{{ displayValue(value) }}</template>
                </dd>
            </template>
        </dl>

        <!-- 列表 -->
        <ul v-else-if="kind === 'list'" class="result-list">
            <li v-for="(item, index) in listItems" :key="index" class="result-list-item">
                <a
                    v-if="isUrl(item)"
                    :href="String(item)"
                    target="_blank"
                    rel="noopener"
                    class="result-link"
                >
                    <IconOpenInNew />
                    {{ item }}
                </a>
                <template v-else>{{ displayValue(item) }}</template>
            </li>
        </ul>

        <!-- 文本 -->
        <p v-else-if="kind === 'text'" class="result-text">{{ textContent }}</p>

        <!-- JSON -->
        <pre v-else class="result-json">{{ jsonText }}</pre>
    </div>
</template>

<script setup lang="ts">
/**
 * 插件执行结果统一查看器
 */

import { computed } from 'vue'
import type { OperationResult, PresentKind, PresentSpec } from '@shared/types'
import { IconOpenInNew } from '../icons'

/** 组件属性 */
const props = defineProps<{ result: OperationResult }>()

/** 结果标题 */
const title = computed(() => present()?.title ?? '')

/** 表格列（声明优先，缺省取首元素键） */
const columns = computed<Array<{ key: string; label: string; align?: 'left' | 'right' }>>(() => {
    const declared = present()?.columns
    if (declared && declared.length > 0) {
        return declared
    }
    const rows = tableRows.value
    if (rows.length === 0) {
        return []
    }
    return Object.keys(rows[0]).map((key) => ({ key, label: key }))
})

/** 表格行 */
const tableRows = computed<Array<Record<string, unknown>>>(() => {
    const data = props.result.data
    if (Array.isArray(data)) {
        return data.filter(
            (item): item is Record<string, unknown> => typeof item === 'object' && item !== null
        )
    }
    // items 结构（如 git-merge 的 { items, skipped, total }）
    if (
        typeof data === 'object' &&
        data !== null &&
        Array.isArray((data as Record<string, unknown>).items)
    ) {
        return ((data as Record<string, unknown>).items as unknown[]).filter(
            (item): item is Record<string, unknown> => typeof item === 'object' && item !== null
        )
    }
    return []
})

/** 键值条目 */
const kvEntries = computed<Record<string, unknown>>(() => {
    const data = props.result.data
    if (typeof data === 'object' && data !== null && !Array.isArray(data)) {
        return data as Record<string, unknown>
    }
    return {}
})

/** 列表条目 */
const listItems = computed<unknown[]>(() => {
    const data = props.result.data
    if (Array.isArray(data)) {
        return data
    }
    if (
        typeof data === 'object' &&
        data !== null &&
        Array.isArray((data as Record<string, unknown>).items)
    ) {
        return (data as Record<string, unknown>).items as unknown[]
    }
    return []
})

/** 文本内容 */
const textContent = computed(() => String(props.result.data ?? ''))

/** JSON 文本（带长度上限，避免超大结果卡死） */
const jsonText = computed(() => {
    const raw = JSON.stringify(props.result.data ?? {}, null, 2)
    return raw.length > 8000 ? `${raw.slice(0, 8000)}\n…（内容过长已截断）` : raw
})

/**
 * 解析展示声明（present 缺省时按 data 形态推断）
 *
 * @returns 展示声明
 */
function present(): PresentSpec | undefined {
    if (props.result.present) {
        return props.result.present
    }
    const data = props.result.data
    if (Array.isArray(data)) {
        // 对象数组 → 表格；否则列表
        return data.some((item) => typeof item === 'object' && item !== null)
            ? { kind: 'table' }
            : { kind: 'list' }
    }
    if (typeof data === 'object' && data !== null) {
        // items 结构 → 表格；否则键值
        if (Array.isArray((data as Record<string, unknown>).items)) {
            return { kind: 'table' }
        }
        return { kind: 'kv' }
    }
    return data === undefined ? { kind: 'text' } : { kind: 'text' }
}

/** 当前展示方式 */
const kind = computed<PresentKind>(() => present()?.kind ?? 'text')

/**
 * 单元格 / 条目展示值（对象压缩为 JSON）
 *
 * @param value 值
 * @returns 展示文本
 */
function displayValue(value: unknown): string {
    if (value === null || value === undefined) {
        return ''
    }
    if (typeof value === 'object') {
        return JSON.stringify(value)
    }
    return String(value)
}

/**
 * 判断值是否为可点击链接（http / https 开头的字符串）
 *
 * @param value 值
 * @returns 是否为链接
 */
function isUrl(value: unknown): boolean {
    return typeof value === 'string' && /^https?:\/\//i.test(value) && value.length < 1024
}
</script>

<style scoped>
.result-viewer {
    display: flex;
    flex-direction: column;
    gap: 10px;
    max-width: 100%;
}

.result-title {
    text-align: left;
    margin: 0 0 6px;
    font-size: 12px;
    font-weight: 600;
    color: var(--ink);
}

/* 表格 */
.result-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
}

.result-table th,
.result-table td {
    text-align: left;
    padding: 7px 10px;
    border-bottom: 1px solid var(--line);
}

.result-table th {
    font-weight: 600;
    color: var(--ink-soft);
    background: var(--soft);
    white-space: nowrap;
}

.result-table th.left,
.result-table td.left {
    text-align: left;
}

.result-table th.right,
.result-table td.right {
    text-align: right;
}

.result-table tbody tr:hover {
    background: var(--soft);
}

/* 键值 */
.result-kv {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 6px 16px;
    margin: 0;
    font-size: 12px;
}

.result-kv dt {
    color: var(--ink-faint);
    font-family: var(--font-mono);
    font-size: 11px;
    word-break: break-all;
}

.result-kv dd {
    margin: 0;
    color: var(--ink);
    word-break: break-all;
}

/* 列表 */
.result-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.result-list-item {
    font-size: 12px;
    color: var(--ink);
    background: var(--soft);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    padding: 8px 10px;
    word-break: break-all;
}

/* 文本 */
.result-text {
    margin: 0;
    font-size: 12px;
    color: var(--ink);
    white-space: pre-wrap;
    word-break: break-word;
}

/* JSON */
.result-json {
    margin: 0;
    font-family: var(--font-mono);
    font-size: 11px;
    line-height: 1.6;
    color: var(--ink-soft);
    background: var(--soft);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    padding: 10px;
    max-height: 320px;
    overflow: auto;
    white-space: pre-wrap;
    word-break: break-all;
}

/* 链接 */
.result-link {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--accent);
    text-decoration: none;
    word-break: break-all;
}

.result-link:hover {
    text-decoration: underline;
}

.result-link svg {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
}
</style>
