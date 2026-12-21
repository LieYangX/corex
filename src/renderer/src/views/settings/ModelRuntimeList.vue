<template>
    <section class="runtime-section">
        <header>
            <div>
                <h3>模型运行情况</h3>
                <p>使用时加载，空闲后释放内存；每 5 秒刷新。</p>
            </div>
            <button class="btn ghost tiny" :disabled="loading" @click="load">刷新</button>
        </header>
        <p v-if="error" class="runtime-error" role="status">模型状态读取失败，请重试。</p>
        <p v-else-if="!items.length" class="runtime-hint">正在读取模型状态…</p>
        <div v-for="item in items" :key="item.key" class="runtime-row">
            <div>
                <strong>{{ item.name }}</strong>
                <p>{{ item.description }}</p>
                <small v-if="item.detail">{{ item.detail }}</small>
            </div>
            <div class="runtime-value">
                <span :class="{ 'is-active': item.active }">{{ stateLabels[item.state] }}</span
                ><small>{{ memoryText(item) }}</small>
            </div>
        </div>
    </section>
</template>
<script setup lang="ts">
import { onActivated, onDeactivated, onMounted, onUnmounted, ref } from 'vue'
import type { LocalModelRuntimeStatus } from '@shared/types'
import { desktopApi } from '../../api'

const items = ref<LocalModelRuntimeStatus[]>([])
const loading = ref(false)
const error = ref(false)
const stateLabels = {
    ready: '已加载',
    loading: '加载中',
    stopped: '未加载',
    unavailable: '未安装',
    error: '异常'
}
let timer: ReturnType<typeof setInterval> | undefined
let disposed = false

/** 读取真实运行状态，避免轮询请求重叠。 @author xiangwei */
async function load(): Promise<void> {
    if (loading.value) return
    loading.value = true
    try {
        const result = await desktopApi.app.localModelRuntime()
        if (!disposed) {
            items.value = result
            error.value = false
        }
    } catch {
        if (!disposed) error.value = true
    } finally {
        loading.value = false
    }
}

/** 统一显示内存口径，未加载不虚构数值。 @author xiangwei */
function memoryText(item: LocalModelRuntimeStatus): string {
    if (!item.active) return item.installed ? '文件已安装，未占用模型内存' : '需先安装模型文件'
    if (item.memoryBytes === null) return '内存暂不可测'
    return `${item.memoryEstimated ? '约 ' : ''}${(item.memoryBytes / 1024 / 1024).toFixed(0)} MB`
}
function start(): void {
    if (timer) return
    void load()
    timer = setInterval(() => {
        void load()
    }, 5000)
}
function stop(): void {
    clearInterval(timer)
    timer = undefined
}
onMounted(start)
onActivated(start)
onDeactivated(stop)
onUnmounted(() => {
    disposed = true
    stop()
})
</script>
<style scoped>
.runtime-section {
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--card);
    margin-bottom: 18px;
    padding: 20px 22px;
}
header,
.runtime-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 18px;
}
h3 {
    margin: 0;
    font-size: 13px;
    color: var(--ink);
}
p {
    margin: 5px 0 0;
    font-size: 12px;
    color: var(--ink-soft);
    line-height: 1.7;
}
.runtime-row {
    border-top: 1px solid var(--line);
    margin-top: 15px;
    padding-top: 15px;
}
strong {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink);
}
small {
    display: block;
    margin-top: 5px;
    font-size: 11px;
    color: var(--ink-faint);
    line-height: 1.6;
}
.runtime-value {
    text-align: right;
    flex-shrink: 0;
    font-size: 12px;
    color: var(--ink-soft);
}
.is-active {
    color: var(--success);
}
.runtime-error {
    color: var(--danger);
}
@media (max-width: 720px) {
    .runtime-row {
        align-items: start;
        flex-direction: column;
        gap: 8px;
    }
    .runtime-value {
        text-align: left;
    }
}
</style>
