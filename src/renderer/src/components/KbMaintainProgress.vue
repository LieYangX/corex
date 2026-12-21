<!--
    知识库自动维护进度条
    固定在程序右下角：自动维护（文档转换 / 向量化）运行时实时展示阶段与进度，
    结束后停留数秒展示汇总（成功 / 失败）再自动隐藏，可手动关闭。
-->
<template>
    <Transition name="kb-progress">
        <div v-if="visible" class="kb-progress" role="status" aria-live="polite">
            <div class="kb-progress-head">
                <span
                    class="kb-progress-icon"
                    :class="{
                        'is-error': !running && hasError,
                        'is-done': !running && !hasError && finished
                    }"
                >
                    <IconFileExport v-if="phase === 'convert'" />
                    <IconVectorPolygon v-else-if="phase === 'vectorize'" />
                    <IconBan v-else-if="phase === 'clear'" />
                    <IconCheckCircle v-else-if="!running" />
                    <IconRefresh v-else />
                </span>
                <div class="kb-progress-text">
                    <span class="kb-progress-title">{{ title }}</span>
                    <span class="kb-progress-sub">{{ statusText }}</span>
                </div>
                <button
                    class="icon-btn kb-progress-close"
                    title="关闭"
                    aria-label="关闭进度提示"
                    @click="dismiss"
                >
                    <IconX />
                </button>
            </div>

            <!-- 进度条：运行中展示当前阶段进度，结束展示完成态。
                 清空阶段用 CSS 动画从 0 平滑走到 100%（真实删除瞬时完成，动画保证过程可见） -->
            <div v-if="running" class="kb-progress-track">
                <div
                    class="kb-progress-fill"
                    :class="{ 'is-clear': phase === 'clear' && running }"
                    :style="{ width: `${percent}%` }"
                ></div>
            </div>

            <div class="kb-progress-meta">
                <span v-if="running" class="kb-progress-count"
                    >{{ phaseLabel }} {{ done }}/{{ total }}</span
                >
                <span v-else class="kb-progress-result" :class="{ 'is-error': hasError }">{{
                    resultText
                }}</span>
            </div>
        </div>
    </Transition>
</template>

<script setup lang="ts">
/**
 * 知识库自动维护进度条：订阅主进程维护进度事件，右下角浮动展示
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import type { KbMaintainEvent, KbMaintainPhase } from '@shared/types'
import {
    IconBan,
    IconCheckCircle,
    IconFileExport,
    IconRefresh,
    IconVectorPolygon,
    IconX
} from './icons'
import { desktopApi } from '../api'

/** 维护结束后展示汇总的停留时长（毫秒） */
const RESULT_HIDE_MS = 4000
/** 运行态最小展示时长（毫秒：清空索引瞬时完成，进度条动画按此时长平滑走完） */
const MIN_RUNNING_MS = 2500

/** 最新进度事件 */
const event = ref<KbMaintainEvent | null>(null)
/** 是否可见（运行中始终可见，结束后停留展示） */
const visible = ref(false)
/** 用户手动关闭标记（关闭后不再自动弹出，直到下一轮维护开始） */
const dismissed = ref(false)
/** 本轮运行态开始时间（判断运行态展示是否足时） */
let runningSince = 0
/** 结束展示的自动隐藏定时器 */
let hideTimer: ReturnType<typeof setTimeout> | null = null

/** 进度条标题（自动维护 / 手动向量化 / 文档转换，按事件携带的 title 区分） */
const title = computed(() => event.value?.title ?? '知识库自动维护')

/** 当前阶段 */
const phase = computed<KbMaintainPhase | undefined>(() => event.value?.phase)

/** 当前阶段已完成数 */
const done = computed(() => event.value?.done ?? 0)

/** 当前阶段文件总数 */
const total = computed(() => event.value?.total ?? 0)

/** 是否正在运行 */
const running = computed(() => event.value?.running ?? false)

/** 本轮是否已结束（收到 running=false 事件） */
const finished = computed(() => event.value !== null && !event.value.running)

/** 本轮是否有失败 */
const hasError = computed(() => (event.value?.result?.failed ?? 0) > 0)

/** 阶段中文标签 */
const phaseLabel = computed(() => {
    if (phase.value === 'convert') return '文档转换'
    if (phase.value === 'clear') return '清空'
    return '向量化'
})

/** 进度百分比 */
const percent = computed(() => {
    if (!running.value || total.value === 0) return 0
    return Math.min(100, Math.round((done.value / total.value) * 100))
})

/** 副标题：运行中展示当前处理文件，结束展示汇总 */
const statusText = computed(() => {
    if (running.value) {
        return event.value?.current ? `正在处理 ${event.value.current}` : '正在扫描…'
    }
    return resultText.value
})

