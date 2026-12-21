/**
 * 小型浮层的 Genie 动效适配层。
 *
 * 弹窗之外的菜单 / 选择器都复用这里的开关、锚点和生命周期；动效关闭或系统
 * 减少动态效果时返回 null，由调用方继续使用原有 CSS / 立即关闭行为。
 */

import { createGenie, type GenieInstance, type OriginInput } from 'genie-web'
import { captureElementSnapshot } from './capture-element-snapshot'
import { motionEnabled, prefersReducedMotion } from './motion'

/** Genie 浮层配置 */
export interface GenieSurfaceOptions {
    /** 真实浮层节点 */
    target: HTMLElement
    /** 展开 / 收回锚点 */
    origin: OriginInput
    /** 形变方向，缺省由库按锚点自动判断 */
    direction?: 'top' | 'right' | 'bottom' | 'left' | 'auto'
    /** 动画时长 */
    duration?: number
}

/** 当前是否允许 WebGL 浮层动效 */
export function genieSurfaceEnabled(): boolean {
    return motionEnabled.value && !prefersReducedMotion()
}

/**
 * 创建浮层实例，供调用方在保存实例后播放展开动画。
 *
 * @param options 浮层节点与锚点
 * @returns Genie 实例；动效关闭时返回 null
 * @author xiangwei
 */
export function createGenieSurface(options: GenieSurfaceOptions): GenieInstance | null {
    if (!genieSurfaceEnabled()) return null
    return createGenie({
        target: options.target,
        origin: options.origin,
        open: false,
        direction: options.direction ?? 'auto',
        duration: options.duration ?? 280,
        // 提前淡出网格尾部，避免小浮层整体突然消失。
        fadeStart: 0.55,
        reducedMotion: 'auto',
        capture: captureElementSnapshot
    })
}

/**
 * 播放浮层收回动画，复用展开快照避免内容变化造成黑块。
 *
 * @param instance Genie 实例
 * @returns 动画结束 Promise
 * @author xiangwei
 */
export async function hideGenieSurface(instance: GenieInstance | null): Promise<void> {
    if (!instance) return
    await instance.hide({ snapshot: 'last' })
}

/** 销毁浮层实例并清理画布 */
export function destroyGenieSurface(instance: GenieInstance | null): void {
    instance?.destroy()
}
