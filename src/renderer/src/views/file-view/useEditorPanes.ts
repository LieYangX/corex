/**
 * 文件管理视图 - 编辑器窗格管理
 *
 * 拆分编辑器布局树的响应式封装：结构操作（拆分 / 合并 / 跨窗格移动）、分隔条拖拽调整尺寸、
 * 拖拽落点状态机、会话序列化与窗格视图句柄注册。
 * 树算法本身在 editor-pane-tree.ts（纯函数，独立单测）。
 *
 * 全局 activePath 语义 = 当前激活窗格的激活标签（见 currentActivePath），
 * 因此 useFileTabs 的保存 / 关闭 / 查找等既有逻辑无需感知多窗格。
 */
import { computed, ref } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import {
    createPane,
    deserialize,
    findPane,
    findPaneByPath,
    insertPathIntoPane,
    listPanes,
    locate,
    moveTab as moveTabInTree,
    remapPaths,
    removePathEverywhere,
    resizeAdjacent,
    serialize as serializeTree,
    setPaneActive
} from './editor-pane-tree'
import type { EditorNode, EditorPane, EditorSplit, PaneEdge, SerializedNode } from './types'

/** 分隔条拖拽时的单侧最小像素（左右拆分取宽度，上下拆分取高度） */
const MIN_PANE_PX_ROW = 180
const MIN_PANE_PX_COLUMN = 120

/** 拖拽落点（四边拆分 / 中心并入） */
export interface PaneDropTarget {
    /** 落点所在窗格 */
    paneId: string
    /** 落点区域 */
    edge: PaneEdge
    /** 中心落点的插入锚点（null 表示追加末尾） */
    beforePath: string | null
}

/** 窗格拖拽状态（HTML5 DnD 期间，模块内维护） */
export interface PaneDragState {
    /** 正在拖动的标签路径（null = 未拖拽） */
    path: string | null
    /** 标签来源窗格 */
    fromPaneId: string | null
    /** 当前高亮落点（null = 无有效落点） */
    drop: PaneDropTarget | null
}

/** 编辑器窗格管理接口 */
export interface EditorPanesApi {
    /** 布局树根（响应式） */
    layout: Ref<EditorNode>
    /** 当前激活窗格 id */
    activePaneId: Ref<string>
    /** 全部窗格（深度优先，等于渲染顺序） */
    panes: ComputedRef<EditorPane[]>
    /** 当前激活窗格 */
    activePane: ComputedRef<EditorPane | null>
    /** 全局激活标签路径（激活窗格的激活标签） */
    currentActivePath: ComputedRef<string | null>
    /** 分隔条拖拽中 */
    isResizing: Ref<boolean>
    /** 拖拽状态（标签拖动 / 落点高亮） */
    drag: Ref<PaneDragState>

    findPane: (paneId: string) => EditorPane | null
    findPaneByPath: (path: string) => EditorPane | null
    panePaths: (paneId: string) => string[]
    containsPath: (path: string) => boolean
    isActivePane: (paneId: string) => boolean

    addPathToPane: (path: string, paneId?: string) => void
    revealPath: (path: string) => boolean
    activateTab: (paneId: string, path: string) => void
    activatePane: (paneId: string) => void
    moveTab: (
        path: string,
        fromPaneId: string,
        toPaneId: string,
        edge: PaneEdge,
        beforePath?: string | null
    ) => void
    removePath: (path: string) => void
    removePaths: (paths: string[]) => void
    resetToSinglePane: () => void
    cycleInActivePane: (dir: 1 | -1) => void
    remapPath: (oldPath: string, newPath: string) => void

    startResize: (splitId: string, index: number, event: MouseEvent) => void
    cancelResize: () => void

    startDrag: (path: string, fromPaneId: string) => void
    updateDrop: (target: PaneDropTarget | null) => void
    endDrag: () => void

    serialize: (keep?: (path: string) => boolean) => SerializedNode
    restore: (raw: unknown, isValidPath: (path: string) => boolean) => boolean
}

/**
 * 编辑器窗格管理
 *
 * @returns 布局树状态与全部窗格操作
 */
