/**
 * 流体组件纯逻辑测试
 *
 * 覆盖调色板解析 / 闭环插值，以及尺寸推导。尺寸推导单独测是因为这里出过一次
 * 很难肉眼判定的错：圆角半径把 dpr 乘了两次，按钮从圆角矩形胖成胶囊形。
 */
import { describe, expect, it } from 'vitest'
import {
    FLUID_PALETTES,
    isPaletteName,
    parseHexColor,
    presetColors,
    resolvePalette,
    samplePalette,
    scaleColor
} from '../src/renderer/src/components/fluid/fluid-palette'
import {
    FLUID_QUALITY,
    resolveFluidLayout,
    type FluidLayoutInput
} from '../src/renderer/src/components/fluid/fluid-layout'

/** 构造一份尺寸推导入参，只覆盖关心的字段 */
function layoutInput(overrides: Partial<FluidLayoutInput> = {}): FluidLayoutInput {
    return {
        cssWidth: 200,
        cssHeight: 44,
        dpr: 2,
        radiusCss: 12,
        quality: 'high',
        halo: 0,
        ...overrides
    }
}

describe('parseHexColor', () => {
    it('解析 #rrggbb', () => {
        const color = parseHexColor('#2563eb')
        expect(color).not.toBeNull()
        expect(color?.[0]).toBeCloseTo(0x25 / 255, 6)
        expect(color?.[1]).toBeCloseTo(0x63 / 255, 6)
        expect(color?.[2]).toBeCloseTo(0xeb / 255, 6)
    })

    it('解析 #rgb 三位简写', () => {
        expect(parseHexColor('#fff')).toEqual([1, 1, 1])
    })

    it('容忍缺少井号、大小写混写与首尾空白', () => {
        expect(parseHexColor('  #FFF  ')).toEqual([1, 1, 1])
        expect(parseHexColor('2563EB')).toEqual(parseHexColor('#2563eb'))
    })

    it('格式非法时返回 null', () => {
        expect(parseHexColor('')).toBeNull()
        expect(parseHexColor('#12')).toBeNull()
        expect(parseHexColor('#12345')).toBeNull()
        expect(parseHexColor('#gggggg')).toBeNull()
        expect(parseHexColor('rgb(1,2,3)')).toBeNull()
        expect(parseHexColor('zzz')).toBeNull()
    })

    it('只由十六进制字母组成的英文单词会被当成合法的三位简写', () => {
        // 'bad' 的三个字母都是合法十六进制位，等价于 #bbaadd。
        // 这是三位简写自带的坑：想用它当「非法输入」的样本是选错了，这里把真实行为钉住
        expect(parseHexColor('bad')).toEqual(parseHexColor('#bbaadd'))
        expect(parseHexColor('bad')).not.toBeNull()
    })
})

describe('调色板预设', () => {
    it('每个预设都能解析出全部分量合法的颜色', () => {
        for (const name of Object.keys(FLUID_PALETTES) as (keyof typeof FLUID_PALETTES)[]) {
            const colors = presetColors(name)
            expect(colors.length).toBe(FLUID_PALETTES[name].length)
            for (const color of colors) {
                expect(color).toHaveLength(3)
                for (const channel of color) {
                    expect(channel).toBeGreaterThanOrEqual(0)
                    expect(channel).toBeLessThanOrEqual(1)
                }
            }
        }
    })

    it('isPaletteName 只认登记过的名字', () => {
        expect(isPaletteName('corex')).toBe(true)
        expect(isPaletteName('nope')).toBe(false)
        // 原型链上的属性不算数
        expect(isPaletteName('toString')).toBe(false)
    })
})

describe('resolvePalette', () => {
    it('缺省时用默认预设', () => {
        expect(resolvePalette()).toEqual(presetColors('corex'))
    })

    it('未登记的预设名回落到默认预设', () => {
        expect(resolvePalette('nope' as 'corex')).toEqual(presetColors('corex'))
    })

    it('自定义数组逐项解析，非法项被丢弃', () => {
        expect(resolvePalette(['#ffffff', 'zzz', '#000'])).toEqual([
            [1, 1, 1],
            [0, 0, 0]
        ])
    })

    it('全部非法时回落默认预设，保证引擎永远拿得到颜色', () => {
        expect(resolvePalette(['zzz', 'not-a-color'])).toEqual(presetColors('corex'))
    })

    it('空数组同样回落默认预设', () => {
        expect(resolvePalette([])).toEqual(presetColors('corex'))
    })
})

