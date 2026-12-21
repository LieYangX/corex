<!--
    文本编辑器组件
    基于 CodeMirror 6，按文件类型语法高亮，浅/深双主题随设计令牌自动适配。
    通过 v-model 协议读写内容（props.modelValue + update:modelValue 事件），
    调用方（FileView 等）无需感知编辑器实现细节。
    注意：外部内容变化时以 props.modelValue 为准同步文档；调用方可传
    :key 区分文件，让每个文件拥有独立编辑器实例（各自的撤销历史与滚动位置）。
-->
<script setup lang="ts">
/**
 * 文本编辑器组件（CodeMirror 6 实现）
 * 按文件名识别语言进行语法高亮，内容经 v-model 协议回传父级。
 */
import { Compartment, EditorState } from '@codemirror/state'
import type { Extension, Range } from '@codemirror/state'
import {
    Decoration,
    drawSelection,
    EditorView,
    keymap,
    lineNumbers,
    ViewPlugin,
    WidgetType
} from '@codemirror/view'
import type { DecorationSet, ViewUpdate } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import {
    findNext,
    findPrevious,
    getSearchQuery,
    highlightSelectionMatches,
    replaceAll,
    replaceNext,
    SearchQuery,
    search,
    setSearchQuery
} from '@codemirror/search'
import {
    foldAll,
    foldCode,
    foldGutter,
    indentUnit,
    syntaxHighlighting,
    unfoldAll,
    unfoldCode
} from '@codemirror/language'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { detectLanguage } from '../utils/file-lang'
import { languageFor } from '../utils/editor-langs'
import { cmEditorTheme, cmHighlightStyle } from '../utils/editor-theme'
import { editorPairExtensions, editorPairs } from '../utils/editor-pairs'
import { findUrlAt, openExternalUrl, trimUrlTail, URL_RE } from '../utils/link'
import { canFormat, formatText, FORMAT_LABELS } from '../utils/format-text'
import { shortcutAction, type ShortcutId } from '../utils/shortcuts'
import { showToast } from './toast'
import { clipboardImage, markdownImage, savePastedImage } from '../utils/clipboard-image'
import { IconAutoFix, IconContentCopy, IconContentCut, IconContentPaste, IconLink } from './icons'

const editorCommands: Partial<Record<ShortcutId, (editor: EditorView) => boolean>> = {
    findNext,
    findPrevious,
    fold: foldCode,
    unfold: unfoldCode,
    foldAll,
    unfoldAll
}

/** 组件属性 */
const props = withDefaults(
    defineProps<{
        /** 编辑内容（v-model 绑定） */
        modelValue: string
        /** 文件名（用于识别语言） */
        name?: string
        /** 文件绝对路径，用于复制引用和保存粘贴图片。 */
        path?: string
        /** 未另存为的临时稿不提供文件引用。 */
        temporary?: boolean
        /** 预留：显式指定语言 ID，未传时按文件名识别 */
        language?: string
        /** 是否只读 */
        readonly?: boolean
        /** 缩进宽度（空格数，状态栏点击切换，默认 4） */
        indentSize?: number
    }>(),
    {
        name: '',
        path: '',
        language: '',
        readonly: false,
        indentSize: 4
    }
)

/** 组件事件 */
const emit = defineEmits<{
    'update:modelValue': [value: string]
    /** 光标位置变化（状态栏行 / 列展示；行 / 列均为 1 起始） */
    'cursor-change': [cursor: { line: number; col: number }]
}>()

/** URL 高亮装饰（与 Markdown 预览一致的强调色，悬浮加下划线 + 手型光标提示可点击） */
const urlMark = Decoration.mark({ class: 'cm-url' })

/**
 * URL 高亮视图插件：把网络链接标记为 .cm-url
 *
 * 仅处理视口内行（大文件不阻塞滚动），文档 / 视口变化时重算装饰；
 * 末尾标点（句点 / 逗号等）不纳入高亮，与预览成链规则保持一致。
 */
const urlHighlightPlugin = ViewPlugin.fromClass(
    class {
        /** 当前 URL 装饰集合 */
        decorations: DecorationSet

        constructor(view: EditorView) {
            this.decorations = this.compute(view)
        }

        update(update: ViewUpdate): void {
            // 文档或视口变化时重算装饰（光标等其它更新不动装饰，避免抖动）
            if (update.docChanged || update.viewportChanged) {
                this.decorations = this.compute(update.view)
            }
        }

        /**
         * 计算视口内的 URL 装饰
         *
         * @param view 编辑器视图
         * @returns 装饰集合
         */
        compute(view: EditorView): DecorationSet {
            const ranges: Range<Decoration>[] = []
            for (const range of view.visibleRanges) {
                // 视口起点所在行起逐行扫描，仅处理可见行，大文件不阻塞滚动
                let line = view.state.doc.lineAt(range.from)
                while (line.from <= range.to) {
                    URL_RE.lastIndex = 0
                    let match: RegExpExecArray | null
                    while ((match = URL_RE.exec(line.text)) !== null) {
                        const start = line.from + match.index
                        const url = trimUrlTail(match[0])
                        if (!url) continue
                        ranges.push(urlMark.range(start, start + url.length))
                    }
                    if (line.to >= range.to) break
                    line = view.state.doc.line(line.number + 1)
                }
            }
            return Decoration.set(ranges, true)
        }
    },
    { decorations: (v) => v.decorations }
)

