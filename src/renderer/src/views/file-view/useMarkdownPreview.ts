/**
 * 文件管理视图 - Markdown 预览逻辑
 * 预览渲染（Worker 惰性创建，主线程回退）、预览模式搜索（DOM 高亮）、
 * 链接点击（Ctrl+点击在系统浏览器打开）。
 */
import { watch } from 'vue'
import { renderMarkdownBlocks } from '../../utils/markdown'
import { markdownSourceLines } from '../../utils/markdown-table-source'
import { openExternalUrl } from '../../utils/link'
import { showToast } from '../../components/toast'
import type { FileTabsApi } from './useFileTabs'
import type { MarkdownPreviewBlock, MarkdownSearchState, OpenFile } from './types'

/** Markdown 预览上限（字符）：超过上限禁止预览（仅支持编辑），避免大文档转换阻塞 */
const MARKDOWN_PREVIEW_LIMIT = 2 * 1024 * 1024
/** Markdown 预览渲染防抖（毫秒，编辑时合并高频变化） */
const MARKDOWN_RENDER_DEBOUNCE_MS = 200
/** 空内容渲染后的占位 HTML（区分「已渲染但内容为空」与「尚未渲染」） */
const EMPTY_MD_HTML = '<p class="md-empty">（空内容）</p>'

/** 文件管理视图 Markdown 预览逻辑接口 */
export interface MarkdownPreviewApi {
    setMarkdownRef: (path: string, el: unknown) => void
    isPreviewActive: () => boolean
    canPreview: (file: OpenFile) => boolean
    scheduleMarkdownRender: (file: OpenFile) => void
    onContentChanged: (file: OpenFile) => void
    currentMarkdownBody: () => HTMLElement | null
    markdownBodyOf: (path: string) => HTMLElement | null
    getReadingPosition: (path: string) => number
    restoreReadingPosition: (path: string, top: number) => void
    clearMarkdownSearch: () => void
    markdownSearchIn: (text: string) => void
    markdownSearchGo: (dir: 1 | -1) => void
    blockSource: (file: OpenFile, startLine: number, endLine: number) => string
    replaceBlock: (
        file: OpenFile,
        startLine: number,
        endLine: number,
        text: string,
        preserveIndex?: number
    ) => boolean
    getPreviewSelection: () => string
    onMarkdownClick: (event: MouseEvent) => void
    dispose: () => void
}

/**
 * 文件管理视图 Markdown 预览逻辑
 *
 * @param tabs 多标签编辑逻辑
 */
