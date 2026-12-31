<!--
    编辑器窗格（拆分树叶子）
    单个窗格的完整编辑界面：标签和操作栏、查找 / 替换栏、编辑槽与状态栏。
    操作栏 / 查找栏 / 状态栏只在激活窗格渲染（它们作用于全局激活标签）；
    非激活窗格只显示标签栏与编辑内容，点击即激活。
    标签可拖动：拖到窗格边缘拆分出新窗格、拖到其它窗格并入（落点高亮遮罩）。
-->
<script setup lang="ts">
/**
 * 编辑器窗格组件
 * 共享状态与回调经 pane-context 注入（文件池、编辑器实例、查找栏、预览辅助等），
 * 组件本身只负责本窗格的渲染与拖拽落点判定。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, useId, watch, type Directive } from 'vue'
import type { GenieInstance } from 'genie-web'
import {
    createGenieSurface,
    destroyGenieSurface,
    genieSurfaceEnabled,
    hideGenieSurface
} from '../../utils/genie-surface'
import FileEditor from '../FileEditor.vue'
import MarkdownFlowchart from './MarkdownFlowchart.vue'
import { shortcutAction, shortcutLabel } from '../../utils/shortcuts'
import EmptyState from '../EmptyState.vue'
import { usePaneContext } from '../../views/file-view/pane-context'
import { vMdTables } from '../../utils/markdown-table'
import { htmlToMarkdown } from '../../utils/markdown-edit'
import { clipboardImage, markdownImage, savePastedImage } from '../../utils/clipboard-image'
import { corexFileUrl, renderMarkdownBlocks } from '../../utils/markdown'
import { showToast } from '../toast'
import { markdownSourceLines, replaceMarkdownTableCell } from '../../utils/markdown-table-source'
import type { MarkdownTableOptions } from '../../utils/markdown-table'
import type { EditorPane, OpenFile, PaneEdge } from '../../views/file-view/types'
import {
    IconChevronDown,
    IconChevronUp,
    IconFile,
    IconFileEdit,
    IconFileText,
    IconLink,
    IconOpenInNew,
    IconPin,
    IconPlus,
    IconReplace,
    IconReplaceAll,
    IconSearch,
    IconSwapHoriz,
    IconX
} from '../icons'
import Modal from '../Modal.vue'

const props = defineProps<{
    /** 本窗格节点（来自布局树） */
    pane: EditorPane
}>()

const ctx = usePaneContext()

/** 预览编辑回写当前文件，继续复用保存、自动保存与关闭确认。 */
function tableOptions(file: OpenFile): MarkdownTableOptions {
    return { stateKey: file.path }
}

/** 每个窗格独立滚动标签，并使用自己的文件切换菜单。 */
const tabsRef = ref<HTMLElement | null>(null)
const tabListId = useId()
const tabListPanel = ref<HTMLElement | null>(null)
const tabQuery = ref('')

// ============================================================
// ============================================================
// 预览实时编辑：正文整篇可直接改，输入后按块回写 Markdown 源码
// ============================================================

/** 各块富文本容器（块序号 → 容器元素） */
const blockRefs = new Map<string, Map<number, HTMLElement>>()

function blockRef(file: OpenFile, index: number): HTMLElement | undefined {
    return blockRefs.get(file.path)?.get(index)
}
/** 选中文字后的格式工具条位置（null 表示不显示） */
const formatBar = ref<{ x: number; y: number; below: boolean } | null>(null)
/** 正在编辑的块序号（格式工具条归属该块） */
let activeBlockIndex = -1
/** 输入后回写的防抖定时器（按块合并高频输入） */
const writeTimers = new Map<number, ReturnType<typeof setTimeout>>()
const editedCells = new WeakMap<HTMLElement, HTMLTableCellElement>()
const composingBlocks = new WeakSet<HTMLElement>()
const committedBlockDoms = new WeakSet<HTMLElement>()

/** 只回写被编辑的表格单元格，保留其他单元格和对齐标记。 */
function editedBlockSource(file: OpenFile, index: number, host: HTMLElement): string {
    const block = file.renderedBlocks?.[index]
    const cell = editedCells.get(host)
    const table = cell?.closest<HTMLTableElement>('table[data-md-table-line]')
    if (block && cell && table) {
        const next = replaceMarkdownTableCell(
            file.content,
            {
                tableLine: Number(table.dataset.mdTableLine),
                row: Number(cell.dataset.mdRow),
                col: Number(cell.dataset.mdCol)
            },
            htmlToMarkdown(cell.innerHTML)
        )
        const lines = markdownSourceLines(file.content)
        if (next !== null && lines[block.startLine] && lines[block.endLine - 1]) {
            const start = lines[block.startLine].start
            const end = lines[block.endLine - 1].end + next.length - file.content.length
            return next.slice(start, end).replace(/\r\n/g, '\n')
        }
        return ctx.blockSource(file, block.startLine, block.endLine)
    }
    return htmlToMarkdown(host.innerHTML)
}

/** 回写防抖间隔（毫秒）：停止输入后再解析，避免每个字符都整块重排 */
const BLOCK_WRITE_DEBOUNCE_MS = 400

/**
 * 收集块容器引用
 *
 * @param index 块序号
 * @param el 容器元素（卸载时为 null）
 */
function setBlockRef(file: OpenFile, index: number, el: unknown): void {
    if (el) {
        let refs = blockRefs.get(file.path)
        if (!refs) {
            refs = new Map()
            blockRefs.set(file.path, refs)
        }
        refs.set(index, el as HTMLElement)
    } else {
        const refs = blockRefs.get(file.path)
        refs?.delete(index)
        if (!refs?.size) blockRefs.delete(file.path)
    }
}

/**
 * 块内容变化：防抖后把该块 HTML 转回 Markdown 写进源码
 *
 * 写回后不重新渲染该块（否则光标会跳），只有其它块的内容变化才更新对应 DOM。
 *
 * @param file 标签文件
 * @param index 块序号
 */
function onBlockInput(file: OpenFile, index: number, target?: Element): void {
    const host = blockRef(file, index)
    if (!host || composingBlocks.has(host)) return
    const anchor = window.getSelection()?.anchorNode
    const element = target ?? (anchor instanceof Element ? anchor : anchor?.parentElement)
    const cell = element?.closest<HTMLTableCellElement>('td[data-md-row], th[data-md-row]')
    const previous = writeTimers.get(index)
    if (previous) {
        clearTimeout(previous)
        if (host && cell && editedCells.get(host) && editedCells.get(host) !== cell) {
            const block = file.renderedBlocks?.[index]
            if (block) {
                const next = editedBlockSource(file, index, host)
                if (next !== ctx.blockSource(file, block.startLine, block.endLine)) {
                    ctx.replaceBlock(file, block.startLine, block.endLine, next, index)
                }
            }
        }
    }
    if (host && cell && host.contains(cell)) editedCells.set(host, cell)
    writeTimers.set(
        index,
        setTimeout(() => {
            if (composingBlocks.has(host)) return
            if (writeBlock(file, index, document.activeElement === host)) {
                writeTimers.delete(index)
            }
        }, BLOCK_WRITE_DEBOUNCE_MS)
    )
}

