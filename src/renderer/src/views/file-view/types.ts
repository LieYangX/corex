/**
 * 文件管理视图共享类型
 * FileView 与 file-view/ 下各组合式函数共用，避免循环引用。
 */
import type { FileEntry, TaskWorkdirInfo } from '@shared/types'
import type { MarkdownBlock } from '../../utils/markdown'

/** 已打开标签的文件状态 */
export interface OpenFile {
    /** 绝对路径；临时文件切换类型时保持缓存路径不变 */
    path: string
    /** 显示文件名（含扩展名）；临时文件也用作另存为的建议名称 */
    name: string
    /** 是否为 Markdown 文件（可切换预览 / 编辑） */
    isMarkdown: boolean
    /** 是否为 HTML 文件（可切换 iframe 预览 / 编辑） */
    isHtml: boolean
    /** 当前编辑内容 */
    content: string
    /** 已保存内容（脏检查基准） */
    savedContent: string
    /** 编辑 / 预览模式 */
    mode: 'edit' | 'preview'
    /** 文本加载中标记 */
    loading: boolean
    /** 预览模式渲染结果（仅 Markdown 文件，随内容变化缓存） */
    renderedHtml: string
    /** 预览的顶层块（块 html + 源码行范围，按块局部更新时使用） */
    renderedBlocks?: MarkdownPreviewBlock[]
    /** 当前预览 HTML 对应的源文快照，表格编辑校验使用。 */
    renderedSource?: string
    /** 编辑器滚动位置（页签切换 / 页面缓存切换时保存，返回时恢复） */
    scrollTop: number
    /** 是否为临时文件标签（不自动保存，需要手动另存为） */
    temp?: boolean
    /** 临时文件是否已手动指定类型，暂停内容识别 */
    draftFormatLocked?: boolean
    /** 是否为需要通过系统应用打开的提示标签 */
    external?: boolean
    /** 文件编码（读取时检测：utf-8 / utf-16le / utf-16be / gb18030，保存按此写回） */
    encoding: string
    /** 是否带 BOM（保存时还原） */
    bom: boolean
}

/** 编辑器实例暴露的滚动读写 / 查找替换方法（FileEditor defineExpose） */
export interface EditorApi {
    getScrollTop(): number
    setScrollTop(top: number): void
    /** 读取光标位置（行 / 列，1 起始；状态栏展示与切换标签后恢复用） */
    getCursor(): { line: number; col: number }
    applyFind(text: string): void
    findNextMatch(): void
    findPreviousMatch(): void
    replaceCurrent(replacement: string): void
    replaceAllMatches(replacement: string): void
    clearSearch(): void
    getMatchInfo(): { current: number; total: number } | null
    getSelectedText(): string
    focusEditor(): void
}

/** Markdown 预览模式搜索状态（高亮 mark 元素列表 + 当前索引） */
export interface MarkdownSearchState {
    marks: HTMLElement[]
    current: number
    total: number
}

/** Markdown 预览块：块 HTML 与源文行范围（endLine 不含，行号 0 起始） */
export type MarkdownPreviewBlock = MarkdownBlock

/** 关闭确认弹窗状态（type 区分单标签 / 关闭其他 / 关闭全部） */
export interface CloseConfirm {
    type: 'one' | 'others' | 'all'
    title: string
    message: string
    /** type 为 one / others 时保留的标签路径 */
    path: string | null
    /** 本次确认要关闭的路径快照（弹窗期间拆分 / 拖动导致布局变化也不会错关） */
    scopePaths?: string[]
}

/** 标签右键菜单状态 */
export interface TabMenu {
    path: string
    x: number
    y: number
}

/** 目录树节点（懒加载：children 为 null 表示尚未加载） */
export interface TreeNode {
    /** 目录条目 */
    entry: FileEntry
    /** 缩进层级（数据目录根为 0） */
    depth: number
    /** 是否展开（仅目录有意义） */
    expanded: boolean
    /** 子节点加载中 */
    loading: boolean
    /** 子节点列表（null 表示尚未加载） */
    children: TreeNode[] | null
}

/** 扁平化可见树节点（按展开状态展开，用于渲染） */
export interface FlatNode {
    entry: FileEntry
    depth: number
    node: TreeNode
    /** 归属任务（位于某任务工作目录内时非空，完整路径前缀匹配，含后续手动加入的文件） */
    owner: TaskWorkdirInfo | null
}

/** 拖拽落点：四边拆分 + 中心（并入该窗格） */
export type PaneEdge = 'left' | 'right' | 'top' | 'bottom' | 'center'

/** 拆分方向落点（不含中心并入） */
export type SplitEdge = Exclude<PaneEdge, 'center'>

/** 编辑器窗格（拆分树叶子节点）：独立标签栏与激活标签 */
export interface EditorPane {
    /** 窗格标识（会话恢复时重建，不持久化） */
    id: string
    type: 'pane'
    /** 窗格内标签路径（顺序即标签栏顺序） */
    paths: string[]
    /** 窗格激活标签路径（无标签时为 null） */
    active: string | null
}

/** 编辑器拆分容器（拆分树分支节点） */
export interface EditorSplit {
    /** 拆分标识（会话恢复时重建，不持久化） */
    id: string
    type: 'split'
    /** row = 左右并排；column = 上下堆叠 */
    direction: 'row' | 'column'
    /** 子节点（恒 >= 2 个，规范性由 prune 保证） */
    children: EditorNode[]
    /** 各子节点尺寸比例（与 children 等长、和为 1，渲染为 flex-grow） */
    sizes: number[]
}

/** 编辑器布局树节点（窗格树） */
export type EditorNode = EditorPane | EditorSplit

/** 布局树会话持久化形态（不含 id，恢复时重建，避免陈旧引用） */
export type SerializedNode =
    | { t: 'p'; paths: string[]; active: string | null }
    | { t: 's'; dir: 'row' | 'column'; sizes: number[]; c: SerializedNode[] }
