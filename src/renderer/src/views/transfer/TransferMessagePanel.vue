<!--
    文字消息面板
    与手机的双向文字消息：左侧电脑发出、右侧手机发来，实时推送（主进程事件）。
    分为「发送」与「消息」两个子页签：发送是独立的大输入域（垂直居中），
    消息是纯列表——两者职责分开，看消息时不会被输入框占去半屏。
-->
<template>
    <section class="panel">
        <header class="panel-head">
            <h2 class="panel-title">
                <IconMessageText />
                文字消息
            </h2>

            <div class="msg-tabs" data-segmented role="tablist">
                <button
                    v-for="item in views"
                    :key="item.key"
                    class="msg-tab"
                    :class="{ 'is-active': view === item.key }"
                    role="tab"
                    :aria-selected="view === item.key"
                    @click="view = item.key"
                >
                    <component :is="item.icon" class="msg-tab-icon" />
                    {{ item.label }}
                </button>
            </div>

            <button
                class="btn tiny ghost panel-action"
                :disabled="!messages.length"
                @click="emit('clear')"
            >
                <IconTrash />
                清空
            </button>
        </header>

        <Transition name="view" mode="out-in">
            <!-- 发送：输入域在可用高度内垂直居中，聚焦书写本身 -->
            <form v-if="view === 'send'" key="send" class="compose" @submit.prevent="submit">
                <textarea
                    ref="areaRef"
                    v-model="draft"
                    class="field compose-area"
                    rows="6"
                    maxlength="2000"
                    placeholder="输入要发送到手机的文字…"
                    @keydown.ctrl.enter.prevent="submit"
                    @keydown.meta.enter.prevent="submit"
                ></textarea>
                <div class="compose-foot">
                    <span class="compose-hint">Ctrl + Enter 快速发送</span>
                    <button type="submit" class="btn primary" :disabled="!draft.trim()">
                        <IconSend />
                        发送
                    </button>
                </div>
            </form>

            <!-- 消息：纯列表 -->
            <div v-else key="list" class="thread">
                <TransitionGroup
                    v-if="messages.length"
                    name="list"
                    tag="ul"
                    appear
                    class="message-list"
                >
                    <li
                        v-for="(message, index) in ordered"
                        :key="message.id"
                        class="message-item"
                        :class="{ 'is-mine': message.direction === 'pc2mobile' }"
                        :style="{ '--item-delay': `${Math.min(index * 40, 240)}ms` }"
                    >
                        <div class="bubble">
                            <p class="bubble-text">{{ message.content }}</p>
                            <div class="bubble-foot">
                                <span class="bubble-time">{{ formatTime(message.createdAt) }}</span>
                                <button
                                    class="bubble-copy"
                                    title="复制消息"
                                    aria-label="复制消息"
                                    @click="copyMessage(message)"
                                >
                                    <IconContentCopy />
                                </button>
                            </div>
                        </div>
                    </li>
                </TransitionGroup>

                <EmptyState
                    v-else
                    title="还没有消息"
                    sub="切到「发送」把文字发给手机，手机发来的消息会实时出现在这里。"
                />
            </div>
        </Transition>
    </section>
</template>

<script setup lang="ts">
/**
 * 文字消息面板：双向消息流与发送
 */
import { computed, nextTick, ref, watch } from 'vue'
import type { TransferMessageDTO } from '@shared/types'
import { showToast } from '../../components/toast'
import EmptyState from '../../components/EmptyState.vue'
import { IconContentCopy, IconMessageText, IconSend, IconTrash } from '../../components/icons'

/** 组件属性 */
const props = defineProps<{ messages: TransferMessageDTO[] }>()

/** 组件事件（单条删除已取消：气泡改为复制，清理统一走「清空」） */
const emit = defineEmits<{
    send: [content: string]
    clear: []
}>()

/** 子页签：发送 / 消息 */
const views = [
    { key: 'send', label: '发送', icon: IconSend },
    { key: 'list', label: '消息', icon: IconMessageText }
] as const

/** 当前子页签 */
const view = ref<(typeof views)[number]['key']>('list')

/** 输入草稿 */
const draft = ref('')

/** 输入域引用（切到发送页签时自动聚焦，省一次点击） */
const areaRef = ref<HTMLTextAreaElement | null>(null)

/** 切到发送页签后把焦点交给输入域 */
watch(view, (next) => {
    if (next === 'send') {
        void nextTick(() => areaRef.value?.focus())
    }
})