/** 输入法提交候选词后才允许把编辑 DOM 写回源码。 */
function onBlockComposition(event: CompositionEvent, file: OpenFile, index: number): void {
    const host = event.currentTarget as HTMLElement
    if (event.type === 'compositionstart') {
        composingBlocks.add(host)
    } else {
        composingBlocks.delete(host)
        onBlockInput(file, index)
    }
}

/** 聚焦时只回写不会拆分或合并块的修改，其余修改由失焦或保存提交。 */
function writeBlock(file: OpenFile, index: number, preserveBlock = false): boolean {
    const host = blockRef(file, index)
    const block = file.renderedBlocks?.[index]
    if (!host || !block) return true
    const next = editedBlockSource(file, index, host)
    if (!next || next === ctx.blockSource(file, block.startLine, block.endLine)) return true
    const written = ctx.replaceBlock(
        file,
        block.startLine,
        block.endLine,
        next,
        preserveBlock ? index : undefined
    )
    // 拆块后首块 HTML 可能和旧绑定相同，但它的编辑 DOM 仍包含已经拆出的新段。
    if (written && !preserveBlock && file.renderedBlocks?.[index]?.html === block.html) {
        committedBlockDoms.add(host)
    }
    return written
}

/** 在原选区保存图片并写回当前 Markdown 块。 */
function onBlockPaste(event: ClipboardEvent, file: OpenFile, index: number): void {
    const image = clipboardImage(event)
    const host = blockRef(file, index)
    const selection = window.getSelection()
    if (!image || !host || !selection?.rangeCount || !host.contains(selection.anchorNode)) return
    event.preventDefault()
    const range = selection.getRangeAt(0).cloneRange()
    const selected = range.toString()
    void savePastedImage(file.path, image)
        .then((path) => {
            if (
                !host.isConnected ||
                !host.contains(range.startContainer) ||
                !host.contains(range.endContainer) ||
                range.toString() !== selected
            ) {
                showToast('粘贴位置已变化，图片未插入', 'error')
                return
            }
            const img = document.createElement('img')
            img.src = corexFileUrl(path)
            img.dataset.mdSource = path
            img.alt = '图片'
            range.deleteContents()
            range.insertNode(img)
            onBlockInput(file, index, img)
        })
        .catch((error: unknown) => {
            showToast(
                `粘贴图片失败：${error instanceof Error ? error.message : String(error)}`,
                'error'
            )
        })
}

/** 空文档还没有块，在空态接收图片粘贴。 */
function onEmptyPaste(event: ClipboardEvent, file: OpenFile): void {
    const image = clipboardImage(event)
    if (!image) return
    event.preventDefault()
    const original = file.content
    void savePastedImage(file.path, image)
        .then((path) => {
            if (file.content !== original) {
                showToast('粘贴位置已变化，图片未插入', 'error')
                return
            }
            ctx.onContentChange(file, original + markdownImage(path))
        })
        .catch((error: unknown) =>
            showToast(
                `粘贴图片失败：${error instanceof Error ? error.message : String(error)}`,
                'error'
            )
        )
}

// 聚焦块保留浏览器的编辑 DOM，避免回写时丢失光标和滚动位置。
const vBlockHtml: Directive<HTMLElement, string> = {
    mounted(el, binding) {
        el.innerHTML = binding.value
    },
    beforeUpdate(el, binding) {
        if (binding.value === binding.oldValue && !committedBlockDoms.has(el)) return
        if (el === document.activeElement || el.contains(document.activeElement)) return
        committedBlockDoms.delete(el)
        const scroller = el.closest<HTMLElement>('.markdown-body')
        const top = scroller?.scrollTop ?? 0
        const left = scroller?.scrollLeft ?? 0
        el.innerHTML = binding.value
        if (scroller) {
            scroller.scrollTop = top
            scroller.scrollLeft = left
        }
    }
}

/**
 * 块失焦：立即把该块输入写回源码（不等防抖），并收起格式工具条
 *
 * @param file 标签文件
 * @param index 块序号
 */
function onBlockEditorBlur(file: OpenFile, index: number): void {
    const timer = writeTimers.get(index)
    if (formatBar.value) formatBar.value = null
    // 只选择文本不会触发 input，失焦时不可把表格 DOM 当作修改回写。
    if (!timer) return
    clearTimeout(timer)
    writeTimers.delete(index)
    const host = blockRef(file, index)
    if (host && !composingBlocks.has(host)) writeBlock(file, index)
}

// ============================================================
// 预览目录（大纲）
// ============================================================

/** 目录浮层是否展开 */
const outlineOpen = ref(false)

/** 目录是否固定为 Markdown 页面右侧侧边栏 */
const outlinePinned = ref(false)
const outlineRef = ref<HTMLElement | null>(null)
const outlineGenieSurface = ref(false)
let outlineGenie: GenieInstance | null = null
let outlineShow: Promise<void> | null = null
let outlineClose: Promise<void> | null = null
let outlineVersion = 0

onUnmounted(() => {
    outlineVersion++
    destroyGenieSurface(outlineGenie)
    outlineGenie = null
})

/** 各文件的标题大纲缓存（内容变化时按块列表重新计算） */
const outlineCache = new WeakMap<OpenFile, { html: string; items: OutlineItem[] }>()

/** 目录条目 */
interface OutlineItem {
    /** 块序号（点击滚动定位） */
    index: number
    /** 标题级别（1~6） */
    level: number
    /** 标题文字 */
    text: string
    line: number
}

/**
 * 取文件的标题大纲（块 HTML 未变化时复用缓存）
 *
 * @param file 标签文件
 * @returns 目录条目
 */
function outlineOf(file: OpenFile): OutlineItem[] {
    const signature = file.content
    const cached = outlineCache.get(file)
    if (cached && cached.html === signature) return cached.items
    const blocks = renderMarkdownBlocks(file.content)
    const items: OutlineItem[] = []
    blocks.forEach((block, index) => {
        const match = /<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/i.exec(block.html)
        if (!match) return
        const text = match[2]
            .replace(/<[^>]+>/g, '')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&amp;/g, '&')
            .replace(/&quot;/g, '"')
            .trim()
        if (!text) return
        items.push({ index, level: Number(match[1]), text, line: block.startLine + 1 })
    })
    outlineCache.set(file, { html: signature, items })
    return items
}

