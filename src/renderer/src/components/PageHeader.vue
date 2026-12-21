<!--
    页头组件
    紧凑页眉：标题、说明和操作按钮优先在一行显示，空间不足时自动换行。
    标题图标为 3D 拟物彩色图（assets/page-icons），按页面 key 取用；
    资源集中在本组件内维护，页面只需传 key。
    二级页面可通过 leading 插槽放返回按钮。
-->
<template>
    <header class="view-head">
        <div class="page-header-main">
            <div v-if="$slots.leading" class="page-header-leading"><slot name="leading" /></div>
            <div class="page-header-title-row">
                <img v-if="iconSrc" class="page-header-icon" :src="iconSrc" alt="" />
                <h1 v-if="title" class="view-title" :title="title">{{ title }}</h1>
            </div>
            <p v-if="sub" class="view-sub" :title="sub">{{ sub }}</p>
        </div>
        <div v-if="$slots.default" class="page-header-actions">
            <slot />
        </div>
    </header>
</template>

<script setup lang="ts">
/**
 * 页头组件
 */
import { computed } from 'vue'
import iconHome from '../assets/page-icons/home.png'
import iconTask from '../assets/page-icons/task.png'
import iconTaskDetail from '../assets/page-icons/task-detail.png'
import iconFiles from '../assets/page-icons/files.png'
import iconTodo from '../assets/page-icons/todo.png'
import iconKb from '../assets/page-icons/kb.png'
import iconMemory from '../assets/page-icons/memory.png'
import iconFlow from '../assets/page-icons/flow.png'
import iconFlowEditor from '../assets/page-icons/flow-editor.png'
import iconRun from '../assets/page-icons/run.png'
import iconPlugin from '../assets/page-icons/plugin.png'
import iconSettings from '../assets/page-icons/settings.png'
import iconTransfer from '../assets/page-icons/transfer.png'

/** 页面标题图标表：页面 key → 3D 彩色图标资源 */
const PAGE_ICONS: Record<string, string> = {
    home: iconHome,
    task: iconTask,
    'task-detail': iconTaskDetail,
    files: iconFiles,
    todo: iconTodo,
    kb: iconKb,
    memory: iconMemory,
    flow: iconFlow,
    'flow-editor': iconFlowEditor,
    run: iconRun,
    plugin: iconPlugin,
    settings: iconSettings,
    transfer: iconTransfer
}

/** 组件属性 */
const props = defineProps<{
    /** 顶部等宽小标签（如 FLOW LINES），可选 */
    kicker?: string
    /** 主标题，可选 */
    title?: string
    /** 副标题说明，可选 */
    sub?: string
    /** 标题前置图标 key（见 PAGE_ICONS），可选 */
    icon?: string
}>()

/** 标题图标资源地址（key 未命中时不渲染图标） */
const iconSrc = computed(() => (props.icon ? PAGE_ICONS[props.icon] : undefined))
</script>

<style scoped>
.page-header-main {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    min-width: 0;
    flex: 1 1 240px;
}

.page-header-leading {
    flex-shrink: 0;
}

.page-header-leading :deep(.back-btn) {
    margin: 0;
}

.page-header-actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: 6px;
    min-width: 0;
}

/* 用途说明在窄屏换行，避免关键操作提示只能悬停查看。 */
.page-header-title-row {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    flex: 0 1 auto;
}

.page-header-title-row .view-title {
    margin: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.page-header-main .view-sub {
    margin: 0;
    min-width: 0;
    flex: 1 1 260px;
    white-space: normal;
    line-height: 1.6;
}

/* 标题图标：3D 彩色图自带配色与质感，不加底托、不参与主题着色 */
/*
 * 图标按高度定尺寸、宽度自适应，横向图标保留原有比例。
 */
.page-header-icon {
    height: 24px;
    width: auto;
    max-width: 54px;
    flex-shrink: 0;
    object-fit: contain;
    pointer-events: none;
}

@media (max-width: 700px) {
    .page-header-main {
        flex-basis: 100%;
    }

    .page-header-actions {
        justify-content: flex-start;
    }
}
</style>
