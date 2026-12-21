<!--
    流体按钮

    按钮内部是一份实时流体求解器（见 fluid-engine.ts），指针划过即搅动染料、按下触发爆发。

    定位：这是「主视觉 / 行动号召」级的按钮，不是工具栏按钮——常规操作仍用 .btn。
    它跟随 --black-card 成为全站唯一的深色按钮，一个页面里最多出现一次，
    多放会与 .btn.primary 的蓝色强调互相争夺注意力。

    @author xiangwei
-->
<template>
    <button
        ref="hostRef"
        class="fluid-button"
        :class="[
            `fluid-button--${size}`,
            { 'fluid-button--block': block, 'fluid-button--round': round }
        ]"
        :style="{ '--fluid-halo': `${haloPx}px` }"
        type="button"
        :disabled="disabled"
        @click="emit('click', $event)"
    >
        <canvas ref="canvasRef" class="fluid-button__canvas" aria-hidden="true"></canvas>
        <span class="fluid-button__label">
            <slot>{{ label }}</slot>
        </span>
    </button>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useFluidSurface } from './use-fluid-surface'
import type { FluidPaletteInput } from './fluid-palette'
import type { FluidQualityName } from './fluid-layout'

/** 开启辉光时画布向外溢出的留白（CSS 像素） */
const HALO_PX = 18

const props = withDefaults(
    defineProps<{
        /** 按钮文案，也可用默认插槽覆盖 */
        label?: string
        /** 调色板：命名预设或自定义十六进制数组 */
        palette?: FluidPaletteInput
        /** 性能档位 */
        quality?: FluidQualityName
        /** 尺寸档位。sm 用于图标按钮（与常规控件同高），md/lg 用于主视觉按钮 */
        size?: 'sm' | 'md' | 'lg'
        /** 圆形（1:1 图标按钮），边长为当前档位的高度 */
        round?: boolean
        /** 是否占满父容器宽度 */
        block?: boolean
        /** 禁用：停掉动画并降低不透明度 */
        disabled?: boolean
        /** 空置涌动开关 */
        ambient?: boolean
        /** 注入强度倍率 */
        intensity?: number
        /** 面外辉光强度 0~1。默认关闭——设计系统不给卡片加阴影，且外溢会压到相邻内容 */
        glow?: number
    }>(),
    {
        label: '',
        quality: 'medium',
        size: 'md',
        round: false,
        block: false,
        disabled: false,
        ambient: true,
        intensity: 1,
        glow: 0
    }
)

const emit = defineEmits<{ click: [event: MouseEvent] }>()

const hostRef = ref<HTMLButtonElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)

/** 画布外溢留白，只有开辉光时才需要 */
const haloPx = computed(() => (props.glow > 0 ? HALO_PX : 0))

useFluidSurface(hostRef, canvasRef, {
    palette: () => props.palette,
    quality: () => props.quality,
    halo: () => haloPx.value,
    interactive: () => true,
    ambient: () => props.ambient,
    intensity: () => props.intensity,
    glow: () => props.glow,
    paused: () => props.disabled
})
</script>

<style scoped>
.fluid-button {
    /* 流体面底色跟随全站黑色强调卡；改这一行就能整体换底 */
    --fluid-base: var(--black-card);
    /* 高度由档位驱动，圆形变体直接拿它当边长 */
    --fluid-btn-size: 44px;

    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0 26px;
    height: var(--fluid-btn-size);
    border: none;
    border-radius: var(--radius);
    /* 兜底底色：WebGL 不可用时就是一颗纯色黑卡按钮，形状与圆角仍然正确 */
    background: var(--black-card);
    color: var(--btn-primary-text);
    font-family: var(--font-sans);
    font-size: 14px;
    font-weight: 500;
    letter-spacing: 0.02em;
    cursor: pointer;
    transition:
        transform var(--dur-fast) var(--ease-motion),
        opacity var(--dur-fast) var(--ease-motion),
        filter var(--dur-fast) var(--ease-motion);
}

.fluid-button--sm {
    --fluid-btn-size: 34px;
    padding: 0 14px;
    font-size: 13px;
    border-radius: var(--radius-sm);
}

.fluid-button--lg {
    --fluid-btn-size: 56px;
    padding: 0 34px;
    font-size: 15px;
}

/* 圆形图标按钮：边长跟随档位高度，文案换成图标 */
.fluid-button--round {
    width: var(--fluid-btn-size);
    padding: 0;
    border-radius: 50%;
}

.fluid-button--block {
    display: flex;
    width: 100%;
}

.fluid-button:hover:not(:disabled) {
    filter: brightness(1.06);
}

.fluid-button:active:not(:disabled) {
    transform: scale(0.98);
}

.fluid-button:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: 2px;
}

.fluid-button:disabled {
    opacity: 0.45;
    cursor: not-allowed;
}

/* 画布绝对定位铺满组件盒；开辉光时向外溢出一圈，形状由着色器的圆角 SDF 负责 */
.fluid-button__canvas {
    position: absolute;
    inset: calc(-1 * var(--fluid-halo, 0px));
    width: calc(100% + 2 * var(--fluid-halo, 0px));
    height: calc(100% + 2 * var(--fluid-halo, 0px));
    display: block;
    /* 事件由宿主 button 处理，画布不吃指针 */
    pointer-events: none;
}

.fluid-button__label {
    position: relative;
    z-index: 1;
    white-space: nowrap;
    /* 压住流体最亮处，保证文案在任何流动状态下都读得清 */
    text-shadow: 0 1px 10px rgba(0, 0, 0, 0.45);
}
</style>
