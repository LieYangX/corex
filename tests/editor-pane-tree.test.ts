/**
 * 编辑器窗格树算法测试
 *
 * 覆盖：四向拆分、同向插入优化、同向展开、单子节点提升、关闭标签后合并、
 * 根兜底、激活标签维护、尺寸归一与回夹、序列化往返、非法输入回退。
 */
import { describe, expect, it } from 'vitest'
import {
    createPane,
    deserialize,
    findPaneByPath,
    insertPathIntoPane,
    listPanes,
    moveTab,
    normalizeSizes,
    prune,
    remapPaths,
    removePathEverywhere,
    removePathFromPane,
    serialize,
    setPaneActive,
    splitPane
} from '../src/renderer/src/views/file-view/editor-pane-tree'
import type { EditorNode, EditorPane, EditorSplit } from '../src/renderer/src/views/file-view/types'

/**
 * 取各窗格标签布局（按渲染顺序），便于断言树结构
 *
 * @param root 布局树根
 * @returns 各窗格标签路径数组
 */
function panePaths(root: EditorNode): string[][] {
    return listPanes(root).map((pane) => pane.paths)
}

/**
 * 手工构造拆分节点（绕过 splitPane 的同向优化，用于构造待规范化的树）
 *
 * @param id 节点 id
 * @param direction 方向
 * @param children 子节点
 * @param sizes 尺寸比例
 * @returns 拆分节点
 */
function split(
    id: string,
    direction: 'row' | 'column',
    children: EditorNode[],
    sizes?: number[]
): EditorSplit {
    return {
        id,
        type: 'split',
        direction,
        children,
        sizes: sizes ?? children.map(() => 1 / children.length)
    }
}

/**
 * 手工构造窗格节点
 *
 * @param id 节点 id
 * @param paths 标签路径
 * @returns 窗格节点
 */
function pane(id: string, paths: string[]): EditorPane {
    return { id, type: 'pane', paths, active: paths[0] ?? null }
}

describe('拆分方向', () => {
    it('向右拆分：新窗格在目标右侧，父为 row', () => {
        const root = createPane(['a'])
        const result = splitPane(root, root.id, 'right', ['b'])
        expect(result).not.toBeNull()
        const node = result?.root as EditorSplit
        expect(node.type).toBe('split')
        expect(node.direction).toBe('row')
        expect(panePaths(node)).toEqual([['a'], ['b']])
        expect(node.sizes).toEqual([0.5, 0.5])
    })

    it('向左拆分：新窗格在目标左侧', () => {
        const root = createPane(['a'])
        const node = splitPane(root, root.id, 'left', ['b'])?.root as EditorSplit
        expect(panePaths(node)).toEqual([['b'], ['a']])
    })

    it('向下拆分：父为 column，新窗格在下', () => {
        const root = createPane(['a'])
        const node = splitPane(root, root.id, 'bottom', ['b'])?.root as EditorSplit
        expect(node.direction).toBe('column')
        expect(panePaths(node)).toEqual([['a'], ['b']])
    })

    it('向上拆分：新窗格在上', () => {
        const root = createPane(['a'])
        const node = splitPane(root, root.id, 'top', ['b'])?.root as EditorSplit
        expect(node.direction).toBe('column')
        expect(panePaths(node)).toEqual([['b'], ['a']])
    })

    it('拆分目标不存在时返回 null', () => {
        const root = createPane(['a'])
        expect(splitPane(root, 'not-exist', 'right', ['b'])).toBeNull()
    })
})

describe('同向插入与异向嵌套', () => {
    it('连续向右拆分：兄弟插入且尺寸对半分', () => {
        const root = createPane(['a'])
        const step1 = splitPane(root, root.id, 'right', ['b'])
        const step2 = splitPane(step1!.root, step1!.paneId, 'right', ['c'])
        const node = step2!.root as EditorSplit
        expect(node.type).toBe('split')
        expect(node.children).toHaveLength(3)
        expect(panePaths(node)).toEqual([['a'], ['b'], ['c']])
        expect(node.sizes.map((size) => Math.round(size * 100) / 100)).toEqual([0.5, 0.25, 0.25])
    })

    it('异向拆分：向下拆分在右侧窗格内产生嵌套 column', () => {
        const root = createPane(['a'])
        const step1 = splitPane(root, root.id, 'right', ['b'])
        const step2 = splitPane(step1!.root, step1!.paneId, 'bottom', ['c'])
        const node = step2!.root as EditorSplit
        expect(node.direction).toBe('row')
        expect(node.children).toHaveLength(2)
        expect((node.children[1] as EditorSplit).direction).toBe('column')
        expect(panePaths(node)).toEqual([['a'], ['b'], ['c']])
    })
})

