/**
 * 流体组件的尺寸推导
 *
 * 把「组件盒的 CSS 尺寸」换算成画布绘制缓冲、模拟网格、圆角等一串设备像素值。
 * 抽成纯函数是因为这里最容易出错——圆角与 dpr 一旦重复相乘，按钮会从圆角矩形胖成胶囊形，
 * 而这类错误在浏览器里肉眼很难第一时间判定，放到单测里锁住。
 *
 * @author xiangwei
 */

/** 性能档位：决定 dpr 上限与模拟网格的降采样倍率 */
export const FLUID_QUALITY = {
    /** 低：dpr 压到 1，速度场四倍降采样，适合同屏出现多个流体面 */
    low: { maxDpr: 1, velocityScale: 4, dyeScale: 2 },
    /** 中：默认档，dpr 上限 1.5 */
    medium: { maxDpr: 1.5, velocityScale: 2, dyeScale: 1 },
    /** 高：dpr 上限 2，仅建议单屏唯一主视觉使用 */
    high: { maxDpr: 2, velocityScale: 2, dyeScale: 1 }
} as const

/** 性能档位名 */
export type FluidQualityName = keyof typeof FLUID_QUALITY

/** 模拟网格的最小边长，避免组件被压到极小时出现零尺寸纹理 */
const MIN_SIM_SIZE = 8

/** 流体面的最小设备像素边长 */
const MIN_SURFACE_SIZE = 16

/** 默认性能档位 */
export const DEFAULT_FLUID_QUALITY: FluidQualityName = 'medium'

/** 尺寸推导入参 */
export interface FluidLayoutInput {
    /** 组件盒宽度（CSS 像素） */
    cssWidth: number
    /** 组件盒高度（CSS 像素） */
    cssHeight: number
    /** 设备像素比 */
    dpr: number
    /** 圆角半径（CSS 像素），通常直接取元素的计算样式 */
    radiusCss: number
    /** 性能档位 */
    quality: FluidQualityName
    /** 面外辉光留白（CSS 像素），0 表示画布与流体面等大 */
    halo: number
}

/** 尺寸推导结果，全部为设备像素 */
export interface FluidLayout {
    /** 画布绘制缓冲尺寸 */
    canvasWidth: number
    canvasHeight: number
    /** 流体面本体尺寸（画布四周留出辉光余量后剩下的部分） */
    surfaceWidth: number
    surfaceHeight: number
    /** 速度场与压力场分辨率 */
    velocityWidth: number
    velocityHeight: number
    /** 染料场分辨率 */
    dyeWidth: number
    dyeHeight: number
    /** 流体面宽高比 */
    aspect: number
    /** 圆角半径 */
    radius: number
    /** 辉光留白 */
    halo: number
    /** 实际生效的设备像素比（已按档位封顶） */
    dpr: number
}

/**
 * 把数值夹到区间内
 *
 * @param value 输入值
 * @param lo 下界
 * @param hi 上界
 * @returns 夹取后的值
 * @author xiangwei
 */
function clamp(value: number, lo: number, hi: number): number {
    if (value < lo) return lo
    if (value > hi) return hi
    return value
}

/**
 * 推导流体组件的全部像素尺寸
 *
 * @param input 尺寸推导入参
 * @returns 推导结果
 * @author xiangwei
 */
export function resolveFluidLayout(input: FluidLayoutInput): FluidLayout {
    const tier = FLUID_QUALITY[input.quality]
    // dpr 按档位封顶：高档位在 4K 屏上会直接把像素量翻四倍
    const dpr = clamp(Number.isFinite(input.dpr) ? input.dpr : 1, 1, tier.maxDpr)

    const surfaceWidth = Math.max(MIN_SURFACE_SIZE, Math.round(Math.max(0, input.cssWidth) * dpr))
    const surfaceHeight = Math.max(MIN_SURFACE_SIZE, Math.round(Math.max(0, input.cssHeight) * dpr))
    const halo = Math.max(0, Math.round(Math.max(0, input.halo) * dpr))

    // 圆角不能超过短边的一半：超了就不再是圆角矩形，而是胶囊形
    const maxRadius = Math.min(surfaceWidth, surfaceHeight) / 2
    const radius = clamp(Math.round(Math.max(0, input.radiusCss) * dpr), 0, maxRadius)

    return {
        canvasWidth: surfaceWidth + halo * 2,
        canvasHeight: surfaceHeight + halo * 2,
        surfaceWidth,
        surfaceHeight,
        velocityWidth: Math.max(MIN_SIM_SIZE, Math.round(surfaceWidth / tier.velocityScale)),
        velocityHeight: Math.max(MIN_SIM_SIZE, Math.round(surfaceHeight / tier.velocityScale)),
        dyeWidth: Math.max(MIN_SIM_SIZE, Math.round(surfaceWidth / tier.dyeScale)),
        dyeHeight: Math.max(MIN_SIM_SIZE, Math.round(surfaceHeight / tier.dyeScale)),
        aspect: surfaceWidth / surfaceHeight,
        radius,
        halo,
        dpr
    }
}
