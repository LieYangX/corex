<!--
    思考过程时间线（思考展开区）
    左侧竖线 + 灰点圆点的思考轨迹（弱化展示），无卡片无边框，纯时间线。
-->
<script setup lang="ts">
/** 思考块视图记录 */
interface ThinkingBlockView {
    name: string
    text: string
}

defineProps<{
    thinkings: ThinkingBlockView[]
}>()
</script>

<template>
    <div class="run-timeline">
        <!-- 思考块（弱化：灰点 + 灰字小号） -->
        <div v-for="(block, index) in thinkings" :key="`t${index}`" class="tl-item">
            <span class="tl-dot"></span>
            <div class="tl-think">
                <span v-if="thinkings.length > 1" class="tl-think-name">{{ block.name }}</span>
                <div class="tl-think-text">{{ block.text }}</div>
            </div>
        </div>
    </div>
</template>

<style scoped>
.run-timeline {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 6px 0 6px 18px;
}

/* 左侧竖线（思考轨迹） */
.run-timeline::before {
    content: '';
    position: absolute;
    left: 5px;
    top: 10px;
    bottom: 10px;
    width: 2px;
    border-radius: 1px;
    background: var(--line);
}

.tl-item {
    position: relative;
}

/* 节点圆点（思考灰） */
.tl-dot {
    position: absolute;
    left: -15px;
    top: 6px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--ink-faint);
    border: 2px solid var(--bg);
}

/* 思考块（弱化：灰字小号，无边框） */
.tl-think-name {
    display: block;
    margin-bottom: 2px;
    font-size: 10px;
    color: var(--ink-faint);
}

.tl-think-text {
    font-size: 12px;
    line-height: 1.7;
    color: var(--ink-soft);
    white-space: pre-wrap;
    word-break: break-word;
}
</style>