/** 展开目录浮层（指针移入图标区域时触发） */
async function showOutline(event: PointerEvent): Promise<void> {
    if (outlinePinned.value || (outlineOpen.value && !outlineClose)) return
    const wrap = event.currentTarget as HTMLElement
    const origin = (wrap.querySelector('.md-outline-rail') ?? wrap).getBoundingClientRect()
    const version = ++outlineVersion
    if (outlineClose) await outlineClose
    if (version !== outlineVersion || outlinePinned.value) return
    outlineOpen.value = true
    outlineGenieSurface.value = genieSurfaceEnabled()
    syncActiveHeading()
    await nextTick()
    if (version !== outlineVersion || !outlineRef.value || !outlineGenieSurface.value) return
    const instance = createGenieSurface({ target: outlineRef.value, origin, direction: 'auto' })
    if (!instance) {
        outlineGenieSurface.value = false
        return
    }
    outlineGenie = instance
    outlineShow = instance.show()
    try {
        await outlineShow
    } catch (error) {
        console.warn('文档目录动效展开失败', error)
        if (outlineGenie === instance && !outlineClose) {
            destroyGenieSurface(instance)
            outlineGenie = null
            outlineGenieSurface.value = false
        }
    } finally {
        outlineShow = null
    }
}

/** 收起目录浮层（指针移出整个横杠 + 面板区域时触发） */
function hideOutline(): void {
    if (outlinePinned.value) return
    const version = ++outlineVersion
    const instance = outlineGenie
    if (!instance) {
        outlineOpen.value = false
        return
    }
    if (outlineClose) return
    outlineClose = (async () => {
        try {
            if (outlineShow) await outlineShow
            await hideGenieSurface(instance)
        } catch (error) {
            console.warn('文档目录动效收回失败', error)
        } finally {
            destroyGenieSurface(instance)
            if (outlineGenie === instance) outlineGenie = null
            if (version === outlineVersion && !outlinePinned.value) outlineOpen.value = false
            outlineGenieSurface.value = false
            outlineClose = null
        }
    })()
}

/** 固定 / 取消固定：固定后停靠右侧，取消后回到左侧 hover 横杠模式 */
function toggleOutlinePin(): void {
    outlineVersion++
    destroyGenieSurface(outlineGenie)
    outlineGenie = null
    outlineGenieSurface.value = false
    outlinePinned.value = !outlinePinned.value
    outlineOpen.value = outlinePinned.value
    if (outlinePinned.value) void nextTick(syncActiveHeading)
}

/**
 * 当前所在标题的块序号（收起态横杠据此点亮，滚动联动）
 *
 * 取「已经滚过顶部的最新一个标题」：比可见性或比例判定更稳定，
 * 首屏、末尾、短文档都不会找不到归属。
 */
const activeHeadingIndex = ref(-1)

/** Markdown 预览滚动时刷新格式工具条状态与目录当前标题。 */
function onMarkdownScroll(): void {
    formatBar.value = null
    syncActiveHeading()
}

/**
 * 按当前滚动位置刷新高亮标题
 *
 * 用「块顶部相对滚动容器顶部」判断：块顶已越过容器顶（含 8px 容差）即算进入。
 * 直接从后往前找第一个满足条件的，避免每帧遍历全部标题。
 *
 * @author xiangwei
 */
function syncActiveHeading(): void {
    const file = activeFile.value
    if (!file) return
    const items = outlineOf(file)
    if (items.length === 0) {
        activeHeadingIndex.value = -1
        return
    }

    const body = ctx.markdownBodyOf(file.path)
    if (!body) {
        activeHeadingIndex.value = -1
        return
    }
    const bodyTop = body.getBoundingClientRect().top
    let current = items[0].index
    let currentTop = Number.NEGATIVE_INFINITY
    for (const item of items) {
        const block = body.querySelector<HTMLElement>(`[data-block-index="${item.index}"]`)
        if (!block) continue
        // content-visibility:auto 可能让远处块的几何位置采用估算值，不能遇到第一个
        // 尚未越线的标题就 break；扫描全部标题，取越过顶部的最近标题更稳。
        const relativeTop = block.getBoundingClientRect().top - bodyTop
        if (relativeTop <= 8 && relativeTop > currentTop) {
            current = item.index
            currentTop = relativeTop
        }
    }
    activeHeadingIndex.value = current
}

/**
 * 点击目录条目：把对应块滚动到预览可视区顶部
 *
 * @param file 标签文件
 * @param index 块序号
 */
const editorRefs = new Map<string, { goToLine: (line: number) => void }>()

function setEditorRef(path: string, el: unknown): void {
    ctx.setEditorRef(path, el)
    if (el) editorRefs.set(path, el as { goToLine: (line: number) => void })
    else editorRefs.delete(path)
}

function scrollToBlock(file: OpenFile, heading: OutlineItem): void {
    if (file.mode === 'edit') {
        editorRefs.get(file.path)?.goToLine(heading.line)
        return
    }
    const body = ctx.markdownBodyOf(file.path)
    const target = body?.querySelector<HTMLElement>(`[data-block-index="${heading.index}"]`)
    target?.scrollIntoView({ block: 'start', behavior: 'smooth' })
}

/**
 * 使用保存快捷键时，先写回当前块的修改。
 */
function onBlockEditorKeydown(event: KeyboardEvent): void {
    if (event.isComposing || composingBlocks.has(event.currentTarget as HTMLElement)) return
    if (shortcutAction(event, 'workspace') === 'save') {
        event.preventDefault()
        event.stopPropagation()
        const file = activeFile.value
        if (file) flushActiveFile(file)
        ctx.saveActive()
    }
}

/**
 * 立即把尚未写回的块全部落盘（切走 / 保存前调用）
 *
 * @param file 标签文件
 */
function flushActiveFile(file: OpenFile): void {
    writeTimers.forEach((timer, index) => {
        clearTimeout(timer)
        const host = blockRef(file, index)
        if (!host || composingBlocks.has(host)) return
        if (!writeBlock(file, index, document.activeElement === host)) host.blur()
    })
    writeTimers.clear()
}

/**
 * 选中文字后显示格式工具条（贴在选区上方）
 */
