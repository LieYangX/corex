<template>
    <div class="toast-host">
        <TransitionGroup name="toast">
            <div
                v-for="toast in toasts"
                :key="toast.id"
                class="toast"
                :class="`toast--${toast.type}`"
            >
                <span class="toast-mark" aria-hidden="true"></span>
                <span class="toast-message">{{ toast.message }}</span>
                <button class="toast-close" title="关闭" @click="removeToast(toast.id)">
                    <IconX />
                </button>
            </div>
        </TransitionGroup>
    </div>
</template>

<script setup lang="ts">
/**
 * 全局消息展示组件
 * 固定在右上角，错误 / 成功 / 普通消息自动消失
 */

import { removeToast, toasts } from './toast'
import { IconX } from './icons'
</script>

<style scoped>
.toast-host {
    position: fixed;
    top: 52px;
    right: 16px;
    z-index: 1000;
    display: flex;
    flex-direction: column;
    gap: 8px;
    pointer-events: none;
}

.toast {
    display: flex;
    align-items: center;
    gap: 10px;
    max-width: 360px;
    padding: 9px 12px;
    border-radius: var(--radius);
    border: 1px solid var(--line);
    background: var(--surface-raised);
    box-shadow: var(--shadow-card);
    pointer-events: auto;
}

/* 类型色标：错误红 / 成功绿 / 普通中性 */
.toast--error .toast-mark {
    background: var(--danger);
}

.toast--success .toast-mark {
    background: var(--status-success);
}

.toast--info .toast-mark {
    background: var(--accent);
}

.toast-mark {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex-shrink: 0;
}

.toast-message {
    font-size: 12px;
    line-height: 1.5;
    color: var(--ink);
    word-break: break-word;
}

.toast-close {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    flex-shrink: 0;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--ink-faint);
    cursor: pointer;
}

.toast-close:hover {
    background: var(--on-surface-hover);
    color: var(--ink);
}

.toast-close svg {
    width: 12px;
    height: 12px;
}

/* 进出场动画（统一缓出曲线：先快后慢） */
.toast-enter-active {
    transition:
        opacity var(--dur-base) var(--ease-motion),
        transform var(--dur-base) var(--ease-motion);
}

.toast-leave-active {
    transition:
        opacity var(--dur-fast) var(--ease-motion),
        transform var(--dur-fast) var(--ease-motion);
}

.toast-enter-from,
.toast-leave-to {
    opacity: 0;
    transform: translateX(16px) scale(0.98);
}

/* 多个 Toast 堆叠时的重排过渡 */
.toast-move {
    transition: transform var(--dur-base) var(--ease-motion);
}
</style>
