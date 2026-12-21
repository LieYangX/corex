/**
 * 流体组件的调色板
 *
 * 只做纯计算：命名预设、十六进制解析、闭环插值。不碰 DOM 与 WebGL，可直接单测。
 *
 * @author xiangwei
 */

/** 线性 RGB 三元组，分量范围 0~1 */
export type FluidRgb = [number, number, number]

/**
 * 命名调色板
 *
 * 取色全部来自设计令牌里的中间调（main.css 的强调色与 3D 图标配色），
 * 让流体与全站配色同源，而不是引入一套外来的霓虹色。
 */
export const FLUID_PALETTES = {
    /** 钴蓝 → 青 → 紫，与全站强调色一脉相承（默认） */
    corex: ['#2563eb', '#0d9aa8', '#8b5cf6'],
    /** 青 → 蓝 → 品红，对比最强，适合需要一眼抓住注意力的场景 */
    aurora: ['#22c7f0', '#2258fa', '#c6289e'],
    /** 琥珀 → 红 → 紫，暖色，适合告警 / 强调语气 */
    ember: ['#c98a2d', '#e5484d', '#8b5cf6'],
    /** 双色低对比，安静，适合大面积卡片铺底 */
    quiet: ['#2563eb', '#93c5fd']
} as const

/** 命名调色板的名字 */
export type FluidPaletteName = keyof typeof FLUID_PALETTES

/** 调色板入参：命名预设，或自定义的十六进制颜色数组 */
export type FluidPaletteInput = FluidPaletteName | readonly string[]

/** 默认调色板 */
export const DEFAULT_FLUID_PALETTE: FluidPaletteName = 'corex'

/**
 * 判断字符串是否是已登记的调色板名
 *
 * @param value 待判断的字符串
 * @returns 是命名调色板时为 true
 * @author xiangwei
 */
export function isPaletteName(value: string): value is FluidPaletteName {
    return Object.prototype.hasOwnProperty.call(FLUID_PALETTES, value)
}

/**
 * 解析十六进制颜色
 *
 * 支持 #rgb 与 #rrggbb 两种写法。分量按 sRGB 原值除以 255 得到，
 * 不做线性化转换——染料是加色混合，线性化会让中间调整体偏亮偏灰。
 *
 * @param hex 颜色文本
 * @returns RGB 三元组；格式非法时为 null
 * @author xiangwei
 */
export function parseHexColor(hex: string): FluidRgb | null {
    const text = hex.trim().replace(/^#/, '')
    const full = text.length === 3 ? text.replace(/./g, (char) => char + char) : text
    if (!/^[0-9a-f]{6}$/i.test(full)) return null

    const value = Number.parseInt(full, 16)
    return [((value >> 16) & 0xff) / 255, ((value >> 8) & 0xff) / 255, (value & 0xff) / 255]
}

/**
 * 把命名预设展开成 RGB 数组
 *
 * @param name 预设名
 * @returns RGB 三元组数组
 * @author xiangwei
 */
export function presetColors(name: FluidPaletteName): FluidRgb[] {
    return FLUID_PALETTES[name].map((hex) => parseHexColor(hex) ?? [0, 0, 0])
}

/**
 * 把调色板入参解析成 RGB 数组
 *
 * 命名预设查表；自定义数组逐项解析并丢弃非法项；一项都不合法时回落默认预设，
 * 保证引擎永远拿到至少一个可用颜色。
 *
 * @param input 调色板入参，缺省时用默认预设
 * @returns 至少含一个颜色的 RGB 数组
 * @author xiangwei
 */
export function resolvePalette(input?: FluidPaletteInput): FluidRgb[] {
    if (input === undefined) return presetColors(DEFAULT_FLUID_PALETTE)
    if (typeof input === 'string') {
        return presetColors(isPaletteName(input) ? input : DEFAULT_FLUID_PALETTE)
    }

    const parsed = input.map(parseHexColor).filter((color): color is FluidRgb => color !== null)
    return parsed.length > 0 ? parsed : presetColors(DEFAULT_FLUID_PALETTE)
}

/**
 * 在调色板闭环上取色
 *
 * 首尾自动相接，`t` 会先规整到 [0,1) 再映射到环上；段内用 smoothstep 缓动，
 * 让相邻两色的过渡在端点处速度为零，不会出现可见的色带折角。
 *
 * @param palette RGB 数组
 * @param t 环上的位置，任意实数
 * @returns 插值出的 RGB 三元组
 * @author xiangwei
 */
export function samplePalette(palette: readonly FluidRgb[], t: number): FluidRgb {
    const count = palette.length
    if (count === 0) return [0, 0, 0]
    if (count === 1) return [palette[0][0], palette[0][1], palette[0][2]]

    const wrapped = ((t % 1) + 1) % 1
    const scaled = wrapped * count
    const index = Math.floor(scaled)
    const frac = scaled - index
    const eased = frac * frac * (3 - 2 * frac)

    const from = palette[index % count]
    const to = palette[(index + 1) % count]
    return [
        from[0] + (to[0] - from[0]) * eased,
        from[1] + (to[1] - from[1]) * eased,
        from[2] + (to[2] - from[2]) * eased
    ]
}

/**
 * 按系数缩放颜色
 *
 * @param color RGB 三元组
 * @param factor 缩放系数
 * @returns 缩放后的 RGB 三元组
 * @author xiangwei
 */
export function scaleColor(color: FluidRgb, factor: number): FluidRgb {
    return [color[0] * factor, color[1] * factor, color[2] * factor]
}
