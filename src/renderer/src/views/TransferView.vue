<!--
    传输视图（局域网互传）
    开启本机局域网服务后，手机扫码即可互传文件、剪贴板与文字：
    · 手机 → 电脑：手机选文件上传，落盘 data/传输，收件箱实时出现
    · 电脑 → 手机：加入发件箱，手机在网页里下载
    · 剪贴板：电脑剪贴板实时推送；手机手动粘贴后提交，直接写入电脑剪贴板
    · 文字消息：双向实时（主进程事件推送）
    服务默认关闭、手动开启，关闭即断开全部连接并作废旧链接。
-->
<template>
    <div class="view-inner transfer-page">
        <PageHeader
            kicker="TRANSFER"
            title="传输"
            sub="手机与电脑在同一 Wi-Fi 下互传文件、剪贴板与文字"
            icon="transfer"
        >
            <button v-if="running" class="btn ghost" @click="refreshAll">
                <IconRefresh />
                刷新
            </button>
            <button v-if="running" class="btn danger" @click="stop">
                <IconSquareStop />
                停止传输
            </button>
            <button v-else class="btn primary" :disabled="busy" @click="start">
                <IconPlay />
                {{ busy ? '开启中…' : '开启局域网传输' }}
            </button>
        </PageHeader>

        <!-- 页面主体：统一由 flex gap 控制块间距，子块不再各自维护下边距（避免漏一处就贴在一起） -->
        <div class="transfer-body">
            <!-- 未开启：引导空态 + 机制说明 -->
            <template v-if="!running">
                <section v-if="status?.state === 'error'" class="error-card">
                    <IconAlertCircle />
                    <div>
                        <p class="error-title">传输服务开启失败</p>
                        <p class="error-text">{{ status.error }}</p>
                    </div>
                    <button class="btn tiny ghost" @click="start">重试</button>
                </section>

                <!-- 开启按钮只在页头（此处再放一个是重复入口，去掉） -->
                <div class="empty-wrap">
                    <EmptyState
                        rail
                        title="局域网传输未开启"
                        sub="点右上角「开启局域网传输」，手机扫码即可互传文件 / 剪贴板 / 文字，关闭应用或点「停止传输」立即失效。"
                    />
                </div>

                <MechanismBlock
                    :steps="mechanismSteps"
                    tip="仅在局域网内可达，数据不经过任何外部服务器"
                />
            </template>

            <!-- 已开启：连接信息 / 文件收发 / 剪贴板 / 文字消息（四 tab 切换） -->
            <template v-else-if="status">
                <div class="tabs" data-segmented role="tablist">
                    <button
                        v-for="tab in tabs"
                        :key="tab.key"
                        class="tab"
                        :class="{ 'is-active': activeTab === tab.key }"
                        role="tab"
                        :aria-selected="activeTab === tab.key"
                        @click="activeTab = tab.key"
                    >
                        <component :is="tab.icon" class="tab-icon" />
                        {{ tab.label }}
                    </button>
                </div>

                <Transition name="view" mode="out-in">
                    <!-- 连接信息：状态卡（地址 / 二维码 / 统计）+ 设备列表 -->
                    <div v-if="activeTab === 'connection'" key="connection" class="grid grid-top">
                        <TransferStatusCard
                            :status="status"
                            @copy="copyLink"
                            @qrcode="openQr"
                            @open-dir="openDir"
                        />
                        <TransferDevicePanel
                            :devices="devices"
                            @rename="renameDevice"
                            @toggle-block="toggleBlock"
                            @remove="removeDevice"
                        />
                    </div>
                    <TransferFilePanel
                        v-else-if="activeTab === 'files'"
                        key="files"
                        :inbox="inbox"
                        :outbox="outbox"
                        :progresses="progresses"
                        @add="pickFiles"
                        @open-dir="openDir"
                        @open="openFile"
                        @remove="removeFile"
                    />
                    <TransferClipboardPanel
                        v-else-if="activeTab === 'clipboard'"
                        key="clipboard"
                        :pc-text="pcText"
                        :history="clipboardHistory"
                        :watch-enabled="settings?.clipboardWatch ?? true"
                        @refresh="loadClipboard"
                        @push="pushClipboard"
                        @write="writeClipboard"
                    />
                    <TransferMessagePanel
                        v-else
                        key="messages"
                        :messages="messages"
                        @send="sendMessage"
                        @clear="clearMessages"
                    />
                </Transition>
            </template>
        </div>

        <!-- 二维码弹窗 -->
        <TransferQrModal
            v-if="qrOpen"
            :svg="qrSvg"
            :url="qrUrl"
            :addresses="status?.addresses ?? []"
            :active-address="status?.activeAddress ?? ''"
            @close="qrOpen = false"
            @copy="copyLink"
            @rotate="rotateToken"
            @select="selectAddress"
        />
    </div>
