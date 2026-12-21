<!--
    插件独立窗口页面
    窗口内只显示插件内容：无主导航、无页签栏，页面铺满整个窗口。
    标题栏与主窗口共用 .titlebar 一套样式（main.css），右侧按钮也一样（主题切换 + 窗口控制），
    品牌区之后接插件名——多开几个插件窗口时靠它区分。
    页面本体复用 PluginEmbedPane，因此插件 SDK 通信、桥接能力与主题跟随与工作区完全一致。
-->
<template>
    <div class="plugin-window">
        <header class="titlebar">
            <div class="titlebar-start">
                <div class="titlebar-brand">
                    <img class="brand-logo" :src="logoUrl" alt="CoreX" />
                    <span class="brand-name">CoreX</span>
                </div>
                <span class="titlebar-divider" aria-hidden="true"></span>
                <span class="plugin-name">{{ summary?.name ?? '插件窗口' }}</span>
            </div>
            <div class="titlebar-actions">
                <ThemeToggle />
                <WindowControls />
            </div>
        </header>
        <main class="plugin-content">
            <PluginEmbedPane v-if="summary" :summary="summary" minimal :manage-lifecycle="false" />
            <div v-else class="window-empty">
                <EmptyState
                    :title="errorText ? '插件页面不可用' : '正在加载插件…'"
                    :sub="errorText"
                />
            </div>
        </main>
    </div>
</template>

<script setup lang="ts">
/**
 * 插件独立窗口页面（路由 /plugin-window?key=<插件 key>）
 *
 * 插件清单在主进程与工作区共用同一份，这里只按 key 取概要后交给页面容器，
 * 不写入页签状态、不改变主窗口的导航位置。
 */

import { computed, onMounted, ref, watchEffect } from 'vue'
import { useRoute } from 'vue-router'
import type { PluginSummary } from '@shared/types'
import EmptyState from '../components/EmptyState.vue'
import PluginEmbedPane from '../components/plugin/PluginEmbedPane.vue'
import ThemeToggle from '../components/ThemeToggle.vue'
import WindowControls from '../components/WindowControls.vue'
import { desktopApi } from '../api'
import { reportRenderError } from '../api/report-error'
import logoUrl from '../assets/logo.png'

/** 路由（query.key 为要显示的插件） */
const route = useRoute()

/** 插件 key */
const pluginKey = computed(() => {
    const raw = route.query.key
    return typeof raw === 'string' ? raw : ''
})

/** 插件概要（加载完成且有对应插件时渲染页面） */
const summary = ref<PluginSummary | null>(null)

/** 页面不可用原因 */
const errorText = ref('')

/**
 * 加载插件概要
 */
async function load(): Promise<void> {
    if (!pluginKey.value) {
        errorText.value = '窗口地址缺少插件标识。'
        return
    }
    try {
        const list = await desktopApi.plugin.list()
        const found = list.find((item) => item.plugin_key === pluginKey.value)
        if (!found) {
            errorText.value = `插件不存在或已卸载：${pluginKey.value}`
            return
        }
        summary.value = found
    } catch (error) {
        reportRenderError('plugin-window:load', error)
        errorText.value = '加载插件信息失败，请关闭窗口后重试。'
    }
}

onMounted(() => {
    void load()
})

/**
 * 插件名同步到系统窗口标题
 *
 * 窗口是自定义标题栏，但任务栏 / Alt+Tab 显示的是 document.title，
 * 多开插件窗口时靠它区分，不设置就全是「CoreX」。
 */
watchEffect(() => {
    document.title = summary.value ? `${summary.value.name} · CoreX` : '插件窗口 · CoreX'
})
</script>

<style scoped>
.plugin-window {
    display: flex;
    flex-direction: column;
    height: 100vh;
    overflow: hidden;
    background: var(--bg);
}

/* 插件名：多窗口并存时的主要辨识信息，长度超出时省略而不是挤走窗口按钮 */
.plugin-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--ink);
    font-size: 13px;
    font-weight: 500;
}

.plugin-content {
    flex: 1;
    min-height: 0;
    overflow: hidden;
}

.window-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
    padding: 24px;
}
</style>