/** 搜索命中装饰：普通匹配 / 当前匹配（选中态）两档配色 */
const searchHitMark = Decoration.mark({ class: 'cm-searchMatch' })
const searchHitActiveMark = Decoration.mark({ class: 'cm-searchMatch cm-searchMatch-selected' })

/**
 * 计算视口内的搜索命中装饰（当前选区所在的命中标为选中态）
 *
 * @param view 编辑器视图
 * @returns 装饰集合
 */
function computeSearchHits(view: EditorView): DecorationSet {
    const query = getSearchQuery(view.state)
    if (!query.search) {
        return Decoration.none
    }
    const selection = view.state.selection.main
    const ranges: Range<Decoration>[] = []
    for (const { from, to } of view.visibleRanges) {
        const cursor = query.getCursor(view.state, from, to)
        for (let next = cursor.next(); !next.done; next = cursor.next()) {
            const hit = next.value
            const active = hit.from === selection.from && hit.to === selection.to
            ranges.push((active ? searchHitActiveMark : searchHitMark).range(hit.from, hit.to))
        }
    }
    return Decoration.set(ranges, true)
}

/**
 * 搜索命中高亮插件（自定义实现）
 *
 * CM 内置的 searchHighlighter 带 `if (!panel ...) return Decoration.none` 前置条件——
 * 只有打开它自带的搜索面板才渲染命中高亮；本项目用自定义搜索栏（不打开 CM 面板），
 * 因此自行按 getSearchQuery 在视口内重算装饰，保证搜索后匹配位置始终可见
 * （编辑器失焦时 CM 不绘制选区，没有这层装饰就完全看不到搜索反馈）。
 */
const searchHighlightPlugin = ViewPlugin.fromClass(
    class {
        /** 当前命中装饰集合 */
        decorations: DecorationSet

        constructor(view: EditorView) {
            this.decorations = computeSearchHits(view)
        }

        update(update: ViewUpdate): void {
            const changed =
                update.docChanged ||
                update.viewportChanged ||
                update.selectionSet ||
                getSearchQuery(update.state).search !== getSearchQuery(update.startState).search
            if (changed) {
                this.decorations = computeSearchHits(update.view)
            }
        }
    },
    { decorations: (v) => v.decorations }
)

/** 内嵌图片语法正则（data: 图片：src 不含空白与右括号——base64 内嵌图的常见形态） */
const MD_IMAGE_B64_RE = /!\[[^\]]*\]\(data:image\/[^\s)]+\)/g

/**
 * 解析 base64 内嵌图片的原始字节数（按 data 负载长度反推，扣除尾部 padding）
 *
 * @param src 完整图片语法（含 ![](...) 整体）
 * @returns 可读大小（如 12.3KB）
 */
function imageBase64Size(src: string): string {
    const comma = src.indexOf(',')
    const payload = comma >= 0 ? src.slice(comma + 1) : src
    const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0
    const bytes = Math.max(0, Math.floor((payload.length * 3) / 4) - padding)
    if (bytes < 1024) return `${bytes}B`
    if (bytes < 1024 * 1024) return `${parseFloat((bytes / 1024).toFixed(1))}KB`
    return `${parseFloat((bytes / 1024 / 1024).toFixed(1))}MB`
}

/** 【图片 · 大小】占位块（Widget）：编辑模式隐藏超长 base64 图片语法 */
class MdImageChip extends WidgetType {
    /** 完整图片语法（用于计算大小与相等性比较） */
    private readonly syntax: string

    constructor(syntax: string) {
        super()
        this.syntax = syntax
    }

    eq(other: MdImageChip): boolean {
        return other.syntax === this.syntax
    }

    toDOM(): HTMLElement {
        const span = document.createElement('span')
        span.className = 'cm-image-chip'
        span.textContent = `【图片 · ${imageBase64Size(this.syntax)}】`
        span.title = '内嵌图片（base64），编辑时以占位显示，预览模式渲染原图'
        return span
    }
}

/** 图片折叠插件状态（ViewPlugin.define 返回值） */
interface ImageChipState {
    /** 当前图片折叠装饰集合 */
    decorations: DecorationSet
    /** 视图更新回调：文档 / 视口变化时重算装饰 */
    update(update: ViewUpdate): void
}

