/**
 * 浏览器页面快照纯函数测试
 *
 * 覆盖：元素紧凑渲染（值 / 占位 / 禁用标记、上限截断）、文本首尾截取。
 */

import { describe, expect, it } from 'vitest'
import { compactElements, summarizeText, type SnapshotElement } from '../src/main/browser/snapshot'

/**
 * 构造元素
 *
 * @param ref 编号
 * @param role 角色
 * @param name 名称
 * @param extra 附加字段
 * @returns 元素
 */
function el(
    ref: string,
    role: string,
    name: string,
    extra: Partial<SnapshotElement> = {}
): SnapshotElement {
    return { ref, role, name, ...extra }
}

describe('compactElements', () => {
    it('渲染编号元素行并附加值与禁用标记', () => {
        const text = compactElements([
            el('e1', 'button', '登录'),
            el('e2', 'textbox', '用户名', { value: 'tom', placeholder: '请输入' }),
            el('e3', 'button', '提交', { disabled: true })
        ])
        expect(text).toBe(
            'e1|button|登录\ne2|textbox|用户名|值:tom,提示:请输入\ne3|button|提交|禁用'
        )
    })

    it('按上限截断', () => {
        const list = Array.from({ length: 5 }, (_, index) =>
            el(`e${index + 1}`, 'button', `按钮${index}`)
        )
        expect(compactElements(list, 2).split('\n')).toHaveLength(2)
    })
})

describe('summarizeText', () => {
    it('短文本原样返回（压缩多余空行）', () => {
        expect(summarizeText('hello\n\n\nworld', 100)).toBe('hello\nworld')
    })

    it('超长时保留首尾并提示省略字符数', () => {
        const text = 'x'.repeat(200)
        const output = summarizeText(text, 50)
        expect(output).toContain('已省略')
        expect(output.startsWith('x'.repeat(10))).toBe(true)
        expect(output.length).toBeLessThan(200)
    })
})