</template>

<script setup lang="ts">
/**
 * 传输页：状态机驱动（未开启引导态 / 运行态），订阅主进程事件实时刷新各面板
 */
import { computed, onActivated, onMounted, onUnmounted, ref } from 'vue'
import type {
    TransferDeviceDTO,
    TransferEvent,
    TransferFileDTO,
    TransferMessageDTO,
    TransferProgressDTO,
    TransferSettings,
    TransferStatus
} from '@shared/types'
import { desktopApi } from '../api'
import { callApi } from '../utils/api-call'
import { showToast } from '../components/toast'
import PageHeader from '../components/PageHeader.vue'
import EmptyState from '../components/EmptyState.vue'
import MechanismBlock, { type MechanismStep } from '../components/MechanismBlock.vue'
import TransferStatusCard from './transfer/TransferStatusCard.vue'
import TransferQrModal from './transfer/TransferQrModal.vue'
import TransferDevicePanel from './transfer/TransferDevicePanel.vue'
import TransferFilePanel from './transfer/TransferFilePanel.vue'
import TransferClipboardPanel from './transfer/TransferClipboardPanel.vue'
import TransferMessagePanel from './transfer/TransferMessagePanel.vue'
import {
    IconAlertCircle,
    IconCellphone,
    IconClipboardText,
    IconFolderOpen,
    IconLaptop,
    IconLink,
    IconMessageText,
    IconPlay,
    IconRefresh,
    IconSquareStop,
    IconSwapHorizontal
} from '../components/icons'

/** 运行状态快照 */
const status = ref<TransferStatus | null>(null)
/** 设备列表 */
const devices = ref<TransferDeviceDTO[]>([])
/** 收件箱（手机 → 电脑） */
const inbox = ref<TransferFileDTO[]>([])
/** 发件箱（电脑 → 手机） */
const outbox = ref<TransferFileDTO[]>([])
/** 文字消息（新到旧） */
const messages = ref<TransferMessageDTO[]>([])
/** 剪贴板历史（新到旧） */
const clipboardHistory = ref<TransferMessageDTO[]>([])
/** 电脑当前剪贴板文本 */
const pcText = ref('')
/** 传输设置 */
const settings = ref<TransferSettings | null>(null)
/** 开启中（按钮防重复点击） */
const busy = ref(false)
/** 二维码弹窗 */
const qrOpen = ref(false)
/** 二维码 SVG */
const qrSvg = ref('')
/** 二维码对应链接 */
const qrUrl = ref('')

/** 是否运行中 */
const running = computed(() => status.value?.state === 'running')

/** 内容区页签（连接信息 / 文件收发 / 剪贴板 / 文字消息） */
const tabs = [
    { key: 'connection', label: '连接信息', icon: IconLink },
    { key: 'files', label: '文件收发', icon: IconFolderOpen },
    { key: 'clipboard', label: '剪贴板', icon: IconClipboardText },
    { key: 'messages', label: '文字消息', icon: IconMessageText }
] as const

/** 当前内容区页签（默认落在连接信息：开启后第一件事通常是拿地址 / 二维码让手机接入） */
const activeTab = ref<(typeof tabs)[number]['key']>('connection')

/** 进行中的文件传输（按传输会话 id 索引，done 后移除） */
const progresses = ref<TransferProgressDTO[]>([])

