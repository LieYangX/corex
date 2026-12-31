/**
 * 编辑器窗格共享上下文
 *
 * 窗格渲染是递归结构（EditorPaneTree → EditorPane），跨层级需要共享大量状态与回调
 * （文件池、编辑器实例注册、查找栏、预览辅助、拖拽落定等），逐层透传 props 会非常臃肿。
 * 这里用 provide / inject 提供单一类型化上下文，由 FileView 创建、窗格组件注入使用。
 */
import { inject, provide } from 'vue'
import type { InjectionKey, Ref } from 'vue'
import type { EditorPanesApi } from './useEditorPanes'
import type { OpenFile, PaneEdge } from './types'

/** 光标位置（行 / 列，均 1 起始） */
export interface PaneCursor {
    line: number
    col: number
}

/** 编辑器查找 / 替换栏状态与操作（全局单例，只在激活窗格渲染） */
export interface PaneSearch {
    /** 搜索栏开关 */
    open: Ref<boolean>
    /** 查找关键字 */
    findText: Ref<string>
    /** 替换文本 */
    replaceText: Ref<string>
    /** 当前匹配位置（无关键字时为 null） */
    matchInfo: Ref<{ current: number; total: number } | null>
    /** 替换行展开开关 */
    replaceOpen: Ref<boolean>
    /** 查找输入框引用（展开时聚焦） */
    inputRef: Ref<HTMLInputElement | null>
    /** 展开 / 收起搜索栏 */
    toggle: () => void
    /** 收起并清空搜索状态 */
    close: () => void
    findNext: () => void
    findPrev: () => void
    replaceNext: () => void
    replaceAll: () => void
}

/** 编辑器窗格共享上下文 */
export interface PaneContext {
    /** 全局文件池（内容 / 脏基准 / 编码 / 临时标记） */
    openFiles: Ref<OpenFile[]>
    /**
     * 按路径查找已打开文件
     *
     * @param path 文件路径
     * @returns 标签文件（未打开时为 undefined）
     */
    findFile: (path: string) => OpenFile | undefined
    /**
     * 脏检查（内容与保存基准不一致）
     *
     * @param file 标签文件
     * @returns 是否有未保存修改
     */
    isDirty: (file: OpenFile) => boolean
    /** 窗格布局 API（拆分 / 合并 / 移动 / 尺寸 / 拖拽状态） */
    panes: EditorPanesApi
    /** 是否允许文件标签换行 */
    wrapFileTabs: Ref<boolean>

    /** 激活窗格内标签（点击标签栏） */
    activateTab: (paneId: string, path: string) => void
    /** 激活窗格（点击窗格区域） */
    activatePane: (paneId: string) => void
    /** 请求关闭标签（有未保存修改时弹确认） */
    closeTab: (file: OpenFile) => void
    /** 打开标签右键菜单 */
    openTabMenu: (file: OpenFile, event: MouseEvent) => void
    /** 新建临时文件标签并聚焦编辑器 */
    createTempTab: () => void
    /** 保存激活标签 */
    saveActive: () => void
    /**
     * 用系统默认应用打开指定文件
     *
     * @param path 文件路径
     * @param name 文件名（提示用）
     */
    openWithSystem: (path: string, name: string) => void
    /**
     * 拖拽落定：保存滚动位置 → 移动标签 → 恢复滚动位置与光标
     *
     * @param path 标签路径
     * @param fromPaneId 源窗格 id
     * @param toPaneId 目标窗格 id
     * @param edge 落点（四边拆分 / center 并入）
     * @param beforePath 中心落点插入锚点
     */
    dropTab: (
        path: string,
        fromPaneId: string,
        toPaneId: string,
        edge: PaneEdge,
        beforePath: string | null
    ) => Promise<void>

