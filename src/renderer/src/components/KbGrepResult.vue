<!--
    内容匹配结果列表（类 IDE Find in Files 的展示层）
    知识库页「内容匹配」与全局搜索弹窗共用：文件分组 + 行号 + 行内命中高亮，
    命中区间由主进程给出（spans），本组件只做切片渲染，不重复匹配逻辑。
-->
<template>
    <ul class="grep-list">
        <li
            v-for="(item, index) in views"
            :key="item.file.path"
            class="grep-file card-hover"
            :class="{ 'is-selected': index === selected }"
        >
            <div class="grep-file-top">
                <IconFileText class="grep-file-icon" />
                <span class="grep-file-name">{{ item.file.name }}</span>
                <span class="grep-file-path" :title="item.file.path">{{ item.relative }}</span>
                <span class="grep-file-count"
                    >{{ item.file.match_count }}{{ item.file.truncated ? '+' : '' }} 处</span
                >
                <button
                    class="btn ghost tiny"
                    title="在文件管理中打开"
                    @click="emit('open', item.file.path)"
                >
                    <IconOpenInNew />
                    打开
                </button>
            </div>
            <!-- 行级命中：行号 + 行文本（命中区间单独着色，长行已按首个命中裁剪） -->
            <div v-if="item.lines.length" class="grep-lines">
                <div v-for="line in item.lines" :key="line.line" class="grep-line">
                    <span class="grep-line-no">{{ line.line }}</span>
                    <span class="grep-line-text">
                        <template v-for="(seg, segIndex) in line.segments" :key="segIndex">
                            <span v-if="seg.hit" class="grep-hit">{{ seg.text }}</span>
                            <span v-else>{{ seg.text }}</span>
                        </template>
                    </span>
                </div>
                <div v-if="item.hidden" class="grep-more">另有 {{ item.hidden }} 行命中未展示</div>
            </div>
            <!-- 仅文件名模式：不读内容，只报命中的文件 -->
            <div v-else class="grep-more">文件名命中</div>
        </li>
    </ul>
</template>

<script setup lang="ts">
/**
 * 内容匹配结果列表
 *
 * 命中行与命中区间来自 `kb.grep`（主进程直接扫描原文），组件只负责分组渲染与高亮切片。
 */
import { computed } from 'vue'
import type { KbGrepFile, KbGrepLine } from '@shared/types'
import { IconFileText, IconOpenInNew } from './icons'

const props = withDefaults(
    defineProps<{
        /** 命中文件列表（主进程返回的原始结构） */
        files: KbGrepFile[]
        /** 每个文件最多展示的命中行数（0 = 全部展示，弹窗等紧凑场景传小值） */
        maxLines?: number
        /** 键盘选中项下标（-1 表示无选中，弹窗内导航用） */
        selected?: number
    }>(),
    { maxLines: 0, selected: -1 }
)

const emit = defineEmits<{
    /** 点击「打开」时抛出文件绝对路径 */
    open: [path: string]
}>()

/** 行内高亮片段 */
interface GrepSegment {
    /** 片段文本 */
    text: string
    /** 是否命中 */
    hit: boolean
}

/** 渲染视图（行内命中已预切成片段，避免模板内重复计算） */
const views = computed(() =>
    props.files.map((file) => {
        const shown = props.maxLines > 0 ? file.matches.slice(0, props.maxLines) : file.matches
        return {
            file,
            relative: file.relative,
            lines: shown.map((line) => ({ line: line.line, segments: splitSpans(line) })),
            hidden: Math.max(0, file.matches.length - shown.length)
        }
    })
)

/**
 * 把命中行切成高亮片段（命中区间由主进程给出）
 *
 * @param line 命中行
 * @returns 片段列表（命中 / 非命中交替）
 */
function splitSpans(line: KbGrepLine): GrepSegment[] {
    const segments: GrepSegment[] = []
    let cursor = 0
    for (const span of line.spans) {
        if (span.start > cursor) {
            segments.push({ text: line.text.slice(cursor, span.start), hit: false })
        }
        segments.push({ text: line.text.slice(span.start, span.end), hit: true })
        cursor = span.end
    }
    if (cursor < line.text.length) {
        segments.push({ text: line.text.slice(cursor), hit: false })
    }
    return segments
}
</script>

<style scoped>
.grep-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.grep-file {
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    padding: 10px 12px;
}

/* 键盘选中的文件卡：描边转强调色 + 淡底（弹窗内导航用） */
.grep-file.is-selected {
    border-color: var(--accent);
    background: var(--accent-pale);
}

.grep-file-top {
    display: flex;
    align-items: center;
    gap: 8px;
}

.grep-file-icon {
    width: 15px;
    height: 15px;
    flex-shrink: 0;
    color: var(--ink-faint);
}

.grep-file-name {
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
    flex-shrink: 0;
}

/* 相对路径：占满剩余宽度并在超长时省略（完整路径走 title 悬浮） */
.grep-file-path {
    flex: 1;
    min-width: 0;
    font-size: 11px;
    font-family: var(--font-mono);
    color: var(--ink-faint);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.grep-file-count {
    flex-shrink: 0;
    font-size: 11px;
    font-family: var(--font-mono);
    color: var(--accent);
}

.grep-lines {
    margin-top: 8px;
    display: flex;
    flex-direction: column;
    gap: 1px;
}

/* 行号固定宽度右对齐，行文本等宽并保留原始空白 */
.grep-line {
    display: flex;
    gap: 10px;
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 1.7;
}

.grep-line-no {
    width: 48px;
    flex-shrink: 0;
    text-align: right;
    color: var(--ink-faint);
    user-select: none;
}

.grep-line-text {
    flex: 1;
    min-width: 0;
    color: var(--ink-soft);
    white-space: pre-wrap;
    word-break: break-word;
}

/* 命中高亮：淡强调底 + 强调色文字（双主题由令牌保证） */
.grep-hit {
    background: var(--accent-pale);
    color: var(--accent);
    border-radius: 3px;
    font-weight: 600;
}

.grep-more {
    margin-top: 6px;
    font-size: 11px;
    color: var(--ink-faint);
}
</style>