/**
 * 处理传输进度事件
 *
 * @param progress 进度项
 */
function applyProgress(progress: TransferProgressDTO): void {
    const rest = progresses.value.filter((item) => item.id !== progress.id)
    // 结束通知只用于移除，不入列表
    progresses.value = progress.done ? rest : [...rest, progress]
}

/** 机制说明步骤 */
const mechanismSteps: MechanismStep[] = [
    {
        icon: IconSwapHorizontal,
        title: '开启局域网服务',
        sub: '在本机监听一个局域网端口，只有同一 Wi-Fi 下的设备能访问，数据不经过外部服务器。'
    },
    {
        icon: IconCellphone,
        title: '手机扫码接入',
        sub: '二维码内含访问令牌，手机打开即为传输页；关闭传输后旧链接立即失效。'
    },
    {
        icon: IconLaptop,
        title: '双向传文件与文字',
        sub: '手机上传的文件统一落在 data/传输；电脑把文件加入发件箱后手机可直接下载。'
    }
]

/**
 * 加载运行状态
 */
async function loadStatus(): Promise<void> {
    const result = await callApi(() => desktopApi.transfer.status(), '获取传输状态失败')
    if (result) {
        status.value = result
    }
}

/**
 * 加载设备列表
 */
async function loadDevices(): Promise<void> {
    const result = await callApi(() => desktopApi.transfer.deviceList(), '获取设备列表失败')
    if (result) {
        devices.value = result
    }
}

/**
 * 加载收发文件
 */
async function loadFiles(): Promise<void> {
    const result = await callApi(() => desktopApi.transfer.fileList(), '获取传输文件失败')
    if (result) {
        inbox.value = result.filter((file) => file.direction === 'mobile2pc')
        outbox.value = result.filter((file) => file.direction === 'pc2mobile')
    }
}

/**
 * 加载文字消息
 */
async function loadMessages(): Promise<void> {
    const result = await callApi(
        () => desktopApi.transfer.messageList({ kind: 'text' }),
        '获取消息失败'
    )
    if (result) {
        messages.value = result
    }
}

/**
 * 加载剪贴板（电脑剪贴板文本 + 历史）
 */
async function loadClipboard(): Promise<void> {
    const [text, history] = await Promise.all([
        callApi(() => desktopApi.transfer.clipboardRead(), '读取剪贴板失败'),
        callApi(() => desktopApi.transfer.messageList({ kind: 'clipboard' }), '获取剪贴板记录失败')
    ])
    if (text !== undefined) {
        pcText.value = text
    }
    if (history) {
        clipboardHistory.value = history
    }
}

/**
 * 加载传输设置
 */
async function loadSettings(): Promise<void> {
    const result = await callApi(() => desktopApi.transfer.settings(), '获取传输设置失败')
    if (result) {
        settings.value = result
    }
}

/**
 * 刷新全部数据
 */
function refreshAll(): void {
    void loadStatus()
    void loadDevices()
    void loadFiles()
    void loadMessages()
    void loadClipboard()
    void loadSettings()
}

/**
 * 开启局域网传输
 */
async function start(): Promise<void> {
    busy.value = true
    const result = await callApi(() => desktopApi.transfer.start(), '开启传输失败')
    busy.value = false
    if (!result) {
        return
    }
    status.value = result
    if (result.state === 'running') {
        showToast('局域网传输已开启，扫码即可连接')
        refreshAll()
    } else if (result.state === 'error') {
        showToast('传输服务开启失败，请查看页面提示', 'error')
    }
}

/**
 * 停止局域网传输
 */
async function stop(): Promise<void> {
    const result = await callApi(() => desktopApi.transfer.stop(), '停止传输失败')
    if (result) {
        status.value = result
        devices.value = []
        showToast('局域网传输已停止，旧链接已失效')
    }
}

/**
 * 复制访问链接到剪贴板（经主进程写系统剪贴板，Electron 与浏览器模式一致）
 */
