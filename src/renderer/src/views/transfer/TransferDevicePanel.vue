<!--
    传输设备面板
    列出访问过本机传输页的手机（在线 / 历史），支持重命名、拉黑与移除记录。
-->
<template>
    <section class="panel">
        <header class="panel-head">
            <h2 class="panel-title">
                <IconCellphone />
                设备
            </h2>
            <span class="panel-count">{{ onlineCount }} / {{ devices.length }} 在线</span>
        </header>

        <TransitionGroup v-if="devices.length" name="list" tag="ul" appear class="device-list">
            <li
                v-for="(device, index) in devices"
                :key="device.id"
                class="device-item"
                :style="{ '--item-delay': `${Math.min(index * 60, 300)}ms` }"
            >
                <div class="device-main">
                    <div class="device-name-row">
                        <span class="device-name">{{ device.name }}</span>
                        <span class="badge" :class="device.online ? 'success' : 'draft'">
                            {{ device.online ? '在线' : '离线' }}
                        </span>
                        <span v-if="device.blocked" class="badge failed">已拉黑</span>
                    </div>
                    <p class="device-meta">
                        {{ device.lastIp || '未知地址' }} · 最后访问
                        {{ formatTime(device.lastSeen) }}
                    </p>
                </div>
                <div class="device-actions">
                    <button class="btn tiny ghost" @click="startRename(device)">
                        <IconPencil />
                        重命名
                    </button>
                    <button class="btn tiny ghost" @click="emit('toggleBlock', device)">
                        <IconBan />
                        {{ device.blocked ? '解除' : '拉黑' }}
                    </button>
                    <button class="btn tiny danger" @click="emit('remove', device.id)">
                        <IconTrash />
                        移除
                    </button>
                </div>
            </li>
        </TransitionGroup>

        <EmptyState
            v-else
            title="还没有设备接入"
            sub="用手机扫描二维码打开传输页后，设备会出现在这里。"
        />

        <!-- 重命名弹窗 -->
        <Modal v-if="renameTarget" title="重命名设备" @close="renameTarget = null">
            <form class="rename-form" @submit.prevent="submitRename">
                <input
                    v-model="renameValue"
                    class="field"
                    maxlength="40"
                    placeholder="设备名称"
                    autofocus
                />
                <div class="rename-actions">
                    <button type="button" class="btn ghost" @click="renameTarget = null">
                        取消
                    </button>
                    <button type="submit" class="btn primary">保存</button>
                </div>
            </form>
        </Modal>
    </section>
</template>

<script setup lang="ts">
/**
 * 设备面板：在线状态、重命名、拉黑与移除
 */
import { computed, ref } from 'vue'
import type { TransferDeviceDTO } from '@shared/types'
import EmptyState from '../../components/EmptyState.vue'
import Modal from '../../components/Modal.vue'
import { IconBan, IconCellphone, IconPencil, IconTrash } from '../../components/icons'

/** 组件属性 */
const props = defineProps<{ devices: TransferDeviceDTO[] }>()

/** 组件事件 */
const emit = defineEmits<{
    rename: [id: string, name: string]
    toggleBlock: [device: TransferDeviceDTO]
    remove: [id: string]
}>()

/** 在线设备数 */
const onlineCount = computed(() => props.devices.filter((device) => device.online).length)

/** 重命名目标设备 */
const renameTarget = ref<TransferDeviceDTO | null>(null)

/** 重命名输入值 */
const renameValue = ref('')

/**
 * 打开重命名弹窗
 *
 * @param device 目标设备
 */
function startRename(device: TransferDeviceDTO): void {
    renameTarget.value = device
    renameValue.value = device.name
}

/**
 * 提交重命名
 */
function submitRename(): void {
    const target = renameTarget.value
    const name = renameValue.value.trim()
    if (!target || !name) {
        return
    }
    emit('rename', target.id, name)
    renameTarget.value = null
}

/**
 * 格式化时间（服务端本地时间字符串）
 *
 * @param text 时间字符串
 * @returns 展示文本
 */
function formatTime(text: string): string {
    if (!text) {
        return '—'
    }
    const date = new Date(text.replace(' ', 'T'))
    if (Number.isNaN(date.getTime())) {
        return text
    }
    const pad = (value: number): string => String(value).padStart(2, '0')
    return `${date.getMonth() + 1}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
</script>

<style scoped>
.panel {
    display: flex;
    flex-direction: column;
    padding: 16px 18px;
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--card);
}

.panel-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
}

.panel-title {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    font-size: 14px;
    font-weight: 600;
}

.panel-count {
    /* 在线计数为数据文本，用等宽字体 */
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--ink-faint);
}

/* 设备列表不限高：设备多时卡片自然变长，由所在栅格用 align-items: start 保持两张卡各自高度 */
.device-list {
    margin: 12px 0 0;
    padding: 0;
    list-style: none;
}

.device-item {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 11px 0;
    border-top: 1px solid var(--line);
}

.device-item:first-child {
    border-top: none;
}

.device-main {
    flex: 1;
    min-width: 0;
}

.device-name-row {
    display: flex;
    align-items: center;
    gap: 8px;
}

.device-name {
    font-size: 14px;
    font-weight: 500;
}

.device-meta {
    margin: 3px 0 0;
    /* IP 地址与时间戳为数据文本，用等宽字体 */
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--ink-faint);
}

.device-actions {
    display: flex;
    flex-shrink: 0;
    gap: 6px;
}

.rename-form {
    display: flex;
    flex-direction: column;
    gap: 14px;
}

.rename-actions {
    display: flex;
    justify-content: flex-end;
    gap: 10px;
}
</style>
