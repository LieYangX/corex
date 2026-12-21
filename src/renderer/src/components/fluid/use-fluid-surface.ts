/**
 * 流体面的组件侧接线
 *
 * 把「引擎生命周期」与「Vue 组件的响应式世界」之间的粘合逻辑收在一处：
 * 挂载建引擎、可见性与页面隐藏时起停、尺寸变化重建、主题切换换底色、卸载释放。
 * FluidButton 与 FluidCard 只负责各自的模板与样式，不再各写一份。
 *
 * @author xiangwei
 */

import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { createFluidEngine, type FluidEngine } from './fluid-engine'
import { parseHexColor, type FluidPaletteInput, type FluidRgb } from './fluid-palette'
import type { FluidQualityName } from './fluid-layout'

/** WebGL 不可用时的兜底底色，与 --black-card 浅色主题取值一致 */
const FALLBACK_BASE: FluidRgb = [0.141, 0.141, 0.149]

/**
 * 把计算样式里的圆角换算成像素
 *
 * border-radius 写成百分比时，计算样式会原样返回 "50%" 而不是换算后的像素，
 * 直接 parseFloat 会拿到 50 —— 圆形按钮的圆角会因此被画成错误的形状。
 * 四角不一致时计算样式返回空格分隔的多值，这里取第一个（流体面本就只用统一圆角）。
 *
 * @param raw 计算样式里的 borderRadius
 * @param width 元素 CSS 宽度
 * @param height 元素 CSS 高度
 * @returns 圆角像素值
 * @author xiangwei
 */
function resolveRadiusCss(raw: string, width: number, height: number): number {
    const value = raw.trim()
    const first = value.split(/\s+/)[0] ?? ''
    if (first.endsWith('%')) {
        const percent = Number.parseFloat(first)
        return Number.isFinite(percent) ? (Math.min(width, height) * percent) / 100 : 0
    }
    const pixels = Number.parseFloat(first)
    return Number.isFinite(pixels) ? pixels : 0
}

/** 流体面的可响应式配置，全部用取值函数传入以免闭包读到旧值 */
export interface FluidSurfaceOptions {
    /** 调色板 */
    palette?: () => FluidPaletteInput | undefined
    /** 性能档位 */
    quality?: () => FluidQualityName
    /** 画布向外溢出的辉光留白（CSS 像素） */
    halo?: () => number
    /** 是否绑定指针交互 */
    interactive?: () => boolean
    /** 空置涌动 */
    ambient?: () => boolean
    /** 注入强度倍率 */
    intensity?: () => number
    /** 面外辉光强度 */
    glow?: () => number
    /** 是否停用（禁用态），返回 true 时停掉动画 */
    paused?: () => boolean
    /** 底色所在的 CSS 自定义属性名 */
    baseVar?: string
}

/**
 * 给一个宿主元素挂上流体面
 *
 * @param hostRef 宿主元素引用，流体面本体，也是指针事件来源
 * @param canvasRef 画布引用，绝对定位铺满宿主
 * @param options 可响应式配置
 * @returns supported 表示 WebGL 是否可用，false 时组件应退化为静态样式
 * @author xiangwei
 */
export function useFluidSurface(
    hostRef: Ref<HTMLElement | null>,
    canvasRef: Ref<HTMLCanvasElement | null>,
    options: FluidSurfaceOptions = {}
): { supported: Ref<boolean> } {
    const supported = ref(true)
    const baseVar = options.baseVar ?? '--fluid-base'

    let engine: FluidEngine | null = null
    let io: IntersectionObserver | null = null
    let ro: ResizeObserver | null = null
    let themeObserver: MutationObserver | null = null
    let darkQuery: MediaQueryList | null = null
    let visible = true

    /**
     * 读取当前生效的流体底色
     *
     * 底色由组件样式里的自定义属性指向设计令牌，切主题后重新读取即可跟随，
     * 组件本身不接管主题状态。
     *
     * @param el 宿主元素
     * @returns RGB 三元组，解析失败时用兜底色
     * @author xiangwei
     */
    function readBaseColor(el: HTMLElement): FluidRgb {
        const raw = getComputedStyle(el).getPropertyValue(baseVar).trim()
        return parseHexColor(raw) ?? FALLBACK_BASE
    }

    /**
     * 依据可见性、页面隐藏与停用态决定是否继续跑动画
     *
     * @author xiangwei
     */
    function refreshRunState(): void {
        if (!engine || !engine.ok) return
        const paused = options.paused?.() ?? false
        if (visible && !document.hidden && !paused) engine.start()
        else engine.stop()
    }

    /**
     * 同步底色（主题切换时调用）
     *
     * @author xiangwei
     */
    function syncTheme(): void {
        const host = hostRef.value
        if (!engine || !host) return
        engine.setBaseColor(readBaseColor(host))
    }

    onMounted(() => {
        const host = hostRef.value
        const canvas = canvasRef.value
        if (!host || !canvas) return

        engine = createFluidEngine({
            canvas,
            pointerTarget: host,
            // 度量的是组件盒（流体面本体）；画布向外溢出的部分由 halo 单独记账
            measure: () => ({
                width: host.clientWidth,
                height: host.clientHeight,
                // 圆角取自计算样式，CSS 是圆角的唯一事实源，组件里不必再传一份
                radius: resolveRadiusCss(
                    getComputedStyle(host).borderRadius,
                    host.clientWidth,
                    host.clientHeight
                )
            }),
            palette: options.palette?.(),
            quality: options.quality?.(),
            halo: options.halo?.() ?? 0,
            baseColor: readBaseColor(host),
            interactive: options.interactive?.() ?? true,
            ambient: options.ambient?.() ?? true,
            intensity: options.intensity?.() ?? 1,
            glow: options.glow?.() ?? 0
        })

        supported.value = engine.ok
        if (!engine.ok) return

        darkQuery = window.matchMedia('(prefers-color-scheme: dark)')
        darkQuery.addEventListener('change', syncTheme)
        // 主题由 <html data-theme> 驱动，这里只跟随、不接管
        themeObserver = new MutationObserver(syncTheme)
        themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['data-theme']
        })

        document.addEventListener('visibilitychange', refreshRunState)

        io = new IntersectionObserver(
            (entries) => {
                visible = entries[0].isIntersecting
                refreshRunState()
            },
            { threshold: 0 }
        )
        io.observe(host)

        ro = new ResizeObserver(() => engine?.resize())
        ro.observe(host)

        refreshRunState()
    })

    onBeforeUnmount(() => {
        engine?.dispose()
        engine = null
        io?.disconnect()
        ro?.disconnect()
        themeObserver?.disconnect()
        darkQuery?.removeEventListener('change', syncTheme)
        document.removeEventListener('visibilitychange', refreshRunState)
        io = null
        ro = null
        themeObserver = null
        darkQuery = null
    })

    if (options.paused) {
        /*
         * 恢复渲染前必须重读底色：停用态通常靠覆盖 CSS 变量换肤（如端口卡的
         * `--black-card: var(--card)`），底色只在挂载与主题切换时读取，切换状态后
         * 不重读会让恢复的流体仍叠在浅色底上，看起来灰蒙蒙一片。
         * flush: 'post' 保证读到的是状态类生效之后的计算样式。
         */
        watch(
            options.paused,
            () => {
                syncTheme()
                refreshRunState()
            },
            { flush: 'post' }
        )
    }
    if (options.palette) {
        watch(options.palette, (next) => engine?.setPalette(next))
    }
    if (options.glow) {
        // 辉光开关会改变画布外溢尺寸，必须重建
        watch(options.glow, () => engine?.resize())
    }

    return { supported }
}
