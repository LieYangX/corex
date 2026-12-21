<!--
    智能检索模型安装弹窗
    智能检索依赖改写 / 重排两个本地模型（不再随打包分发），首次开启时引导用户
    选择对应 zip 压缩包安装到用户数据目录；两个模型都就绪后才允许开启。
-->
<template>
    <Modal :title="enableMode ? '启用智能检索' : '管理检索模型'" @close="emit('close')">
        <p class="install-desc">
            智能检索需要两个本地模型（离线运行，不联网下载）。可在此安装 / 删除模型；
            两个模型都就绪才可开启。
        </p>

        <div v-if="!status" class="install-loading">正在检查模型状态…</div>
        <template v-else>
            <div
                v-for="model in [status.rewrite, status.rerank]"
                :key="model.key"
                class="install-item"
                :class="{ 'is-ready': model.ready }"
            >
                <span class="install-ico">
                    <IconCheckCircle v-if="model.ready" />
                    <IconDatabaseSearch v-else />
                </span>
                <div class="install-text">
                    <p class="install-name">
                        {{ model.label }}
                        <span class="install-zip mono">{{ model.zipName }}</span>
                    </p>
                    <p class="install-sub">
                        {{ model.sizeHint }} ·
                        {{
                            model.ready
                                ? model.userInstalled
                                    ? '已安装（用户数据目录）'
                                    : '已随程序内置'
                                : '未安装'
                        }}
                    </p>
                    <p v-if="model.ready" class="install-path" :title="model.dir">
                        {{ model.dir }}
                    </p>
                </div>
                <span class="install-actions">
                    <button
                        class="btn ghost tiny"
                        :disabled="busy || removing === model.key"
                        @click="install(model.key)"
                    >
                        {{
                            installing === model.key
                                ? '安装中…'
                                : model.ready
                                  ? '重新安装'
                                  : '选择 zip 安装'
                        }}
                    </button>
                    <!-- 删除：未安装时禁用；已安装（用户副本 / 随包资源）均可删 -->
                    <button
                        v-if="removing !== model.key"
                        class="btn ghost tiny danger-text"
                        :disabled="busy || !model.ready"
                        :title="
                            model.ready
                                ? model.userInstalled
                                    ? '删除用户安装的模型副本'
                                    : '删除随包资源中的模型（开发环境可删；打包后资源目录只读）'
                                : '模型未安装'
                        "
                        @click="removing = model.key"
                    >
                        删除
                    </button>
                    <!-- 删除二次确认（不可恢复） -->
                    <template v-else>
                        <button class="btn tiny danger" :disabled="busy" @click="remove(model.key)">
                            {{ removingBusy ? '删除中…' : '确认删除' }}
                        </button>
                        <button class="btn ghost tiny" :disabled="busy" @click="removing = null">
                            取消
                        </button>
                    </template>
                </span>
            </div>

            <p v-if="error" class="install-error">{{ error }}</p>
            <p v-else-if="!status.bothReady" class="install-hint">
                缺少模型时智能检索不可开启（检索会自动降级为无改写 + RRF 融合排序）
            </p>
        </template>

        <template #footer>
            <button class="btn ghost" :disabled="busy" @click="emit('close')">
                {{ enableMode ? '取消' : '完成' }}
            </button>
            <button
                v-if="enableMode"
                class="btn primary"
                :disabled="!status?.bothReady || busy"
                @click="emit('enable')"
            >
                开启智能检索
            </button>
        </template>
    </Modal>
</template>

<script setup lang="ts">
/**
 * 智能检索模型安装弹窗（设置页「智能检索」开关联动）
 */

import { computed, onMounted, ref } from 'vue'
import type { KbLocalModelKey, KbLocalModelsStatus } from '@shared/types'
import Modal from './Modal.vue'
import { IconCheckCircle, IconDatabaseSearch } from './icons'
import { desktopApi } from '../api'
import { callApi } from '../utils/api-call'
import { showToast } from './toast'

/** 管理模式只管理模型文件，启用模式另外展示开启按钮。 */
withDefaults(defineProps<{ enableMode?: boolean }>(), { enableMode: true })

