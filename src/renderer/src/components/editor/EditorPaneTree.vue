<!--
    编辑器窗格树（递归组件）
    按布局树递归渲染：拆分节点 → flex 容器 + 子节点 + 分隔条；窗格叶子 → EditorPane。
    单窗格（根即叶子）时直接渲染一个窗格，视觉与拆分前完全一致。
-->
<script setup lang="ts">
/**
 * 编辑器窗格树渲染组件
 * 只负责把布局树映射成 DOM 结构，尺寸比例经 flex-grow 内联到子项上。
 */
import { computed } from 'vue'
import EditorPane from './EditorPane.vue'
import PaneResizer from './PaneResizer.vue'
import type { EditorNode } from '../../views/file-view/types'

defineOptions({ name: 'EditorPaneTree' })

const props = defineProps<{
    /** 当前节点（窗格叶子或拆分容器） */
    node: EditorNode
}>()

/** 拆分容器的子节点（窗格叶子时为空数组） */
const children = computed(() => (props.node.type === 'split' ? props.node.children : []))

/**
 * 读取子项尺寸比例（sizes 与 children 等长，越界时按等分兜底）
 *
 * @param index 子项下标
 * @returns flex-grow 比例
 */
function growOf(index: number): number {
    if (props.node.type !== 'split') return 1
    return props.node.sizes[index] ?? 1 / props.node.children.length
}
</script>

<template>
    <!-- 拆分容器：子项之间插分隔条（分隔条自身即间隙，15px 命中区） -->
    <div v-if="node.type === 'split'" class="pane-tree" :class="`is-${node.direction}`">
        <template v-for="(child, index) in children" :key="child.id">
            <PaneResizer
                v-if="index > 0"
                :split-id="node.id"
                :index="index - 1"
                :direction="node.direction"
            />
            <EditorPaneTree :node="child" :style="{ flexGrow: growOf(index) }" />
        </template>
    </div>

    <!-- 窗格叶子 -->
    <EditorPane v-else :pane="node" :style="{ flexGrow: 1 }" />
</template>

<style scoped>
/* 拆分容器：方向决定主轴；间隙完全交给分隔条（不在容器上再加 gap） */
.pane-tree {
    flex: 1;
    display: flex;
    min-width: 0;
    min-height: 0;
}

.pane-tree.is-row {
    flex-direction: row;
}

.pane-tree.is-column {
    flex-direction: column;
}
</style>
