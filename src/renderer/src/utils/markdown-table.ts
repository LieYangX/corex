/**
 * Markdown 表格增强（文件预览 .markdown-body / 智能体对话 .md-body 共用）
 *
 * 渲染器产出的是静态 HTML，这里在 DOM 落地后对每个 <table> 做一次增强：
 * 1. 外层包一个横向滚动容器，表格宽度固定为「不小于容器宽」，超出部分在容器内滚动；
 * 2. 各列转为像素固定宽度（由现有展示宽度量测得出，观感不变），表头右缘可拖拽调整；
 * 3. 点击表头按该列排序（升序 → 降序 → 原顺序循环，数值列按数值比较，空值恒排最后）。
 *
 * 列宽 / 排序按状态键缓存，容器内容重渲染（编辑后重新预览、切换标签重挂载）后自动恢复。
 * 纯计算部分（列宽分配、拖拽换算、排序比较）与 DOM 操作分离，便于单元测试。
 */

import type { Directive } from 'vue'
import { configureTableEditing, disposeTableEditing } from './markdown-table-edit'
import type { MarkdownTableEditor } from './markdown-table-edit'

/** 文件预览可启用编辑；其他只读渲染仍可仅传状态键。 */
export interface MarkdownTableOptions {
    stateKey?: string
    editor?: MarkdownTableEditor
}

/** 列宽下限（像素）：初始分配与拖拽共用，保证表头文字与内容至少可见 */
export const MIN_COL_WIDTH = 48
/** 初始列宽上限（像素）：按内容量测时不把单列撑得过大，超出部分交给单元格换行 */
export const MAX_COL_WIDTH = 360

/** 排序状态：列下标 + 方向（1 升序 / -1 降序） */
export interface TableSort {
    col: number
    dir: 1 | -1
}

/** 表格宽度 CSS 变量（各列宽之和，样式侧用 width: max(100%, var(--md-table-w)) 兜底） */
const TABLE_WIDTH_VAR = '--md-table-w'
/** 表格包裹容器类名（横向滚动容器） */
const WRAP_CLASS = 'md-table-wrap'
/** 固定列宽表格类名（脚本量测完成后加上，未加上时保持自动布局不变） */
const TABLE_CLASS = 'md-table'
/** 列宽拖拽热区类名 */
const RESIZER_CLASS = 'md-th-resizer'
/** 排序状态类名（升序 / 降序，样式侧据此画指示三角） */
const SORT_ASC_CLASS = 'md-th-sort-asc'
const SORT_DESC_CLASS = 'md-th-sort-desc'
/** 数据行原始顺序 Dataset 键（排序回退与「取消排序」还原用） */
const ROW_ORDER_KEY = 'mdRow'
/** 表格状态缓存上限（超出后淘汰最旧，避免长时间浏览大量文档累积） */
const MAX_STATE_ENTRIES = 60

/** 表格状态（跨重新渲染保留） */
interface TableState {
    widths: number[]
    sort: TableSort | null
}

/** 单个表格的增强上下文 */
interface TableContext {
    table: HTMLTableElement
    wrapper: HTMLElement
    cols: HTMLTableColElement[]
    ths: HTMLTableCellElement[]
    /** 状态缓存键（null 表示不做跨渲染保留） */
    key: string | null
    /** 各列当前宽度（像素，拖拽期间为唯一事实源） */
    widths: number[]
    sort: TableSort | null
}

/** 状态键 → 表格状态（命中后重新插入，保持 LRU 顺序） */
const stateStore = new Map<string, TableState>()
/** 容器不可见（标签隐藏 / 视口外跳过渲染）时待量测的表格 */
const pendingSize = new WeakMap<Element, TableContext>()
/** 延迟量测的视口观察器（惰性创建，全局一个） */
let sizeObserver: IntersectionObserver | null = null

/**
 * 按内容宽度分配固定列宽
 *
 * 各列先按内容宽度夹到 [下限, 上限]；总宽不足容器宽时按比例摊满容器
 * （表格始终铺满可视宽度），总宽已超过容器宽时保持原样（由外层容器横向滚动，
 * 不把各列压扁换行）。
 *
 * @param naturalWidths 各列内容量测宽度（按展示顺序）
 * @param containerWidth 容器可视宽度（<= 0 表示量测不可用，仅做上下限夹取）
 * @returns 各列固定宽度（像素）
 */