/** 按时间正序排列（主进程返回为倒序，展示按聊天顺序） */
const ordered = computed(() => [...props.messages].reverse())

/**
 * 发送消息
 */
function submit(): void {
    const content = draft.value.trim()
    if (!content) {
        return
    }
    emit('send', content)
    draft.value = ''
}

/**
 * 复制单条消息文本（与智能体对话的用户气泡同一交互）
 *
 * @param message 消息
 */
async function copyMessage(message: TransferMessageDTO): Promise<void> {
    await navigator.clipboard.writeText(message.content).catch(() => {
        showToast('复制失败，请手动选择复制', 'error')
    })
    showToast('已复制')
}

/**
 * 格式化时间（服务端本地时间字符串）
 *
 * @param text 时间字符串
 * @returns 展示文本
 */
function formatTime(text: string): string {
    if (!text) {
        return ''
    }
    const date = new Date(text.replace(' ', 'T'))
    if (Number.isNaN(date.getTime())) {
        return ''
    }
    const pad = (value: number): string => String(value).padStart(2, '0')
    return `${date.getMonth() + 1}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
</script>

<style scoped>
.panel {
    display: flex;
    flex-direction: column;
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

/* 子页签：与全站一致的分段控件（柔和轨道 + 白色激活胶囊） */
.msg-tabs {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px;
    border-radius: var(--radius-sm);
    background: var(--soft);
}

.msg-tab {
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

.msg-tab:hover {
    color: var(--ink);
}

.msg-tab.is-active {
    border-color: var(--line);
    background: var(--card);
    color: var(--ink);
    font-weight: 600;
}

.msg-tab-icon {
    width: 14px;
    height: 14px;
}

/* 发送：输入域在面板可用高度内垂直居中 */
.compose {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 12px;
    min-height: 236px;
    margin-top: 6px;
}

.compose-area {
    height: auto;
    min-height: 132px;
    padding: 10px 12px;
    font-size: 13px;
    line-height: 1.6;
    resize: vertical;
}

.compose-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
}

.compose-hint {
    font-size: 12px;
    color: var(--ink-faint);
}

.thread {
    margin-top: 14px;
}

/*
 * 列表高度随窗口自适应：上限 = 视口高 - 页面固定占用。
 * 该占用实测 356px（标题栏 + 页面外边距 + view-inner 上下内边距 + 页头 + 页签 +
 * 面板头与上下内边距 + page 底部预留），取 360 留余量——宁可少给列表几像素，
 * 也不能让面板把页面撑出滚动条（撑出来就会出现"整页可以上下滑"的观感）。
 * 下限 240px 只兜极矮窗口（< 600px，此时页面本就该滚动）。消息少时按内容高度收缩，不留空框。
 */
.message-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
    max-height: max(240px, calc(100vh - 360px));
    margin: 0;
    padding: 0;
    list-style: none;
    overflow-y: auto;
}

.message-item {
    display: flex;
    justify-content: flex-start;
}

.message-item.is-mine {
    justify-content: flex-end;
}

/*
 * 气泡与智能体对话的用户气泡同一套：白底 + 描边 + 非对称圆角（尾角指向发送方）。
 * 收到的一侧用柔和底色区分，其余尺寸/字号/行高完全对齐。
 */
.bubble {
    max-width: 80%;
    padding: 9px 14px;
    border: 1px solid var(--line);
    border-radius: 14px 14px 14px 4px;
    background: var(--soft);
    color: var(--ink);
}

.message-item.is-mine .bubble {
    border-color: var(--line-strong);
    border-radius: 14px 14px 4px 14px;
    background: var(--card);
}

.bubble-text {
    margin: 0;
    font-size: 13px;
    line-height: 1.6;
    white-space: pre-wrap;
    word-break: break-word;
}

.bubble-foot {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
    margin-top: 4px;
}

.bubble-time {
    /* 时间戳为数据文本，用等宽字体 */
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-faint);
}

.bubble-copy {
    display: inline-flex;
    padding: 0;
    border: none;
    background: transparent;
    color: var(--ink-faint);
    cursor: pointer;
    transition: color var(--dur-fast) var(--ease-motion);
}

.bubble-copy:hover {
    color: var(--ink);
}

.bubble-copy :deep(svg) {
    width: 13px;
    height: 13px;
}
</style>