export function useEditorPanes(): EditorPanesApi {
    /** 布局树根（初始为空单窗格） */
    const layout = ref<EditorNode>(createPane([]))
    /** 当前激活窗格 id */
    const activePaneId = ref<string>(layout.value.id)
    /** 分隔条拖拽中（拖拽期间禁用尺寸过渡） */
    const isResizing = ref(false)
    /** 标签拖拽状态 */
    const drag = ref<PaneDragState>({ path: null, fromPaneId: null, drop: null })
    /** 分隔条拖拽清理函数（页面缓存切走 / 卸载时兜底移除 document 监听） */
    let resizeCleanup: (() => void) | null = null

    /** 全部窗格（深度优先 = 渲染顺序） */
    const panes = computed(() => listPanes(layout.value))
    /** 当前激活窗格（激活 id 失效时回退首个窗格） */
    const activePane = computed(
        () => findPane(layout.value, activePaneId.value) ?? panes.value[0] ?? null
    )
    /** 全局激活标签路径 */
    const currentActivePath = computed(() => activePane.value?.active ?? null)

    /**
     * 激活窗格 id 失效（被合并 / 重置）时回退到首个窗格
     */
    function ensureActivePane(): void {
        if (findPane(layout.value, activePaneId.value)) return
        const first = listPanes(layout.value)[0]
        if (first) {
            activePaneId.value = first.id
        }
    }

    /**
     * 按 id 查找窗格
     *
     * @param paneId 窗格 id
     * @returns 窗格或 null
     */
    function findPaneById(paneId: string): EditorPane | null {
        return findPane(layout.value, paneId)
    }

    /**
     * 按文件路径查找所在窗格
     *
     * @param path 文件路径
     * @returns 窗格或 null
     */
    function findPaneOfPath(path: string): EditorPane | null {
        return findPaneByPath(layout.value, path)
    }

    /**
     * 读取窗格内标签路径
     *
     * @param paneId 窗格 id
     * @returns 标签路径数组（窗格不存在时为空数组）
     */
    function panePaths(paneId: string): string[] {
        return findPane(layout.value, paneId)?.paths ?? []
    }

    /**
     * 路径是否已在某个窗格打开
     *
     * @param path 文件路径
     * @returns 是否已打开
     */
    function containsPath(path: string): boolean {
        return findPaneByPath(layout.value, path) !== null
    }

    /**
     * 是否当前激活窗格
     *
     * @param paneId 窗格 id
     * @returns 是否激活
     */
    function isActivePane(paneId: string): boolean {
        return activePaneId.value === paneId
    }

    /**
     * 新标签加入指定窗格，选中标签但不切换活动窗格。
     *
     * @param path 文件路径
     * @param paneId 发起操作的窗格，未指定或已关闭时回到当前窗格
     */
    function addPathToPane(path: string, paneId?: string): void {
        const pane = (paneId ? findPane(layout.value, paneId) : null) ?? activePane.value
        if (!pane) return
        insertPathIntoPane(layout.value, pane.id, path)
        pane.active = path
    }

    /**
     * 激活指定路径：定位其所在窗格并选中该标签
     *
     * @param path 文件路径
     * @returns 是否命中（路径未打开时返回 false）
     */
    function revealPath(path: string): boolean {
        const pane = findPaneByPath(layout.value, path)
        if (!pane) return false
        activePaneId.value = pane.id
        pane.active = path
        return true
    }

    /**
     * 激活窗格内标签（点击标签栏）
     *
     * @param paneId 窗格 id
     * @param path 标签路径
     */
    function activateTab(paneId: string, path: string): void {
        setPaneActive(layout.value, paneId, path)
        activePaneId.value = paneId
    }

    /**
     * 激活窗格（点击非激活窗格区域时调用）
     *
     * @param paneId 窗格 id
     */
    function activatePane(paneId: string): void {
        if (findPane(layout.value, paneId)) {
            activePaneId.value = paneId
        }
    }

    /**
     * 移动标签到目标窗格（拖拽落点统一入口，含空窗格合并）
     *
     * @param path 标签路径
     * @param fromPaneId 源窗格 id
     * @param toPaneId 目标窗格 id
     * @param edge 落点（四边拆分 / center 并入）
     * @param beforePath 中心落点的插入锚点（null 追加末尾）
     */
    function moveTab(
        path: string,
        fromPaneId: string,
        toPaneId: string,
        edge: PaneEdge,
        beforePath: string | null = null
    ): void {
        layout.value = moveTabInTree(layout.value, path, fromPaneId, toPaneId, edge, beforePath)
        const pane = findPaneByPath(layout.value, path)
        if (pane) {
            activePaneId.value = pane.id
        }
        ensureActivePane()
    }

    /**
     * 关闭标签：从窗格移除并合并空窗格
     *
     * @param path 文件路径
     */
    function removePath(path: string): void {
        if (!findPaneByPath(layout.value, path)) return
        layout.value = removePathEverywhere(layout.value, path)
        ensureActivePane()
    }

    /**
     * 批量关闭标签（关闭其他 / 关闭全部 / 目录变更联动）
     *
     * @param paths 文件路径数组
     */
    function removePaths(paths: string[]): void {
        let next = layout.value
        let changed = false
        for (const path of paths) {
            if (!findPaneByPath(next, path)) continue
            next = removePathEverywhere(next, path)
            changed = true
        }
        if (!changed) return
        layout.value = next
        ensureActivePane()
    }

    /**
     * 重置为单个空窗格（全部标签关闭后调用）
     */
    function resetToSinglePane(): void {
        const pane = createPane([])
        layout.value = pane
        activePaneId.value = pane.id
    }

    /**
     * 在激活窗格内循环切换标签（Ctrl+Tab / Ctrl+PageUp / Ctrl+PageDown）
     *
     * @param dir 方向：1 下一个，-1 上一个
     */
    function cycleInActivePane(dir: 1 | -1): void {
        const pane = activePane.value
        if (!pane || pane.paths.length < 2) return
        const index = pane.paths.indexOf(pane.active ?? '')
        const next = pane.paths[(index + dir + pane.paths.length) % pane.paths.length]
        pane.active = next
    }

    /**
     * 路径重映射（重命名 / 临时文件另存为后同步窗格内引用）
     *
     * @param oldPath 旧路径
     * @param newPath 新路径
     */
    function remapPath(oldPath: string, newPath: string): void {
        remapPaths(layout.value, oldPath, newPath)
    }

    /**
     * 开始分隔条拖拽调整尺寸
     *
     * 从拖拽起始尺寸重算（不累加），像素下限换算为比例下限；
     * document 级监听 + body cursor，页面缓存切走时由 cancelResize 兜底清理。
     *
     * @param splitId 拆分节点 id
     * @param index 分隔条前一项下标
     * @param event 鼠标事件（绑定在分隔条上）
     */
    function startResize(splitId: string, index: number, event: MouseEvent): void {
        const hit = locate(layout.value, splitId)
        if (!hit || hit.node.type !== 'split') return
        const split: EditorSplit = hit.node
        event.preventDefault()
        isResizing.value = true
        const horizontal = split.direction === 'row'
        const host = (event.currentTarget as HTMLElement | null)?.parentElement ?? null
        const rect = host?.getBoundingClientRect()
        const totalPx = rect ? (horizontal ? rect.width : rect.height) : 0
        const minPx = horizontal ? MIN_PANE_PX_ROW : MIN_PANE_PX_COLUMN
        const startPos = horizontal ? event.clientX : event.clientY
        const startSizes = [...split.sizes]
        const onMove = (moveEvent: MouseEvent): void => {
            const pos = horizontal ? moveEvent.clientX : moveEvent.clientY
            const delta = totalPx > 0 ? (pos - startPos) / totalPx : 0
            const next = [...startSizes]
            resizeAdjacent(next, index, delta, totalPx, minPx)
            split.sizes[index] = next[index]
            split.sizes[index + 1] = next[index + 1]
        }
        const onUp = (): void => {
            isResizing.value = false
            document.removeEventListener('mousemove', onMove)
            document.removeEventListener('mouseup', onUp)
            document.body.style.cursor = ''
            document.body.style.userSelect = ''
            resizeCleanup = null
        }
        document.addEventListener('mousemove', onMove)
        document.addEventListener('mouseup', onUp)
        document.body.style.cursor = horizontal ? 'col-resize' : 'row-resize'
        document.body.style.userSelect = 'none'
        resizeCleanup = onUp
    }

    /**
     * 取消分隔条拖拽（页面缓存切走 / 卸载时兜底移除 document 监听）
     */
    function cancelResize(): void {
        resizeCleanup?.()
    }

    /**
     * 开始标签拖拽（dragstart 调用）
     *
     * @param path 标签路径
     * @param fromPaneId 来源窗格 id
     */
    function startDrag(path: string, fromPaneId: string): void {
        drag.value = { path, fromPaneId, drop: null }
    }

    /**
     * 更新拖拽落点（dragover 调用；落点未变化时不触发重渲染）
     *
     * @param target 落点（null 表示当前无有效落点）
     */
    function updateDrop(target: PaneDropTarget | null): void {
        const current = drag.value.drop
        if (!target) {
            if (current) {
                drag.value.drop = null
            }
            return
        }
        if (
            current &&
            current.paneId === target.paneId &&
            current.edge === target.edge &&
            current.beforePath === target.beforePath
        ) {
            return
        }
        drag.value.drop = target
    }

    /**
     * 结束拖拽（drop / dragend 调用，无条件清空状态）
     */
    function endDrag(): void {
        drag.value = { path: null, fromPaneId: null, drop: null }
    }

    /**
     * 序列化布局（会话持久化；keep 用于过滤临时文件等不持久化路径）
     *
     * @param keep 路径保留判定（缺省全部保留）
     * @returns 布局快照
     */
    function serialize(keep?: (path: string) => boolean): SerializedNode {
        return serializeTree(layout.value, keep)
    }

    /**
     * 恢复布局（整树替换；会话恢复末段调用）
     *
     * @param raw 持久化快照
     * @param isValidPath 路径有效性判定
     * @returns 是否恢复成功（失败保持当前布局）
     */
    function restore(raw: unknown, isValidPath: (path: string) => boolean): boolean {
        const node = deserialize(raw, isValidPath)
        if (!node) return false
        layout.value = node
        ensureActivePane()
        return true
    }

    return {
        layout,
        activePaneId,
        panes,
        activePane,
        currentActivePath,
        isResizing,
        drag,
        findPane: findPaneById,
        findPaneByPath: findPaneOfPath,
        panePaths,
        containsPath,
        isActivePane,
        addPathToPane,
        revealPath,
        activateTab,
        activatePane,
        moveTab,
        removePath,
        removePaths,
        resetToSinglePane,
        cycleInActivePane,
        remapPath,
        startResize,
        cancelResize,
        startDrag,
        updateDrop,
        endDrag,
        serialize,
        restore
    }
}
