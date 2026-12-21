<!--
    文件收发面板
    收件箱（手机 → 电脑，落盘 data/传输）与发件箱（电脑 → 手机，手机端可下载）双 tab，
    支持添加待发文件、系统打开、在文件夹中定位、移除记录。
-->
<template>
    <section class="panel">
        <header class="panel-head">
            <h2 class="panel-title">
                <IconFolderOpen />
                文件收发
            </h2>

            <!-- 方向切换：紧贴内容的紧凑分段控件（撑满整行会显得又长又空） -->
            <div class="dir-tabs" data-segmented role="tablist" aria-label="文件传输方向">
                <button
                    v-for="tab in tabs"
                    :key="tab.value"
                    class="dir-tab"
                    :class="{ 'is-active': direction === tab.value }"
                    role="tab"
                    :aria-selected="direction === tab.value"
                    @click="direction = tab.value"
                >
                    <component :is="tab.icon" class="dir-tab-icon" />
                    {{ tab.label }}
                    <span class="dir-count">{{ countOf(tab.value) }}</span>
                </button>
            </div>

            <div class="panel-actions">
                <button class="btn tiny ghost" @click="emit('openDir')">
                    <IconFolderOpen />
                    传输目录
                </button>
                <button class="btn tiny primary" @click="emit('add')">
                    <IconPlus />
                    添加文件
                </button>
            </div>
        </header>

        <!-- 进行中的传输：大文件时先看到进度，而不是干等到传完才出现文件 -->
        <TransitionGroup v-if="progresses.length" name="list" tag="ul" appear class="progress-list">
            <li
                v-for="(item, index) in progresses"
                :key="item.id"
                class="progress-item"
                :style="{ '--item-delay': `${Math.min(index * 50, 250)}ms` }"
            >
                <div class="progress-main">
                    <div class="progress-head">
                        <span class="progress-name">{{ item.fileName }}</span>
                        <span class="progress-value">{{ progressText(item) }}</span>
                    </div>
                    <div class="progress-track">
                        <span
                            class="progress-fill"
                            :class="{ 'is-unknown': !item.total }"
                            :style="{ width: progressPercent(item) }"
                        ></span>
                    </div>
                    <p class="progress-meta">
                        {{ item.direction === 'mobile2pc' ? '手机上传' : '手机下载' }} ·
                        {{ item.deviceName }}
                    </p>
                </div>
            </li>
        </TransitionGroup>

        <TransitionGroup v-if="current.length" name="list" tag="ul" appear class="file-list">
            <li
                v-for="(file, index) in current"
                :key="file.id"
                class="file-item"
                :style="{ '--item-delay': `${Math.min(index * 50, 350)}ms` }"
            >
                <div class="file-main">
                    <div class="file-name">{{ file.fileName }}</div>
                    <p class="file-meta">
                        {{ formatSize(file.size) }} ·
                        {{ file.direction === 'mobile2pc' ? '来自手机' : '发往手机' }}
                        <template v-if="file.deviceName"> · {{ file.deviceName }}</template>
                        · {{ formatTime(file.createdAt) }}
                        <template v-if="file.downloadedAt"> · 已下载</template>
                    </p>
                </div>
                <div class="file-actions">
                    <button class="btn tiny ghost" @click="emit('open', file.id, false)">
                        <IconOpenInNew />
                        打开
                    </button>
                    <button class="btn tiny ghost" @click="emit('open', file.id, true)">
                        <IconFolder />
                        定位
                    </button>
                    <button class="btn tiny danger" @click="askRemove(file)">
                        <IconTrash />
                        移除
                    </button>
                </div>
            </li>
        </TransitionGroup>

        <EmptyState
            v-else
            :title="direction === 'mobile2pc' ? '还没有收到文件' : '发件箱是空的'"
            :sub="
                direction === 'mobile2pc'
                    ? '手机在传输页选择文件上传后，会实时出现在这里。'
                    : '点「添加文件」把电脑上的文件发给手机，手机在网页里即可下载。'
            "
        />

        <!-- 移除确认（收件箱文件可选择同时删除磁盘文件） -->
        <Modal v-if="removeTarget" title="移除文件" @close="removeTarget = null">
            <p class="remove-text">确定移除「{{ removeTarget.fileName }}」的传输记录吗？</p>
            <label v-if="canDeleteDisk(removeTarget)" class="remove-check">
                <input v-model="deleteDisk" type="checkbox" />
                同时删除磁盘文件（data/传输 内的源文件）
            </label>
            <div class="remove-actions">
                <button class="btn ghost" @click="removeTarget = null">取消</button>
                <button class="btn danger" @click="confirmRemove">移除</button>
            </div>
        </Modal>
    </section>
