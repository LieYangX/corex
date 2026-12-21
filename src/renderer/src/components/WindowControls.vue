<template>
    <!-- 全屏时隐藏（无窗口边框可控制，保持沉浸；F11 或系统方式退出恢复） -->
    <div v-if="!isFullscreen" class="window-controls" style="-webkit-app-region: no-drag">
        <button class="win-btn" title="最小化" @click="handleMinimize">
            <IconMinus />
        </button>
        <button class="win-btn" :title="isMaximized ? '还原' : '最大化'" @click="handleMaximize">
            <IconRestore v-if="isMaximized" />
            <IconMaximize v-else />
        </button>
        <button class="win-btn win-btn--close" title="关闭" @click="handleClose">
            <IconX />
        </button>
    </div>

    <!-- 退出确认：可勾选最小化到托盘（勾选状态记忆，下次打开弹窗保持上次选择） -->
    <Modal v-if="closeConfirmOpen" title="退出 CoreX" @close="closeConfirmOpen = false">
        <p class="confirm-text">确定要退出 CoreX 吗？未保存的编辑内容将丢失。</p>
        <label class="confirm-option">
            <input v-model="minimizeOnClose" type="checkbox" />
            <span>最小化到托盘，程序继续后台运行</span>
        </label>
        <template #footer>
            <button class="btn ghost" @click="closeConfirmOpen = false">取消</button>
            <button class="btn primary" @click="confirmClose">确定</button>
        </template>
    </Modal>
</template>

<script setup lang="ts">
/**
 * 窗口控制按钮组（最小化 / 最大化 / 关闭）
 * 供自定义无边框标题栏使用，扁平 Windows 风格，关闭按钮悬停为系统红
 */

import { onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { observeMaximizeState } from './window-maximize-state'
import { desktopApi } from '../api'
import Modal from './Modal.vue'
import { IconMaximize, IconMinus, IconRestore, IconX } from './icons'

/** 「最小化到托盘」勾选状态的存储键（与主题一样放 localStorage） */
const CLOSE_MINIMIZE_KEY = 'corex-close-minimize'

/**
 * 读取上次记住的「最小化到托盘」勾选状态
 *
 * @returns 勾选状态（无记录或存储不可用时为 false，即默认直接关闭）
 */
function readMinimizeOnClose(): boolean {
    try {
        return localStorage.getItem(CLOSE_MINIMIZE_KEY) === '1'
    } catch {
        return false
    }
}

/** 当前窗口是否为插件独立窗口 */
const pluginWindow = useRoute().name === 'plugin-window'

/** 窗口是否处于最大化状态 */
const isMaximized = ref(false)
/** 窗口是否处于全屏状态（全屏时隐藏三个控制按钮） */
const isFullscreen = ref(false)
/** 关闭程序时最小化到托盘（勾选状态记忆，下次打开确认弹窗保持） */
const minimizeOnClose = ref(readMinimizeOnClose())
/** 退出确认弹窗是否可见 */
const closeConfirmOpen = ref(false)
let stopMaximizeListener: (() => void) | undefined
let stopFullscreenListener: (() => void) | undefined

// 勾选状态即时持久化：无论最终是取消还是确认，下次打开都保持本次选择
watch(minimizeOnClose, (value) => {
    try {
        localStorage.setItem(CLOSE_MINIMIZE_KEY, value ? '1' : '0')
    } catch {
        // 存储不可用（隐私模式等）：仅本次会话生效
    }
})

/**
 * 组件挂载后同步并监听窗口最大化状态
 */
onMounted(() => {
    stopMaximizeListener = observeMaximizeState(
        {
            getCurrent: () => desktopApi.window.isMaximized(),
            subscribe: (listener) => desktopApi.window.onMaximizeChange(listener)
        },
        (maximized) => {
            isMaximized.value = maximized
        }
    )
    stopFullscreenListener = observeMaximizeState(
        {
            getCurrent: () => desktopApi.window.isFullscreen(),
            subscribe: (listener) => desktopApi.window.onFullscreenChange(listener)
        },
        (fullscreen) => {
            isFullscreen.value = fullscreen
        }
    )
})

onUnmounted(() => {
    stopMaximizeListener?.()
    stopMaximizeListener = undefined
    stopFullscreenListener?.()
    stopFullscreenListener = undefined
})

/**
 * 最小化窗口
 */
function handleMinimize(): void {
    desktopApi.window.minimize()
}

/**
 * 最大化 / 还原窗口
 */
function handleMaximize(): void {
    desktopApi.window.maximize()
}

/**
 * 关闭窗口：先弹退出确认（可勾选最小化到托盘，避免误关）
 */
function handleClose(): void {
    if (pluginWindow) {
        desktopApi.window.close()
        return
    }
    closeConfirmOpen.value = true
}

/**
 * 确认退出：勾选最小化时收起到系统托盘继续后台运行，未勾选则直接关闭程序
 */
function confirmClose(): void {
    closeConfirmOpen.value = false
    if (minimizeOnClose.value) {
        desktopApi.window.hideToTray()
        return
    }
    desktopApi.window.close()
}
</script>

<style scoped>
.window-controls {
    display: flex;
    align-items: center;
    gap: 4px;
    height: 100%;
    padding-right: 8px;
    -webkit-app-region: no-drag;
}

/* 与主题开关（.icon-btn）一致的圆角悬浮背景风格 */
.win-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--ink-soft);
    cursor: pointer;
    outline: none;
    transition:
        background var(--dur-fast) var(--ease-motion),
        color var(--dur-fast) var(--ease-motion);
}

.win-btn svg {
    width: 15px;
    height: 15px;
}

.win-btn:hover {
    background: var(--on-surface-hover);
    color: var(--ink);
}

.win-btn:active {
    background: var(--surface-pressed);
}

/* 关闭按钮悬停为系统红，贴合 Windows 惯例（同样圆角背景） */
.win-btn--close:hover {
    background: #e81123;
    color: #fff;
}

.win-btn--close:active {
    background: #e81123;
    color: #fff;
}

/* 退出确认弹窗：说明文案 + 勾选行（与各页确认弹窗同款样式） */
.confirm-text {
    margin: 0;
    font-size: 13px;
    line-height: 1.7;
    color: var(--ink-soft);
}

.confirm-option {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 12px;
    font-size: 12px;
    color: var(--ink);
    cursor: pointer;
}

.confirm-option input {
    accent-color: var(--accent);
}
</style>
