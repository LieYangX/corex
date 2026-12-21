/**
 * 编辑器窗格树 - 布局树算法（纯函数，零 Vue / DOM 依赖）
 *
 * 拆分编辑器（拖动标签到窗格边缘拆分、跨窗格移动、关闭标签后合并）的树结构与操作，
 * 独立成纯函数模块便于单测（tests/editor-pane-tree.test.ts）。
 *
 * 不变式（所有导出函数共同维护，破坏会直接导致按路径索引的编辑器实例表错乱）：
 * 1. 根节点永远存在：prune 返回 null 时由调用方兜底 createPane()
 * 2. 拆分节点 children 恒 >= 2；sizes 与 children 等长、和为 1（渲染为 flex-grow）
 * 3. 同一文件路径全局最多出现在一个窗格
 * 4. 同向嵌套必须展开（row 下不出现 row 子节点，column 同理），避免多层分隔条语义不清
 */
import { remapPath } from '../../utils/file-util'
import type {
    EditorNode,
    EditorPane,
    EditorSplit,
    PaneEdge,
    SerializedNode,
    SplitEdge
} from './types'

/** 会话恢复：单个窗格尺寸比例下限 / 上限（超出视为跨窗口失效，该层重置均分） */
const MIN_PANE_RATIO = 0.15
const MAX_PANE_RATIO = 0.85
/** 会话恢复：窗格数量与嵌套深度上限（防异常数据把界面切成碎片） */
const MAX_RESTORE_PANES = 8
const MAX_RESTORE_DEPTH = 3

/** 节点 id 自增种子（仅会话内唯一，不持久化） */
let idSeed = 0

/**
 * 生成节点 id
 *
 * @param prefix 前缀（pane / split）
 * @returns 唯一 id
 */
function nextId(prefix: string): string {
    idSeed += 1
    return `${prefix}-${idSeed}`
}

/**
 * 创建窗格节点（active 缺省取首个路径，空窗格为 null）
 *
 * @param paths 窗格内标签路径（缺省空窗格）
 * @param active 激活标签路径（缺省取首个路径）
 * @returns 新窗格
 */
export function createPane(paths: string[] = [], active?: string | null): EditorPane {
    const list = [...paths]
    return {
        id: nextId('pane'),
        type: 'pane',
        paths: list,
        active: active === undefined ? (list[0] ?? null) : active
    }
}

/**
 * 深度优先列出全部窗格（顺序即渲染顺序：左到右、上到下）
 *
 * @param root 布局树根
 * @returns 窗格列表
 */
export function listPanes(root: EditorNode): EditorPane[] {
    const result: EditorPane[] = []
    const walk = (node: EditorNode): void => {
        if (node.type === 'pane') {
            result.push(node)
            return
        }
        node.children.forEach(walk)
    }
    walk(root)
    return result
}

/**
 * 按 id 查找窗格
 *
 * @param root 布局树根
 * @param paneId 窗格 id
 * @returns 窗格或 null
 */
export function findPane(root: EditorNode, paneId: string): EditorPane | null {
    const hit = locate(root, paneId)
    return hit && hit.node.type === 'pane' ? hit.node : null
}

/**
 * 按文件路径查找所在窗格（路径全局唯一，最多命中一个）
 *
 * @param root 布局树根
 * @param path 文件路径
 * @returns 窗格或 null
 */
export function findPaneByPath(root: EditorNode, path: string): EditorPane | null {
    return listPanes(root).find((pane) => pane.paths.includes(path)) ?? null
}

/** 节点定位结果（父容器为空表示该节点即根） */
export interface NodeLocation {
    /** 父拆分节点（根节点为 null） */
    parent: EditorSplit | null
    /** 在父节点 children 中的下标（根节点为 0） */
    index: number
    /** 命中的节点本身 */
    node: EditorNode
}

/**
 * 定位节点及其父容器 / 下标
 *
 * @param root 布局树根
 * @param nodeId 目标节点 id
 * @returns 定位结果或 null
 */
export function locate(root: EditorNode, nodeId: string): NodeLocation | null {
    if (root.id === nodeId) {
        return { parent: null, index: 0, node: root }
    }
    if (root.type !== 'split') return null
    for (let i = 0; i < root.children.length; i++) {
        const child = root.children[i]
        if (child.id === nodeId) {
            return { parent: root, index: i, node: child }
        }
        const hit = locate(child, nodeId)
        if (hit) return hit
    }
    return null
}

