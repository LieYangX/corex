<!--
    标题栏主题切换按钮
    主窗口与插件独立窗口共用：两个窗口的标题栏都是自定义的，主题切换必须一致。
-->
<template>
    <button
        class="icon-btn theme-toggle"
        :title="effectiveTheme === 'dark' ? '切换到浅色' : '切换到深色'"
        :aria-label="effectiveTheme === 'dark' ? '切换到浅色' : '切换到深色'"
        @click="toggleTheme"
    >
        <SunIcon v-if="effectiveTheme === 'dark'" />
        <MoonIcon v-else />
    </button>
</template>

<script setup lang="ts">
/**
 * 标题栏主题切换按钮
 *
 * 主题状态与持久化在 utils/theme（全局单例），这里只负责切换与图标。
 * @author xiangwei
 */

import { computed } from 'vue'
import { resolveTheme, setThemeMode, themeMode, type EffectiveTheme } from '../utils/theme'
import { MoonIcon, SunIcon } from './icons'

/** 当前生效主题（跟随系统时按系统偏好解析） */
const effectiveTheme = computed<EffectiveTheme>(() => resolveTheme(themeMode.value))

/**
 * 切换主题并持久化（显式选择亮 / 暗；「跟随系统」下按当前生效主题取反）
 */
function toggleTheme(): void {
    setThemeMode(resolveTheme(themeMode.value) === 'dark' ? 'light' : 'dark')
}
</script>

<style scoped>
/* 与窗口控制按钮之间留一点呼吸 */
.theme-toggle {
    margin-right: 2px;
}
</style>
