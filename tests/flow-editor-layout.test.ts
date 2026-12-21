/**
 * 流程编辑器「自动执行动作」双列布局回归
 *
 * 曾出现：绑定参数摘要里的模板变量串很长（nowrap），
 * 网格列用 1fr（最小值取 min-content）时右列被撑到 2303px，整块面板横向溢出。
 * 这里锁住三处收紧：列宽 minmax(0, 1fr)、卡片 min-width: 0、参数 chip min-width: 0。
 *
 * @author xiangwei
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/** 读取渲染层源码文件内容 */
function readSource(relative: string): string {
    return readFileSync(join(process.cwd(), relative), 'utf8')
}

describe('流程编辑器动作双列布局', () => {
    it('事件网格两列都用 minmax(0, 1fr)，不被长参数撑破', () => {
        const css = readSource('src/renderer/src/views/FlowEditorView.vue')
        expect(css).toContain('grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);')
        // 1fr 作为网格列最小值时会退化到 min-content，禁止回退成该写法
        expect(css).not.toMatch(/\.events-grid\s*\{[^}]*grid-template-columns:\s*1fr 1fr;/)
    })

    it('事件卡片与参数 chip 允许收缩，省略号才能生效', () => {
        const source = readSource('src/renderer/src/components/flow/EventBlock.vue')
        expect(source).toMatch(/\.event-block\s*\{[^}]*min-width:\s*0;/)
        expect(source).toMatch(/\.binding-param\s*\{[^}]*min-width:\s*0;/)
    })
})