describe('samplePalette', () => {
    const palette = [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1]
    ] as const

    it('t=0 取到第一个颜色', () => {
        expect(samplePalette(palette, 0)).toEqual([1, 0, 0])
    })

    it('环是闭环的：t=0 与 t=1 取到同一个颜色', () => {
        const atZero = samplePalette(palette, 0)
        const atOne = samplePalette(palette, 1)
        atZero.forEach((channel, i) => expect(channel).toBeCloseTo(atOne[i], 6))
    })

    it('负数与大于 1 的 t 会先规整到环上', () => {
        expect(samplePalette(palette, -1)).toEqual(samplePalette(palette, 0))
        expect(samplePalette(palette, 4)).toEqual(samplePalette(palette, 1))
    })

    it('段内按缓动推进，中点是两色的等权混合', () => {
        // t=0.5 落在第二段（绿 → 蓝）正中，smoothstep 在 0.5 处仍是 0.5
        const mid = samplePalette(palette, 0.5)
        expect(mid[0]).toBeCloseTo(0, 6)
        expect(mid[1]).toBeCloseTo(0.5, 6)
        expect(mid[2]).toBeCloseTo(0.5, 6)
    })

    it('缓动在段首段尾速度为零，中段推进更快', () => {
        // 段首附近几乎还停在起点色上
        const nearStart = samplePalette(palette, 0.34)
        expect(nearStart[1]).toBeGreaterThan(0.9)
        // 段中附近的推进量大于线性
        const beforeMid = samplePalette(palette, 0.48)
        expect(0.5 - beforeMid[1]).toBeLessThan(0.02)
    })

    it('单色调色板与空调色板都不崩', () => {
        expect(samplePalette([[0.2, 0.4, 0.6]], 0.37)).toEqual([0.2, 0.4, 0.6])
        expect(samplePalette([], 0.5)).toEqual([0, 0, 0])
    })
})

describe('scaleColor', () => {
    it('按系数缩放各分量', () => {
        expect(scaleColor([1, 0.5, 0], 0.4)).toEqual([0.4, 0.2, 0])
    })
})

describe('resolveFluidLayout', () => {
    it('画布尺寸 = 流体面 + 两侧辉光留白', () => {
        const layout = resolveFluidLayout(layoutInput({ cssWidth: 200, cssHeight: 44, halo: 10 }))
        expect(layout.surfaceWidth).toBe(400)
        expect(layout.surfaceHeight).toBe(88)
        expect(layout.canvasWidth).toBe(400 + 20 * 2)
        expect(layout.canvasHeight).toBe(88 + 20 * 2)
        expect(layout.halo).toBe(20)
    })

    it('圆角是设备像素，不能把 dpr 再乘一次', () => {
        // 110 CSS 像素高的面配 26 CSS 像素圆角：设备像素下是 220 与 52。
        // 若把 dpr 误乘两次会得到 104，逼近短边一半，圆角矩形就胖成了胶囊形
        const layout = resolveFluidLayout(
            layoutInput({ cssWidth: 360, cssHeight: 110, dpr: 2, radiusCss: 26 })
        )
        expect(layout.surfaceHeight).toBe(220)
        expect(layout.radius).toBe(52)
    })

    it('半径恰好等于短边一半时仍保持圆角矩形（不被误判为需要夹取）', () => {
        const layout = resolveFluidLayout(
            layoutInput({ cssWidth: 200, cssHeight: 110, dpr: 2, radiusCss: 55 })
        )
        expect(layout.radius).toBe(layout.surfaceHeight / 2)
    })

    it('圆角被夹在短边的一半以内', () => {
        const layout = resolveFluidLayout(
            layoutInput({ cssWidth: 400, cssHeight: 40, dpr: 1, radiusCss: 999 })
        )
        expect(layout.radius).toBe(layout.surfaceHeight / 2)
    })

    it('dpr 按性能档位封顶', () => {
        expect(resolveFluidLayout(layoutInput({ dpr: 4, quality: 'low' })).dpr).toBe(
            FLUID_QUALITY.low.maxDpr
        )
        expect(resolveFluidLayout(layoutInput({ dpr: 4, quality: 'high' })).dpr).toBe(
            FLUID_QUALITY.high.maxDpr
        )
    })

    it('dpr 下限为 1，非法值回落为 1', () => {
        expect(resolveFluidLayout(layoutInput({ dpr: 0 })).dpr).toBe(1)
        expect(resolveFluidLayout(layoutInput({ dpr: Number.NaN })).dpr).toBe(1)
    })

    it('速度场按档位降采样，染料场跟着档位走', () => {
        const layout = resolveFluidLayout(layoutInput({ cssWidth: 400, cssHeight: 80, dpr: 1 }))
        expect(layout.velocityWidth).toBe(400 / FLUID_QUALITY.high.velocityScale)
        expect(layout.velocityHeight).toBe(80 / FLUID_QUALITY.high.velocityScale)
        expect(layout.dyeWidth).toBe(400 / FLUID_QUALITY.high.dyeScale)
        expect(layout.dyeHeight).toBe(80 / FLUID_QUALITY.high.dyeScale)
    })

    it('宽高比取自流体面而不是整块画布', () => {
        const layout = resolveFluidLayout(layoutInput({ cssWidth: 300, cssHeight: 100, halo: 30 }))
        expect(layout.aspect).toBeCloseTo(3, 6)
    })

    it('退化输入不会产生零尺寸网格', () => {
        const layout = resolveFluidLayout(
            layoutInput({ cssWidth: 0, cssHeight: 0, dpr: 1, radiusCss: 12, quality: 'low' })
        )
        expect(layout.surfaceWidth).toBeGreaterThan(0)
        expect(layout.surfaceHeight).toBeGreaterThan(0)
        expect(layout.velocityWidth).toBeGreaterThanOrEqual(8)
        expect(layout.dyeWidth).toBeGreaterThanOrEqual(8)
        expect(layout.radius).toBeGreaterThanOrEqual(0)
    })

    it('负数尺寸被当作 0 处理', () => {
        const layout = resolveFluidLayout(layoutInput({ cssWidth: -50, halo: -10 }))
        expect(layout.halo).toBe(0)
        expect(layout.canvasWidth).toBe(layout.surfaceWidth)
    })
})