</template>

<script setup lang="ts">
/**
 * 文件收发面板：收件箱 / 发件箱双 tab 与文件操作
 */
import { computed, ref, type Component } from 'vue'
import type { TransferDirection, TransferFileDTO, TransferProgressDTO } from '@shared/types'
import EmptyState from '../../components/EmptyState.vue'
import Modal from '../../components/Modal.vue'
import {
    IconDownload,
    IconFolder,
    IconFolderOpen,
    IconOpenInNew,
    IconPlus,
    IconTrash,
    IconUpload
} from '../../components/icons'

/** 组件属性 */
const props = defineProps<{
    /** 收件箱（手机 → 电脑） */
    inbox: TransferFileDTO[]
    /** 发件箱（电脑 → 手机） */
    outbox: TransferFileDTO[]
    /** 进行中的传输（手机上传 / 手机下载，大文件时实时显示进度） */
    progresses: TransferProgressDTO[]
}>()

/**
 * 进度百分比文案
 *
 * @param item 进度项
 * @returns 展示文本（总量未知时只显示已传字节）
 */
function progressText(item: TransferProgressDTO): string {
    return item.total > 0
        ? `${formatSize(item.received)} / ${formatSize(item.total)}`
        : formatSize(item.received)
}

/**
 * 进度条宽度
 *
 * @param item 进度项
 * @returns 百分比字符串
 */
function progressPercent(item: TransferProgressDTO): string {
    if (item.total <= 0) {
        return '100%'
    }
    return `${Math.min(100, Math.round((item.received / item.total) * 100))}%`
}

/** 组件事件 */
const emit = defineEmits<{
    add: []
    openDir: []
    open: [id: number, reveal: boolean]
    remove: [id: number, deleteDisk: boolean]
}>()

/** 方向 tab 定义（方向说明由列表项「来自手机 / 发往手机」与空态文案承担，标题保持紧凑） */
const tabs: Array<{ label: string; value: TransferDirection; icon: Component }> = [
    { label: '收件箱', value: 'mobile2pc', icon: IconDownload },
    { label: '发件箱', value: 'pc2mobile', icon: IconUpload }
]

/** 当前方向 */
const direction = ref<TransferDirection>('mobile2pc')

/** 当前方向的文件列表 */
const current = computed(() => (direction.value === 'mobile2pc' ? props.inbox : props.outbox))

/** 待移除的文件 */
const removeTarget = ref<TransferFileDTO | null>(null)

/** 是否同时删除磁盘文件 */
const deleteDisk = ref(false)

/**
 * 统计指定方向的文件数
 *
 * @param value 方向
 * @returns 条数
 */
function countOf(value: TransferDirection): number {
    return value === 'mobile2pc' ? props.inbox.length : props.outbox.length
}

/**
 * 是否允许同时删除磁盘文件（只允许传输目录内的文件，避免误删用户文件）
 *
 * @param file 文件
 * @returns 是否显示删除选项
 */
function canDeleteDisk(file: TransferFileDTO): boolean {
    return file.direction === 'mobile2pc'
}