export function distributeWidths(naturalWidths: number[], containerWidth: number): number[] {
    const widths = naturalWidths.map((width) =>
        Math.min(MAX_COL_WIDTH, Math.max(MIN_COL_WIDTH, Math.round(width)))
    )
    const total = widths.reduce((sum, width) => sum + width, 0)
    if (containerWidth <= 0 || total <= 0 || total >= containerWidth) {
        return widths
    }
    // 富余宽度按比例摊到各列：末列取余数，保证总宽与容器宽严格一致（避免浏览器再分配导致拖拽不跟手）
    const ratio = containerWidth / total
    let used = 0
    return widths.map((width, index) => {
        const scaled =
            index === widths.length - 1 ? containerWidth - used : Math.round(width * ratio)
        used += scaled
        return scaled
    })
}

/**
 * 计算拖拽后的各列宽度
 *
 * 中间列等价于与右邻列交换宽度（总宽不变，位移与指针严格一致）；
 * 末列直接改变总宽——右拖可超出容器（触发横向滚动），左拖下限保证表格仍铺满容器。
 *
 * @param widths 当前各列宽度
 * @param index 被拖拽列下标
 * @param delta 指针水平位移（像素，向右为正）
 * @param containerWidth 容器可视宽度
 * @returns 新的各列宽度（不修改入参）
 */
export function resizeColumnWidths(
    widths: number[],
    index: number,
    delta: number,
    containerWidth: number
): number[] {
    const next = [...widths]
    if (index < 0 || index >= next.length || delta === 0) {
        return next
    }
    if (index < next.length - 1) {
        // 中间列：与右邻列互换宽度，两侧都不得低于下限
        const pair = next[index] + next[index + 1]
        next[index] = Math.min(Math.max(next[index] + delta, MIN_COL_WIDTH), pair - MIN_COL_WIDTH)
        next[index + 1] = pair - next[index]
        return next
    }
    // 末列：下限 = 刚好铺满容器的宽度（已溢出时允许缩回，不允许留白）
    const total = next.reduce((sum, width) => sum + width, 0)
    const floor = Math.max(MIN_COL_WIDTH, next[index] - Math.max(0, total - containerWidth))
    next[index] = Math.max(floor, next[index] + delta)
    return next
}

/**
 * 单元格文本比较（升序语义，方向由 dir 反转；空值恒排最后）
 *
 * 纯数字（容忍千分位逗号与结尾百分号）按数值比较，其余按本地化字符串比较
 * （numeric 让 "2" 排在 "10" 前，中文按拼音序）。
 *
 * @param a 单元格文本
 * @param b 单元格文本
 * @param dir 排序方向（1 升序 / -1 降序）
 * @returns 比较结果（负数 / 0 / 正数）
 */
export function compareCellText(a: string, b: string, dir: 1 | -1): number {
    if (a === b) return 0
    // 空值不参与方向反转：升序降序都沉底，避免空行被顶到表头下方
    if (!a) return 1
    if (!b) return -1
    const numA = parseCellNumber(a)
    const numB = parseCellNumber(b)
    const base =
        numA !== null && numB !== null
            ? numA - numB
            : a.localeCompare(b, 'zh-Hans-CN', { numeric: true })
    return base * dir
}

/**
 * 点击表头后的排序状态循环：无序 → 升序 → 降序 → 无序
 *
 * @param current 当前排序状态（null 表示无序）
 * @param col 被点击列下标
 * @returns 新的排序状态（null 表示回到原始顺序）
 */
export function nextSortState(current: TableSort | null, col: number): TableSort | null {
    if (!current || current.col !== col) return { col, dir: 1 }
    return current.dir === 1 ? { col, dir: -1 } : null
}

/**
 * 解析单元格数值（容忍千分位逗号与结尾百分号，非纯数字返回 null）
 *
 * @param text 单元格文本
 * @returns 数值或 null
 */
function parseCellNumber(text: string): number | null {
    // 先折叠首尾空白，再容忍千分位逗号与结尾百分号
    const normalized = text.trim().replace(/,/g, '').replace(/%$/, '')
    if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(normalized)) return null
    const value = Number(normalized)
    return Number.isFinite(value) ? value : null
}

/**
 * 增强容器内全部 Markdown 表格（幂等，可重复调用）
 *
 * @param container Markdown 渲染容器（v-html 宿主）
 * @param stateKey 状态键（如文件路径）：跨重新渲染保留列宽与排序；缺省不保留
 */
