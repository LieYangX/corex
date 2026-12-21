<!--
    流体卡片

    一整块深色面板，内部是实时流动的染料，内容经默认插槽叠在流体之上。

    定位：主视觉 / 强调卡，与全站已有的「黑色强调卡」（--black-card）同一角色，
    只是把纯色底换成了活的流体。一个视图里建议最多一张，多了会稀释它的分量。

    不做面外辉光：卡片要裁剪溢出内容，而设计系统本就禁止给卡片加阴影，两者正好一致。

    内容约束：流体最亮处会接近白色，所以卡片里只放「标题 + 一行说明 + 一个操作」这类
    短而高对比的内容，不要塞密集正文或表格。

    @author xiangwei
-->
<template>
    <div ref="hostRef" class="fluid-card" :class="`fluid-card--${radius}`" :style="{ minHeight }">
        <canvas ref="canvasRef" class="fluid-card__canvas" aria-hidden="true"></canvas>
        <div class="fluid-card__body">
            <slot />
        </div>
    </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useFluidSurface } from './use-fluid-surface'
import type { FluidPaletteInput } from './fluid-palette'
import type { FluidQualityName } from './fluid-layout'

const props = withDefaults(
    defineProps<{
        /** 调色板：命名预设或自定义十六进制数组 */
        palette?: FluidPaletteInput
        /** 性能档位 */
        quality?: FluidQualityName
        /**
         * 是否允许指针搅动，默认开启
         *
         * 搅动不会吃掉事件：引擎既不 preventDefault 也不做指针捕获，
         * 所以卡内的文本选择、按钮点击照常，只是顺带把流体搅动起来
         */
        interactive?: boolean
        /** 空置涌动开关。关闭后流体会在指针静止时逐渐归于沉寂 */
        ambient?: boolean
        /** 注入强度倍率。卡片默认比按钮安静，不抢内容 */
        intensity?: number
        /** 最小高度 */
        minHeight?: string
        /** 圆角档位，对齐设计系统的两种卡片圆角 */
        radius?: 'card' | 'board'
        /**
         * 暂停渲染（保留画布与引擎实例，恢复即继续流动）
         *
         * 供「未启用」状态省电：DOM 与实例都不动，切换状态只改这个开关，
         * 不会触发重建（重建会闪一下 WebGL 初始化）。
         */
        paused?: boolean
    }>(),
    {
        quality: 'medium',
        interactive: true,
        ambient: true,
        intensity: 0.7,
        minHeight: '160px',
        radius: 'card',
        paused: false
    }
)

const hostRef = ref<HTMLDivElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)

useFluidSurface(hostRef, canvasRef, {
    palette: () => props.palette,
    quality: () => props.quality,
    interactive: () => props.interactive,
    ambient: () => props.ambient,
    paused: () => props.paused,
    intensity: () => props.intensity
})
</script>

<style scoped>
.fluid-card {
    /* 流体面底色跟随全站黑色强调卡 */
    --fluid-base: var(--black-card);
    /* 内容内边距与行距。使用方可在标签上直接覆盖这两个变量改留白 */
    --fluid-card-padding: 20px 22px;
    --fluid-card-gap: 6px;

    position: relative;
    display: flex;
    flex-direction: column;
    /* 兜底底色：WebGL 不可用时就是一张纯色黑卡面板 */
    background: var(--black-card);
    color: var(--btn-primary-text);
    font-family: var(--font-sans);
    /* 裁掉溢出的插槽内容，切口与卡片圆角一致；流体面本身不受影响 */
    overflow: hidden;
}

.fluid-card--card {
    border-radius: var(--radius-card);
}

.fluid-card--board {
    border-radius: var(--radius-board);
}

.fluid-card__canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    display: block;
    pointer-events: none;
}

.fluid-card__body {
    position: relative;
    z-index: 1;
    display: flex;
    flex-direction: column;
    gap: var(--fluid-card-gap);
    flex: 1;
    padding: var(--fluid-card-padding);
    /* 压住流体最亮处，保证内容在任何流动状态下都读得清 */
    text-shadow: 0 1px 10px rgba(0, 0, 0, 0.45);
}
</style>