async function copyLink(): Promise<void> {
    const url = status.value?.url
    if (!url) {
        return
    }
    await callApi(() => desktopApi.transfer.clipboardWrite(url), '复制失败')
    showToast('访问链接已复制')
}

/**
 * 打开二维码弹窗并生成二维码
 */
async function openQr(): Promise<void> {
    const result = await callApi(() => desktopApi.transfer.qrcode(), '生成二维码失败')
    if (!result) {
        return
    }
    qrSvg.value = result.svg
    qrUrl.value = result.url
    qrOpen.value = true
}

/**
 * 切换二维码使用的局域网地址
 *
 * @param address 地址
 */
async function selectAddress(address: string): Promise<void> {
    const result = await callApi(() => desktopApi.transfer.setAddress(address), '切换地址失败')
    if (result) {
        status.value = result
    }
    const qr = await callApi(() => desktopApi.transfer.qrcode(address), '生成二维码失败')
    if (qr) {
        qrSvg.value = qr.svg
        qrUrl.value = qr.url
    }
}

/**
 * 重新生成访问令牌（旧二维码立即失效）
 */
async function rotateToken(): Promise<void> {
    const result = await callApi(() => desktopApi.transfer.rotateToken(), '重新生成失败')
    if (result) {
        status.value = result
    }
    const qr = await callApi(() => desktopApi.transfer.qrcode(), '生成二维码失败')
    if (qr) {
        qrSvg.value = qr.svg
        qrUrl.value = qr.url
        showToast('已重新生成链接，旧二维码已失效')
    }
}

/**
 * 打开传输目录
 */
async function openDir(): Promise<void> {
    await callApi(() => desktopApi.transfer.openDir(), '打开传输目录失败')
}

/**
 * 弹系统文件选择框并把文件加入发件箱
 */
async function pickFiles(): Promise<void> {
    const result = await callApi(() => desktopApi.transfer.filePick(), '添加文件失败')
    if (result && result.length > 0) {
        showToast(`已添加 ${result.length} 个文件，手机端可下载`)
        void loadFiles()
    }
}

/**
 * 用系统应用打开 / 在文件夹中显示
 *
 * @param id 文件 id
 * @param reveal 是否在文件夹中显示
 */
async function openFile(id: number, reveal: boolean): Promise<void> {
    await callApi(() => desktopApi.transfer.fileOpen(id, reveal), '打开文件失败')
}

/**
 * 移除文件记录
 *
 * @param id 文件 id
 * @param deleteDisk 是否同时删除磁盘文件
 */
async function removeFile(id: number, deleteDisk: boolean): Promise<void> {
    const ok = await callApi(() => desktopApi.transfer.fileRemove(id, deleteDisk), '移除文件失败')
    if (ok) {
        void loadFiles()
    }
}

/**
 * 把电脑剪贴板推送到手机
 */
async function pushClipboard(): Promise<void> {
    const result = await callApi(() => desktopApi.transfer.clipboardPush(), '推送失败')
    if (result) {
        showToast('已推送到手机')
        void loadClipboard()
    }
}

/**
 * 把文本写入电脑剪贴板
 *
 * @param content 文本
 */
async function writeClipboard(content: string): Promise<void> {
    const ok = await callApi(() => desktopApi.transfer.clipboardWrite(content), '写入剪贴板失败')
    if (ok) {
        showToast('已写入电脑剪贴板')
        void loadClipboard()
    }
}

/**
 * 发送文字消息到手机
 *
 * @param content 消息内容
 */
async function sendMessage(content: string): Promise<void> {
    const result = await callApi(() => desktopApi.transfer.messageSend(content), '发送消息失败')
    if (result) {
        void loadMessages()
    }
}

/**
 * 清空文字消息（置顶消息保留）
 */
async function clearMessages(): Promise<void> {
    const count = await callApi(() => desktopApi.transfer.messageClear('text'), '清空消息失败')
    if (count !== undefined) {
        showToast(`已清空 ${count} 条消息`)
        void loadMessages()
    }
}

/**
 * 重命名设备
 *
 * @param id 设备标识
 * @param name 新名称
 */