function onBlockEditorSelect(index: number): void {
    activeBlockIndex = index
    const file = activeFile.value
    const host = file ? blockRef(file, index) : undefined
    const selection = window.getSelection()
    if (!host || !selection || selection.isCollapsed || !selection.rangeCount) {
        formatBar.value = null
        return
    }
    if (!host.contains(selection.anchorNode) || !host.contains(selection.focusNode)) {
        formatBar.value = null
        return
    }
    const rect = selection.getRangeAt(0).getBoundingClientRect()
    const below = rect.top < 48
    formatBar.value = {
        x: rect.left + rect.width / 2,
        y: below ? rect.bottom : rect.top,
        below
    }
}

/**
 * 对选区套用行内格式（粗体 / 斜体 / 删除线）
 *
 * 用 execCommand 保持选区与撤销栈，标签由浏览器产出，写回时由
 * htmlToMarkdown 还原成 Markdown 标记；触发 input 以走统一回写。
 *
 * @param command 命令名
 * @param file 标签文件
 */
function applyFormat(command: string, file: OpenFile): void {
    blockRef(file, activeBlockIndex)?.focus()
    document.execCommand(command, false)
    onBlockInput(file, activeBlockIndex)
    onBlockEditorSelect(activeBlockIndex)
}

/**
 * 给选区加链接（地址由用户输入）
 *
 * @param file 标签文件
 */
function applyLink(file: OpenFile): void {
    const url = window.prompt('链接地址', 'https://')
    if (!url) return
    blockRef(file, activeBlockIndex)?.focus()
    document.execCommand('createLink', false, url)
    onBlockInput(file, activeBlockIndex)
    onBlockEditorSelect(activeBlockIndex)
}

/**
 * 把选区设为标题级别（0 表示正文段落）
 *
 * @param level 标题级别
 * @param file 标签文件
 */
function applyHeading(level: number, file: OpenFile): void {
    blockRef(file, activeBlockIndex)?.focus()
    document.execCommand('formatBlock', false, level ? `h${level}` : 'p')
    onBlockInput(file, activeBlockIndex)
    onBlockEditorSelect(activeBlockIndex)
}

/** 窗格内标签文件列表（保持标签栏顺序，未打开完成的条目自动跳过） */
const files = computed(() =>
    props.pane.paths
        .map((path) => ctx.findFile(path))
        .filter((file): file is OpenFile => Boolean(file))
)
const matchingTabs = computed(() => {
    const query = tabQuery.value.trim().toLowerCase().replaceAll('\\', '/')
    if (!query) return files.value
    return files.value.filter((file) => {
        const text = file.temp ? `${file.name} 临时文件` : file.path.replaceAll('\\', '/')
        return text.toLowerCase().includes(query)
    })
})
/** 窗格激活标签文件（无激活标签时为 null） */
const activeFile = computed(() =>
    props.pane.active ? (ctx.findFile(props.pane.active) ?? null) : null
)
/** 本窗格是否当前激活窗格 */
const isActivePane = computed(() => ctx.panes.isActivePane(props.pane.id))
/** 是否多窗格布局（沉浸模式下只有单窗格才融入背景卡片，多窗格保留卡片圆角） */
const isMultiPane = computed(() => ctx.panes.panes.value.length > 1)
/** 本窗格是否首个叶子窗格（沉浸模式标签栏让位只作用于它） */
const isFirstPane = computed(() => ctx.panes.panes.value[0]?.id === props.pane.id)

/** 只滚动本窗格的标签栏，不移动编辑正文和外层工作区。 */
function revealActiveTab(): void {
    const strip = tabsRef.value
    const active = strip?.querySelector<HTMLElement>('.editor-tab.is-active')
    if (!strip || !active || ctx.wrapFileTabs.value || !strip.clientWidth) return
    const viewport = strip.getBoundingClientRect()
    const tab = active.getBoundingClientRect()
    if (tab.left < viewport.left) strip.scrollLeft += tab.left - viewport.left
    else if (tab.right > viewport.right) strip.scrollLeft += tab.right - viewport.right
}

const tabResize = new ResizeObserver(revealActiveTab)
onMounted(() => {
    if (tabsRef.value) tabResize.observe(tabsRef.value)
})
onUnmounted(() => tabResize.disconnect())
watch([() => props.pane.active, files], revealActiveTab, { flush: 'post' })

/** 普通滚轮横向浏览标签，触控板横滚与页面缩放仍由浏览器处理。 */
function scrollTabs(event: WheelEvent): void {
    const strip = tabsRef.value
    if (!strip || strip.scrollWidth <= strip.clientWidth || event.ctrlKey || event.deltaX) return
    event.preventDefault()
    strip.scrollLeft += event.deltaY
}

/** 从文件列表切换，再次选中当前文件时也将它滚回视野。 */
function selectOpenFile(path: string): void {
    tabListPanel.value?.hidePopover()
    ctx.activateTab(props.pane.id, path)
    void nextTick(revealActiveTab)
}

/** 搜索框按回车时切到第一项；输入法确认不触发切换。 */
function selectFirstMatch(event: KeyboardEvent): void {
    if (event.isComposing || !matchingTabs.value[0]) return
    event.preventDefault()
    selectOpenFile(matchingTabs.value[0].path)
}

/** 收起列表后清空搜索词，下次打开先显示所有标签。 */
function onTabListToggle(): void {
    if (!tabListPanel.value?.matches(':popover-open')) tabQuery.value = ''
}

/** 本窗格当前的拖拽落点区域（null 表示无高亮） */
const dropEdge = computed<PaneEdge | null>(() => {
    const drop = ctx.panes.drag.value.drop
    return drop && drop.paneId === props.pane.id ? drop.edge : null
})

/** 落点判定的最小窗格边长（小于它时只允许中心落点） */
const MIN_SIDE_PX = 160
/** 边缘拆分区域的最小 / 最大厚度 */
const MIN_BAND_PX = 48
const MAX_BAND_PX = 120

// ============================================================
// 状态栏「文件类型」：临时稿切换显示后缀，普通文件重命名
// ============================================================

/** 可选后缀列表（常用类型 + 中文说明） */
const FILE_TYPES: { ext: string; label: string }[] = [
    { ext: 'md', label: 'Markdown' },
    { ext: 'txt', label: '纯文本' },
    { ext: 'json', label: 'JSON' },
    { ext: 'html', label: 'HTML' },
    { ext: 'js', label: 'JavaScript' },
    { ext: 'ts', label: 'TypeScript' },
    { ext: 'vue', label: 'Vue' },
    { ext: 'css', label: 'CSS' },
    { ext: 'py', label: 'Python' },
    { ext: 'sh', label: 'Shell' },
    { ext: 'java', label: 'Java' },
    { ext: 'sql', label: 'SQL' },
    { ext: 'yaml', label: 'YAML' },
    { ext: 'xml', label: 'XML' },
    { ext: 'csv', label: 'CSV' },
    { ext: 'ini', label: 'INI 配置' },
    { ext: 'log', label: '日志' }
]