/**
 * 内嵌 base64 图片折叠插件：编辑模式用「【图片 · 大小】」占位替换超长 data URI 语法
 *
 * 仅 Markdown 文件生效（data: 图片语法为 Markdown 专用）；与 URL 高亮插件同策略，
 * 只处理视口内行，大文件滚动不阻塞。用 Decoration.replace + Widget 折叠，
 * 文档内容不变（保存仍写回原始语法）。
 *
 * @param isMarkdown 当前文件是否为 Markdown（按文件名识别，与 FileView 判定一致）
 * @returns CodeMirror 视图插件扩展
 */
function buildImageChipPlugin(isMarkdown: () => boolean): Extension {
    return ViewPlugin.define(
        (view: EditorView): ImageChipState => ({
            decorations: computeImageChips(view, isMarkdown()),
            update(update: ViewUpdate): void {
                // 文档或视口变化时重算装饰（光标等其它更新不动装饰，避免抖动）
                if (update.docChanged || update.viewportChanged) {
                    this.decorations = computeImageChips(update.view, isMarkdown())
                }
            }
        }),
        { decorations: (v) => v.decorations }
    )
}

/**
 * 计算视口内 base64 图片语法的折叠装饰（整段替换为占位块）
 *
 * @param view 编辑器视图
 * @param enabled 当前文件是否为 Markdown
 * @returns 装饰集合
 */
function computeImageChips(view: EditorView, enabled: boolean): DecorationSet {
    if (!enabled) {
        return Decoration.none
    }
    const ranges: Range<Decoration>[] = []
    for (const range of view.visibleRanges) {
        // 视口起点所在行起逐行扫描，仅处理可见行，大文件不阻塞滚动
        let line = view.state.doc.lineAt(range.from)
        while (line.from <= range.to) {
            MD_IMAGE_B64_RE.lastIndex = 0
            let match: RegExpExecArray | null
            while ((match = MD_IMAGE_B64_RE.exec(line.text)) !== null) {
                const from = line.from + match.index
                const to = from + match[0].length
                ranges.push(
                    Decoration.replace({ widget: new MdImageChip(match[0]) }).range(from, to)
                )
            }
            if (line.to >= range.to) break
            line = view.state.doc.line(line.number + 1)
        }
    }
    return Decoration.set(ranges, true)
}

/** 编辑器挂载容器 */
const host = ref<HTMLElement | null>(null)
/** CodeMirror 视图实例 */
let view: EditorView | null = null
const pendingImages = new Set<{ from: number; to: number; selected: string }>()
/** 内嵌图片折叠扩展（按文件名判定 Markdown：FileEditor 按 :key 每文件独立实例，名称不变） */
const imageChipPlugin = buildImageChipPlugin(() => /\.(md|markdown)$/i.test(props.name))

/**
 * 折叠标记 DOM（行号右侧的三角标记）
 *
 * 展开态三角朝下、折叠态朝右；形状与颜色由编辑器主题的 .cm-foldMarker 样式控制。
 *
 * @param open 当前行是否处于展开状态
 * @returns 折叠标记元素
 */
function foldMarkerDOM(open: boolean): HTMLElement {
    const marker = document.createElement('span')
    marker.className = open ? 'cm-foldMarker cm-foldMarker-open' : 'cm-foldMarker'
    marker.title = open ? '折叠' : '展开'
    return marker
}
/** 语言支持动态切换通道 */
const langCompartment = new Compartment()
const pairCompartment = new Compartment()
/** 只读状态动态切换通道 */
const readOnlyCompartment = new Compartment()
/** 缩进宽度动态切换通道（状态栏点击切换：2 / 4 / 8 空格） */
const indentCompartment = new Compartment()
/** Ctrl + 点击命中的链接（mousedown 记录，click 消费后清空） */
let ctrlClickUrl: string | null = null

/**
 * 编辑器内容 mousedown：Ctrl/Cmd 按下且点击位置命中网络链接时记录链接，
 * 并阻止 CodeMirror 默认的 Ctrl+点击加选区行为（capture 阶段拦截）
 *
 * @param event 鼠标事件
 */
function onContentMousedown(event: MouseEvent): void {
    if (!view || !(event.ctrlKey || event.metaKey)) return
    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
    if (pos == null) return
    const line = view.state.doc.lineAt(pos)
    const url = findUrlAt(line.text, pos - line.from)
    if (!url) return
    ctrlClickUrl = url
    event.preventDefault()
    event.stopPropagation()
}

/**
 * 编辑器内容 click：消费 mousedown 记录的链接，在系统浏览器中打开
 *
 * @param event 鼠标事件
 */