async function renameDevice(id: string, name: string): Promise<void> {
    const ok = await callApi(() => desktopApi.transfer.deviceUpdate(id, { name }), '重命名设备失败')
    if (ok) {
        void loadDevices()
    }
}

/**
 * 拉黑 / 解除拉黑设备
 *
 * @param device 设备
 */
async function toggleBlock(device: TransferDeviceDTO): Promise<void> {
    const ok = await callApi(
        () => desktopApi.transfer.deviceUpdate(device.id, { blocked: !device.blocked }),
        '更新设备失败'
    )
    if (ok) {
        showToast(device.blocked ? '已解除拉黑' : '已拉黑该设备')
        void loadDevices()
    }
}

/**
 * 移除设备记录
 *
 * @param id 设备标识
 */
async function removeDevice(id: string): Promise<void> {
    const ok = await callApi(() => desktopApi.transfer.deviceRemove(id), '移除设备失败')
    if (ok) {
        void loadDevices()
    }
}

/**
 * 处理主进程推送的传输事件
 *
 * @param event 事件
 */
function handleEvent(event: TransferEvent): void {
    if (event.type === 'state') {
        void loadStatus()
        return
    }
    if (event.type === 'device') {
        // 在线数在状态卡里，设备上下线时一并刷新，否则只有列表变了、计数还是旧的
        void loadDevices()
        void loadStatus()
        return
    }
    if (event.type === 'message') {
        if (event.message.kind === 'text') {
            void loadMessages()
        } else {
            void loadClipboard()
        }
        return
    }
    if (event.type === 'file') {
        if (event.action === 'added' && event.file.direction === 'mobile2pc') {
            showToast(`收到文件：${event.file.fileName}`)
        }
        void loadFiles()
        return
    }
    if (event.type === 'progress') {
        applyProgress(event.progress)
        return
    }
    // 批量变更（清空 / 清理）后整体重拉
    void loadMessages()
    void loadClipboard()
}

/** 取消事件订阅函数 */
let unsubscribe: (() => void) | null = null

onMounted(() => {
    unsubscribe = desktopApi.transfer.onEvent(handleEvent)
    refreshAll()
})

// 页签缓存：切回时拉取最新数据（浏览位置与输入内容保留）
onActivated(() => {
    refreshAll()
})

onUnmounted(() => {
    unsubscribe?.()
    unsubscribe = null
})
</script>

<style scoped>
/* 页面主体：块间距由 gap 统一给出，子块只负责自身内部布局 */
.transfer-body {
    display: flex;
    flex-direction: column;
    gap: 14px;
}

.grid {
    display: grid;
    gap: 14px;
}

/* 两张卡各自自然高度：设备多了不会把左侧状态卡一起拉长 */
.grid-top {
    grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr);
    align-items: start;
}

/* 内容区页签：软底轨道 + 白色激活胶囊（与设置页 tab 同款） */
.tabs {
    display: inline-flex;
    align-items: center;
    align-self: flex-start;
    gap: 4px;
    padding: 4px;
    border-radius: var(--radius-sm);
    background: var(--soft);
}

.tab {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 7px 16px;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--ink-soft);
    font-size: 13px;
    font-weight: 500;
    font-family: inherit;
    cursor: pointer;
    transition:
        background var(--dur-fast) var(--ease-motion),
        border-color var(--dur-fast) var(--ease-motion),
        color var(--dur-fast) var(--ease-motion);
}

.tab:hover {
    color: var(--ink);
}

.tab.is-active {
    border-color: var(--line);
    background: var(--card);
    color: var(--ink);
}

.tab-icon {
    width: 15px;
    height: 15px;
}

.error-card {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 14px 16px;
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--card);
    color: var(--danger);
}

.error-title {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
}

.error-text {
    margin: 2px 0 0;
    font-size: 12px;
    color: var(--ink-soft);
}

.empty-wrap {
    padding: 40px 0 28px;
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--card);
}

@media (max-width: 1180px) {
    .grid-top {
        grid-template-columns: minmax(0, 1fr);
    }
}
</style>