/**
 * 打开移除确认
 *
 * @param file 目标文件
 */
function askRemove(file: TransferFileDTO): void {
    removeTarget.value = file
    deleteDisk.value = false
}

/**
 * 确认移除
 */
function confirmRemove(): void {
    const target = removeTarget.value
    if (!target) {
        return
    }
    emit('remove', target.id, deleteDisk.value && canDeleteDisk(target))
    removeTarget.value = null
}

/**
 * 格式化文件大小
 *
 * @param bytes 字节数
 * @returns 展示文本
 */
function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
    return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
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
    gap: 12px;
}

.panel-title {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    font-size: 14px;
    font-weight: 600;
}

.panel-actions {
    display: flex;
    gap: 8px;
    margin-left: auto;
}

/* 方向切换：紧凑分段控件，宽度只占内容所需 */
.dir-tabs {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px;
    border-radius: var(--radius-sm);
    background: var(--soft);
}

.dir-tab {
    height: 26px;
    padding: 0 12px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--ink-soft);
    font-size: 12px;
    font-family: inherit;
    white-space: nowrap;
    cursor: pointer;
    transition:
        background var(--dur-fast) var(--ease-motion),
        color var(--dur-fast) var(--ease-motion);
}

.dir-tab.is-active {
    background: var(--card);
    color: var(--ink);
    font-weight: 600;
}

.dir-tab-icon {
    width: 14px;
    height: 14px;
}

.dir-count {
    margin-left: 4px;
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--ink-faint);
}

/* 进行中的传输：进度条列表（样式与文件列表同构，视觉上更像"还没落定的文件行"） */
.progress-list {
    margin: 12px 0 0;
    padding: 0;
    list-style: none;
}

.progress-item {
    padding: 10px 0;
    border-top: 1px solid var(--line);
}

.progress-item:first-child {
    border-top: none;
}

.progress-head {
    display: flex;
    align-items: baseline;
    gap: 10px;
}

.progress-name {
    flex: 1;
    min-width: 0;
    font-size: 13px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.progress-value {
    flex-shrink: 0;
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--ink-soft);
}

.progress-track {
    height: 4px;
    margin-top: 8px;
    /* 控件圆角令牌（4px 高元素按半高自动收敛为细圆角） */
    border-radius: var(--radius-sm);
    background: var(--soft);
    overflow: hidden;
}

.progress-fill {
    display: block;
    height: 100%;
    border-radius: var(--radius-sm);
    background: var(--accent);
    transition: width var(--dur-fast) var(--ease-motion);
}

/* 总量未知（分块传输）：填充条用呼吸动画表示"进行中"，而不是假装 100% */
.progress-fill.is-unknown {
    animation: progress-breathe 1.4s var(--ease-motion) infinite;
}

@keyframes progress-breathe {
    0%,
    100% {
        opacity: 0.35;
    }
    50% {
        opacity: 1;
    }
}

.progress-meta {
    margin: 6px 0 0;
    font-size: 12px;
    color: var(--ink-faint);
}

.file-list {
    margin: 8px 0 0;
    padding: 0;
    list-style: none;
}

.file-item {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 11px 0;
    border-top: 1px solid var(--line);
}

.file-item:first-child {
    border-top: none;
}

.file-main {
    flex: 1;
    min-width: 0;
}

.file-name {
    font-size: 14px;
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.file-meta {
    margin: 3px 0 0;
    /* 文件大小与时间为数据文本，用等宽字体 */
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--ink-faint);
}

.file-actions {
    display: flex;
    flex-shrink: 0;
    gap: 6px;
}

.remove-text {
    margin: 0 0 14px;
    font-size: 14px;
}

.remove-check {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 16px;
    font-size: 13px;
    color: var(--ink-soft);
}

.remove-actions {
    display: flex;
    justify-content: flex-end;
    gap: 10px;
}
</style>
