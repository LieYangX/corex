import { ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { useFileSelection } from '../src/renderer/src/views/file-view/useFileSelection'
import type { FlatNode } from '../src/renderer/src/views/file-view/types'

const nodes = ['a', 'b', 'c'].map((path) => ({ entry: { path } }) as FlatNode)

function click(modifiers: { ctrlKey?: boolean; shiftKey?: boolean } = {}): MouseEvent {
    return {
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        ...modifiers
    } as unknown as MouseEvent
}

describe('目录选择', () => {
    it('普通点击选中并建立范围锚点，Shift 扩展选区', () => {
        const selection = useFileSelection(ref(null), () => nodes)
        expect(selection.onItemSelect(nodes[0], click())).toBe(false)
        expect([...selection.selectedPaths.value]).toEqual(['a'])
        expect(selection.onItemSelect(nodes[2], click({ shiftKey: true }))).toBe(true)
        expect([...selection.selectedPaths.value]).toEqual(['a', 'b', 'c'])
    })

    it('Ctrl 多选与右键复制目标保持一致，普通点击替换选区', () => {
        const selection = useFileSelection(ref(null), () => nodes)
        selection.onItemSelect(nodes[0], click())
        selection.onItemSelect(nodes[2], click({ ctrlKey: true }))
        expect(selection.resolveMenuPaths(nodes[0])).toEqual(['a', 'c'])
        selection.onItemSelect(nodes[1], click())
        expect([...selection.selectedPaths.value]).toEqual(['b'])
        expect(selection.resolveMenuPaths(nodes[1])).toEqual(['b'])
    })
})
