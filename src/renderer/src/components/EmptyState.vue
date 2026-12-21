<!--
    空状态组件
    统一的空列表提示：可选节点轨道装饰（rail）+ 标题 + 副标题说明。
    样式复用 main.css 的 .empty-state/.empty-title/.empty-sub。
-->
<template>
    <div class="empty-state">
        <div v-if="rail" class="empty-rail" aria-hidden="true">
            <span class="rail-node rail-start"></span>
            <span class="rail-node rail-mid"></span>
            <span class="rail-node rail-end"></span>
        </div>
        <h3 v-if="title" class="empty-title">{{ title }}</h3>
        <p v-if="sub" class="empty-sub">{{ sub }}</p>
    </div>
</template>

<script setup lang="ts">
/**
 * 空状态组件
 */

/** 组件属性 */
defineProps<{
    /** 主标题 */
    title?: string
    /** 副标题说明 */
    sub?: string
    /** 是否显示节点轨道装饰 */
    rail?: boolean
}>()
</script>

<style scoped>
.empty-state {
    text-align: center;
    padding: 60px 20px 40px;
}

.empty-rail {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 14px;
    margin-bottom: 20px;
}

.rail-node {
    width: 26px;
    height: 26px;
    border-radius: var(--radius-sm);
    border: 2px solid var(--line);
    background: var(--card);
    position: relative;
}

.rail-node::after {
    content: '';
    position: absolute;
    top: 50%;
    left: calc(100% + 7px);
    width: 14px;
    height: 2px;
    background: var(--line);
}

.rail-node:last-child::after {
    display: none;
}

.rail-start {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--focus-ring);
}

.rail-end {
    border-color: var(--line-strong);
}

.empty-title {
    font-size: 16px;
    margin: 0 0 6px;
}

.empty-sub {
    font-size: 12px;
    color: var(--ink-soft);
    margin: 0;
}
</style>
