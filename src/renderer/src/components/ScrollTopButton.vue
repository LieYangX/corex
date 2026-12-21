<!--
    回到顶部浮动按钮
    自动监听页面滚动容器（App.vue 的 .page），内容滚过阈值后浮现，
    点击平滑滚回顶部，到达顶部后自动隐藏。
    可复用于任意长内容的列表 / 详情页面。
-->
<template>
    <button
        v-if="showBackTop"
        class="sc-top-btn"
        title="回到顶部"
        aria-label="回到顶部"
        @click="scrollToTop"
    >
        <IconArrowUp />
    </button>
</template>

<script setup lang="ts">
/**
 * 回到顶部浮动按钮：用于长内容页面的快速回顶
 */
import { onMounted, onUnmounted, ref } from 'vue'
import { IconArrowUp } from './icons'

/** 页面滚动容器（App.vue 的 .page，滚动条所在处，全应用唯一） */
const scrollEl = ref<HTMLElement | null>(null)
/** 是否显示浮动按钮 */
const showBackTop = ref(false)
/** 滚动阈值（px）：滚过约一屏半才浮现，避免页首误显 */
const THRESHOLD = 240

/**
 * 根据滚动位置实时更新浮动按钮的显示状态
 */
function updateBackTop(): void {
    const el = scrollEl.value
    if (!el) return
    showBackTop.value = el.scrollTop > THRESHOLD
}

/**
 * 定位页面滚动容器（App.vue 的 .page）
 *
 * @returns 滚动容器元素，未找到时返回 null
 */
function resolveScroller(): HTMLElement | null {
    return document.querySelector<HTMLElement>('.page')
}

/**
 * 绑定滚动监听（首次挂载时执行；页面经 KeepAlive 缓存不销毁，监听持续有效）
 */
function bind(): void {
    if (!scrollEl.value) {
        const el = resolveScroller()
        if (!el) return
        scrollEl.value = el
        el.addEventListener('scroll', updateBackTop)
        updateBackTop()
    }
}

/**
 * 解绑滚动监听（组件真正卸载时清理，避免监听泄漏）
 */
function unbind(): void {
    const el = scrollEl.value
    if (el) {
        el.removeEventListener('scroll', updateBackTop)
        scrollEl.value = null
    }
}

/**
 * 平滑滚动回页面顶部
 */
function scrollToTop(): void {
    scrollEl.value?.scrollTo({ top: 0, behavior: 'smooth' })
}

onMounted(bind)
onUnmounted(unbind)
</script>

<style scoped>
/* 浮层允许使用阴影（卡片默认不加）；z-index 低于 Modal(50)/Toast(1000) */
.sc-top-btn {
    position: fixed;
    right: 34px;
    bottom: 34px;
    z-index: 40;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 40px;
    height: 40px;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--card);
    color: var(--ink-soft);
    cursor: pointer;
    box-shadow: var(--shadow);
    transition:
        background var(--dur-fast) var(--ease-motion),
        color var(--dur-fast) var(--ease-motion),
        border-color var(--dur-fast) var(--ease-motion),
        transform var(--dur-fast) var(--ease-motion);
}

.sc-top-btn:hover {
    background: var(--accent-soft);
    border-color: var(--accent);
    color: var(--accent);
}

.sc-top-btn:active {
    transform: scale(0.92);
}

/* 图标统一实心风格（沿用组件图标规格） */
.sc-top-btn svg {
    width: 20px;
    height: 20px;
}
</style>
