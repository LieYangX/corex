import { describe, expect, it } from 'vitest'
import { getSegmentedIndicatorGeometry } from '../src/renderer/src/utils/segmented-motion'

describe('分段控件滑块几何位置', () => {
    it('根据容器和选中项的视口矩形计算相对位置与尺寸', () => {
        expect(
            getSegmentedIndicatorGeometry(
                { left: 100, top: 40 },
                { left: 148, top: 44, width: 96, height: 28 }
            )
        ).toEqual({
            x: 48,
            y: 4,
            width: 96,
            height: 28
        })
    })
})