    /** 注册编辑器实例（模板 ref 回调） */
    setEditorRef: (path: string, el: unknown) => void
    /** 编辑器内容变化（脏标记） */
    onContentChange: (file: OpenFile, value: string) => void
    /** 光标位置变化（激活窗格状态栏展示） */
    onCursorChange: (cursor: PaneCursor) => void
    /** 光标位置（状态栏） */
    cursorPos: Ref<PaneCursor>
    /** 工作空间页底状态栏的挂载元素。 */
    statusTarget: Ref<HTMLElement | null>
    /** 缩进宽度（2 / 4 / 8） */
    indentSize: Ref<number>
    /** 循环切换缩进宽度 */
    cycleIndent: () => void
    /**
     * 修改文件扩展名（状态栏「文件类型」选择后触发：仅替换后缀，文件名主体不变）
     *
     * @param file 标签文件
     * @param ext 新扩展名（不含点，如 md / json）
     */
    changeFileExt: (file: OpenFile, ext: string) => void
    /**
     * 编码显示名（状态栏）
     *
     * @param encoding 编码标识
     * @returns 显示文本
     */
    encodingLabel: (encoding: string) => string

    /**
     * 是否可预览（Markdown 大文件限制）
     *
     * @param file 标签文件
     * @returns 是否可切换预览
     */
    canPreview: (file: OpenFile) => boolean
    /**
     * HTML 预览地址（corex-file 协议 + 主题参数）
     *
     * @param file 标签文件
     * @returns 预览 URL
     */
    htmlPreviewSrc: (file: OpenFile) => string
    /** 注册 HTML 预览 iframe（主题切换刷新用） */
    setHtmlIframeRef: (path: string, el: unknown) => void
    /** 注册 Markdown 预览容器（搜索高亮定位用） */
    setMarkdownRef: (path: string, el: unknown) => void
    /** Markdown 预览点击（链接 / 本地文件打开） */
    onMarkdownClick: (event: MouseEvent) => void
    /**
     * 取指定文件的预览容器（目录跳转定位用）
     *
     * @param path 文件路径
     * @returns 预览容器或 null
     */
    markdownBodyOf: (path: string) => HTMLElement | null
    /**
     * 取指定源码块的原始文本（预览内编辑的初值）
     *
     * @param file 标签文件
     * @param startLine 块首行行号（0 起始）
     * @param endLine 块末行行号 + 1
     * @returns 块源码
     */
    blockSource: (file: OpenFile, startLine: number, endLine: number) => string
    /**
     * 用新文本替换指定源码块（只重渲染变化的块）
     *
     * @param file 标签文件
     * @param startLine 块首行行号（0 起始）
     * @param endLine 块末行行号 + 1
     * @param text 新的块源码
     * @param preserveIndex 正在输入的块序号；范围不能与该块的编辑 DOM 脱节
     * @returns 是否成功写回
     */
    replaceBlock: (
        file: OpenFile,
        startLine: number,
        endLine: number,
        text: string,
        preserveIndex?: number
    ) => boolean

    /** 查找 / 替换栏（全局单例） */
    search: PaneSearch
    /** 自动保存开关（开启时隐藏保存按钮） */
    autoSaveEnabled: Ref<boolean>
}

/** 上下文注入键（模块内私有，避免多实例串用） */
const PANE_CONTEXT_KEY: InjectionKey<PaneContext> = Symbol('corex-editor-pane-context')

/**
 * 提供编辑器窗格上下文（FileView 调用一次）
 *
 * @param context 共享上下文
 */
export function providePaneContext(context: PaneContext): void {
    provide(PANE_CONTEXT_KEY, context)
}

/**
 * 注入编辑器窗格上下文（窗格组件调用）
 *
 * @returns 共享上下文
 */
export function usePaneContext(): PaneContext {
    const context = inject(PANE_CONTEXT_KEY)
    if (!context) {
        throw new Error('编辑器窗格上下文未提供：请确认组件在 FileView 的窗格树内渲染')
    }
    return context
}