/**
 * 拆分：在目标窗格指定边缘插入含新标签的窗格
 *
 * 目标窗格的父节点方向与拆分方向一致时作为**兄弟插入**（分走目标窗格一半尺寸），
 * 不新增嵌套层——否则反复向右拖动会产生一层层 row 套 row 的深层树。
 *
 * @param root 布局树根
 * @param targetPaneId 目标窗格 id
 * @param edge 拆分方向（left / right / top / bottom）
 * @param paths 新窗格的标签路径
 * @returns 新根与新窗格 id（目标不存在时返回 null）
 */
export function splitPane(
    root: EditorNode,
    targetPaneId: string,
    edge: SplitEdge,
    paths: string[]
): { root: EditorNode; paneId: string } | null {
    const loc = locate(root, targetPaneId)
    if (!loc || loc.node.type !== 'pane') return null
    const direction = edge === 'left' || edge === 'right' ? 'row' : 'column'
    const before = edge === 'left' || edge === 'top'
    const newPane = createPane(paths)
    if (loc.parent && loc.parent.direction === direction) {
        const at = before ? loc.index : loc.index + 1
        const half = (loc.parent.sizes[loc.index] ?? 1 / loc.parent.children.length) / 2
        loc.parent.sizes[loc.index] = half
        loc.parent.sizes.splice(at, 0, half)
        loc.parent.children.splice(at, 0, newPane)
        return { root, paneId: newPane.id }
    }
    const children = before ? [newPane, loc.node] : [loc.node, newPane]
    const split: EditorSplit = {
        id: nextId('split'),
        type: 'split',
        direction,
        children,
        sizes: [0.5, 0.5]
    }
    if (loc.parent) {
        loc.parent.children[loc.index] = split
    } else {
        root = split
    }
    return { root, paneId: newPane.id }
}

/**
 * 从指定窗格移除路径（不改结构，空窗格由 prune 收尾）
 *
 * 移除的是当前激活标签时，激活相邻标签（优先右邻、末位回退左邻，与关闭标签行为一致）。
 *
 * @param root 布局树根
 * @param paneId 窗格 id
 * @param path 标签路径
 */
export function removePathFromPane(root: EditorNode, paneId: string, path: string): void {
    const pane = findPane(root, paneId)
    if (!pane) return
    const index = pane.paths.indexOf(path)
    if (index === -1) return
    pane.paths.splice(index, 1)
    if (pane.active === path) {
        pane.active = pane.paths[Math.min(index, pane.paths.length - 1)] ?? null
    }
}

/**
 * 插入路径到窗格（已存在时跳过，保证路径唯一）
 *
 * @param root 布局树根
 * @param paneId 窗格 id
 * @param path 标签路径
 * @param beforePath 插入锚点（插到该标签之前；缺省或未命中时追加末尾）
 */
export function insertPathIntoPane(
    root: EditorNode,
    paneId: string,
    path: string,
    beforePath: string | null = null
): void {
    const pane = findPane(root, paneId)
    if (!pane || pane.paths.includes(path)) return
    const at = beforePath ? pane.paths.indexOf(beforePath) : -1
    if (at >= 0) {
        pane.paths.splice(at, 0, path)
    } else {
        pane.paths.push(path)
    }
}

/**
 * 设置窗格激活标签（路径不在窗格内时忽略）
 *
 * @param root 布局树根
 * @param paneId 窗格 id
 * @param path 激活标签路径（null 表示置空）
 */
export function setPaneActive(root: EditorNode, paneId: string, path: string | null): void {
    const pane = findPane(root, paneId)
    if (!pane) return
    if (path !== null && !pane.paths.includes(path)) return
    pane.active = path
}

/**
 * 规范化布局树：丢弃空窗格 → 单子节点提升 → 同向展开 → 尺寸归一
 *
 * 必须先提升再展开：`row[A, column[row[C]]]` 中 column 只剩一个子节点时提升为
 * `row[A, row[C]]`，才能被同向展开收成 `row[A, C]`。
 *
 * @param root 布局树根
 * @returns 规范化后的根（整棵树为空时返回 null，由调用方兜底 createPane）
 */
export function prune(root: EditorNode): EditorNode | null {
    if (root.type === 'pane') {
        return root.paths.length ? root : null
    }
    const kept: EditorNode[] = []
    const keptSizes: number[] = []
    root.children.forEach((child, index) => {
        const next = prune(child)
        if (!next) return
        kept.push(next)
        keptSizes.push(root.sizes[index] ?? 1 / root.children.length)
    })
    if (!kept.length) return null
    if (kept.length === 1) return kept[0]
    const children: EditorNode[] = []
    const sizes: number[] = []
    kept.forEach((child, index) => {
        const size = keptSizes[index]
        if (child.type === 'split' && child.direction === root.direction) {
            child.children.forEach((grandChild, grandIndex) => {
                children.push(grandChild)
                sizes.push(size * (child.sizes[grandIndex] ?? 1 / child.children.length))
            })
        } else {
            children.push(child)
            sizes.push(size)
        }
    })
    root.children = children
    root.sizes = normalizeSizes(sizes)
    return root
}

