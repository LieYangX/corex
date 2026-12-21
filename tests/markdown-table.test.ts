/**
 * Markdown 表格增强 - 纯计算部分单元测试
 *
 * 覆盖列宽分配（摊满容器 / 超宽保持 / 下限夹取）、拖拽换算
 * （中间列与右邻互换、末列改变总宽）、排序比较（数值 / 千分位 / 空值沉底 / 方向）
 * 与排序状态循环。
 */

import { describe, expect, it } from 'vitest'
import {
    MAX_COL_WIDTH,
    MIN_COL_WIDTH,
    compareCellText,
    distributeWidths,
    nextSortState,
    resizeColumnWidths
} from '../src/renderer/src/utils/markdown-table'

describe('distributeWidths 初始列宽分配', () => {
    it('量测宽度取整，并夹到列宽上下限', () => {
        const widths = distributeWidths([10, 200.4, 2000], 0)
        expect(widths[0]).toBe(MIN_COL_WIDTH)
        expect(widths[1]).toBe(200)
        // 单列内容过宽时夹到上限，交给单元格换行
        expect(widths[2]).toBe(MAX_COL_WIDTH)
    })

    it('总宽不足容器宽时按比例摊满容器', () => {
        const widths = distributeWidths([100, 200, 100], 800)
        expect(widths.reduce((sum, width) => sum + width, 0)).toBe(800)
        // 比例保持：最宽列仍是最窄列的两倍
        expect(widths[1] / widths[0]).toBeCloseTo(2, 1)
    })

    it('总宽超过容器宽时保持原宽（交给外层容器横向滚动，不压扁各列）', () => {
        const widths = distributeWidths([400, 500, 300], 600)
        expect(widths).toEqual([360, 360, 300])
    })

    it('容器宽不可用（<= 0）时只做下限夹取', () => {
        expect(distributeWidths([20, 30], 0)).toEqual([MIN_COL_WIDTH, MIN_COL_WIDTH])
    })
})

describe('resizeColumnWidths 拖拽列宽换算', () => {
    it('中间列右拖：本列变宽、右邻等量变窄，总宽不变', () => {
        const next = resizeColumnWidths([100, 200, 150], 0, 40, 450)
        expect(next).toEqual([140, 160, 150])
    })

    it('中间列拖到下限时停止，两侧都不低于最小列宽', () => {
        const next = resizeColumnWidths([100, 60, 150], 0, 200, 310)
        expect(next[0]).toBe(112)
        expect(next[1]).toBe(MIN_COL_WIDTH)
    })

    it('末列右拖：总宽变大（超出容器触发横向滚动）', () => {
        const next = resizeColumnWidths([100, 200], 1, 120, 300)
        expect(next).toEqual([100, 320])
        expect(next[0] + next[1]).toBeGreaterThan(300)
    })

    it('末列左拖：最多缩到刚好铺满容器，不留白', () => {
        const next = resizeColumnWidths([100, 400], 1, -500, 300)
        expect(next[1]).toBe(200)
        expect(next[0] + next[1]).toBe(300)
    })

    it('末列已溢出时可一路缩回到刚好铺满容器（不越过）', () => {
        const next = resizeColumnWidths([MIN_COL_WIDTH, 600], 1, -10_000, 200)
        expect(next[0] + next[1]).toBe(200)
    })

    it('末列缩到下限仍铺不满时以最小列宽为界', () => {
        const next = resizeColumnWidths([MIN_COL_WIDTH, 60], 1, -10_000, 50)
        expect(next[1]).toBe(MIN_COL_WIDTH)
    })

    it('越界下标或零位移返回原宽副本（不修改入参）', () => {
        const widths = [100, 200]
        expect(resizeColumnWidths(widths, 5, 30, 300)).toEqual(widths)
        expect(resizeColumnWidths(widths, 0, 0, 300)).toEqual(widths)
        expect(widths).toEqual([100, 200])
    })
})

describe('compareCellText 单元格排序比较', () => {
    it('数值列按数值大小比较（字符串比较会得到相反结果）', () => {
        expect(compareCellText('2', '10', 1)).toBeLessThan(0)
        expect(compareCellText('2', '10', -1)).toBeGreaterThan(0)
    })

    it('容忍千分位逗号与结尾百分号', () => {
        expect(compareCellText('1,234', '999', 1)).toBeGreaterThan(0)
        expect(compareCellText('12.5%', '8%', 1)).toBeGreaterThan(0)
    })

    it('非数字按本地化字符串比较（数字串按数值序）', () => {
        expect(compareCellText('a2', 'a10', 1)).toBeLessThan(0)
        expect(compareCellText('2026-09-01', '2026-09-29', 1)).toBeLessThan(0)
    })

    it('空值恒排最后（升序降序都不被顶到最前）', () => {
        expect(compareCellText('', '1', 1)).toBeGreaterThan(0)
        expect(compareCellText('', '1', -1)).toBeGreaterThan(0)
        expect(compareCellText('1', '', -1)).toBeLessThan(0)
    })

    it('两侧相同返回 0（交由调用方回落到原始行序）', () => {
        expect(compareCellText('同值', '同值', 1)).toBe(0)
        expect(compareCellText('', '', -1)).toBe(0)
    })
})

describe('nextSortState 排序状态循环', () => {
    it('新列点击为升序，同列循环升序 → 降序 → 无序', () => {
        const asc = nextSortState(null, 1)
        expect(asc).toEqual({ col: 1, dir: 1 })
        const desc = nextSortState(asc, 1)
        expect(desc).toEqual({ col: 1, dir: -1 })
        expect(nextSortState(desc, 1)).toBeNull()
    })

    it('换列点击重置为该列升序', () => {
        expect(nextSortState({ col: 0, dir: -1 }, 2)).toEqual({ col: 2, dir: 1 })
    })
})
