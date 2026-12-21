/**
 * 工作空间标题栏操作
 *
 * 编辑区的预览 / 编辑 / 查找 / 系统打开按钮放在顶部标题栏，标题栏在 App.vue、
 * 文件状态在 FileView，两者层级不相邻，用一份模块级状态桥接：
 * FileView 写入当前激活文件状态与回调，标题栏只读渲染。
 */
import { shallowRef } from 'vue'

/** 标题栏需要用到的当前文件状态与操作 */
export interface WorkspaceTitlebarState {
    /** 是否有激活文件（无文件时整组按钮隐藏） */
    hasFile: boolean
    /** 是否 Markdown（决定是否显示预览 / 编辑切换） */
    isMarkdown: boolean
    /** 是否 HTML（决定是否显示预览 / 编辑切换） */
    isHtml: boolean
    /** 当前查看模式 */
    mode: 'edit' | 'preview'
    /** 是否允许预览（Markdown 超限时禁用预览） */
    canPreview: boolean
    /** 临时文件即使为空也可以另存为 */
    canSave: boolean
    /** 当前文件是否需要另存为 */
    temp: boolean
    /** 是否开启了自动保存（关闭时才显示保存按钮） */
    autoSaveEnabled: boolean
    /** 查找 / 替换栏是否打开 */
    searchOpen: boolean
    /** 切换查看模式 */
    setMode: (mode: 'edit' | 'preview') => void
    /** 保存当前文件 */
    save: () => void
    /** 展开 / 收起查找栏 */
    toggleSearch: () => void
}

/** 当前工作空间的标题栏状态（null 表示没有可操作的文件） */
export const workspaceTitlebar = shallowRef<WorkspaceTitlebarState | null>(null)
