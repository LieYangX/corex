<!--
    剪贴板面板
    按「谁的剪贴板」分成两个子页签：电脑剪贴板（推送 / 复制）与手机剪贴板（手机提交的内容）。
    各自的最近记录按方向归入对应页签，一个页签就是一个方向的完整闭环。
    局域网 HTTP 属不安全上下文，手机端无法自动读写剪贴板，因此走「手动粘贴 + 一键复制」。
-->
<template>
    <section class="panel">
        <header class="panel-head">
            <h2 class="panel-title">
                <IconClipboardText />
                剪贴板
            </h2>

            <div class="seg" data-segmented role="tablist">
                <button
                    v-for="item in views"
                    :key="item.key"
                    class="seg-item"
                    :class="{ 'is-active': view === item.key }"
                    role="tab"
                    :aria-selected="view === item.key"
                    @click="view = item.key"
                >
                    <component :is="item.icon" class="seg-icon" />
                    {{ item.label }}
                </button>
            </div>

            <button class="btn tiny ghost panel-action" @click="emit('refresh')">
                <IconRefresh />
                刷新
            </button>
        </header>

        <Transition name="view" mode="out-in">
            <!-- 电脑剪贴板 -->
            <div v-if="view === 'pc'" key="pc" class="clip-view">
                <div class="block-head">
                    <span class="block-hint" :class="{ 'is-off': !watchEnabled }">
                        {{ watchEnabled ? '实时同步中' : '监听已关闭' }}
                    </span>
                </div>
                <pre class="clip-text">{{ pcText || '（剪贴板为空）' }}</pre>
                <div class="block-actions">
                    <button class="btn tiny primary" :disabled="!pcText" @click="emit('push')">
                        <IconSend />
                        推送到手机
                    </button>
                    <button class="btn tiny ghost" :disabled="!pcText" @click="copyToLocal">
                        <IconContentCopy />
                        复制
                    </button>
                </div>

                <div v-if="pcHistory.length" class="block">
                    <div class="block-head">
                        <span class="block-title">最近推送</span>
                    </div>
                    <TransitionGroup name="list" tag="ul" appear class="history-list">
                        <li
                            v-for="(item, index) in pcHistory"
                            :key="item.id"
                            class="history-item"
                            :style="{ '--item-delay': `${Math.min(index * 40, 240)}ms` }"
                        >
                            <div class="history-main">
                                <span class="history-text">{{ item.content }}</span>
                                <span class="history-meta">{{ formatTime(item.createdAt) }}</span>
                            </div>
                            <button class="btn tiny ghost" @click="emit('write', item.content)">
                                <IconContentCopy />
                                复制
                            </button>
                        </li>
                    </TransitionGroup>
                </div>
            </div>

            <!-- 手机剪贴板 -->
            <div v-else key="mobile" class="clip-view">
                <div class="block-head">
                    <span class="block-hint">手机提交后自动写入电脑剪贴板</span>
                </div>
                <pre class="clip-text">{{ latestMobile || '（手机还没有发来内容）' }}</pre>
                <div class="block-actions">
                    <button
                        class="btn tiny ghost"
                        :disabled="!latestMobile"
                        @click="emit('write', latestMobile)"
                    >
                        <IconContentCopy />
                        复制
                    </button>
                </div>

                <div v-if="mobileHistory.length" class="block">
                    <div class="block-head">
                        <span class="block-title">最近收到</span>
                    </div>
                    <TransitionGroup name="list" tag="ul" appear class="history-list">
                        <li
                            v-for="(item, index) in mobileHistory"
                            :key="item.id"
                            class="history-item"
                            :style="{ '--item-delay': `${Math.min(index * 40, 240)}ms` }"
                        >
                            <div class="history-main">
                                <span class="history-text">{{ item.content }}</span>
                                <span class="history-meta">
                                    {{ item.deviceName || '手机' }} ·
                                    {{ formatTime(item.createdAt) }}
                                </span>
                            </div>
                            <button class="btn tiny ghost" @click="emit('write', item.content)">
                                <IconContentCopy />
                                复制
                            </button>
                        </li>
                    </TransitionGroup>
                </div>
            </div>
        </Transition>
    </section>
</template>

<script setup lang="ts">
/**
 * 剪贴板面板：按方向分「电脑剪贴板 / 手机剪贴板」两个子页签，各自带最近记录
 */