describe('prune 规范化', () => {
    it('同向展开：row 下的 row 子节点摊平到一层，尺寸按比例分摊', () => {
        const root = split('s1', 'row', [
            pane('p1', ['a']),
            split('s2', 'row', [pane('p2', ['b']), pane('p3', ['c'])], [0.5, 0.5])
        ])
        const result = prune(root) as EditorSplit
        expect(result.type).toBe('split')
        expect(result.children).toHaveLength(3)
        expect(panePaths(result)).toEqual([['a'], ['b'], ['c']])
        expect(result.sizes.map((size) => Math.round(size * 100) / 100)).toEqual([0.5, 0.25, 0.25])
    })

    it('单子节点提升：父节点只剩一个子节点时用子节点替换父', () => {
        const root = split('s1', 'row', [
            pane('p1', ['a']),
            split('s2', 'column', [pane('p2', ['b'])], [1])
        ])
        const result = prune(root) as EditorSplit
        expect(result.children).toHaveLength(2)
        expect(result.children[1].type).toBe('pane')
        expect(panePaths(result)).toEqual([['a'], ['b']])
    })

    it('先提升再展开：column[row[C]] 先提升为 row[C] 再摊平', () => {
        const root = split('s1', 'row', [
            pane('p1', ['a']),
            split('s2', 'column', [split('s3', 'row', [pane('p2', ['b']), pane('p3', ['c'])])])
        ])
        const result = prune(root) as EditorSplit
        expect(result.direction).toBe('row')
        expect(result.children).toHaveLength(3)
        expect(panePaths(result)).toEqual([['a'], ['b'], ['c']])
    })

    it('丢弃空窗格；整棵树为空时返回 null', () => {
        const root = split('s1', 'row', [pane('p1', []), pane('p2', [])])
        expect(prune(root)).toBeNull()
        expect(prune(createPane([]))).toBeNull()
    })

    it('单窗格树原样返回', () => {
        const root = createPane(['a'])
        expect(prune(root)).toBe(root)
    })
})

describe('关闭标签与激活维护', () => {
    it('移除激活标签：激活右邻，末位回退左邻', () => {
        const root = createPane(['a', 'b', 'c'], 'b')
        removePathFromPane(root, root.id, 'b')
        expect(root.paths).toEqual(['a', 'c'])
        expect(root.active).toBe('c')
        removePathFromPane(root, root.id, 'c')
        expect(root.paths).toEqual(['a'])
        expect(root.active).toBe('a')
    })

    it('移除非激活标签不影响 active', () => {
        const root = createPane(['a', 'b'], 'b')
        removePathFromPane(root, root.id, 'a')
        expect(root.active).toBe('b')
    })

    it('关闭标签后窗格清空则合并回单窗格', () => {
        const root = createPane(['a'])
        const tree = splitPane(root, root.id, 'right', ['b'])!.root
        const after = removePathEverywhere(tree, 'b')
        expect(after.type).toBe('pane')
        expect(panePaths(after)).toEqual([['a']])
    })

    it('关闭最后一个标签：保留空窗格（根永远存在）', () => {
        const after = removePathEverywhere(createPane(['a']), 'a')
        expect(listPanes(after)).toHaveLength(1)
        expect((after as EditorPane).paths).toEqual([])
        expect((after as EditorPane).active).toBeNull()
    })

    it('三段拆分中关闭中间窗格：相邻节点补齐尺寸', () => {
        const root = createPane(['a'])
        const step1 = splitPane(root, root.id, 'right', ['b'])
        const step2 = splitPane(step1!.root, step1!.paneId, 'right', ['c'])!
        const after = removePathEverywhere(step2.root, 'b')
        const node = after as EditorSplit
        expect(panePaths(node)).toEqual([['a'], ['c']])
        expect(node.sizes.reduce((sum, size) => sum + size, 0)).toBeCloseTo(1, 6)
    })
})