/** 汇总文案 */
const resultText = computed(() => {
    const result = event.value?.result
    if (!result) return ''
    const parts: string[] = []
    if (result.converted > 0) parts.push(`转换 ${result.converted}`)
    if (result.vectorized > 0) parts.push(`向量化 ${result.vectorized}`)
    if (result.skipped > 0) parts.push(`跳过 ${result.skipped}`)
    if (result.failed > 0) parts.push(`失败 ${result.failed}`)
    if ((result.cleared ?? 0) > 0) parts.push(`清除 ${result.cleared}`)
    if (parts.length === 0) return '已完成，无需处理'
    return `${title.value}完成 · ${parts.join(' · ')}`
})

/**
 * 手动关闭：隐藏进度条并标记，本轮结束事件不再弹回
 */
function dismiss(): void {
    dismissed.value = true
    visible.value = false
    if (hideTimer) {
        clearTimeout(hideTimer)
        hideTimer = null
    }
}

onMounted(() => {
    unsubscribe = desktopApi.kb.onProgress((next) => {
        event.value = next
        if (next.running) {
            // 新一轮维护开始：清空关闭标记与旧定时器，立即展示
            dismissed.value = false
            visible.value = true
            runningSince = Date.now()
            if (hideTimer) {
                clearTimeout(hideTimer)
                hideTimer = null
            }
        } else if (!dismissed.value) {
            // 维护结束：运行态展示不足最小时长时先补齐，再停留展示汇总后自动隐藏
            visible.value = true
            const elapsed = Date.now() - runningSince
            const hold = Math.max(0, MIN_RUNNING_MS - elapsed)
            hideTimer = setTimeout(() => {
                visible.value = false
            }, RESULT_HIDE_MS + hold)
        }
    })
})

onUnmounted(() => {
    unsubscribe?.()
    if (hideTimer) {
        clearTimeout(hideTimer)
        hideTimer = null
    }
})

/** 取消订阅函数 */
let unsubscribe: (() => void) | null = null
</script>

<style scoped>
/* ---------- 右下角浮动卡片：浮层允许阴影，其余全部走令牌 ---------- */
.kb-progress {
    position: fixed;
    right: 18px;
    bottom: 18px;
    z-index: 1100;
    width: 300px;
    padding: 13px 14px;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    box-shadow: var(--shadow-card);
    pointer-events: auto;
}

.kb-progress-head {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
}

.kb-progress-icon {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    border-radius: var(--radius-sm);
    background: var(--accent-pale);
    color: var(--accent);
    flex-shrink: 0;
}

.kb-progress-icon svg {
    width: 16px;
    height: 16px;
}

.kb-progress-icon.is-done {
    background: var(--success-tint);
    color: var(--status-success);
}

.kb-progress-icon.is-error {
    background: var(--danger-tint);
    color: var(--danger);
}

.kb-progress-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
}

.kb-progress-title {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink);
}

.kb-progress-sub {
    font-size: 11px;
    color: var(--ink-soft);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.kb-progress-close {
    width: 24px;
    height: 24px;
    flex-shrink: 0;
}

.kb-progress-close svg {
    width: 13px;
    height: 13px;
}

/* ---------- 进度条 ---------- */
.kb-progress-track {
    height: 5px;
    margin-top: 11px;
    border-radius: 3px;
    background: var(--soft);
    overflow: hidden;
}

.kb-progress-fill {
    height: 100%;
    border-radius: 3px;
    background: var(--accent);
    transition: width var(--dur-fast) var(--ease-motion);
}

/* 清空阶段：真实删除瞬时完成，进度条以 2.5s 平滑动画从 0 走到 100%（动画覆盖内联宽度） */
.kb-progress-fill.is-clear {
    animation: clear-fill 2.5s var(--ease-motion) forwards;
}

@keyframes clear-fill {
    from {
        width: 0;
    }
    to {
        width: 100%;
    }
}

.kb-progress-meta {
    margin-top: 7px;
    font-size: 11px;
    font-family: var(--font-mono);
    color: var(--ink-faint);
}

.kb-progress-count {
    color: var(--ink-soft);
}

.kb-progress-result {
    color: var(--status-success);
}

.kb-progress-result.is-error {
    color: var(--danger);
}

/* ---------- 进出场动画（统一缓出曲线） ---------- */
.kb-progress-enter-active {
    transition:
        opacity var(--dur-base) var(--ease-motion),
        transform var(--dur-base) var(--ease-motion);
}

.kb-progress-leave-active {
    transition:
        opacity var(--dur-fast) var(--ease-motion),
        transform var(--dur-fast) var(--ease-motion);
}

.kb-progress-enter-from,
.kb-progress-leave-to {
    opacity: 0;
    transform: translateY(14px) scale(0.98);
}
</style>