/**
 * 调整相邻两个子项的尺寸比例（就地修改这两项，两项之和守恒）
 *
 * 调用方须传入**拖拽起始尺寸的副本**（每次 mousemove 都从起始值重算，
 * 不能在上一次结果上累加）。像素下限换算成比例下限，避免窗格被拖到不可用宽度；
 * 容器过小时下限取两项之和的一半（两侧均分，不锁死）。
 *
 * @param sizes 尺寸比例数组（就地修改 index 与 index + 1 两项）
 * @param index 分隔条前一项的下标
 * @param delta 相对拖拽起点的比例增量
 * @param totalPx 容器在拆分方向上的像素尺寸
 * @param minPx 单侧最小像素
 */
export function resizeAdjacent(
    sizes: number[],
    index: number,
    delta: number,
    totalPx: number,
    minPx: number
): void {
    const start = sizes[index]
    const total = start + (sizes[index + 1] ?? 0)
    if (!Number.isFinite(total) || total <= 0 || totalPx <= 0) return
    const minRatio = Math.min(minPx / totalPx, total / 2)
    const next = Math.min(total - minRatio, Math.max(minRatio, start + delta))
    sizes[index] = next
    sizes[index + 1] = total - next
}

/**
 * 尺寸比例归一化（非法值按 1 处理，全零时均分）
 *
 * @param sizes 原始比例
 * @returns 和为 1 的比例数组
 */
export function normalizeSizes(sizes: number[]): number[] {
    if (!sizes.length) return []
    const safe = sizes.map((size) => (Number.isFinite(size) && size > 0 ? size : 1))
    const total = safe.reduce((sum, size) => sum + size, 0)
    if (total <= 0) return safe.map(() => 1 / safe.length)
    return safe.map((size) => size / total)
}

/**
 * 移动标签到目标窗格（跨窗格拖动 / 拆分落点统一入口）
 *
 * 三种情形：目标窗格已含该路径（仅激活，保证路径唯一）、四边落点（拆分出新窗格）、
 * 中心落点（并入目标窗格，可按锚点插入）。结束时统一 prune 收掉空窗格。
 *
 * @param root 布局树根
 * @param path 移动的标签路径
 * @param fromPaneId 源窗格 id
 * @param toPaneId 目标窗格 id
 * @param edge 落点（四边拆分 / center 并入）
 * @param beforePath 并入时的插入锚点（null 追加末尾）
 * @returns 移动后的新根
 */
export function moveTab(
    root: EditorNode,
    path: string,
    fromPaneId: string,
    toPaneId: string,
    edge: PaneEdge,
    beforePath: string | null = null
): EditorNode {
    const target = findPane(root, toPaneId)
    if (!target) return root
    if (edge !== 'center') {
        // 四边落点：拆出新窗格。同窗格内拖到边缘（多标签时）同样是拆分意图，
        // 不能走「目标已含该路径」的短路分支；单标签时拆分后源窗格立即清空会被
        // prune 合并回去（闪烁且无变化），直接视为无效（路径不在窗格内属异常数据，同样不处理）
        if (fromPaneId === toPaneId && (target.paths.length <= 1 || !target.paths.includes(path))) {
            return root
        }
        const result = splitPane(root, toPaneId, edge, [path])
        if (!result) return root
        root = result.root
        // 源窗格即目标窗格时，从拆分后的原窗格节点移除该标签（id 不变）
        removePathFromPane(root, fromPaneId, path)
        return prune(root) ?? createPane([])
    }
    if (target.paths.includes(path)) {
        if (fromPaneId !== toPaneId) {
            removePathFromPane(root, fromPaneId, path)
        }
        setPaneActive(root, toPaneId, path)
        return prune(root) ?? createPane([])
    }
    if (fromPaneId !== toPaneId) {
        removePathFromPane(root, fromPaneId, path)
    }
    insertPathIntoPane(root, toPaneId, path, beforePath)
    setPaneActive(root, toPaneId, path)
    return prune(root) ?? createPane([])
}