/** 关闭 / 开启事件（开启由设置页统一执行，保证开关状态单一来源） */
const emit = defineEmits<{ close: []; enable: [] }>()

/** 两模型状态（加载中为 null） */
const status = ref<KbLocalModelsStatus | null>(null)

/** 正在安装的模型键（非空时禁用其它操作） */
const installing = ref<KbLocalModelKey | null>(null)

/** 正在等待二次确认删除的模型键 */
const removing = ref<KbLocalModelKey | null>(null)

/** 删除提交中（二次确认后到落库完成） */
const removingBusy = ref(false)

/**
 * 是否有安装 / 删除「进行中」（禁用交互）
 *
 * 注意不含 removing（等待二次确认只是 UI 状态）：若把它算进来，
 * 「确认删除」按钮自身会被禁用而永远点不了。
 */
const busy = computed(() => installing.value !== null || removingBusy.value)

/** 操作错误提示 */
const error = ref('')

/**
 * 删除已安装的模型副本（二次确认后执行；内置资源不可删，主进程会报错提示）
 *
 * @param key 模型键
 */
async function remove(key: KbLocalModelKey): Promise<void> {
    removingBusy.value = true
    error.value = ''
    try {
        await desktopApi.settings.removeKbModel(key)
        removing.value = null
        showToast('模型已删除', 'success')
        await load()
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        error.value = message
        showToast(`删除失败：${message}`, 'error')
    } finally {
        removingBusy.value = false
    }
}

/**
 * 加载模型状态
 */
async function load(): Promise<void> {
    const result = await callApi(() => desktopApi.settings.kbModelStatus(), '检查模型状态失败')
    if (result) {
        status.value = result
    }
}

/**
 * 选择 zip 并安装指定模型（系统对话框由主进程弹出）
 *
 * @param key 模型键
 */
async function install(key: KbLocalModelKey): Promise<void> {
    if (installing.value) {
        return
    }
    installing.value = key
    error.value = ''
    try {
        const updated = await desktopApi.settings.installKbModel(key)
        // 用户取消选择压缩包：非错误路径，静默返回
        if (!updated) {
            return
        }
        showToast(`已安装：${updated.label}`, 'success')
        await load()
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        error.value = message
        showToast(`安装失败：${message}`, 'error')
    } finally {
        installing.value = null
    }
}

onMounted(() => {
    void load()
})
</script>

<style scoped>
.install-desc {
    margin: 0 0 12px;
    font-size: 12px;
    line-height: 1.7;
    color: var(--ink-soft);
}

.install-loading {
    font-size: 12px;
    color: var(--ink-faint);
    padding: 12px 0;
}

/* 模型条目：图标 + 文案 + 安装按钮 */
.install-item {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    margin-bottom: 8px;
}

.install-item.is-ready {
    border-color: var(--success);
}

.install-ico {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    border-radius: var(--radius-sm);
    background: var(--accent-pale);
    color: var(--accent);
    flex-shrink: 0;
}

.install-item.is-ready .install-ico {
    background: var(--soft);
    color: var(--success);
}

.install-ico :deep(svg) {
    width: 16px;
    height: 16px;
}

.install-text {
    min-width: 0;
    flex: 1;
}

.install-name {
    display: flex;
    align-items: baseline;
    gap: 6px;
    margin: 0;
    font-size: 12px;
    font-weight: 500;
    color: var(--ink);
}

/* 分发压缩包名（跟在模型名后，提示用户选择哪个 zip 安装） */
.install-zip {
    font-size: 11px;
    font-weight: 400;
    color: var(--ink-faint);
}

.install-sub {
    margin: 1px 0 0;
    font-size: 11px;
    color: var(--ink-soft);
}

.install-path {
    margin: 1px 0 0;
    font-family: var(--font-mono);
    font-size: 10px;
    color: var(--ink-faint);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* 行内操作按钮组（安装 / 重新安装 + 删除） */
.install-actions {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
}

.danger-text {
    color: var(--danger);
}

.install-hint {
    margin: 10px 0 0;
    font-size: 11px;
    color: var(--ink-faint);
}

.install-error {
    margin: 10px 0 0;
    font-size: 11px;
    color: var(--danger);
}
</style>