export function enhanceMarkdownTables(container: HTMLElement, stateKey?: string): void {
    let index = 0
    for (const table of container.querySelectorAll<HTMLTableElement>('table')) {
        const current = index
        index++
        // 已增强（同一容器重复触发）跳过：增强后表格必然在包裹容器内
        if (table.closest(`.${WRAP_CLASS}`)) continue
        enhanceTable(table, stateKey ?? null, current)
    }
}

/**
 * 增强单个表格：包裹滚动容器、建立列宽基准、挂载拖拽与排序交互
 *
 * @param table 表格元素
 * @param stateKey 状态键（null 表示不做跨渲染保留）
 * @param index 表格在容器内的序号（状态键组成部分，保证同文档多表互不串用）
 */
function enhanceTable(table: HTMLTableElement, stateKey: string | null, index: number): void {
    const wrapper = document.createElement('div')
    wrapper.className = WRAP_CLASS
    table.parentNode?.insertBefore(wrapper, table)
    wrapper.appendChild(table)

    const ths = Array.from(table.querySelectorAll<HTMLTableCellElement>('thead th'))
    const tbody = table.tBodies[0]
    // 结构不标准（无表头 / 无数据体）时只做横向滚动包裹，不做列宽与排序增强
    if (!ths.length || !tbody || !tbody.rows.length) return

    const colgroup = document.createElement('colgroup')
    const cols = ths.map(() => {
        const col = document.createElement('col')
        colgroup.appendChild(col)
        return col
    })
    table.insertBefore(colgroup, table.firstChild)

    const context: TableContext = {
        table,
        wrapper,
        cols,
        ths,
        key: stateKey ? `${stateKey}#${index}` : null,
        widths: [],
        sort: null
    }
    // 记录原始行序：排序回退与「取消排序」还原用
    Array.from(tbody.rows).forEach((row, rowIndex) => {
        row.dataset[ROW_ORDER_KEY] = String(rowIndex)
    })
    ths.forEach((th, col) => {
        th.appendChild(createResizer(context, col))
        bindHeaderSort(context, th, col)
    })

    const saved = context.key ? stateStore.get(context.key) : undefined
    if (saved && saved.widths.length === cols.length) {
        // 命中缓存：直接复用上次列宽，不再量测（编辑后重新预览观感不变）
        context.widths = [...saved.widths]
        applyWidths(context)
    } else if (!initWidths(context)) {
        // 容器不可见 / 表格尚未参与布局：交给视口观察器，进入可视范围后再量测
        pendingSize.set(wrapper, context)
        ensureSizeObserver()?.observe(wrapper)
    }
    if (saved?.sort && saved.sort.col < cols.length) {
        applySort(context, saved.sort)
    }
}

/** 可编辑表头延迟单击排序，双击时取消排序并交给单元格编辑。 */
function bindHeaderSort(context: TableContext, th: HTMLTableCellElement, col: number): void {
    let timer: ReturnType<typeof setTimeout> | null = null
    const cancel = (): void => {
        if (timer) clearTimeout(timer)
        timer = null
    }
    th.addEventListener('dblclick', cancel)
    th.addEventListener('click', (event) => {
        // 正在编辑正文时，点击表头用于定位光标，不触发排序。
        if (th.closest('[contenteditable="true"]')) return
        if ((event.target as HTMLElement | null)?.closest(`.${RESIZER_CLASS}, .md-cell-editor`))
            return
        cancel()
        if (event.detail > 1) return
        if (!th.classList.contains('md-cell-editable')) {
            toggleSort(context, col)
            return
        }
        timer = setTimeout(() => {
            timer = null
            if (th.isConnected && !context.table.querySelector('.md-cell-editor'))
                toggleSort(context, col)
        }, 300)
    })
}

/**
 * 创建列宽拖拽热区（表头右缘，悬停 / 拖动显示强调色短竖条）
 *
 * @param context 表格上下文
 * @param col 列下标
 * @returns 热区元素
 */
function createResizer(context: TableContext, col: number): HTMLElement {
    const resizer = document.createElement('span')
    resizer.className = RESIZER_CLASS
    resizer.title = '拖动调整列宽'
    // 拖拽热区不触发排序：pointerdown 已阻止冒泡，这里兜底拦住 click
    resizer.addEventListener('click', (event) => event.stopPropagation())
    resizer.addEventListener('pointerdown', (event) => startResize(context, col, event, resizer))
    return resizer
}

