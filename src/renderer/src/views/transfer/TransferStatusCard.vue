<!--
    传输状态卡（流体强调卡）
    展示运行状态、局域网地址、在线设备与收发统计，并提供复制链接 / 二维码入口。
    未开启时由页面渲染引导空态，本组件只在运行 / 出错时出现。

    底色用 FluidCard 的流体而不是纯色 --black-card：传输服务是持续运行的活状态，
    流体正好是「数据在流动」的隐喻，服务开着时卡片就是动的。
    代价是背景不再恒定深色，卡内的控件因此不能依赖白色半透明底，见下方 .btn.dark。
-->
<template>
    <FluidCard class="status-card" :intensity="0.55">
        <div class="status-head">
            <span class="status-dot" :class="status.state"></span>
            <span class="status-title">{{ stateText }}</span>
        </div>

        <p v-if="status.state === 'error'" class="status-error">{{ status.error }}</p>

        <template v-else>
            <p class="status-url">{{ status.url || '未获取到局域网地址' }}</p>
            <div class="status-actions">
                <button class="btn tiny dark" :disabled="!status.url" @click="emit('copy')">
                    <IconLink />
                    复制链接
                </button>
                <button class="btn tiny dark" :disabled="!status.url" @click="emit('qrcode')">
                    <IconQrcode />
                    二维码
                </button>
                <button class="btn tiny dark" @click="emit('openDir')">
                    <IconFolderOpen />
                    传输目录
                </button>
            </div>
        </template>

        <dl class="status-stats">
            <div>
                <dt>在线设备</dt>
                <dd>{{ status.onlineDevices }}</dd>
            </div>
            <div>
                <dt>收到文件</dt>
                <dd>{{ status.stats.received }}</dd>
            </div>
            <div>
                <dt>待发 / 已发</dt>
                <dd>{{ status.stats.sent }}</dd>
            </div>
            <div>
                <dt>消息</dt>
                <dd>{{ status.stats.messages }}</dd>
            </div>
        </dl>
    </FluidCard>
</template>

<script setup lang="ts">
/**
 * 传输状态卡：状态、地址、二维码入口与收发统计
 */
import { computed } from 'vue'
import type { TransferStatus } from '@shared/types'
import { IconFolderOpen, IconLink, IconQrcode } from '../../components/icons'
import FluidCard from '../../components/fluid/FluidCard.vue'

/** 组件属性 */
const props = defineProps<{ status: TransferStatus }>()

/** 组件事件 */
const emit = defineEmits<{ copy: []; qrcode: []; openDir: [] }>()

/** 状态文案 */
const stateText = computed(() => {
    if (props.status.state === 'running') return '传输已开启'
    if (props.status.state === 'starting') return '正在开启…'
    if (props.status.state === 'error') return '开启失败'
    return '传输未开启'
})
</script>

<style scoped>
/* 底色、圆角、裁剪由 FluidCard 负责，这里只对齐留白 */
.status-card {
    --fluid-card-padding: 18px 20px;
    /* 行距归零：卡内各段间距沿用原来的显式 margin，避免与 gap 叠加 */
    --fluid-card-gap: 0;
}

.status-head {
    display: flex;
    align-items: center;
    gap: 8px;
}

.status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--running);
}

.status-dot.running {
    background: var(--success);
}

.status-dot.error {
    background: var(--danger);
}

.status-title {
    font-size: 14px;
    font-weight: 600;
}

.status-url {
    margin: 12px 0 0;
    font-family: var(--font-mono);
    font-size: 13px;
    /* 流体卡为深色元件，文字走强调底文字令牌 + 不透明度分级 */
    color: var(--btn-primary-text);
    opacity: 0.86;
    word-break: break-all;
}

.status-error {
    margin: 12px 0 0;
    font-size: 13px;
    color: var(--danger);
}

.status-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 14px;
}

/*
    卡内按钮：改用随主题切换的实底 + 细分隔线，扁平无阴影。
    流体底不恒定深色（染料会在蓝 / 青 / 紫之间流动），半透明白底或黑底都会随背景
    漂移；改为面板色实底——浅色主题白底深字、深色主题深底浅字，任何流动状态下都清晰。
*/
.btn.dark {
    border-color: var(--line-strong);
    background: var(--board);
    color: var(--ink);
}

.btn.dark:hover:not(:disabled) {
    background: var(--soft);
}

.status-stats {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 12px;
    margin: 18px 0 0;
}

.status-stats dt {
    font-size: 12px;
    /* 文字令牌 + 0.78 不透明度：流体底比纯色底亮，太淡的次要文字会被亮染色冲掉 */
    color: var(--btn-primary-text);
    opacity: 0.78;
}

.status-stats dd {
    margin: 4px 0 0;
    font-family: var(--font-mono);
    font-size: 20px;
    font-weight: 600;
}
</style>
