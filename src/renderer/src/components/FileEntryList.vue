<!--
    文件名匹配结果列表（条目级）
    知识库页「文件名匹配」与全局搜索弹窗共用：目录 / 文本 / 其他文件图标 + 名称 + 相对路径 + 大小，
    支持键盘选中态（selected 由调用方维护）。
-->
<template>
    <ul class="entry-list">
        <li
            v-for="(entry, index) in entries"
            :key="entry.path"
            class="entry-item card-hover"
            :class="{ 'is-selected': index === selected }"
            :title="entry.path"
            @click="emit('open', entry)"
        >
            <IconFolder v-if="entry.is_dir" class="entry-icon is-dir" />
            <IconFileText v-else-if="entry.is_text" class="entry-icon is-text" />
            <IconFile v-else class="entry-icon" />
            <div class="entry-main">
                <span class="entry-name">{{ entry.name }}</span>
                <span class="entry-path">{{ relativePath(entry.path) }}</span>
            </div>
            <span v-if="!entry.is_dir" class="entry-size">{{ formatSize(entry.size) }}</span>
        </li>
    </ul>
</template>

<script setup lang="ts">
/**
 * 文件名匹配结果列表
 *
 * 数据来自 `file.search`（按名称匹配文件管理根目录内的文件与目录），
 * 组件只负责展示与选中态，打开动作由调用方处理。
 */
import type { FileEntry } from '@shared/types'
import { formatSize } from '../utils/file-util'
import { IconFile, IconFileText, IconFolder } from './icons'

const props = withDefaults(
    defineProps<{
        /** 匹配到的条目 */
        entries: FileEntry[]
        /** 键盘选中项下标（-1 表示无选中） */
        selected?: number
        /** 根目录绝对路径（用于展示相对路径，空则展示绝对路径） */
        root?: string
    }>(),
    { selected: -1, root: '' }
)

const emit = defineEmits<{
    /** 点击条目时抛出该条目 */
    open: [entry: FileEntry]
}>()

/**
 * 计算相对根目录的路径（展示用）
 *
 * @param path 条目绝对路径
 * @returns 相对路径（根目录本身显示为 /）
 */
function relativePath(path: string): string {
    const root = props.root
    if (!root) return path
    if (path === root) return '/'
    const sep = root.includes('\\') ? '\\' : '/'
    const rel = path.startsWith(root + sep) ? path.slice(root.length) : path
    return rel.replace(/^[\\/]+/, '') || path
}
</script>

<style scoped>
.entry-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    max-height: 46vh;
    overflow-y: auto;
}

.entry-item {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 7px 9px;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    cursor: pointer;
}

.entry-icon {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
    color: var(--ink-faint);
}

.entry-icon.is-dir {
    color: var(--running);
}

.entry-icon.is-text {
    color: var(--accent);
}

.entry-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
}

.entry-name {
    font-size: 12px;
    color: var(--ink);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.entry-path {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-faint);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.entry-size {
    flex-shrink: 0;
    font-family: var(--font-mono);
    font-size: 10.5px;
    color: var(--ink-faint);
}

/* 键盘上下键选中的高亮项 */
.entry-item.is-selected {
    background: var(--accent-pale);
}
</style>
