/**
 * 文件管理视图 - 目录树多选逻辑
 *
 * 支持三种多选方式，选中结果供「复制」等批量操作使用：
 * - Ctrl+点击：切换单个条目选中 / 取消选中
 * - Shift+点击：以最近一次选中项为锚点，范围选中
 * - 鼠标拖拽框选：目录树空白处按下拖动，框选矩形内条目
 * Esc / 目录树空白处点击：清空选中。
 */
import { computed, ref } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import type { FlatNode } from './types'

/** 框选拖拽中的状态（client 坐标） */
interface BandState {
    startX: number
    startY: number
    curX: number
    curY: number
    /** 是否按住 Ctrl 追加选中（否则替换当前选中） */
    additive: boolean
    /** 拖拽开始时的选区，供追加框选反复计算。 */
    initialSelection: Set<string>
    /** 是否已发生实际拖拽（移动超过阈值，用于抑制拖拽后的 click 清空选中） */
    moved: boolean
}

/** 目录树多选逻辑接口 */
export interface FileSelectionApi {
    /** 当前选中的路径集合 */
    selectedPaths: Ref<Set<string>>
    /** 选中条目数量（模板计数用） */
    selectionCount: ComputedRef<number>
    /** 判断路径是否处于选中态（模板高亮用） */
    isSelected: (path: string) => boolean
    /** 框选矩形是否正在展示（拖拽中） */
    bandVisible: ComputedRef<boolean>
    /** 框选矩形样式（相对目录树列表的定位，拖拽中实时更新） */
    bandStyle: ComputedRef<Record<string, string> | null>
    /** 条目点击：Ctrl / Shift 走多选逻辑；返回 true 表示已消费（不触发打开 / 展开） */
    onItemSelect: (flat: FlatNode, event: MouseEvent) => boolean
    /** 目录树空白处按下：开始框选（document 级监听拖拽） */
    onTreeMouseDown: (event: MouseEvent) => void
    /** 框选拖拽中（document mousemove） */
    onTreeMouseMove: (event: MouseEvent) => void
    /** 框选结束（document mouseup） */
    onTreeMouseUp: (event: MouseEvent) => void
    /** 目录树空白处点击：清空选中 */
    onTreeClick: (event: MouseEvent) => void
    /** 右键条目时解析复制目标路径：未选中条目则先选中它，已选中则返回全部选中 */
    resolveMenuPaths: (flat: FlatNode) => string[]
    /** 替换整个选中集合（Ctrl+A 全选 / 程序化设置），单条时同步焦点 */
    setSelection: (paths: string[]) => void
    /** 聚焦并选中单条（方向键 / 键盘定位） */
    focusOn: (path: string) => void
    /** 键盘方向键移动焦点：沿可见节点上下移动 / 首尾（返回新焦点路径，供滚动定位） */
    moveFocus: (dir: 'up' | 'down' | 'home' | 'end') => string | null
    /** 清空选中（Esc / 普通点击时调用） */
    clearSelection: () => void
    /** 页面切走 / 卸载时清理框选拖拽监听 */
    cancel: () => void
}

/**
 * 目录树多选逻辑
 *
 * @param treeEl 目录树列表元素（框选矩形与条目相交计算用）
 * @param getVisibleNodes 可见节点列表读取（Shift 范围选中的顺序依据）
 * @returns 多选逻辑接口
 */