import { computed, ref } from 'vue'
import type { TransferMessageDTO } from '@shared/types'
import { showToast } from '../../components/toast'
import {
    IconCellphone,
    IconClipboardText,
    IconContentCopy,
    IconLaptop,
    IconRefresh,
    IconSend
} from '../../components/icons'

/** 组件属性 */
const props = defineProps<{
    /** 电脑当前剪贴板文本 */
    pcText: string
    /** 剪贴板历史（新到旧） */
    history: TransferMessageDTO[]
    /** 是否正在监听电脑剪贴板变化 */
    watchEnabled: boolean
}>()

/** 组件事件 */
const emit = defineEmits<{
    refresh: []
    push: []
    write: [content: string]
}>()

/** 子页签：电脑剪贴板 / 手机剪贴板 */
const views = [
    { key: 'pc', label: '电脑剪贴板', icon: IconLaptop },
    { key: 'mobile', label: '手机剪贴板', icon: IconCellphone }
] as const

/** 当前子页签 */
const view = ref<(typeof views)[number]['key']>('pc')

/** 手机最近提交的剪贴板内容 */
const latestMobile = computed(
    () => props.history.find((item) => item.direction === 'mobile2pc')?.content ?? ''
)

/** 电脑推送出去的记录（pc2mobile） */
const pcHistory = computed(() => props.history.filter((item) => item.direction === 'pc2mobile'))

/** 手机提交过来的记录（mobile2pc） */
const mobileHistory = computed(() => props.history.filter((item) => item.direction === 'mobile2pc'))

/**
 * 复制电脑剪贴板内容到本机剪贴板（内容已在剪贴板中，这里只做提示反馈）
 */
function copyToLocal(): void {
    emit('write', props.pcText)
    showToast('已复制到剪贴板')
}

/**
 * 格式化时间（服务端本地时间字符串）
 *
 * @param text 时间字符串
 * @returns 展示文本
 */
function formatTime(text: string): string {
    if (!text) {
        return '—'
    }
    const date = new Date(text.replace(' ', 'T'))
    if (Number.isNaN(date.getTime())) {
        return text
    }
    const pad = (value: number): string => String(value).padStart(2, '0')
    return `${date.getMonth() + 1}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
</script>

<style scoped>
.panel {
    display: flex;
    flex-direction: column;
    gap: 16px;
    padding: 16px 18px;
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--card);
}

.panel-head {
    display: flex;
    align-items: center;
    gap: 12px;
}

.panel-title {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    font-size: 14px;
    font-weight: 600;
}

.panel-action {
    margin-left: auto;
}

/* 子页签：与全站一致的分段控件 */
.seg {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px;
    border-radius: var(--radius-sm);
    background: var(--soft);
}

.seg-item {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 12px;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--ink-soft);
    font-size: 12px;
    font-family: inherit;
    cursor: pointer;
    transition:
        background var(--dur-fast) var(--ease-motion),
        border-color var(--dur-fast) var(--ease-motion),
        color var(--dur-fast) var(--ease-motion);
}

.seg-item:hover {
    color: var(--ink);
}

.seg-item.is-active {
    border-color: var(--line);
    background: var(--card);
    color: var(--ink);
    font-weight: 600;
}

.seg-icon {
    width: 14px;
    height: 14px;
}

/* 页签内容：与历史块之间留出间距 */
.clip-view {
    display: flex;
    flex-direction: column;
    gap: 16px;
}

.block-head {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
}

.block-title {
    font-size: 13px;
    font-weight: 600;
}

.block-hint {
    font-size: 12px;
    color: var(--success);
}

.block-hint.is-off {
    color: var(--ink-faint);
}

.clip-text {
    max-height: 150px;
    margin: 0;
    padding: 10px 12px;
    border-radius: var(--radius-sm);
    background: var(--soft);
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 1.6;
    white-space: pre-wrap;
    word-break: break-word;
    overflow: auto;
}

.block-actions {
    display: flex;
    gap: 8px;
    margin-top: 10px;
}

.history-list {
    margin: 0;
    padding: 0;
    list-style: none;
}

.history-item {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 9px 0;
    border-top: 1px solid var(--line);
}

.history-item:first-child {
    border-top: none;
}

.history-main {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
}

.history-text {
    font-size: 13px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.history-meta {
    margin-top: 2px;
    /* 时间戳为数据文本，用等宽字体 */
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--ink-faint);
}
</style>