/** 「文件类型」弹窗开关 */
const fileTypeOpen = ref(false)

/** 当前激活文件后缀（不含点；无后缀 / 隐藏文件为空串） */
const currentExt = computed(() => {
    const name = activeFile.value?.name ?? ''
    const dot = name.lastIndexOf('.')
    return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
})

/**
 * 选择文件类型：临时稿可固定类型或恢复自动识别，普通文件更改后缀。
 *
 * @param ext 目标扩展名（不含点），或 auto 表示自动识别
 */
function chooseFileType(ext: string): void {
    fileTypeOpen.value = false
    const file = activeFile.value
    if (!file) return
    ctx.changeFileExt(file, ext)
}

/**
 * 点击窗格时激活（快捷键与操作栏作用于激活窗格）
 */
function onPaneMousedown(): void {
    if (!isActivePane.value) {
        ctx.activatePane(props.pane.id)
    }
}

/**
 * 双击标签栏空白处：新建临时文件标签（点击到已有标签时不响应）
 *
 * @param event 鼠标事件
 */
function onTabsDblclick(event: MouseEvent): void {
    if ((event.target as HTMLElement).closest('.editor-tab, button')) return
    onPaneMousedown()
    ctx.createTempTab()
}

/** 加号也支持键盘操作，并在新建前激活所属窗格。 @author xiangwei */
function onNewTabClick(event: MouseEvent): void {
    if (event.detail > 1) return
    onPaneMousedown()
    ctx.createTempTab()
}

/**
 * 查找输入框模板 ref 回调（写入共享 context 的 ref）
 *
 * @param el 输入框元素（卸载时为 null）
 */
function setFindInput(el: unknown): void {
    ctx.search.inputRef.value = (el as HTMLInputElement | null) ?? null
}

// ============================================================
// 标签拖拽（拆分窗格 / 跨窗格移动）
// ============================================================

/**
 * 标签拖拽开始：记录来源窗格并写入拖拽数据
 *
 * @param file 拖拽的标签文件
 * @param event 拖拽事件
 */
function onTabDragStart(file: OpenFile, event: DragEvent): void {
    ctx.panes.startDrag(file.path, props.pane.id)
    if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move'
        // 自定义类型供本应用识别（text/plain 兜底，dragover 阶段读取不到 data）
        event.dataTransfer.setData('application/x-corex-tab', file.path)
        event.dataTransfer.setData('text/plain', file.path)
    }
    document.body.classList.add('is-pane-dragging')
}

/**
 * 标签拖拽结束（含取消）：无条件清理拖拽状态与全局样式
 */
function onTabDragEnd(): void {
    document.body.classList.remove('is-pane-dragging')
    ctx.panes.endDrag()
}

/**
 * 按指针到窗格四边的距离判定落点区域
 *
 * 距离最近边小于 band 即该边（拆分），否则为中心（并入）：band 取窗格短边的 25%，
 * 夹在 [48, 120] 之间；窗格过小时（任一边小于 160px）只允许中心落点。
 *
 * @param event 拖拽事件
 * @param rect 窗格包围盒
 * @returns 落点区域
 */
function resolveEdge(event: DragEvent, rect: DOMRect): PaneEdge {
    if (Math.min(rect.width, rect.height) < MIN_SIDE_PX) return 'center'
    const dx = event.clientX - rect.left
    const dy = event.clientY - rect.top
    const distances = {
        left: dx,
        right: rect.width - dx,
        top: dy,
        bottom: rect.height - dy
    }
    const band = Math.max(
        MIN_BAND_PX,
        Math.min(Math.min(rect.width, rect.height) * 0.25, MAX_BAND_PX)
    )
    const nearest = Math.min(distances.left, distances.right, distances.top, distances.bottom)
    if (nearest > band) return 'center'
    if (nearest === distances.left) return 'left'
    if (nearest === distances.right) return 'right'
    if (nearest === distances.top) return 'top'
    return 'bottom'
}

/**
 * 计算中心落点在标签栏中的插入锚点
 *
 * 多行按鼠标所在行判定，再以标签横向中点为界。
 *
 * @param event 拖拽事件
 * @returns 锚点标签路径或 null
 */
function resolveInsertAnchor(event: DragEvent): string | null {
    const host = tabsRef.value
    if (!host || !host.contains(event.target as Node | null)) return null
    const tabEls = host.querySelectorAll<HTMLElement>('[data-tab]')
    for (const el of tabEls) {
        const rect = el.getBoundingClientRect()
        if (event.clientY > rect.bottom) continue
        if (event.clientY < rect.top || event.clientX < rect.left + rect.width / 2) {
            return el.dataset.tab ?? null
        }
    }
    return null
}

/**
 * 拖拽悬停：计算并更新落点高亮
 *
 * 绑定在窗格根部（capture 阶段，先于 CodeMirror 处理并阻止其默认行为）；
 * 同窗格单标签拖到边缘时视为无效落点（拆分后源窗格立即清空会自我合并，视觉闪烁）。
 *
 * @param event 拖拽事件
 */
function onDragOver(event: DragEvent): void {
    const state = ctx.panes.drag.value
    if (!state.path || !state.fromPaneId) return
    event.preventDefault()
    event.stopPropagation()
    if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'move'
    }
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    const inTabBar = (event.target as HTMLElement | null)?.closest('.editor-tabs')
    const edge = inTabBar ? 'center' : resolveEdge(event, rect)
    if (edge !== 'center' && state.fromPaneId === props.pane.id && files.value.length <= 1) {
        ctx.panes.updateDrop(null)
        return
    }
    ctx.panes.updateDrop({
        paneId: props.pane.id,
        edge,
        beforePath: edge === 'center' ? resolveInsertAnchor(event) : null
    })
}

/**
 * 拖拽离开窗格：清空本窗格的落点高亮（进入子元素不触发）
 *
 * @param event 拖拽事件
 */
function onDragLeave(event: DragEvent): void {
    const host = event.currentTarget as HTMLElement
    const related = event.relatedTarget as Node | null
    if (related && host.contains(related)) return
    const drop = ctx.panes.drag.value.drop
    if (drop && drop.paneId === props.pane.id) {
        ctx.panes.updateDrop(null)
    }
}

