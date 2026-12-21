/**
 * 界面动效开关与弹窗锚点跟踪
 *
 * 两件事：
 * 1. 设置页「通用 → 界面动效」写入 <html data-motion="on|off">，同时维护响应式
 *    motionEnabled（弹窗形变需要读它决定是否播放 genie 动画）；属性缺失或非 off
 *    一律按开启处理（与设置缺省值一致）。
 * 2. 记录最近一次指针按下的位置，作为弹窗形变的锚点——从被点击处展开、
 *    关闭时缩回该点，接入 WebGL 网格形变后即 macOS 的神灯 / 漏斗效果。
 */

import { ref } from 'vue'

/** 动效开关属性名（写在根元素上，供 CSS 选择器匹配） */
const MOTION_ATTRIBUTE = 'data-motion'

/** 点击位置的有效期（毫秒）：超过该时长视为与本次弹窗无关，回退到面板中心 */
const POINTER_ORIGIN_TTL_MS = 1000

/** 指针位置（视口坐标，clientX / clientY） */
export interface PointerOrigin {
    /** 视口横坐标 */
    x: number
    /** 视口纵坐标 */
    y: number
}

/** 界面动效是否开启（全局响应式：设置页切换后弹窗立即按新值播放或跳过形变） */
export const motionEnabled = ref(true)

/** 最近一次指针按下：位置 + 时间戳（用于判断是否属于本次打开动作） */
let lastPointer: { origin: PointerOrigin; at: number } | null = null

/**
 * 应用动效开关到根元素属性（无需刷新页面即时生效）
 *
 * @param enabled 是否启用动效
 * @author xiangwei
 */
export function applyMotionEnabled(enabled: boolean): void {
    motionEnabled.value = enabled
    document.documentElement.setAttribute(MOTION_ATTRIBUTE, enabled ? 'on' : 'off')
}

/**
 * 开始跟踪指针按下位置（应用启动调用一次）
 *
 * 用捕获阶段监听，避免被组件里的 stopPropagation 吞掉；
 * 监听整个应用生命周期，不需要取消。
 *
 * @author xiangwei
 */
export function initPointerOriginTracking(): void {
    window.addEventListener(
        'pointerdown',
        (event: PointerEvent) => {
            lastPointer = { origin: { x: event.clientX, y: event.clientY }, at: Date.now() }
        },
        true
    )
}

/**
 * 取本次弹窗的「出发点」
 *
 * 只有近 POINTER_ORIGIN_TTL_MS 内刚点过鼠标才算有效——否则键盘（Ctrl+K 等）
 * 打开弹窗时会用一个早已过期的旧位置，弹出方向看着莫名其妙。
 *
 * @returns 有效指针位置；超时或从未点击时返回 null（调用方回退到面板中心）
 * @author xiangwei
 */
export function getPointerOrigin(): PointerOrigin | null {
    if (!lastPointer) return null
    return Date.now() - lastPointer.at <= POINTER_ORIGIN_TTL_MS ? lastPointer.origin : null
}

/**
 * 系统是否要求减少动态效果
 *
 * genie 形变属于大范围运动，系统开启「减少动态效果」时应退化为淡入淡出。
 *
 * @returns 系统偏好减少动效时返回 true
 * @author xiangwei
 */
export function prefersReducedMotion(): boolean {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}