export function useFileSelection(
    treeEl: Ref<HTMLElement | null>,
    getVisibleNodes: () => FlatNode[]
): FileSelectionApi {
    /** 当前选中的路径集合 */
    const selectedPaths = ref<Set<string>>(new Set())
    /** 范围选中的锚点路径（最近一次单击 / Ctrl+点击的条目） */
    const anchorPath = ref<string | null>(null)
    /** 框选状态（非空表示框选进行中） */
    const band = ref<BandState | null>(null)
    /** 框选拖拽后的 click 抑制标志（拖拽移动过才置位，避免拖完立即清空选中） */
    let suppressClick = false

    /** 选中条目数量 */
    const selectionCount = computed(() => selectedPaths.value.size)
    /** 框选矩形是否正在展示（拖拽中） */
    const bandVisible = computed(() => band.value !== null)
    /** 框选矩形样式：相对目录树列表的定位（拖拽中实时更新） */
    const bandStyle = computed<Record<string, string> | null>(() => {
        const state = band.value
        const list = treeEl.value
        if (!state || !list) return null
        const rect = bandRect()
        const listRect = list.getBoundingClientRect()
        const left = Math.max(0, Math.min(rect.left, rect.right) - listRect.left)
        const top = Math.max(0, Math.min(rect.top, rect.bottom) - listRect.top)
        const right = Math.min(list.clientWidth, Math.max(rect.left, rect.right) - listRect.left)
        const bottom = Math.min(list.clientHeight, Math.max(rect.top, rect.bottom) - listRect.top)
        return {
            left: `${left}px`,
            top: `${top}px`,
            width: `${Math.max(0, right - left)}px`,
            height: `${Math.max(0, bottom - top)}px`
        }
    })

    /**
     * 判断路径是否处于选中态
     *
     * @param path 条目绝对路径
     * @returns 是否选中
     */
    function isSelected(path: string): boolean {
        return selectedPaths.value.has(path)
    }

    /**
     * 清空选中并重置范围锚点
     */
    function clearSelection(): void {
        selectedPaths.value = new Set()
        anchorPath.value = null
    }

    /**
     * 切换单条选中（Ctrl+点击）
     *
     * @param path 条目绝对路径
     */
    function toggleSelect(path: string): void {
        const next = new Set(selectedPaths.value)
        if (next.has(path)) {
            next.delete(path)
        } else {
            next.add(path)
        }
        selectedPaths.value = next
        anchorPath.value = path
    }

    /**
     * 范围选中（Shift+点击）：从锚点条目到点击条目的连续区间
     *
     * @param path 点击条目路径
     */
    function rangeSelect(path: string): void {
        const nodes = getVisibleNodes()
        const clickIdx = nodes.findIndex((n) => n.entry.path === path)
        if (clickIdx < 0) return
        const anchorIdx = anchorPath.value
            ? nodes.findIndex((n) => n.entry.path === anchorPath.value)
            : -1
        // 无锚点（或锚点条目已不在可见列表）：仅选中点击条目
        if (anchorIdx < 0) {
            selectedPaths.value = new Set([path])
            anchorPath.value = path
            return
        }
        const lo = Math.min(anchorIdx, clickIdx)
        const hi = Math.max(anchorIdx, clickIdx)
        selectedPaths.value = new Set(nodes.slice(lo, hi + 1).map((n) => n.entry.path))
        // 锚点保持不变，连续 Shift+点击可继续扩展选区
    }

    /**
     * 条目点击处理：Ctrl 切换选中、Shift 范围选中，其余放行给打开 / 展开
     *
     * @param flat 点击的树节点
     * @param event 鼠标事件
     * @returns 是否已消费点击（多选场景，调用方不应继续打开 / 展开）
     */
    function onItemSelect(flat: FlatNode, event: MouseEvent): boolean {
        if (event.ctrlKey || event.metaKey) {
            event.preventDefault()
            event.stopPropagation()
            toggleSelect(flat.entry.path)
            return true
        }
        if (event.shiftKey) {
            event.preventDefault()
            event.stopPropagation()
            rangeSelect(flat.entry.path)
            return true
        }
        // 普通点击先选中条目，再交给调用方打开或展开。
        focusOn(flat.entry.path)
        return false
    }

    /**
     * 目录树空白处按下：开始框选
     *
     * 点击到条目时放行（条目自身的拖拽 / 点击逻辑处理）；
     * 按住 Ctrl 按下为追加选中，否则替换当前选中。
     *
     * @param event 鼠标事件
     */
    function onTreeMouseDown(event: MouseEvent): void {
        const target = event.target as HTMLElement | null
        if (target?.closest('.tree-item')) return
        if (event.button !== 0) return
        event.preventDefault()
        band.value = {
            startX: event.clientX,
            startY: event.clientY,
            curX: event.clientX,
            curY: event.clientY,
            additive: event.ctrlKey || event.metaKey,
            initialSelection: new Set(selectedPaths.value),
            moved: false
        }
        // 追加选中时保留现有选区，否则以空选区开始
        if (!band.value.additive) {
            selectedPaths.value = new Set()
        }
        document.addEventListener('mousemove', onTreeMouseMove)
        document.addEventListener('mouseup', onTreeMouseUp)
    }

    /**
     * 框选拖拽中：更新选框矩形，并同步矩形内条目选中态
     *
     * @param event 鼠标事件
     */
    function onTreeMouseMove(event: MouseEvent): void {
        const state = band.value
        if (!state) return
        state.curX = event.clientX
        state.curY = event.clientY
        // 移动超过阈值视为实际拖拽（拖拽后的 click 不参与清空选中）
        if (Math.abs(state.curX - state.startX) > 3 || Math.abs(state.curY - state.startY) > 3) {
            state.moved = true
        }
        // 初始选区（追加模式下为原有选中集合）
        const base = state.additive ? state.initialSelection : new Set<string>()
        const list = treeEl.value
        if (!list) return
        const rect = bandRect()
        const next = new Set(base)
        for (const item of list.querySelectorAll<HTMLElement>('.tree-item')) {
            const path = item.dataset.path
            if (!path) continue
            if (rectsIntersect(rect, item.getBoundingClientRect())) {
                next.add(path)
            }
        }
        selectedPaths.value = next
    }

    /**
     * 框选结束：清理 document 监听；实际拖拽过的置 click 抑制标志
     */
    function onTreeMouseUp(): void {
        const state = band.value
        band.value = null
        if (state?.moved) {
            suppressClick = true
        }
        document.removeEventListener('mousemove', onTreeMouseMove)
        document.removeEventListener('mouseup', onTreeMouseUp)
    }

    /**
     * 目录树空白处点击：清空选中（按住 Ctrl 点击空白处不清空，可连续追加框选）
     *
     * @param event 鼠标事件
     */
    function onTreeClick(event: MouseEvent): void {
        // 框选拖拽刚结束时的 click：忽略（避免清空刚框选的结果）
        if (suppressClick) {
            suppressClick = false
            return
        }
        const target = event.target as HTMLElement | null
        if (target?.closest('.tree-item')) return
        if (event.ctrlKey || event.metaKey || event.shiftKey) return
        clearSelection()
    }

    /**
     * 右键条目时解析复制目标路径：未选中条目则先选中它，已选中则返回全部选中
     *
     * @param flat 右键的树节点
     * @returns 复制操作应作用的路径列表
     */
    function resolveMenuPaths(flat: FlatNode): string[] {
        const path = flat.entry.path
        if (selectedPaths.value.has(path) && selectedPaths.value.size > 1) {
            return Array.from(selectedPaths.value)
        }
        // 右键未选中的条目：改为仅选中它（与系统文件管理器一致）
        selectedPaths.value = new Set([path])
        anchorPath.value = path
        return [path]
    }

    /**
     * 替换整个选中集合（Ctrl+A 全选 / 程序化设置）
     *
     * 单条时同步焦点（供 Enter / F2 定位），多选与空集不动焦点。
     *
     * @param paths 新选中路径列表
     */
    function setSelection(paths: string[]): void {
        selectedPaths.value = new Set(paths)
        if (paths.length === 1) {
            anchorPath.value = paths[0]
        } else if (!paths.length) {
            anchorPath.value = null
        }
    }

    /**
     * 聚焦并选中单条（方向键 / 键盘定位）
     *
     * @param path 条目绝对路径
     */
    function focusOn(path: string): void {
        selectedPaths.value = new Set([path])
        anchorPath.value = path
    }

    /**
     * 键盘方向键移动焦点：沿可见节点上下移动 / 首尾
     *
     * 以最近一次聚焦的条目为起点，替换当前选中为单条（与资源管理器目录树一致）。
     *
     * @param dir 移动方向
     * @returns 新焦点路径（供滚动到可视区域）
     */
    function moveFocus(dir: 'up' | 'down' | 'home' | 'end'): string | null {
        const nodes = getVisibleNodes()
        if (!nodes.length) return null
        const currentIdx = anchorPath.value
            ? nodes.findIndex((n) => n.entry.path === anchorPath.value)
            : -1
        let nextIdx: number
        switch (dir) {
            case 'home':
                nextIdx = 0
                break
            case 'end':
                nextIdx = nodes.length - 1
                break
            case 'up':
                nextIdx = currentIdx <= 0 ? 0 : currentIdx - 1
                break
            case 'down':
                nextIdx = currentIdx >= nodes.length - 1 ? nodes.length - 1 : currentIdx + 1
                break
        }
        const path = nodes[nextIdx]?.entry.path
        if (!path) return null
        focusOn(path)
        return path
    }

    /**
     * 当前框选矩形（视口坐标，随拖拽更新）
     *
     * @returns 选框矩形
     */
    function bandRect(): { left: number; top: number; right: number; bottom: number } {
        const state = band.value
        if (!state) return { left: 0, top: 0, right: 0, bottom: 0 }
        const left = Math.min(state.startX, state.curX)
        const right = Math.max(state.startX, state.curX)
        const top = Math.min(state.startY, state.curY)
        const bottom = Math.max(state.startY, state.curY)
        return { left, top, right, bottom }
    }

    /**
     * 判断两个矩形是否相交（框选与条目命中检测）
     *
     * @param a 矩形 a
     * @param b 矩形 b
     * @returns 是否相交
     */
    function rectsIntersect(
        a: { left: number; top: number; right: number; bottom: number },
        b: { left: number; top: number; right: number; bottom: number }
    ): boolean {
        return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
    }

    /**
     * 清理框选拖拽监听（页面切走 / 卸载时兜底）
     */
    function cancel(): void {
        band.value = null
        suppressClick = false
        document.removeEventListener('mousemove', onTreeMouseMove)
        document.removeEventListener('mouseup', onTreeMouseUp)
    }

    return {
        selectedPaths,
        selectionCount,
        isSelected,
        bandVisible,
        bandStyle,
        onItemSelect,
        onTreeMouseDown,
        onTreeMouseMove,
        onTreeMouseUp,
        onTreeClick,
        resolveMenuPaths,
        setSelection,
        focusOn,
        moveFocus,
        clearSelection,
        cancel
    }
}