function onContentClick(event: MouseEvent): void {
    const url = ctrlClickUrl
    ctrlClickUrl = null
    if (!url) return
    event.preventDefault()
    event.stopPropagation()
    openExternalUrl(url)
}

/**
 * 解析当前语言扩展（显式 language 优先，否则按文件名识别）
 *
 * @returns CodeMirror 语言扩展
 */
function resolveLanguage(): Extension {
    return languageFor(props.language || detectLanguage(props.name))
}

/**
 * 初始化 CodeMirror 编辑器
 */
function createEditor(): void {
    if (!host.value) return
    const editorView = new EditorView({
        parent: host.value,
        state: EditorState.create({
            doc: props.modelValue,
            extensions: [
                EditorView.domEventHandlers({
                    keydown(event, editor) {
                        const action = shortcutAction(event, 'editor')
                        if (!action) return false
                        editorCommands[action]?.(editor)
                        return true
                    },
                    paste(event, editor) {
                        const image = clipboardImage(event)
                        if (
                            !image ||
                            props.readonly ||
                            !props.path ||
                            !/\.(md|markdown)$/i.test(props.name)
                        )
                            return false
                        event.preventDefault()
                        const { from, to } = editor.state.selection.main
                        const pending = { from, to, selected: editor.state.sliceDoc(from, to) }
                        pendingImages.add(pending)
                        void savePastedImage(props.path, image)
                            .then((path) => {
                                pendingImages.delete(pending)
                                if (
                                    view !== editor ||
                                    editor.state.sliceDoc(pending.from, pending.to) !==
                                        pending.selected
                                ) {
                                    showToast('粘贴位置已变化，图片未插入', 'error')
                                    return
                                }
                                editor.dispatch({
                                    changes: {
                                        from: pending.from,
                                        to: pending.to,
                                        insert: markdownImage(path)
                                    }
                                })
                            })
                            .catch((error: unknown) => {
                                pendingImages.delete(pending)
                                showToast(
                                    `粘贴图片失败：${error instanceof Error ? error.message : String(error)}`,
                                    'error'
                                )
                            })
                        return true
                    }
                }),
                lineNumbers(),
                foldGutter({ markerDOM: foldMarkerDOM }),
                history(),
                pairCompartment.of(resolveEditorPairs()),
                keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
                // 搜索状态与匹配高亮（查找 / 替换由父级经暴露方法驱动，不使用默认面板）
                search(),
                highlightSelectionMatches(),
                // 命中高亮（内置 searchHighlighter 需要打开 CM 搜索面板才渲染，这里自行实现）
                searchHighlightPlugin,
                // 网络链接高亮（强调色 + 悬浮下划线，与 Markdown 预览一致）
                urlHighlightPlugin,
                // base64 内嵌图片折叠（编辑模式以「【图片 · 大小】」占位，避免超长 data URI 铺满视口）
                imageChipPlugin,
                // 刻意不引入 EditorView.lineWrapping：编辑器统一不自动换行，长行横向滚动
                //（换行会让 Markdown 表格 / 数据字典等长行内容错乱难读；CM 默认 white-space: pre）
                // 隐藏浏览器原生光标 / 选区，改用可定制的绘制光标（颜色、粗细、高度均受控）
                drawSelection(),
                // 缩进宽度（indentUnit 控制 Tab / 缩进行为，tabSize 控制字符显示宽度）
                indentCompartment.of(indentExt(props.indentSize)),
                cmEditorTheme,
                syntaxHighlighting(cmHighlightStyle),
                langCompartment.of(resolveLanguage()),
                readOnlyCompartment.of(EditorState.readOnly.of(props.readonly)),
                EditorView.updateListener.of((update) => {
                    // 文档变化时同步回父级（保持脏检查与保存按钮状态）
                    if (update.docChanged) {
                        for (const pending of pendingImages) {
                            pending.from = update.changes.mapPos(pending.from, 1)
                            pending.to = update.changes.mapPos(pending.to, 1)
                        }
                        emit('update:modelValue', update.state.doc.toString())
                    }
                    // 光标移动 / 选区变化时上报位置（状态栏行 / 列展示）
                    if (update.selectionSet || update.docChanged) {
                        const pos = update.state.selection.main.head
                        const line = update.state.doc.lineAt(pos)
                        emit('cursor-change', { line: line.number, col: pos - line.from + 1 })
                    }
                })
            ]
        })
    })
    view = editorView
    // Ctrl / Cmd + 点击网络链接：在系统浏览器打开（capture 阶段拦截，
    // 阻止 CodeMirror 默认的 Ctrl+点击加选区行为）
    editorView.contentDOM.addEventListener('mousedown', onContentMousedown, true)
    editorView.contentDOM.addEventListener('click', onContentClick, true)
}

/**
 * 生成缩进扩展（indentUnit + tabSize 同步为缩进宽度）
 *
 * @param size 缩进宽度（空格数）
 * @returns CodeMirror 扩展
 */