describe('路径唯一与查询', () => {
    it('insertPathIntoPane：已存在时跳过（路径唯一）', () => {
        const root = createPane(['a'])
        insertPathIntoPane(root, root.id, 'a')
        expect(root.paths).toEqual(['a'])
    })

    it('insertPathIntoPane：按锚点插入，未命中追加末尾', () => {
        const root = createPane(['a', 'c'])
        insertPathIntoPane(root, root.id, 'b', 'c')
        expect(root.paths).toEqual(['a', 'b', 'c'])
        insertPathIntoPane(root, root.id, 'd', 'not-exist')
        expect(root.paths).toEqual(['a', 'b', 'c', 'd'])
    })

    it('findPaneByPath 与 setPaneActive（越界忽略）', () => {
        const root = createPane(['a'])
        const tree = splitPane(root, root.id, 'right', ['b'])!.root
        expect(findPaneByPath(tree, 'b')).not.toBeNull()
        expect(findPaneByPath(tree, 'z')).toBeNull()
        const target = findPaneByPath(tree, 'b')!
        setPaneActive(tree, target.id, 'z')
        expect(target.active).toBe('b')
        setPaneActive(tree, target.id, null)
        expect(target.active).toBeNull()
    })
})

describe('moveTab', () => {
    it('center 并入：从源窗格移除并激活于目标窗格', () => {
        const root = createPane(['a'])
        const step1 = splitPane(root, root.id, 'right', ['b'])
        const after = moveTab(step1!.root, 'a', root.id, step1!.paneId, 'center')
        expect(panePaths(after)).toEqual([['b', 'a']])
        expect(findPaneByPath(after, 'a')?.active).toBe('a')
    })

    it('边缘落点：在目标窗格旁拆出新窗格，源窗格空后合并', () => {
        const root = createPane(['a'])
        const step1 = splitPane(root, root.id, 'right', ['b'])
        const target = findPaneByPath(step1!.root, 'b')!.id
        const after = moveTab(step1!.root, 'a', root.id, target, 'bottom')
        expect(panePaths(after)).toEqual([['b'], ['a']])
    })

    it('目标窗格已含该路径：仅激活并去重', () => {
        const root = createPane(['a'])
        const step1 = splitPane(root, root.id, 'right', ['b'])!.root
        const after = moveTab(step1, 'a', findPaneByPath(step1, 'b')!.id, root.id, 'center')
        expect(panePaths(after)).toEqual([['a'], ['b']])
    })

    it('同窗格多标签拖到自身边缘：拆分出新窗格', () => {
        const pane = createPane(['a', 'b'])
        const after = moveTab(pane, 'a', pane.id, pane.id, 'right')
        expect(panePaths(after)).toEqual([['b'], ['a']])
        expect(findPaneByPath(after, 'a')?.active).toBe('a')
    })

    it('同窗格单标签拖到自身边缘：无变化（拆分后会被合并回去）', () => {
        const root = createPane(['a'])
        const tree = splitPane(root, root.id, 'right', ['b'])!.root
        const paneId = findPaneByPath(tree, 'b')!.id
        const after = moveTab(tree, 'b', paneId, paneId, 'left')
        expect(panePaths(after)).toEqual([['a'], ['b']])
    })
})

describe('尺寸', () => {
    it('归一化：非法值按 1 处理，全零均分', () => {
        expect(normalizeSizes([2, 2])).toEqual([0.5, 0.5])
        expect(normalizeSizes([0, 0])).toEqual([0.5, 0.5])
        expect(normalizeSizes([Number.NaN, 1])).toEqual([0.5, 0.5])
        expect(normalizeSizes([])).toEqual([])
    })
})