/**
 * 拖拽放置：按落点拆分或并入目标窗格
 *
 * @param event 拖拽事件
 */
async function onDrop(event: DragEvent): Promise<void> {
    const state = ctx.panes.drag.value
    const drop = state.drop
    event.preventDefault()
    event.stopPropagation()
    if (!state.path || !state.fromPaneId || !drop) {
        ctx.panes.endDrag()
        return
    }
    ctx.panes.endDrag()
    document.body.classList.remove('is-pane-dragging')
    await ctx.dropTab(state.path, state.fromPaneId, drop.paneId, drop.edge, drop.beforePath)
}
</script>

<template>
    <section
        class="editor-pane"
        :class="{
            'is-active-pane': isActivePane,
            'is-first-pane': isFirstPane,
            'is-multi-pane': isMultiPane
        }"
        @mousedown.capture="onPaneMousedown"
        @dragover.capture="onDragOver"
        @dragleave="onDragLeave"
        @drop.capture="onDrop"
    >
        <!-- 标签栏（双击空白处新建临时文件；标签可拖动拆分 / 跨窗格移动） -->
        <div class="editor-tabs" :class="{ 'is-single-row': !ctx.wrapFileTabs.value }">
            <div
                ref="tabsRef"
                class="tabs-list"
                title="双击空白处新建临时文件"
                @dblclick="onTabsDblclick"
                @wheel="scrollTabs"
            >
                <div
                    v-for="file in files"
                    :key="file.path"
                    :data-tab="file.path"
                    class="editor-tab"
                    :class="{ 'is-active': file.path === pane.active }"
                    :title="file.temp ? `临时文件 · ${shortcutLabel('save')} 另存为` : file.path"
                    draggable="true"
                    @dragstart="onTabDragStart(file, $event)"
                    @dragend="onTabDragEnd"
                    @click.middle.prevent="ctx.closeTab(file)"
                    @contextmenu.prevent="ctx.openTabMenu(file, $event)"
                >
                    <button
                        type="button"
                        class="tab-select"
                        :aria-pressed="file.path === pane.active"
                        @click="ctx.activateTab(pane.id, file.path)"
                    >
                        <IconFileEdit v-if="file.temp" class="tab-icon" />
                        <IconFile v-else-if="file.external" class="tab-icon" />
                        <IconFileText v-else class="tab-icon" />
                        <span class="tab-name">{{ file.name }}</span>
                    </button>
                    <button
                        type="button"
                        class="tab-close"
                        :title="ctx.isDirty(file) ? '关闭（有未保存的更改）' : '关闭'"
                        :aria-label="`关闭 ${file.name}`"
                        @click.stop="ctx.closeTab(file)"
                    >
                        <span v-if="ctx.isDirty(file)" class="tab-dirty" title="未保存"></span>
                        <IconX />
                    </button>
                </div>
            </div>
            <div class="tab-tools">
                <template v-if="files.length > 1">
                    <button
                        type="button"
                        class="tab-switch"
                        :popovertarget="tabListId"
                        title="搜索已打开的文件"
                        aria-label="搜索已打开的文件"
                    >
                        <IconSearch v-if="ctx.wrapFileTabs.value" aria-hidden="true" />
                        <template v-else>
                            {{ files.length }} <IconChevronDown aria-hidden="true" />
                        </template>
                    </button>
                    <div
                        :id="tabListId"
                        ref="tabListPanel"
                        class="popover-panel tab-list-panel"
                        popover="auto"
                        @toggle="onTabListToggle"
                    >
                        <div class="tab-list-search">
                            <IconSearch aria-hidden="true" />
                            <input
                                v-model="tabQuery"
                                class="field"
                                type="search"
                                autofocus
                                aria-label="搜索已打开的文件"
                                placeholder="搜索文件名或路径"
                                @keydown.enter="selectFirstMatch"
                            />
                        </div>
                        <div class="tab-list-results">
                            <button
                                v-for="file in matchingTabs"
                                :key="file.path"
                                type="button"
                                class="popover-item tab-option"
                                :aria-current="file.path === pane.active ? 'true' : undefined"
                                :title="file.temp ? file.name : file.path"
                                @click="selectOpenFile(file.path)"
                            >
                                <span class="tab-name">{{ file.name }}</span>
                                <span class="tab-option-path">{{
                                    file.temp ? '临时文件' : file.path
                                }}</span>
                            </button>
                            <p v-if="!matchingTabs.length" class="tab-list-empty" role="status">
                                没有匹配的已打开文件
                            </p>
                        </div>
                    </div>
                </template>
                <button
                    type="button"
                    class="new-tab"
                    :title="`新建临时文件（${shortcutLabel('newTemp')}），${shortcutLabel('save')} 另存为`"
                    aria-label="新建临时文件"
                    @click="onNewTabClick"
                >
                    <IconPlus aria-hidden="true" />
                </button>
            </div>
        </div>

        <!-- 未打开任何文件 -->
        <EmptyState
            v-if="!files.length"
            rail
            title="选择文件"
            sub="点击左侧文本文件以标签页打开，支持多文件同时编辑；其他文件可在编辑器确认后用系统应用打开。"
        />

        <!-- 激活标签内容 -->
        <template v-else-if="activeFile">
            <div class="viewer-body">
                <!-- 查找 / 替换搜索栏：仅激活窗格（全局单例状态） -->
                <div
                    v-if="isActivePane && !activeFile.external && ctx.search.open.value"
                    class="editor-searchbar"
                >
                    <div class="es-row">
                        <IconSearch class="es-icon" />
                        <input
                            :ref="setFindInput"
                            v-model="ctx.search.findText.value"
                            class="field es-field"
                            placeholder="查找"
                            @keydown.enter.prevent="ctx.search.findNext"
                            @keydown.shift.enter.exact.prevent="ctx.search.findPrev"
                            @keydown.esc="ctx.search.close"
                        />
                        <span v-if="ctx.search.matchInfo.value" class="es-count">
                            {{ ctx.search.matchInfo.value.current }}/{{
                                ctx.search.matchInfo.value.total
                            }}
                        </span>
                        <button
                            class="btn tiny ghost es-btn"
                            :class="{ 'is-on': ctx.search.replaceOpen.value }"
                            title="展开 / 收起替换"
                            aria-label="展开 / 收起替换"
                            :aria-pressed="ctx.search.replaceOpen.value"
                            @click="ctx.search.replaceOpen.value = !ctx.search.replaceOpen.value"
                        >
                            <IconReplace />
                        </button>
                        <button
                            class="btn tiny ghost es-btn"
                            title="上一个 (Shift+Enter)"
                            aria-label="查找上一个"
                            @click="ctx.search.findPrev"
                        >
                            <IconChevronUp />
                        </button>
                        <button
                            class="btn tiny ghost es-btn"
                            title="下一个 (Enter)"
                            aria-label="查找下一个"
                            @click="ctx.search.findNext"
                        >
                            <IconChevronDown />
                        </button>
                    </div>
                    <!-- 替换行：默认收起，点击「替换」按钮展开 -->
                    <Transition name="expand">
                        <div v-if="ctx.search.replaceOpen.value" class="es-row">
                            <IconSwapHoriz class="es-icon" />
                            <input
                                v-model="ctx.search.replaceText.value"
                                class="field es-field"
                                placeholder="替换为"
                                @keydown.enter.prevent="ctx.search.replaceNext"
                            />
                            <button
                                class="btn tiny ghost es-btn"
                                title="替换当前匹配 (Enter)"
                                aria-label="替换"
                                @click="ctx.search.replaceNext"
                            >
                                <IconReplace />
                            </button>
                            <button
                                class="btn tiny ghost es-btn"
                                title="全部替换"
                                aria-label="全部替换"
                                @click="ctx.search.replaceAll"
                            >
                                <IconReplaceAll />
                            </button>
                        </div>
                    </Transition>
                </div>

                <!-- 每个窗格内文件一个编辑槽位：仅激活的显示，其余 v-show 隐藏但保持挂载，
                     切换文件不销毁编辑器实例，各自保留滚动位置 / 光标 / 撤销历史 -->
                <div
                    v-for="file in files"
                    v-show="file.path === pane.active"
                    :key="file.path"
                    class="editor-slot"
                    :class="{
                        'has-md-outline':
                            file.mode === 'preview' &&
                            /\.(md|markdown)$/i.test(file.name) &&
                            isActivePane,
                        'is-outline-pinned':
                            file.mode === 'preview' &&
                            /\.(md|markdown)$/i.test(file.name) &&
                            isActivePane &&
                            outlinePinned
                    }"
                >
                    <div v-if="file.external" class="binary-note">
                        <IconFile class="binary-icon" />
                        <div class="binary-main">
                            <span class="binary-title">{{ file.name }}</span>
                            <span class="binary-sub">
                                此文件无法在编辑器中预览。点击下方按钮后，将使用系统默认应用打开。
                            </span>
                        </div>
                        <button
                            type="button"
                            class="btn primary binary-open-button"
                            @click="ctx.openWithSystem(file.path, file.name)"
                        >
                            <IconOpenInNew />
                            打开文件
                        </button>
                    </div>
                    <div v-else-if="file.loading" class="viewer-loading">正在读取文件…</div>
                    <FileEditor
                        v-else-if="file.mode === 'edit'"
                        :ref="(el) => setEditorRef(file.path, el)"
                        :model-value="file.content"
                        :name="file.name"
                        :path="file.path"
                        :temporary="file.temp"
                        :indent-size="ctx.indentSize.value"
                        @cursor-change="ctx.onCursorChange"
                        @scroll="syncActiveHeading"
                        @update:model-value="ctx.onContentChange(file, $event)"
                    />
                    <!-- HTML 文件预览：iframe 经 corex-file 协议加载（锚定文件根内），
                         沙箱隔离脚本；编辑后随时 Ctrl+W 关闭保存或切回预览重建 -->
                    <iframe
                        v-else-if="file.isHtml"
                        :ref="(el) => ctx.setHtmlIframeRef(file.path, el)"
                        :src="ctx.htmlPreviewSrc(file)"
                        class="html-preview"
                        sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads"
                    ></iframe>
                    <!-- 预览即编辑：每个顶层块都是可直接输入的富文本，停止输入后按块回写源码 -->
                    <div
                        v-else-if="file.renderedHtml"
                        :ref="(el) => ctx.setMarkdownRef(file.path, el)"
                        class="markdown-body"
                        @click="ctx.onMarkdownClick"
                        @scroll="onMarkdownScroll"
                    >
                        <template
                            v-for="(block, index) in file.renderedBlocks ?? []"
                            :key="`${file.path}#${index}`"
                        >
                            <MarkdownFlowchart
                                v-if="block.flowchart !== undefined"
                                :source="block.flowchart"
                                :data-block-index="index"
                            />
                            <div
                                v-else
                                :ref="(el) => setBlockRef(file, index, el)"
                                v-block-html="block.html"
                                v-md-tables="tableOptions(file)"
                                :data-block-index="index"
                                class="md-block md-block-input"
                                contenteditable="true"
                                spellcheck="false"
                                @input="onBlockInput(file, index)"
                                @compositionstart="onBlockComposition($event, file, index)"
                                @compositionend="onBlockComposition($event, file, index)"
                                @paste="onBlockPaste($event, file, index)"
                                @keydown="onBlockEditorKeydown"
                                @mouseup="onBlockEditorSelect(index)"
                                @keyup="onBlockEditorSelect(index)"
                                @blur="onBlockEditorBlur(file, index)"
                            ></div>
                        </template>
                        <p
                            v-if="!file.renderedBlocks?.length"
                            class="md-empty"
                            tabindex="0"
                            @paste="onEmptyPaste($event, file)"
                        >
                            （空内容，可粘贴图片）
                        </p>
                        <!-- 选中文字后浮现的格式工具条 -->
                        <Teleport to="body">
                            <div
                                v-if="formatBar && file.path === pane.active && isActivePane"
                                class="md-format-bar"
                                :class="{ 'is-below': formatBar.below }"
                                :style="{
                                    left: `clamp(110px, ${formatBar.x}px, calc(100vw - 110px))`,
                                    top: `${formatBar.y}px`
                                }"
                                @mousedown.prevent
                            >
                                <button
                                    class="fmt-btn fmt-bold"
                                    title="粗体"
                                    aria-label="粗体"
                                    @click="applyFormat('bold', file)"
                                >
                                    B
                                </button>
                                <button
                                    class="fmt-btn fmt-italic"
                                    title="斜体"
                                    aria-label="斜体"
                                    @click="applyFormat('italic', file)"
                                >
                                    I
                                </button>
                                <button
                                    class="fmt-btn fmt-strike"
                                    title="删除线"
                                    aria-label="删除线"
                                    @click="applyFormat('strikeThrough', file)"
                                >
                                    S
                                </button>
                                <button
                                    class="fmt-btn"
                                    title="链接"
                                    aria-label="链接"
                                    @click="applyLink(file)"
                                >
                                    <IconLink />
                                </button>
                                <span class="fmt-sep"></span>
                                <button
                                    class="fmt-btn"
                                    title="一级标题"
                                    @click="applyHeading(1, file)"
                                >
                                    H1
                                </button>
                                <button
                                    class="fmt-btn"
                                    title="二级标题"
                                    @click="applyHeading(2, file)"
                                >
                                    H2
                                </button>
                                <button class="fmt-btn" title="正文" @click="applyHeading(0, file)">
                                    正文
                                </button>
                            </div>
                        </Teleport>
                    </div>
                    <div v-else class="viewer-loading">正在渲染预览…</div>
                    <!-- 预览目录（大纲）：收起态是一列标题横杠（当前标题点亮），悬停展开成完整目录 -->
                    <div
                        v-if="
                            file.mode === 'preview' &&
                            /\.(md|markdown)$/i.test(file.name) &&
                            isActivePane
                        "
                        class="md-outline-wrap"
                        :class="{ 'is-open': outlineOpen, 'is-pinned': outlinePinned }"
                        @pointerenter="showOutline"
                        @pointerleave="hideOutline"
                    >
                        <!-- 收起态：每个标题一根横杠，级别越深越短；滚动到哪根就点亮哪根 -->
                        <div
                            v-if="!outlineOpen && outlineOf(file).length"
                            class="md-outline-rail"
                            role="group"
                            aria-label="文档目录"
                        >
                            <button
                                v-for="heading in outlineOf(file)"
                                :key="heading.index"
                                class="md-outline-bar"
                                :class="[
                                    `is-h${heading.level}`,
                                    { 'is-active': heading.index === activeHeadingIndex }
                                ]"
                                :title="heading.text"
                                :aria-label="heading.text"
                                :aria-current="
                                    heading.index === activeHeadingIndex ? 'location' : undefined
                                "
                                @click="scrollToBlock(file, heading)"
                            ></button>
                        </div>
                        <nav
                            v-else-if="outlineOpen"
                            :ref="
                                (el) => {
                                    if (file.path === pane.active)
                                        outlineRef = el as HTMLElement | null
                                }
                            "
                            class="md-outline"
                            :class="{ 'is-genie-surface': outlineGenieSurface }"
                            aria-label="文档目录"
                        >
                            <div class="md-outline-head">
                                <span class="md-outline-title">文档目录</span>
                                <button
                                    class="icon-btn md-outline-pin"
                                    :class="{ 'is-pinned': outlinePinned }"
                                    type="button"
                                    :title="outlinePinned ? '取消固定目录' : '固定到右侧'"
                                    :aria-label="outlinePinned ? '取消固定目录' : '固定目录到右侧'"
                                    :aria-pressed="outlinePinned"
                                    @click.stop="toggleOutlinePin"
                                >
                                    <IconPin />
                                </button>
                            </div>
                            <div class="md-outline-list">
                                <button
                                    v-for="heading in outlineOf(file)"
                                    :key="heading.index"
                                    class="md-outline-item"
                                    :class="[
                                        `is-h${heading.level}`,
                                        { 'is-active': heading.index === activeHeadingIndex }
                                    ]"
                                    :title="heading.text"
                                    @click="scrollToBlock(file, heading)"
                                >
                                    {{ heading.text }}
                                </button>
                                <p v-if="!outlineOf(file).length" class="md-outline-empty">
                                    该文档没有标题
                                </p>
                            </div>
                        </nav>
                    </div>
                </div>
            </div>

            <!-- 激活窗格将状态写到共用页底，同时保留窗格自己的文件类型操作。 -->
            <Teleport
                v-if="isActivePane && !activeFile.external && ctx.statusTarget.value"
                :to="ctx.statusTarget.value"
            >
                <div class="editor-statusbar">
                    <span v-if="activeFile.mode === 'edit'" class="status-item status-cursor">
                        行 {{ ctx.cursorPos.value.line }}，列 {{ ctx.cursorPos.value.col }}
                    </span>
                    <button
                        v-if="activeFile.mode === 'edit'"
                        class="status-item status-clickable"
                        :title="`点击切换缩进宽度（2 / 4 / 8 空格，当前 ${ctx.indentSize.value}）`"
                        @click="ctx.cycleIndent"
                    >
                        缩进：{{ ctx.indentSize.value }} 空格
                    </button>
                    <button
                        class="status-item status-clickable"
                        :title="
                            activeFile.temp
                                ? '文件类型（可自动识别或手动指定）'
                                : '文件类型（点击修改后缀）'
                        "
                        @click="fileTypeOpen = true"
                    >
                        {{ currentExt ? currentExt.toUpperCase() : '无后缀' }}
                    </button>
                    <span
                        class="status-item"
                        :title="`文件编码 ${ctx.encodingLabel(activeFile.encoding)}`"
                    >
                        {{ ctx.encodingLabel(activeFile.encoding) }}
                    </span>
                </div>
            </Teleport>
        </template>

        <!-- 拖拽落点高亮：四边拆分区域 / 中央并入区域（几何由 class 决定，颜色走令牌） -->
        <div v-if="dropEdge" class="pane-drop-overlay" :class="`is-${dropEdge}`"></div>

        <!-- 文件类型弹窗：点选常用后缀即生效（无确认按钮，Esc / 取消关闭） -->
        <Modal v-if="fileTypeOpen" title="修改文件类型" @close="fileTypeOpen = false">
            <p class="file-type-current">
                当前文件：<span class="file-type-name">{{ activeFile?.name }}</span>
            </p>
            <TransitionGroup tag="div" name="list" appear class="file-type-grid">
                <button
                    v-if="activeFile?.temp"
                    key="auto"
                    class="file-type-chip"
                    :class="{ 'is-current': !activeFile.draftFormatLocked }"
                    @click="chooseFileType('auto')"
                >
                    <span class="file-type-label">自动识别</span>
                </button>
                <button
                    v-for="(item, index) in FILE_TYPES"
                    :key="item.ext"
                    class="file-type-chip"
                    :class="{
                        'is-current':
                            item.ext === currentExt &&
                            (!activeFile?.temp || activeFile.draftFormatLocked)
                    }"
                    :style="{ '--item-delay': `${index * 26}ms` }"
                    @click="chooseFileType(item.ext)"
                >
                    <span class="file-type-ext">.{{ item.ext }}</span>
                    <span class="file-type-label">{{ item.label }}</span>
                </button>
            </TransitionGroup>
            <template #footer>
                <button class="btn ghost" @click="fileTypeOpen = false">取消</button>
            </template>
        </Modal>
    </section>
</template>

<style scoped src="./editor-pane.css"></style>
