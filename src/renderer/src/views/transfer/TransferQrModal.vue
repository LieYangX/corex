<!--
    二维码弹窗
    手机扫码直达传输页（链接内含访问令牌，免输地址）；多网卡时可切换地址，
    并可手动重新生成链接（旧链接立即失效）。
-->
<template>
    <Modal title="手机扫码传输" @close="emit('close')">
        <div class="qr-body">
            <!-- 二维码 SVG 由主进程按访问链接生成（纯几何图形，不含用户输入），此处内联展示 -->
            <!-- eslint-disable-next-line vue/no-v-html -->
            <div v-if="svg" class="qr-frame" v-html="svg"></div>
            <p v-else class="qr-empty">二维码生成中…</p>

            <p class="qr-url">{{ url || '未获取到访问地址' }}</p>

            <div v-if="addresses.length > 1" class="qr-field">
                <span class="qr-label">网络地址</span>
                <AppSelect
                    :model-value="activeAddress"
                    :options="addressOptions"
                    @update:model-value="onSelect"
                />
            </div>

            <div class="qr-actions">
                <button class="btn" @click="emit('copy')">
                    <IconLink />
                    复制链接
                </button>
                <button class="btn ghost" @click="emit('rotate')">
                    <IconRefresh />
                    重新生成
                </button>
            </div>

            <ul class="qr-tips">
                <li>手机与电脑需连接同一个 Wi-Fi（或同一手机热点）。</li>
                <li>链接内含访问令牌，请勿转发给他人。</li>
                <li>若手机打不开，检查电脑防火墙是否放行该端口。</li>
            </ul>
        </div>
    </Modal>
</template>

<script setup lang="ts">
/**
 * 二维码弹窗：扫码入口 + 地址切换 + 链接维护
 */
import { computed } from 'vue'
import type { AppSelectOption } from '../../components/AppSelect.vue'
import AppSelect from '../../components/AppSelect.vue'
import Modal from '../../components/Modal.vue'
import { IconLink, IconRefresh } from '../../components/icons'
import type { TransferAddress } from '@shared/types'

/** 组件属性 */
const props = defineProps<{
    /** 二维码 SVG 字符串（由主进程生成） */
    svg: string
    /** 当前访问链接 */
    url: string
    /** 可用局域网地址 */
    addresses: TransferAddress[]
    /** 当前选中地址 */
    activeAddress: string
}>()

/** 组件事件 */
const emit = defineEmits<{
    close: []
    copy: []
    rotate: []
    select: [address: string]
}>()

/** 地址下拉选项 */
const addressOptions = computed<AppSelectOption[]>(() =>
    props.addresses.map((item) => ({ label: item.label, value: item.address }))
)

/**
 * 切换二维码使用的地址
 *
 * @param value 地址（AppSelect 值类型为 string | number）
 */
function onSelect(value: string | number): void {
    emit('select', String(value))
}
</script>

<style scoped>
.qr-body {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 14px;
}

.qr-frame {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 240px;
    height: 240px;
    padding: 10px;
    border: 1px solid var(--line);
    /* 内层面板用卡片圆角；底色走面板令牌（二维码 SVG 自带白色底垫，扫码不受主题影响） */
    border-radius: var(--radius-card);
    background: var(--board);
}

.qr-frame :deep(svg) {
    width: 100%;
    height: 100%;
}

.qr-empty {
    margin: 0;
    padding: 40px 0;
    color: var(--ink-faint);
    font-size: 13px;
}

.qr-url {
    margin: 0;
    font-family: var(--font-mono);
    font-size: 13px;
    color: var(--ink-soft);
    word-break: break-all;
    text-align: center;
}

.qr-field {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
}

.qr-label {
    flex-shrink: 0;
    font-size: 13px;
    color: var(--ink-soft);
}

.qr-field :deep(.app-select) {
    flex: 1;
}

.qr-actions {
    display: flex;
    gap: 10px;
}

.qr-tips {
    margin: 0;
    padding-left: 18px;
    color: var(--ink-faint);
    font-size: 12px;
    line-height: 1.8;
}
</style>
