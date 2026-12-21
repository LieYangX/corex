/**
 * 主题模块（亮色 / 暗色 / 跟随系统）
 *
 * 单一事实源：标题栏切换按钮、设置页「外观 → 主题」与启动防白闪都走这里。
 * 模式持久化在 localStorage（THEME_STORAGE_KEY）；「跟随系统」时监听
 * 系统深浅色偏好变化并实时应用到 <html data-theme>。
 */

import { ref } from 'vue'

/** 主题模式：light 亮色 / dark 暗色 / system 跟随系统 */
export type ThemeMode = 'light' | 'dark' | 'system'

/** 实际生效主题（system 解析后的结果） */
export type EffectiveTheme = 'light' | 'dark'

/** 主题模式存储键（localStorage） */
export const THEME_STORAGE_KEY = 'corex-theme'

/** 系统深浅色偏好媒体查询 */
const DARK_QUERY = '(prefers-color-scheme: dark)'

/**
 * 读取已保存的主题模式（缺失 / 非法值视为跟随系统，兼容仅存 light / dark 的旧值）
 *
 * @returns 主题模式
 */
export function getThemeMode(): ThemeMode {
    const saved = localStorage.getItem(THEME_STORAGE_KEY)
    if (saved === 'light' || saved === 'dark' || saved === 'system') {
        return saved
    }
    return 'system'
}

/**
 * 解析模式为实际生效主题（system 按当前系统偏好）
 *
 * @param mode 主题模式
 * @returns 生效主题（light / dark）
 */
export function resolveTheme(mode: ThemeMode): EffectiveTheme {
    if (mode === 'system') {
        return window.matchMedia(DARK_QUERY).matches ? 'dark' : 'light'
    }
    return mode
}

/**
 * 应用主题到 <html data-theme>（不持久化）
 *
 * @param mode 主题模式
 */
export function applyTheme(mode: ThemeMode): void {
    document.documentElement.setAttribute('data-theme', resolveTheme(mode))
}

/** 当前主题模式（全局响应式：标题栏与设置页共享同一状态） */
export const themeMode = ref<ThemeMode>(getThemeMode())

/**
 * 设置主题模式（持久化 + 应用 + 同步响应式状态）
 *
 * @param mode 主题模式
 */
export function setThemeMode(mode: ThemeMode): void {
    themeMode.value = mode
    localStorage.setItem(THEME_STORAGE_KEY, mode)
    applyTheme(mode)
}

/**
 * 初始化系统深浅色监听（应用启动调用一次）
 *
 * 仅「跟随系统」模式响应系统变化；显式选择亮 / 暗时忽略。
 *
 * @returns 取消监听函数（应用卸载时调用）
 */
export function initThemeWatcher(): () => void {
    const media = window.matchMedia(DARK_QUERY)
    const onChange = (): void => {
        if (themeMode.value === 'system') {
            applyTheme('system')
        }
    }
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
}
