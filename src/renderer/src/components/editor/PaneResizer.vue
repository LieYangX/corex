<!--
    编辑器窗格分隔条
    细分隔线悬浮在窗格间隙上，拖拽调整两侧窗格尺寸。
    尺寸下限（像素换算比例）与 document 级监听在 useEditorPanes.startResize 内处理。
-->
<script setup lang="ts">
/**
 * 窗格分隔条组件
 * 仅负责命中区与高亮，实际尺寸计算与拖拽监听交给 useEditorPanes。
 */
import { ref } from 'vue'
import { usePaneContext } from '../../views/file-view/pane-context'

const props = defineProps<{
    /** 所属拆分节点 id */
    splitId: string
    /** 分隔条前一项下标 */
    index: number
    /** 拆分方向（row 左右并排 / column 上下堆叠） */
    direction: 'row' | 'column'
}>()

const ctx = usePaneContext()
/** 本条分隔条是否拖拽中（高亮提示） */
const dragging = ref(false)

/**
 * 开始拖拽调整尺寸
 *
 * @param event 鼠标事件
 */
function onMousedown(event: MouseEvent): void {
    dragging.value = true
    ctx.panes.startResize(props.splitId, props.index, event)
    // document 级 move / up 监听由 startResize 挂载，这里只复位本条高亮
    const stop = (): void => {
        dragging.value = false
        document.removeEventListener('mouseup', stop)
    }
    document.addEventListener('mouseup', stop)
}
</script>

<template>
    <div
        class="pane-resizer"
        :class="[`is-${direction}`, { 'is-dragging': dragging }]"
        role="separator"
        aria-label="拖拽调整窗格大小"
        @mousedown.prevent="onMousedown"
    ></div>
</template>

<style scoped>
/* 分隔条即窗格间隙（14px 命中区），视觉与目录面板拖拽手柄一致：
   居中一条 3px 粗、44px 长的圆角短条，hover / 拖拽时变强调色 */
.pane-resizer {
    position: relative;
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: center;
    background: transparent;
}

.pane-resizer.is-row {
    width: 14px;
    cursor: col-resize;
}

.pane-resizer.is-column {
    height: 14px;
    cursor: row-resize;
}

.pane-resizer::before {
    content: '';
    border-radius: 2px;
    background: var(--line);
    transition: background var(--dur-fast) var(--ease-motion);
}

.pane-resizer.is-row::before {
    width: 3px;
    height: 44px;
}

.pane-resizer.is-column::before {
    width: 44px;
    height: 3px;
}

.pane-resizer:hover::before,
.pane-resizer.is-dragging::before {
    background: var(--accent);
}
</style>