describe('序列化与恢复', () => {
    it('往返：结构与尺寸保持', () => {
        const root = createPane(['a'])
        const step1 = splitPane(root, root.id, 'right', ['b'])!
        const tree = splitPane(step1.root, step1.paneId, 'bottom', ['c'])!.root
        const back = deserialize(serialize(tree), () => true) as EditorSplit
        expect(panePaths(back)).toEqual([['a'], ['b'], ['c']])
        expect(back.children[1].type).toBe('split')
    })

    it('序列化可过滤路径（临时文件不持久化）', () => {
        const root = createPane(['a', 'tmp'])
        const snap = serialize(root, (path) => path !== 'tmp')
        expect(snap).toEqual({ t: 'p', paths: ['a'], active: 'a' })
    })

    it('恢复：无效路径剔除，全无效返回 null', () => {
        const root = createPane(['a'])
        const tree = splitPane(root, root.id, 'right', ['b'])!.root
        const snap = serialize(tree)
        expect(panePaths(deserialize(snap, (path) => path === 'a') as EditorNode)).toEqual([['a']])
        expect(deserialize(snap, () => false)).toBeNull()
    })

    it('恢复：重复路径只保留首个窗格', () => {
        const snap = {
            t: 's' as const,
            dir: 'row' as const,
            sizes: [0.5, 0.5],
            c: [
                { t: 'p' as const, paths: ['a'], active: 'a' },
                { t: 'p' as const, paths: ['a'], active: 'a' }
            ]
        }
        // 第二个窗格被过滤空 → prune 合并回单窗格
        expect(panePaths(deserialize(snap, () => true) as EditorNode)).toEqual([['a']])
    })

    it('恢复：尺寸越界该层重置均分', () => {
        const snap = {
            t: 's' as const,
            dir: 'row' as const,
            sizes: [0.02, 0.98],
            c: [
                { t: 'p' as const, paths: ['a'], active: 'a' },
                { t: 'p' as const, paths: ['b'], active: 'b' }
            ]
        }
        const node = deserialize(snap, () => true) as EditorSplit
        expect(node.sizes).toEqual([0.5, 0.5])
    })

    it('恢复：非法输入返回 null', () => {
        expect(deserialize(null, () => true)).toBeNull()
        expect(deserialize('oops', () => true)).toBeNull()
        expect(deserialize({ t: 'x' }, () => true)).toBeNull()
        expect(deserialize({ t: 's', dir: 'row', sizes: [1], c: [] }, () => true)).toBeNull()
    })

    it('恢复：窗格数超上限返回 null', () => {
        const children = Array.from({ length: 9 }, (_item, index) => ({
            t: 'p' as const,
            paths: [`f${index}`],
            active: `f${index}`
        }))
        const snap = {
            t: 's' as const,
            dir: 'row' as const,
            sizes: children.map(() => 1 / 9),
            c: children
        }
        expect(deserialize(snap, () => true)).toBeNull()
    })

    it('恢复：深度超限的嵌套分支被丢弃', () => {
        const deep = {
            t: 's' as const,
            dir: 'column' as const,
            sizes: [0.5, 0.5],
            c: [
                {
                    t: 's' as const,
                    dir: 'row' as const,
                    sizes: [0.5, 0.5],
                    c: [
                        {
                            t: 's' as const,
                            dir: 'column' as const,
                            sizes: [0.5, 0.5],
                            c: [
                                { t: 'p' as const, paths: ['x'], active: 'x' },
                                { t: 'p' as const, paths: ['y'], active: 'y' }
                            ]
                        },
                        { t: 'p' as const, paths: ['z'], active: 'z' }
                    ]
                },
                { t: 'p' as const, paths: ['w'], active: 'w' }
            ]
        }
        // 深度上限 3：第三层拆分被丢弃 → 该分支只剩 z
        const node = deserialize(deep, () => true) as EditorNode
        expect(panePaths(node)).toEqual([['z'], ['w']])
    })
})

describe('路径重映射', () => {
    it('重命名后窗格内路径与激活标签同步', () => {
        const root = createPane(['C:\\a\\x.md', 'C:\\a\\y.md'], 'C:\\a\\y.md')
        remapPaths(root, 'C:\\a', 'C:\\b')
        expect(root.paths).toEqual(['C:\\b\\x.md', 'C:\\b\\y.md'])
        expect(root.active).toBe('C:\\b\\y.md')
    })

    it('重命名单个文件只替换精确匹配', () => {
        const root = createPane(['C:\\a\\x.md', 'C:\\a\\x.md.bak'])
        remapPaths(root, 'C:\\a\\x.md', 'C:\\a\\z.md')
        expect(root.paths).toEqual(['C:\\a\\z.md', 'C:\\a\\x.md.bak'])
    })
})