/**
 * 量测并应用初始列宽
 *
 * 按内容自然宽度（不限容器宽、不换行）量测各列：列宽由内容决定，总宽超出容器时
 * 整表横向滚动，而不是把各列压扁成多行。表格可能被 content-visibility: auto
 * 跳过渲染（视口外），此时子元素没有布局盒、量测结果为 0：临时置为 visible
 * 强制布局，量完立即还原（滚动性能优化不受影响）。
 *
 * @param context 表格上下文
 * @returns 是否成功（容器不可见 / 表格未参与布局时返回 false，交由观察器重试）
 */
function initWidths(context: TableContext): boolean {
    const { wrapper, table, ths } = context
    const previous = wrapper.style.contentVisibility
    const previousWidth = table.style.width
    const previousLayout = table.style.tableLayout
    wrapper.style.contentVisibility = 'visible'
    table.style.tableLayout = 'auto'
    table.style.width = 'max-content'
    const natural = ths.map((th) => th.getBoundingClientRect().width)
    table.style.width = previousWidth
    table.style.tableLayout = previousLayout
    if (!natural.some((width) => width > 0)) {
        wrapper.style.contentVisibility = previous
        return false
    }

    const container = wrapper.clientWidth
    context.widths = distributeWidths(natural, container)
    applyWidths(context)
    // 折叠边框只画一半在表内，表格实际宽度会比列宽之和大 1px 左右：恰好铺满容器时
    // 会凭空冒出横向滚动条。仅在「铺满容器」这一档按实测差值从最宽列扣掉，
    // 内容本身超宽（表格就该横向滚动）时不校正。
    const total = context.widths.reduce((sum, width) => sum + width, 0)
    if (container > 0 && total <= container) {
        const overflow = Math.round(table.getBoundingClientRect().width - container)
        if (overflow > 0) {
            const widest = context.widths.indexOf(Math.max(...context.widths))
            context.widths[widest] -= overflow
            applyWidths(context)
        }
    }
    wrapper.style.contentVisibility = previous
    return true
}

/**
 * 应用列宽：写入 colgroup 与表格宽度变量，并启用固定列宽布局
 *
 * @param context 表格上下文
 */
function applyWidths(context: TableContext): void {
    context.cols.forEach((col, index) => {
        col.style.width = `${context.widths[index]}px`
    })
    const total = context.widths.reduce((sum, width) => sum + width, 0)
    context.wrapper.style.setProperty(TABLE_WIDTH_VAR, `${total}px`)
    context.table.classList.add(TABLE_CLASS)
}

/**
 * 开始拖拽调整列宽（指针捕获在本列热区上，移动中实时应用）
 *
 * @param context 表格上下文
 * @param col 列下标
 * @param event 指针按下事件
 * @param resizer 拖拽热区元素
 */
function startResize(
    context: TableContext,
    col: number,
    event: PointerEvent,
    resizer: HTMLElement
): void {
    if (!context.widths.length) return
    // 阻止默认：拖拽期间不选中表头文字，也不产生排序点击
    event.preventDefault()
    event.stopPropagation()
    const startX = event.clientX
    const startWidths = [...context.widths]
    const containerWidth = context.wrapper.clientWidth
    resizer.classList.add('is-dragging')
    try {
        resizer.setPointerCapture(event.pointerId)
    } catch {
        // 指针捕获不可用（测试环境）时退化为热区上拖动，不影响真机行为
    }

    const onMove = (moveEvent: PointerEvent): void => {
        context.widths = resizeColumnWidths(
            startWidths,
            col,
            moveEvent.clientX - startX,
            containerWidth
        )
        applyWidths(context)
    }
    const onEnd = (): void => {
        resizer.classList.remove('is-dragging')
        resizer.removeEventListener('pointermove', onMove)
        resizer.removeEventListener('pointerup', onEnd)
        resizer.removeEventListener('pointercancel', onEnd)
        persistState(context)
    }
    resizer.addEventListener('pointermove', onMove)
    resizer.addEventListener('pointerup', onEnd)
    resizer.addEventListener('pointercancel', onEnd)
}

/**
 * 点击表头：切换该列排序状态并重排数据行
 *
 * @param context 表格上下文
 * @param col 列下标
 */