function indentExt(size: number): Extension {
    return [indentUnit.of(' '.repeat(size)), EditorState.tabSize.of(size)]
}

/** 按当前文件类型和偏好配置自动配对。 */
function resolveEditorPairs(): Extension {
    return editorPairExtensions(editorPairs.value, props.language || detectLanguage(props.name))
}

// 语言和配对设置变化时只重配扩展，保留文档和撤销历史。
watch(
    () => [props.name, props.language, editorPairs.value],
    () => {
        view?.dispatch({
            effects: [
                langCompartment.reconfigure(resolveLanguage()),
                pairCompartment.reconfigure(resolveEditorPairs())
            ]
        })
    }
)

// 缩进宽度变化（状态栏点击切换）时动态重配，无需重建编辑器
watch(
    () => props.indentSize,
    (size) => {
        view?.dispatch({ effects: indentCompartment.reconfigure(indentExt(size ?? 4)) })
    }
)

// 外部内容变化（如父级重置）时同步文档，避免编辑反馈循环（内容一致时跳过）。
// 大文件先用长度短路，避免每次变更都把全文 toString 后比较
watch(
    () => props.modelValue,
    (value) => {
        if (!view) return
        if (value.length === view.state.doc.length && view.state.doc.toString() === value) {
            return
        }
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } })
    }
)

// 只读状态变化时动态切换
watch(
    () => props.readonly,
    (readonly) => {
        view?.dispatch({
            effects: readOnlyCompartment.reconfigure(EditorState.readOnly.of(readonly))
        })
    }
)

onMounted(() => {
    createEditor()
    // 右键菜单外部点击关闭（fixed 定位菜单脱离文档流，需文档级监听）
    document.addEventListener('mousedown', onDocumentMousedown)
})

onBeforeUnmount(() => {
    document.removeEventListener('mousedown', onDocumentMousedown)
    if (view) {
        // 先移除链接点击监听，再销毁编辑器
        view.contentDOM.removeEventListener('mousedown', onContentMousedown, true)
        view.contentDOM.removeEventListener('click', onContentClick, true)
        view.destroy()
    }
    view = null
})

/**
 * 读取当前滚动位置（供父级在页签切换 / 页面缓存切换时保存）
 *
 * @returns 编辑器滚动条位置（像素）
 */
function getScrollTop(): number {
    return view?.scrollDOM.scrollTop ?? 0
}

/**
 * 恢复滚动位置（页签切换 / 页面缓存切换回来后调用）
 *
 * 页面切换时 CodeMirror 重新测量会把滚动条重置回顶部，
 * 此处手动写回保存值并请求重新测量视口。
 *
 * @param top 滚动位置（像素）
 */
function setScrollTop(top: number): void {
    if (!view || top <= 0) return
    view.scrollDOM.scrollTop = top
    view.requestMeasure()
}

/**
 * 读取光标位置（行 / 列，1 起始；状态栏展示与标签切换后恢复用）
 *
 * @returns 光标行列（无视图时返回第一行第一列）
 */
function getCursor(): { line: number; col: number } {
    if (!view) return { line: 1, col: 1 }
    const pos = view.state.selection.main.head
    const line = view.state.doc.lineAt(pos)
    return { line: line.number, col: pos - line.from + 1 }
}

/**
 * 设置查找关键字并跳转到首个匹配（关键字为空时清空搜索状态）
 *
 * @param text 查找关键字
 */
function applyFind(text: string): void {
    if (!view) return
    view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: text })) })
    if (text) {
        findNext(view)
    }
}

/**
 * 跳转到下一个匹配（搜索关键字为空时不做任何动作）
 *
 * 注意：CM6 的 findNext 在查询为空时会打开原生搜索面板，必须先判空。
 */
function findNextMatch(): void {
    if (!view || !getSearchQuery(view.state).search) return
    findNext(view)
}

/**
 * 跳转到上一个匹配（搜索关键字为空时不做任何动作）
 *
 * 注意：CM6 的 findPrevious 在查询为空时会打开原生搜索面板，必须先判空。
 */
function findPreviousMatch(): void {
    if (!view || !getSearchQuery(view.state).search) return
    findPrevious(view)
}

/**
 * 替换当前匹配为指定文本
 *
 * 新版命令签名 replaceNext(view) 只读当前 query，替换文本需经
 * setSearchQuery 的 replace 字段写入后触发。
 *
 * @param replacement 替换文本
 */
function replaceCurrent(replacement: string): void {
    if (!view) return
    const current = getSearchQuery(view.state)
    // 搜索关键字为空时替换无意义（空查询下 replaceNext 行为异常），跳过
    if (!current.search) return
    view.dispatch({
        effects: setSearchQuery.of(
            new SearchQuery({ search: current.search, replace: replacement })
        )
    })
    replaceNext(view)
}

