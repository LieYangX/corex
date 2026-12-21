<!--
    字体选择弹窗（设置页「全局字体」）
    加载系统字体列表，支持关键字搜索过滤，每项以自身字体预览；
    确认后把选中的字体族名经 select 事件交给父级保存。
-->
<template>
    <Modal title="全局字体" @close="emit('close')">
        <div class="font-picker">
            <div class="picker-toolbar">
                <input
                    v-model="keyword"
                    class="field"
                    type="text"
                    placeholder="搜索字体…"
                    aria-label="搜索字体"
                    autofocus
                />
                <span class="picker-count">
                    {{ loading ? '…' : `${filteredFonts.length} / ${fonts.length}` }}
                </span>
            </div>

            <!-- 加载中 / 加载失败 / 无匹配 -->
            <div v-if="loading" class="picker-empty">正在获取系统字体…</div>
            <div v-else-if="fonts.length === 0" class="picker-empty">
                未能获取系统字体，请稍后重试
            </div>
            <div v-else-if="filteredFonts.length === 0" class="picker-empty">
                没有匹配「{{ keyword }}」的字体
            </div>

            <!-- 字体列表（交错进场，大列表封顶延迟） -->
            <TransitionGroup v-else name="list" appear tag="ul" class="font-list">
                <li
                    v-for="(font, index) in filteredFonts"
                    :key="font"
                    class="font-item"
                    :class="{ 'is-active': font === selected }"
                    :style="{ '--item-delay': `${Math.min(index * 30, 450)}ms` }"
                    @click="selected = font"
                >
                    <span class="font-preview" :style="previewStyle(font)">Aa 字体</span>
                    <span class="font-name">{{ font }}</span>
                    <IconCheckCircle v-if="font === selected" class="font-check" />
                </li>
            </TransitionGroup>
        </div>

        <template #footer>
            <button class="btn ghost" :disabled="!current" @click="chooseDefault">恢复默认</button>
            <button class="btn ghost" @click="emit('close')">取消</button>
            <button class="btn primary" :disabled="!selected" @click="confirm">确定</button>
        </template>
    </Modal>
</template>

<script setup lang="ts">
/**
 * 字体选择弹窗
 *
 * 打开时异步加载系统字体列表（desktopApi.fonts.list），搜索为本地过滤；
 * 选中某字体后「确定」经 select 事件传出，空串表示恢复默认字体栈。
 */

import { computed, onMounted, ref } from 'vue'

import { desktopApi } from '../api'
import { IconCheckCircle } from './icons'
import Modal from './Modal.vue'

/** 弹窗属性 */
const props = defineProps<{
    /** 当前保存的全局字体族名（空串 = 默认，用于初始选中与恢复默认按钮状态） */
    current: string
}>()

/** 事件：select 携带选中字体（空串 = 恢复默认） */
const emit = defineEmits<{ select: [family: string]; close: [] }>()

/** 系统字体列表（枚举成功后填充） */
const fonts = ref<string[]>([])

/** 是否正在加载字体列表 */
const loading = ref(true)

/** 搜索关键字（本地过滤） */
const keyword = ref('')

/** 当前选中的字体 */
const selected = ref<string | null>(null)

/** 按关键字过滤后的字体列表 */
const filteredFonts = computed(() => {
    const kw = keyword.value.trim().toLowerCase()
    return kw ? fonts.value.filter((font) => font.toLowerCase().includes(kw)) : fonts.value
})

/**
 * 生成字体预览的内联样式（字体名转义后作为 CSS 字面量）
 *
 * @param font 字体族名
 * @returns 预览样式
 */
function previewStyle(font: string): Record<string, string> {
    const escaped = font.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
    return { fontFamily: `'${escaped}', sans-serif` }
}

/**
 * 确认选中：把字体族名交给父级保存
 */
function confirm(): void {
    if (selected.value) {
        emit('select', selected.value)
    }
}

/**
 * 恢复默认：清空全局字体设置（空串）
 */
function chooseDefault(): void {
    emit('select', '')
}

onMounted(async () => {
    const list = await desktopApi.fonts.list()
    loading.value = false
    fonts.value = list
    // 当前保存的字体在列表内时默认选中它
    if (props.current && list.includes(props.current)) {
        selected.value = props.current
    }
})
</script>

<style scoped>
.font-picker {
    display: flex;
    flex-direction: column;
    gap: 12px;
}

/* 搜索工具栏：输入框 + 数量统计 */
.picker-toolbar {
    display: flex;
    align-items: center;
    gap: 10px;
}

.picker-toolbar .field {
    flex: 1;
}

.picker-count {
    font-size: 12px;
    color: var(--ink-faint);
    font-family: var(--font-mono);
    white-space: nowrap;
}

/* 加载中 / 空态 */
.picker-empty {
    padding: 36px 0;
    text-align: center;
    font-size: 13px;
    color: var(--ink-faint);
}

/* 字体列表（滚动区） */
.font-list {
    list-style: none;
    margin: 0;
    padding: 4px;
    max-height: 340px;
    overflow-y: auto;
    border: 1px solid var(--line);
    border-radius: var(--radius);
}

/* 单个字体项：点击选中 */
.font-item {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 6px 8px;
    border-radius: var(--radius-sm);
    cursor: pointer;
    transition: background var(--dur-fast) var(--ease-motion);
}

.font-item:hover {
    background: var(--soft);
}

.font-item.is-active {
    background: var(--accent-pale);
}

/* 字体名自身字体的预览块 */
.font-preview {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 72px;
    height: 34px;
    font-size: 15px;
    color: var(--ink);
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
}

.font-name {
    flex: 1;
    font-size: 13px;
    color: var(--ink);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* 选中标记 */
.font-check {
    flex-shrink: 0;
    width: 18px;
    height: 18px;
    color: var(--accent);
}
</style>