function toggleSort(context: TableContext, col: number): void {
    context.sort = nextSortState(context.sort, col)
    applySort(context, context.sort)
    persistState(context)
}

/**
 * 应用排序状态：重排数据行（同值保持原顺序）并更新表头指示
 *
 * @param context 表格上下文
 * @param sort 目标排序状态（null 表示还原原始行序）
 */
function applySort(context: TableContext, sort: TableSort | null): void {
    context.sort = sort
    const tbody = context.table.tBodies[0]
    if (tbody) {
        const rows = Array.from(tbody.rows)
        rows.sort((a, b) => {
            const base = sort
                ? compareCellText(cellText(a, sort.col), cellText(b, sort.col), sort.dir)
                : 0
            // 同值（或未排序）回落到原始行序，保证排序稳定
            return base !== 0 ? base : rowOrder(a) - rowOrder(b)
        })
        rows.forEach((row) => tbody.appendChild(row))
    }
    context.ths.forEach((th, index) => {
        const dir = sort && sort.col === index ? sort.dir : null
        th.classList.toggle(SORT_ASC_CLASS, dir === 1)
        th.classList.toggle(SORT_DESC_CLASS, dir === -1)
        // 无障碍：排序状态透出给读屏软件
        th.setAttribute('aria-sort', dir === 1 ? 'ascending' : dir === -1 ? 'descending' : 'none')
    })
}

/**
 * 读取某行某列的单元格文本（越界返回空串，空白折叠为单空格）
 *
 * @param row 数据行
 * @param col 列下标
 * @returns 单元格文本
 */
function cellText(row: HTMLTableRowElement, col: number): string {
    const cell = row.cells[col]
    return cell ? (cell.textContent ?? '').replace(/\s+/g, ' ').trim() : ''
}

/**
 * 读取数据行原始顺序
 *
 * @param row 数据行
 * @returns 原始行序号
 */
function rowOrder(row: HTMLTableRowElement): number {
    return Number(row.dataset[ROW_ORDER_KEY] ?? 0)
}

/**
 * 写入状态缓存（无状态键时跳过；超出上限淘汰最旧）
 *
 * @param context 表格上下文
 */
function persistState(context: TableContext): void {
    if (!context.key || !context.widths.length) return
    // 删除后重新插入：命中过的键排到最新，超限淘汰的是最久未用的
    stateStore.delete(context.key)
    stateStore.set(context.key, { widths: [...context.widths], sort: context.sort })
    while (stateStore.size > MAX_STATE_ENTRIES) {
        const oldest = stateStore.keys().next().value
        if (oldest === undefined) break
        stateStore.delete(oldest)
    }
}

/**
 * 获取延迟量测用的视口观察器（惰性创建；环境不支持时返回 null）
 *
 * @returns 观察器或 null
 */
function ensureSizeObserver(): IntersectionObserver | null {
    if (sizeObserver || typeof IntersectionObserver === 'undefined') return sizeObserver
    sizeObserver = new IntersectionObserver(
        (entries) => {
            for (const entry of entries) {
                if (!entry.isIntersecting) continue
                const context = pendingSize.get(entry.target)
                if (!context || !initWidths(context)) continue
                pendingSize.delete(entry.target)
                sizeObserver?.unobserve(entry.target)
            }
        },
        // 提前一段距离量测：滚动到表格时列宽已固定，视觉上不跳动
        { rootMargin: '240px 0px' }
    )
    return sizeObserver
}

/**
 * Vue 指令：容器内容（v-html）更新后增强其中的 Markdown 表格
 *
 * 绑定值 = 状态键（如文件路径），用于跨重新渲染保留列宽与排序；缺省不保留。
 */
/** 应用预览表格增强与可选编辑配置。 */
function configureTables(el: HTMLElement, value: string | MarkdownTableOptions | undefined): void {
    const options = typeof value === 'string' ? { stateKey: value } : value
    enhanceMarkdownTables(el, options?.stateKey)
    configureTableEditing(el, options?.editor)
}

export const vMdTables: Directive<HTMLElement, string | MarkdownTableOptions | undefined> = {
    mounted(el, binding) {
        configureTables(el, binding.value)
    },
    updated(el, binding) {
        configureTables(el, binding.value)
    },
    beforeUnmount(el) {
        disposeTableEditing(el)
    }
}