/**
 * 替换全部匹配为指定文本
 *
 * @param replacement 替换文本
 */
function replaceAllMatches(replacement: string): void {
    if (!view) return
    const current = getSearchQuery(view.state)
    // 搜索关键字为空时替换无意义（空查询下 replaceAll 行为异常），跳过
    if (!current.search) return
    view.dispatch({
        effects: setSearchQuery.of(
            new SearchQuery({ search: current.search, replace: replacement })
        )
    })
    replaceAll(view)
}

/**
 * 清空搜索状态（取消全部匹配高亮）
 */
function clearSearch(): void {
    if (!view) return
    view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: '' })) })
}

/**
 * 读取当前匹配位置信息（无搜索关键字时返回 null）
 *
 * 与 SearchQuery 默认一致做不区分大小写的纯文本匹配，
 * 统计当前光标所在的匹配序号与匹配总数。
 *
 * @returns 当前匹配序号 / 匹配总数
 */
function getMatchInfo(): { current: number; total: number } | null {
    if (!view) return null
    const keyword = getSearchQuery(view.state).search
    if (!keyword) return null
    const text = view.state.doc.toString()
    // 当前主选区（findNext 选中匹配后选区区间即该匹配区间）
    const { from: selFrom, to: selTo } = view.state.selection.main
    // 转义正则特殊字符，保证按纯文本匹配
    const pattern = new RegExp(keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
    let total = 0
    let current = 0
    let match: RegExpExecArray | null
    while ((match = pattern.exec(text)) !== null) {
        total++
        const from = match.index
        const to = from + match[0].length
        // 选区区间恰好等于某匹配区间即为当前匹配（与 CodeMirror 高亮 selected 判断一致）
        if (selFrom === from && selTo === to) {
            current = total
        }
    }
    // 光标在所有匹配之外时按第一个计（下一次跳转会落到最近的匹配）
    if (current === 0 && total > 0) {
        current = 1
    }
    return { current, total }
}

/**
 * 聚焦编辑器（关闭查找栏后归还焦点）
 */
function focusEditor(): void {
    view?.focus()
}

/**
 * 读取当前选中文本（Ctrl+F 时带入搜索用；无选区时返回空串）
 *
 * @returns 选中文本
 */
function getSelectedText(): string {
    if (!view) return ''
    const { from, to } = view.state.selection.main
    return from === to ? '' : view.state.sliceDoc(from, to)
}

// ============================================================
// 右键菜单（剪切 / 复制 / 粘贴 / 格式化文档）
// ============================================================

/** 菜单根元素（外部点击关闭判定） */
const menuRef = ref<HTMLElement | null>(null)

/** 右键菜单状态（打开时捕获选区状态和文件引用） */
const contextMenu = ref<{
    x: number
    y: number
    hasSelection: boolean
    reference: string | null
} | null>(null)

/** 右键菜单格式化标签（按文件语言；不可格式化返回 null，不显示格式化项） */
const formatLabel = computed(() => {
    const lang = detectLanguage(props.name)
    return canFormat(lang) ? (FORMAT_LABELS[lang] ?? '文档') : null
})

/**
 * 编辑器区右键：阻止浏览器原生菜单，打开自定义菜单
 *
 * 菜单位置做视口边界适配（与文件树右键菜单一致），避免在窗口边缘弹出被裁切。
 *
 * @param event 鼠标事件
 */
function onEditorContextMenu(event: MouseEvent): void {
    if (!view) return
    // 菜单预估尺寸（clamp 用；实际宽度随内容，取保守值防边缘裁切）
    const menuWidth = 168
    const menuHeight = 178
    const x = Math.max(8, Math.min(event.clientX, window.innerWidth - menuWidth - 8))
    const y = Math.max(8, Math.min(event.clientY, window.innerHeight - menuHeight - 8))
    const { from, to, head } = view.state.selection.main
    const position =
        event.button === 2 ? view.posAtCoords({ x: event.clientX, y: event.clientY }, false) : head
    const line = view.state.doc.lineAt(position).number
    const reference = props.path && !props.temporary ? `${props.path}:${line}` : null
    contextMenu.value = { x, y, hasSelection: from !== to, reference }
}

/** 关闭右键菜单 */
function closeMenu(): void {
    contextMenu.value = null
}

/** 复制选中文本到系统剪贴板 */
async function menuCopy(): Promise<void> {
    const v = view
    closeMenu()
    if (!v) return
    const { from, to } = v.state.selection.main
    if (from === to) return
    try {
        await navigator.clipboard.writeText(v.state.sliceDoc(from, to))
        showToast('已复制', 'success')
    } catch {
        showToast('复制失败，请检查剪贴板权限', 'error')
    }
}

/** 复制菜单打开时的文件绝对路径及行号。 */
async function menuCopyReference(): Promise<void> {
    const reference = contextMenu.value?.reference
    closeMenu()
    if (!reference) return
    try {
        await navigator.clipboard.writeText(reference)
        showToast('已复制引用', 'success')
    } catch {
        showToast('复制引用失败，请检查剪贴板权限', 'error')
    }
}

/** 剪切选中文本（复制成功后删除选区） */
async function menuCut(): Promise<void> {
    const v = view
    closeMenu()
    if (!v) return
    const { from, to } = v.state.selection.main
    if (from === to) return
    try {
        await navigator.clipboard.writeText(v.state.sliceDoc(from, to))
        v.dispatch({ changes: { from, to, insert: '' } })
        v.focus()
        showToast('已剪切', 'success')
    } catch {
        showToast('剪切失败，原文未修改', 'error')
    }
}

/** 粘贴剪贴板文本到光标 / 选区 */
async function menuPaste(): Promise<void> {
    const v = view
    closeMenu()
    if (!v) return
    try {
        const text = await navigator.clipboard.readText()
        if (text == null) return
        v.dispatch(v.state.replaceSelection(text))
        v.focus()
    } catch {
        showToast('粘贴失败，请检查剪贴板权限', 'error')
    }
}

/**
 * 格式化整个文档（按文件语言：JSON / SQL / Markdown 等）
 *
 * 内容变化经 updateListener 自动 emit update:modelValue，
 * 父级脏标记与保存流程自然接管；失败 toast 提示原因。
 */
async function menuFormat(): Promise<void> {
    const v = view
    closeMenu()
    if (!v) return
    try {
        const formatted = await formatText(v.state.doc.toString(), detectLanguage(props.name))
        if (formatted !== v.state.doc.toString()) {
            v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: formatted } })
        }
    } catch (error) {
        showToast(error instanceof Error ? error.message : String(error), 'error')
    }
}