/**
 * 从整棵树移除路径（关闭标签用，含空窗格合并）
 *
 * @param root 布局树根
 * @param path 标签路径
 * @returns 移除后的新根
 */
export function removePathEverywhere(root: EditorNode, path: string): EditorNode {
    const pane = findPaneByPath(root, path)
    if (pane) {
        removePathFromPane(root, pane.id, path)
    }
    return prune(root) ?? createPane([])
}

/**
 * 路径重映射（重命名 / 临时文件另存为后同步窗格内引用）
 *
 * @param root 布局树根
 * @param oldPath 旧路径
 * @param newPath 新路径
 */
export function remapPaths(root: EditorNode, oldPath: string, newPath: string): void {
    listPanes(root).forEach((pane) => {
        pane.paths = pane.paths.map((path) => remapPath(path, oldPath, newPath))
        if (pane.active) {
            pane.active = remapPath(pane.active, oldPath, newPath)
        }
    })
}

/**
 * 序列化布局树（不含 id；可过滤不持久化的路径如临时文件）
 *
 * @param root 布局树根
 * @param keep 路径保留判定（缺省全部保留）
 * @returns 可 JSON 化的布局快照
 */
export function serialize(
    root: EditorNode,
    keep: (path: string) => boolean = () => true
): SerializedNode {
    if (root.type === 'pane') {
        const paths = root.paths.filter(keep)
        const active = root.active && paths.includes(root.active) ? root.active : (paths[0] ?? null)
        return { t: 'p', paths, active }
    }
    return {
        t: 's',
        dir: root.direction,
        sizes: [...root.sizes],
        c: root.children.map((child) => serialize(child, keep))
    }
}

/**
 * 反序列化布局快照（结构 / 尺寸 / 路径全部校验，异常直接回退单窗格）
 *
 * 过滤规则：无效路径（文件已删除）与重复路径（唯一性不变式）剔除；
 * 单个窗格被过滤空则整棵分支丢弃；尺寸越界（跨窗口失效）该层重置均分。
 *
 * @param raw 持久化快照（未知类型，需校验）
 * @param isValidPath 路径有效性判定（如文件是否仍在磁盘上）
 * @returns 布局树根（数据非法 / 无有效标签时返回 null）
 */
export function deserialize(
    raw: unknown,
    isValidPath: (path: string) => boolean
): EditorNode | null {
    const seen = new Set<string>()
    const accept = (path: string): boolean => {
        if (seen.has(path) || !isValidPath(path)) return false
        seen.add(path)
        return true
    }
    const node = readNode(raw, accept, 1)
    if (!node) return null
    const normalized = prune(node)
    if (!normalized || listPanes(normalized).length > MAX_RESTORE_PANES) return null
    return normalized
}

/**
 * 递归解析单个节点（结构校验 + 深度上限 + 单子节点折叠）
 *
 * @param raw 持久化节点
 * @param accept 路径接收判定（含唯一性与有效性）
 * @param depth 当前深度（根为 1）
 * @returns 解析出的节点（非法 / 无有效标签时返回 null）
 */
function readNode(
    raw: unknown,
    accept: (path: string) => boolean,
    depth: number
): EditorNode | null {
    if (!raw || typeof raw !== 'object') return null
    const node = raw as Record<string, unknown>
    if (node.t === 'p') {
        const paths = Array.isArray(node.paths)
            ? node.paths.filter((path): path is string => typeof path === 'string' && accept(path))
            : []
        if (!paths.length) return null
        const active =
            typeof node.active === 'string' && paths.includes(node.active) ? node.active : paths[0]
        return { id: nextId('pane'), type: 'pane', paths, active }
    }
    if (node.t !== 's' || depth >= MAX_RESTORE_DEPTH || !Array.isArray(node.c)) return null
    const children: EditorNode[] = []
    for (const child of node.c) {
        const parsed = readNode(child, accept, depth + 1)
        if (parsed) children.push(parsed)
    }
    if (!children.length) return null
    if (children.length === 1) return children[0]
    const rawSizes = Array.isArray(node.sizes) ? node.sizes : []
    const usable =
        rawSizes.length === children.length &&
        rawSizes.every(
            (size) =>
                typeof size === 'number' &&
                Number.isFinite(size) &&
                size >= MIN_PANE_RATIO &&
                size <= MAX_PANE_RATIO
        )
    return {
        id: nextId('split'),
        type: 'split',
        direction: node.dir === 'column' ? 'column' : 'row',
        children,
        sizes: usable
            ? normalizeSizes(rawSizes as number[])
            : children.map(() => 1 / children.length)
    }
}