export function useMarkdownPreview(tabs: FileTabsApi): MarkdownPreviewApi {
    const { activePath, activeFile, editorSearchOpen, editorFindText, editorMatchInfo } = tabs

    /** 已打开文件 → Markdown 预览容器引用（按路径索引，预览模式搜索用） */
    const markdownRefs = new Map<string, HTMLElement>()
    /** 重新渲染时保留阅读位置，避免编辑表格后跳回文档顶部。 */
    const previewScroll = new Map<string, { top: number; left: number }>()
    /** Markdown 预览模式搜索状态（null 表示无搜索） */
    let mdSearch: MarkdownSearchState | null = null
    /** Markdown 预览渲染防抖定时器（合并高频输入） */
    let mdRenderTimer: ReturnType<typeof setTimeout> | null = null
    /** 预览链接普通点击的引导提示是否已展示（每次会话只提示一次，避免打扰） */
    let mdLinkHintShown = false

    /**
     * 收集 Markdown 预览容器引用（模板 ref 回调，卸载时传入 null 自动移除）
     *
     * @param path 文件路径
     * @param el 预览容器元素（卸载时为 null）
     */
    function setMarkdownRef(path: string, el: unknown): void {
        if (el) {
            const body = el as HTMLElement
            // Vue 在组件更新时会再次调用函数式 ref；同一节点不能重复恢复旧滚动位置。
            if (markdownRefs.get(path) === body) return
            markdownRefs.set(path, body)
            const scroll = previewScroll.get(path)
            if (scroll)
                requestAnimationFrame(() => {
                    if (!body.isConnected) return
                    body.scrollTop = scroll.top
                    body.scrollLeft = scroll.left
                })
        } else {
            const body = markdownRefs.get(path)
            if (body) previewScroll.set(path, { top: body.scrollTop, left: body.scrollLeft })
            markdownRefs.delete(path)
        }
    }

    /** 无预览节点时读取上次卸载记录的位置。 */
    function getReadingPosition(path: string): number {
        return markdownRefs.get(path)?.scrollTop ?? previewScroll.get(path)?.top ?? 0
    }

    /** 同时兼容快照恢复时已挂载与尚未渲染的预览。 */
    function restoreReadingPosition(path: string, top: number): void {
        const body = markdownRefs.get(path)
        previewScroll.set(path, { top, left: body?.scrollLeft ?? 0 })
        if (body)
            requestAnimationFrame(() => {
                if (markdownRefs.get(path) === body) body.scrollTop = top
            })
    }

    /**
     * 当前是否为 Markdown 预览模式（无编辑器实例，搜索走 DOM 高亮）
     *
     * @returns 是否预览模式
     */
    function isPreviewActive(): boolean {
        return activeFile.value?.mode === 'preview'
    }

    /**
     * Markdown 渲染完成后，若查找栏开着且有搜索文字且为预览模式，自动应用搜索高亮
     *
     * renderedHtml 赋值后 markdown-body 需等模板重渲染才挂载（ref 回调同步执行），
     * 必须延迟到下一帧再操作 DOM，否则容器为 null 导致搜索状态未建立（mdSearch 为空）。
     *
     * @param path 文件路径
     */
    function applyMarkdownSearchIfNeeded(path: string): void {
        if (path !== activePath.value || !editorSearchOpen.value || !editorFindText.value) return
        if (!isPreviewActive()) return
        requestAnimationFrame(() => {
            if (isPreviewActive()) {
                markdownSearchIn(editorFindText.value)
            }
        })
    }

    /**
     * 判断文件是否允许 Markdown 预览（超上限的文件仅支持编辑）
     *
     * @param file 标签文件
     * @returns 是否可预览
     */
    function canPreview(file: OpenFile): boolean {
        return file.content.length <= MARKDOWN_PREVIEW_LIMIT
    }

    /**
     * 调度 Markdown 预览渲染（防抖合并高频输入；仅预览模式按需渲染）
     *
     * @param file 标签文件
     */
    function scheduleMarkdownRender(file: OpenFile): void {
        if (!file.isMarkdown || file.mode !== 'preview' || file.renderedHtml) return
        // 超上限文件禁止预览（防御：直接置回编辑模式）
        if (!canPreview(file)) {
            file.mode = 'edit'
            return
        }
        if (mdRenderTimer) {
            clearTimeout(mdRenderTimer)
        }
        mdRenderTimer = setTimeout(() => {
            mdRenderTimer = null
            void renderMarkdownPreview(file)
        }, MARKDOWN_RENDER_DEBOUNCE_MS)
    }

    /**
     * 渲染 Markdown 预览：按顶层块渲染并缓存块列表（局部更新与预览编辑用）
     *
     * @param file 标签文件
     */
    async function renderMarkdownPreview(file: OpenFile): Promise<void> {
        if (file.renderedHtml) return
        // 超上限文件禁止预览（防御兜底）
        if (!canPreview(file)) return
        const blocks = renderMarkdownBlocks(file.content)
        // 空内容渲染结果为空串：用空态占位区分「已渲染」与「未渲染」
        file.renderedBlocks = blocks
        file.renderedSource = file.content
        file.renderedHtml = blocks.length
            ? blocks.map((block) => block.html).join('\n')
            : EMPTY_MD_HTML
        // 渲染完成后：查找栏开着时自动应用搜索高亮
        applyMarkdownSearchIfNeeded(file.path)
    }

    /**
     * 编辑内容变化后的预览失效与按需重渲染（仅 Markdown 文件有效）
     *
     * @param file 标签文件
     */
    function onContentChanged(file: OpenFile): void {
        if (!file.isMarkdown) return
        file.renderedHtml = ''
        file.renderedBlocks = undefined
        scheduleMarkdownRender(file)
    }

    /**
     * 取指定源码块的原始文本（预览内编辑的编辑框初值）
     *
     * @param file 标签文件
     * @param startLine 块首行行号（0 起始）
     * @param endLine 块末行行号 + 1
     * @returns 块源码（不含结尾换行）
     */
    function blockSource(file: OpenFile, startLine: number, endLine: number): string {
        return markdownSourceLines(file.content)
            .slice(startLine, endLine)
            .map((line) => line.text)
            .join('\n')
    }

    /**
     * 用新文本替换指定源码块，只更新变化的块（不整篇重排，滚动位置不动）
     *
     * 用「公共前缀 + 公共后缀」对齐新旧块列表：未变化的块保留原对象，
     * 逐块渲染时这些块的 DOM 完全不动（v-html 值不变不会重设 innerHTML），
     * 因此滚动条位置、表格拖拽列宽等 DOM 状态天然保留。
     *
     * @param file 标签文件
     * @param startLine 原块首行行号（0 起始）
     * @param endLine 原块末行行号 + 1
     * @param text 新的块源码
     * @param preserveIndex 正在输入的块序号；范围不能与该块的编辑 DOM 脱节
     * @returns 是否成功写回
     */
    function replaceBlock(
        file: OpenFile,
        startLine: number,
        endLine: number,
        text: string,
        preserveIndex?: number
    ): boolean {
        const lines = markdownSourceLines(file.content)
        if (startLine < 0 || endLine > lines.length || startLine >= endLine) return false
        const raw = file.content
        const startOffset = lines[startLine].start
        const endOffset = lines[endLine - 1].end
        const newline = raw.includes('\r\n') ? '\r\n' : '\n'
        const next =
            raw.slice(0, startOffset) + text.replace(/\r?\n/g, newline) + raw.slice(endOffset)
        if (next === raw) return true
        const blocks = renderMarkdownBlocks(next)
        const previous = file.renderedBlocks ?? []
        if (preserveIndex !== undefined) {
            const edited = blocks[preserveIndex]
            if (
                blocks.length !== previous.length ||
                edited?.startLine !== startLine ||
                edited.endLine !== startLine + markdownSourceLines(text).length
            ) {
                return false
            }
        }
        file.renderedBlocks = mergeBlocks(previous, blocks)
        file.renderedSource = next
        file.renderedHtml = blocks.length
            ? blocks.map((block) => block.html).join('\n')
            : EMPTY_MD_HTML
        file.content = next
        return true
    }

    /**
     * 合并新旧块列表：相同的首尾块复用旧对象（DOM 不重建）
     *
     * @param oldBlocks 旧块列表
     * @param newBlocks 新块列表
     * @returns 合并后的块列表
     */
    function mergeBlocks(
        oldBlocks: MarkdownPreviewBlock[],
        newBlocks: MarkdownPreviewBlock[]
    ): MarkdownPreviewBlock[] {
        let head = 0
        while (
            head < oldBlocks.length &&
            head < newBlocks.length &&
            oldBlocks[head].html === newBlocks[head].html
        ) {
            head++
        }
        let tail = 0
        while (
            tail < oldBlocks.length - head &&
            tail < newBlocks.length - head &&
            oldBlocks[oldBlocks.length - 1 - tail].html ===
                newBlocks[newBlocks.length - 1 - tail].html
        ) {
            tail++
        }
        // 即使 HTML 相同，前面增删行后块的源码范围也可能改变。
        return newBlocks.map((block, index) => {
            const oldIndex = index < head ? index : oldBlocks.length - (newBlocks.length - index)
            const previous =
                index < head || index >= newBlocks.length - tail ? oldBlocks[oldIndex] : undefined
            return previous &&
                previous.startLine === block.startLine &&
                previous.endLine === block.endLine
                ? previous
                : block
        })
    }

    /**
     * 获取当前激活文件的 Markdown 预览容器
     *
     * @returns 预览容器或 null
     */
    function currentMarkdownBody(): HTMLElement | null {
        return activePath.value ? (markdownRefs.get(activePath.value) ?? null) : null
    }

    /**
     * 取指定文件的预览容器（目录跳转定位用）
     *
     * @param path 文件路径
     * @returns 预览容器或 null
     */
    function markdownBodyOf(path: string): HTMLElement | null {
        return markdownRefs.get(path) ?? null
    }

    /**
     * 清理 Markdown 预览中的搜索高亮（把 mark 元素还原为文本节点）
     */
    function clearMarkdownSearch(): void {
        if (mdSearchRetry) {
            clearTimeout(mdSearchRetry)
            mdSearchRetry = null
        }
        if (!mdSearch) return
        for (const mark of mdSearch.marks) {
            mark.parentNode?.replaceChild(document.createTextNode(mark.textContent ?? ''), mark)
        }
        mdSearch = null
        editorMatchInfo.value = null
    }

    /** 容器未就绪时的搜索重试定时器（null 表示无待重试搜索） */
    let mdSearchRetry: ReturnType<typeof setTimeout> | null = null

    /**
     * 安排一次延迟搜索（容器未挂载 / 渲染未完成时）
     *
     * 重试期间输入框内容又变化的话，新一轮搜索的 clearMarkdownSearch
     * 会先取消本定时器，永远只有最后一次输入生效。
     *
     * @param text 关键字
     */
    function scheduleMarkdownSearch(text: string): void {
        if (!text) return
        if (mdSearchRetry) clearTimeout(mdSearchRetry)
        editorMatchInfo.value = null
        mdSearchRetry = setTimeout(() => {
            mdSearchRetry = null
            // 重试时刻关键字可能已被清空或改写：以当前输入为准
            if (!editorSearchOpen.value || !editorFindText.value) return
            markdownSearchIn(editorFindText.value)
        }, 150)
    }

    /**
     * 在 Markdown 预览 DOM 中执行搜索：高亮全部匹配并跳转到首个匹配
     *
     * 逐文本节点用 splitText 切分、用 <mark> 包裹匹配段，不破坏原有结构。
     * 容器尚未挂载（刚切到预览、渲染防抖中）时安排重试，
     * 避免搜索静默失败后只能靠「切编辑再切回」唤醒。
     *
     * @param text 关键字（空串时仅清理高亮）
     */
    function markdownSearchIn(text: string): void {
        const container = currentMarkdownBody()
        if (!container) {
            scheduleMarkdownSearch(text)
            return
        }
        // 渲染是异步防抖的：容器已挂载但块内容还没写入（首块为空占位）时同样重试
        if (text && !container.querySelector('.md-block')) {
            scheduleMarkdownSearch(text)
            return
        }
        clearMarkdownSearch()
        if (!text) return
        const keyword = text.toLowerCase()
        const marks: HTMLElement[] = []
        // 先收集全部文本节点（插入 mark 会改变树结构，遍历中直接处理即可）
        const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
        const textNodes: Text[] = []
        let node: Node | null
        while ((node = walker.nextNode())) {
            textNodes.push(node as Text)
        }
        for (let textNode of textNodes) {
            let lower = (textNode.nodeValue ?? '').toLowerCase()
            let index = lower.indexOf(keyword)
            while (index !== -1) {
                // 切分文本节点：前段保留，匹配段包进 mark，后段继续查找
                const tail = textNode.splitText(index)
                const rest = tail.splitText(text.length)
                const mark = document.createElement('mark')
                tail.parentNode?.insertBefore(mark, tail)
                mark.appendChild(tail)
                marks.push(mark)
                textNode = rest
                lower = (textNode.nodeValue ?? '').toLowerCase()
                index = lower.indexOf(keyword)
            }
        }
        mdSearch = marks.length ? { marks, current: 0, total: marks.length } : null
        if (!mdSearch) {
            editorMatchInfo.value = null
            return
        }
        editorMatchInfo.value = { current: 1, total: marks.length }
        marks[0].classList.add('md-search-current')
        marks[0].scrollIntoView({ block: 'center', behavior: 'smooth' })
    }

    /**
     * Markdown 预览搜索跳转（下一个 / 上一个）
     *
     * @param dir 方向：1 下一个，-1 上一个
     */
    function markdownSearchGo(dir: 1 | -1): void {
        if (!mdSearch || !mdSearch.total) return
        const { marks, total } = mdSearch
        marks[mdSearch.current]?.classList.remove('md-search-current')
        mdSearch.current = (mdSearch.current + dir + total) % total
        const mark = marks[mdSearch.current]
        mark.classList.add('md-search-current')
        mark.scrollIntoView({ block: 'center', behavior: 'smooth' })
        editorMatchInfo.value = { current: mdSearch.current + 1, total }
    }

    /**
     * 读取 Markdown 预览中选中的文本（选区需在预览容器内；无选中返回空串）
     *
     * @returns 选中文本
     */
    function getPreviewSelection(): string {
        const body = currentMarkdownBody()
        if (!body) return ''
        const selection = window.getSelection()
        if (!selection || selection.isCollapsed) return ''
        if (!body.contains(selection.anchorNode) || !body.contains(selection.focusNode)) return ''
        return selection.toString().trim()
    }

    /**
     * Markdown 预览链接点击处理：Ctrl/Cmd + 点击在系统浏览器打开，
     * 普通点击仅阻止默认导航并首次提示引导
     *
     * @param event 点击事件
     */
    function onMarkdownClick(event: MouseEvent): void {
        const target = event.target as HTMLElement | null
        const anchor = target?.closest('a') as HTMLAnchorElement | null
        if (!anchor || !anchor.href) return
        // 一律阻止默认行为：避免链接在应用窗口内跳转 / 误开新窗口
        event.preventDefault()
        if (event.ctrlKey || event.metaKey) {
            openExternalUrl(anchor.href)
            return
        }
        // 普通点击不打开链接，仅首次提示引导
        if (!mdLinkHintShown) {
            mdLinkHintShown = true
            showToast('按住 Ctrl 点击链接可在浏览器中打开', 'info')
        }
    }

    /**
     * 释放资源（页面卸载时调用）：清理防抖定时器
     */
    function dispose(): void {
        if (mdRenderTimer) {
            clearTimeout(mdRenderTimer)
            mdRenderTimer = null
        }
    }

    // Markdown 预览按需渲染：激活预览模式且无缓存时调度（打开 / 切换模式 / 内容失效后触发）
    watch(
        () => [activePath.value, activeFile.value?.mode],
        () => {
            const file = activeFile.value
            if (file?.isMarkdown && file.mode === 'preview') {
                scheduleMarkdownRender(file)
            }
        },
        { immediate: true }
    )

    return {
        setMarkdownRef,
        isPreviewActive,
        canPreview,
        scheduleMarkdownRender,
        onContentChanged,
        currentMarkdownBody,
        markdownBodyOf,
        getReadingPosition,
        restoreReadingPosition,
        clearMarkdownSearch,
        markdownSearchIn,
        markdownSearchGo,
        blockSource,
        replaceBlock,
        getPreviewSelection,
        onMarkdownClick,
        dispose
    }
}