/**
 * 文档级 mousedown：点击菜单外部时关闭（右键菜单为 fixed 定位，脱离文档流）
 *
 * @param event 鼠标事件
 */
function onDocumentMousedown(event: MouseEvent): void {
    if (!contextMenu.value) return
    if (menuRef.value?.contains(event.target as Node)) return
    closeMenu()
}

/** 跳转到 Markdown 标题所在的源码行。 */
function goToLine(line: number): void {
    if (!view) return
    const pos = view.state.doc.line(Math.min(Math.max(line, 1), view.state.doc.lines)).from
    view.dispatch({
        selection: { anchor: pos },
        effects: EditorView.scrollIntoView(pos, { y: 'start' })
    })
    view.focus()
}

// 暴露滚动读写与查找 / 替换方法，供父级（FileView）保存滚动位置、驱动搜索栏
defineExpose({
    getScrollTop,
    setScrollTop,
    goToLine,
    getCursor,
    applyFind,
    findNextMatch,
    findPreviousMatch,
    replaceCurrent,
    replaceAllMatches,
    clearSearch,
    getMatchInfo,
    getSelectedText,
    focusEditor
})
</script>

<template>
    <div ref="host" class="file-editor-host" @contextmenu.prevent="onEditorContextMenu"></div>

    <!-- 编辑器右键菜单（剪切 / 复制 / 粘贴 / 格式化文档；样式复用全局 .ctx-menu）
         Teleport 到 body：脱离编辑区容器，不受 overflow / transform 裁剪，真正悬浮于视口 -->
    <Teleport to="body">
        <div
            v-if="contextMenu"
            ref="menuRef"
            class="ctx-menu editor-ctx-menu"
            :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }"
            @click.stop
            @contextmenu.prevent.stop
        >
            <button
                class="ctx-menu-item"
                :disabled="!contextMenu.hasSelection || readonly"
                @click="menuCut"
            >
                <IconContentCut />
                剪切
            </button>
            <button class="ctx-menu-item" :disabled="!contextMenu.hasSelection" @click="menuCopy">
                <IconContentCopy />
                复制
            </button>
            <button v-if="contextMenu.reference" class="ctx-menu-item" @click="menuCopyReference">
                <IconLink />
                复制引用
            </button>
            <button class="ctx-menu-item" :disabled="readonly" @click="menuPaste">
                <IconContentPaste />
                粘贴
            </button>
            <div v-if="formatLabel" class="ctx-menu-sep"></div>
            <button
                v-if="formatLabel"
                class="ctx-menu-item"
                :disabled="readonly"
                @click="menuFormat"
            >
                <IconAutoFix />
                格式化 {{ formatLabel }}
            </button>
        </div>
    </Teleport>
</template>

<style scoped>
/* 编辑器容器：撑满内容区（CodeMirror 自身 width/height: 100%）。
   不用 flex：flex 子项按内容宽度收缩，会导致编辑区不贴右缘 */
.file-editor-host {
    flex: 1;
    min-width: 0;
    min-height: 0;
}

/* 编辑区底部留白：文档最后一行下方保留约半个编辑器高度的空余，编辑到底部时不压抑
   （CodeMirror 默认内容上下仅 4px；编辑器几乎占满窗口高度，50vh 近似其一半，
   比固定像素值更能随窗口缩放自适应） */
.file-editor-host :deep(.cm-content) {
    padding-bottom: 50vh;
}

/* 光标：黑色加粗、贴合字形高度。
   用 scoped :deep() 提高优先级，覆盖 CodeMirror 基础主题的同名规则；
   高度是 CM 按行盒（line-height: 1.7）内联设置的，必须 !important 才生效 */
.file-editor-host :deep(.cm-cursor),
.file-editor-host :deep(.cm-dropCursor) {
    border-left: 3px solid var(--ink);
    margin-left: 1px;
    height: 1em !important;
    margin-top: calc((1.7em - 1em) / 3.6);
}

/* 选中高亮：drawSelection 绘制选区的底色由 CodeMirror 注入的样式表控制，
   用 scoped :deep() + !important 保证引用 --selection-bg（浅/深主题随令牌）且不被覆盖 */
.file-editor-host :deep(.cm-selectionBackground) {
    background-color: var(--selection-bg) !important;
}

/* 网络链接高亮：与 Markdown 预览一致的强调色，悬浮加下划线 + 手型光标提示可点击
   （Ctrl + 点击在系统浏览器打开）。!important 覆盖语法高亮 token 的固有颜色 */
.file-editor-host :deep(.cm-url) {
    color: var(--accent) !important;
}

.file-editor-host :deep(.cm-url:hover) {
    text-decoration: underline;
    cursor: pointer;
}

/* ---------- 右键菜单（自包含样式：FileView 的 modals.css 为 scoped，此处不依赖） ---------- */
.editor-ctx-menu {
    position: fixed;
    z-index: 1000;
    display: flex;
    flex-direction: column;
    min-width: 150px;
    padding: 4px;
    background: var(--surface-raised);
    border: 1px solid var(--line);
    border-radius: 10px;
    box-shadow: var(--shadow-card);
    animation: editor-ctx-menu-in var(--dur-base) var(--ease-motion);
}

@keyframes editor-ctx-menu-in {
    from {
        opacity: 0;
        transform: translateY(3px) scale(0.98);
    }
    to {
        opacity: 1;
        transform: translateY(0) scale(1);
    }
}

.editor-ctx-menu .ctx-menu-item {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 7px 10px;
    border: none;
    border-radius: 6px;
    background: transparent;
    font-size: 12px;
    color: var(--ink);
    text-align: left;
    cursor: pointer;
    transition: background var(--dur-fast) var(--ease-motion);
}

.editor-ctx-menu .ctx-menu-item:hover {
    background: var(--on-surface-hover);
}

.editor-ctx-menu .ctx-menu-item svg {
    width: 15px;
    height: 15px;
    flex-shrink: 0;
}

.editor-ctx-menu .ctx-menu-sep {
    height: 1px;
    margin: 4px 6px;
    background: var(--line);
}

/* disabled 项弱化（无选区时剪切 / 复制、只读时剪切 / 粘贴 / 格式化） */
.editor-ctx-menu .ctx-menu-item:disabled {
    opacity: 0.45;
    cursor: default;
}

.editor-ctx-menu .ctx-menu-item:disabled:hover {
    background: transparent;
}

/* base64 图片占位块（编辑模式）：扁平小芯片随设计令牌；折叠超长图片语法，源码不被改动 */
.file-editor-host :deep(.cm-image-chip) {
    display: inline-block;
    padding: 0 8px;
    margin: 0 1px;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--soft);
    color: var(--ink-soft);
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 1.7;
    vertical-align: bottom;
    white-space: nowrap;
    user-select: none;
}

/* ---------- 查找匹配高亮：扁平化双主题覆盖 ---------- */
/* 全部匹配：强调浅蓝底 + 2px 蓝色下划线，所有命中词均可见；语法着色不受影响 */
.file-editor-host :deep(.cm-searchMatch),
.file-editor-host :deep(.cm-selectionMatch) {
    background-color: var(--accent-soft) !important;
    border-bottom: 2px solid var(--accent);
    border-radius: 2px;
}

/* 当前匹配：实心强调色块 + 反色文字（无四边描边），
   与普通匹配的「淡蓝底 + 下划线」形成强层级，跳转位置一眼可见 */
.file-editor-host :deep(.cm-searchMatch-selected) {
    background-color: var(--accent) !important;
    color: var(--bg) !important;
    border-radius: 2px;
}
</style>
