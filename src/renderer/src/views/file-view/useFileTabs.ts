/**
 * 文件管理视图 - 多标签编辑逻辑
 * 已打开标签（打开 / 关闭 / 保存 / 脏检查 / 切换）、编辑器实例与滚动位置、
 * 外部文件变化订阅、查找 / 替换搜索栏状态。
 *
 * Markdown 预览相关操作经 getMarkdown 惰性注入（避免组合式函数循环依赖）。
 */
import { computed, nextTick, ref, watch } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import type { FileEntry, FileTextContent } from '@shared/types'
import { MAX_EDITABLE_FILE_SIZE } from '@shared/constants'
import { callApi } from '../../utils/api-call'
import { desktopApi } from '../../api'
import { showToast } from '../../components/toast'
import { detectDraftExtension } from '../../utils/draft-format'
import { baseName, remapPath } from '../../utils/file-util'
import type { FileBrowserApi } from './useFileBrowser'
import type { EditorPanesApi } from './useEditorPanes'
import type { MarkdownPreviewApi } from './useMarkdownPreview'
import type { CloseConfirm, EditorApi, OpenFile, TabMenu } from './types'

/** 自动保存间隔（5 分钟，开启自动保存时按此定时保存变更） */
const AUTO_SAVE_INTERVAL_MS = 5 * 60 * 1000
/** 外部文件变化后目录树自动刷新防抖（毫秒，合并高频变化事件） */
const TREE_REFRESH_DEBOUNCE_MS = 400
/** 再次确认文件缺失的等待时间（毫秒）。 */
const MISSING_CONFIRM_DELAY_MS = 300

/**
 * 按文件名判定派生类型（Markdown / HTML 后缀）
 *
 * 打开标签与重命名（可能改扩展名）共用，作为类型判定的单一事实源。
 *
 * @param name 文件名（含扩展名）
 * @returns 派生类型标记
 */
function fileKindOf(name: string): { isMarkdown: boolean; isHtml: boolean } {
    return {
        isMarkdown: /\.(md|markdown)$/i.test(name),
        isHtml: /\.(html|htm)$/i.test(name)
    }
}

/** 更新显示名称及派生类型；预览类型改变时丢弃旧的渲染数据。 */
function setFileName(file: OpenFile, name: string): void {
    file.name = name
    const kind = file.external ? { isMarkdown: false, isHtml: false } : fileKindOf(name)
    if (kind.isMarkdown === file.isMarkdown && kind.isHtml === file.isHtml) return
    file.isMarkdown = kind.isMarkdown
    file.isHtml = kind.isHtml
    file.renderedHtml = ''
    file.renderedBlocks = undefined
    file.renderedSource = undefined
    file.mode = 'edit'
}

/** 磁盘与编辑器同时变化时，等待用户选择的保存请求。 */
interface DiskConflict {
    /** 冲突文件的标签实例，避免同路径重新打开后误操作。 */
    file: OpenFile
    /** 用户原先是否请求保存并关闭。 */
    closeAfterSave: boolean
}

/** 文件保存选项。 */
interface SaveOptions {
    /** 自动保存仅提示冲突，不弹出确认框。 */
    automatic?: boolean
    /** 用户已明确选择用编辑器内容覆盖磁盘。 */
    overwrite?: boolean
    /** 保存后是否尝试关闭标签。 */
    closeAfterSave?: boolean
}

/** 文件管理视图多标签编辑逻辑接口 */
export interface FileTabsApi {
    openFiles: Ref<OpenFile[]>
    activePath: Ref<string | null>
    activeFile: ComputedRef<OpenFile | null>
    closeConfirm: Ref<CloseConfirm | null>
    diskConflict: Ref<DiskConflict | null>
    resolvingConflict: Ref<boolean>
    resolveDiskConflict: (overwrite: boolean) => Promise<void>
    tabMenu: Ref<TabMenu | null>
    editorRefs: Map<string, EditorApi>
    findInputRef: Ref<HTMLInputElement | null>
    editorSearchOpen: Ref<boolean>
    editorFindText: Ref<string>
    editorReplaceText: Ref<string>
    editorMatchInfo: Ref<{ current: number; total: number } | null>
    editorReplaceOpen: Ref<boolean>
    setEditorRef: (path: string, el: unknown) => void
    saveAllScrollPositions: () => void
    restoreScrollPosition: (path: string) => Promise<void>
    findFile: (path: string) => OpenFile | undefined
    isOpen: (path: string) => boolean
    isDirty: (file: OpenFile) => boolean
    openEntry: (entry: FileEntry) => Promise<void>
    openTab: (entry: FileEntry, opts?: { temp?: boolean; paneId?: string }) => Promise<void>
    createTempTab: () => Promise<void>
    updateDraftFormat: (file: OpenFile, choice?: string) => void
    saveActive: () => Promise<void>
    autoSaveAll: () => Promise<void>
    clearAutoSaveTimer: () => void
    setAutoSaveTimer: (enabled: boolean) => void
    doClose: (path: string) => void
    requestClose: (file: OpenFile) => void
    confirmDiscard: () => void
    confirmSaveAndClose: () => Promise<void>
    closeOthers: (path: string) => void
    closeAll: () => void
    openTabMenu: (file: OpenFile, event: MouseEvent) => void
    menuCloseOne: () => void
    menuCloseOthers: () => void
    menuCloseAll: () => void
    closeTabsUnder: (path: string) => void
    cycleTab: (dir: 1 | -1) => void
    syncPathsAfterRename: (oldPath: string, newPath: string) => void
    openWithSystem: (path: string, name: string) => Promise<boolean>
    reloadOpenTabs: () => Promise<void>
    reloadTabContent: (file: OpenFile) => Promise<boolean>
    resumeFileActivity: (loadAutoSave: () => Promise<boolean>) => Promise<void>
    pauseFileActivity: () => void
    currentEditor: () => EditorApi | null
}

/**
 * 文件管理视图多标签编辑逻辑
 *
 * @param browser 目录树与布局逻辑
 * @param getMarkdown 获取 Markdown 预览逻辑（惰性注入，避免循环依赖）
 * @param getPanes 获取编辑器窗格逻辑（惰性注入，避免 useFileTabs ↔ useEditorPanes 循环依赖）
 */
export function useFileTabs(
    browser: FileBrowserApi,
    getMarkdown: () => MarkdownPreviewApi,
    getPanes: () => EditorPanesApi
): FileTabsApi {
    /** 已打开的文件标签列表（全局文件池，窗格只持有路径引用） */
    const openFiles = ref<OpenFile[]>([])
    /** 当前激活标签路径（= 激活窗格的激活标签，写入即激活对应窗格与标签） */
    const activePath = computed<string | null>({
        get: () => getPanes().currentActivePath.value,
        set: (path) => {
            if (path) {
                getPanes().revealPath(path)
            }
        }
    })
    /** 关闭确认弹窗（非空时展示） */
    const closeConfirm = ref<CloseConfirm | null>(null)
    /** 磁盘冲突确认，不自动覆盖任何一侧的内容。 */
    const diskConflict = ref<DiskConflict | null>(null)
    /** 冲突处理进行中，阻止重复点击。 */
    const resolvingConflict = ref(false)
    /** 同标签的手动、自动与另存为请求按序执行。 */
    const saves = new WeakMap<OpenFile, Promise<boolean>>()
    /** 打开标签时记录父目录身份，避免将断连或替换的目录误判为删除。 */
    const parentIdentities = new WeakMap<OpenFile, Promise<string | null>>()
    /** 失联提示只展示一次，避免频繁文件事件重复打扰。 */
    const warnedUnavailable = new WeakSet<OpenFile>()
    /** 已提示过外部冲突的标签，避免自动保存重复刷提示。 */
    const warnedConflicts = new WeakSet<OpenFile>()
    /** 页面活动代次，离页后废弃未完成的初始化与补同步。 */
    let activityVersion = 0
    /** 文件页是否正在前台。 */
    let activityActive = false
    /** 防止创建请求尚未返回时重复分配同一个临时文件名。 */
    let creatingTemp = false
    /** 标签右键菜单（非空时展示） */
    const tabMenu = ref<TabMenu | null>(null)
    /** 已打开文件 → 编辑器实例（按路径索引，保存 / 恢复滚动位置用） */
    const editorRefs = new Map<string, EditorApi>()
    /** 查找输入框引用（展开搜索栏时聚焦） */
    const findInputRef = ref<HTMLInputElement | null>(null)
    /** 编辑器查找 / 替换搜索栏开关 */
    const editorSearchOpen = ref(false)
    /** 编辑器查找关键字 */
    const editorFindText = ref('')
    /** 编辑器替换文本 */
    const editorReplaceText = ref('')
    /** 编辑器当前匹配位置（无搜索关键字时为 null） */
    const editorMatchInfo = ref<{ current: number; total: number } | null>(null)
    /** 替换行展开开关（默认收起，点击「替换」按钮展开） */
    const editorReplaceOpen = ref(false)
    /** 自动保存定时器（5 分钟间隔，仅在开启自动保存时运行） */
    let autoSaveTimer: ReturnType<typeof setInterval> | null = null
    /** 外部文件变化事件订阅取消函数（页签切走 / 卸载时调用） */
    let fileChangeOff: (() => void) | null = null
    /** 外部文件变化后目录树刷新防抖定时器 */
    let treeRefreshTimer: ReturnType<typeof setTimeout> | null = null

    /** 当前激活的标签文件 */
    const activeFile = computed(
        () => openFiles.value.find((f) => f.path === activePath.value) ?? null
    )

    /**
     * 收集编辑器实例引用（模板 ref 回调，卸载时传入 null 自动移除）
     *
     * @param path 文件路径
     * @param el 编辑器暴露的实例（卸载时为 null）
     */
    function setEditorRef(path: string, el: unknown): void {
        if (el) {
            const existing = editorRefs.get(path)
            // 开发期守护：同一路径只允许一个编辑器实例（窗格路径唯一不变式）。
            // 同一实例被重复设置（Vue 更新时会重调函数 ref）不算冲突。
            if (import.meta.env.DEV && existing && existing !== el) {
                console.warn(`[FileView] 同一文件出现两个编辑器实例：${path}（窗格路径重复）`)
            }
            editorRefs.set(path, el as EditorApi)
        } else {
            editorRefs.delete(path)
        }
    }

    /**
     * 保存全部已打开编辑器的滚动位置到对应文件（页签切换 / 页面缓存切换前调用）
     */
    function saveAllScrollPositions(): void {
        for (const file of openFiles.value) {
            const editor = editorRefs.get(file.path)
            if (editor) {
                file.scrollTop = editor.getScrollTop()
            }
        }
    }

    /**
     * 恢复指定文件的编辑器滚动位置（DOM 切换完成后的 nextTick 调用）
     *
     * @param path 文件路径
     */
    async function restoreScrollPosition(path: string): Promise<void> {
        await nextTick()
        const editor = editorRefs.get(path)
        const file = findFile(path)
        if (editor && file && file.scrollTop > 0) {
            editor.setScrollTop(file.scrollTop)
        }
    }

    /**
     * 按路径查找已打开的标签
     *
     * @param path 文件路径
     * @returns 标签文件或 undefined
     */
    function findFile(path: string): OpenFile | undefined {
        return openFiles.value.find((f) => f.path === path)
    }

    /**
     * 路径是否已打开为标签
     *
     * @param path 文件路径
     * @returns 是否已打开
     */
    function isOpen(path: string): boolean {
        return openFiles.value.some((f) => f.path === path)
    }

    /**
     * 判断标签是否有未保存的修改
     *
     * @param file 标签文件
     * @returns 是否有修改
     */
    function isDirty(file: OpenFile): boolean {
        return !file.external && file.content !== file.savedContent
    }

    /**
     * 判断读取失败是否由目标文件已不存在导致。
     *
     * @param error 读取异常
     * @returns 是否为文件已移动或删除
     */
    function isMissingFileError(error: unknown): boolean {
        const message = error instanceof Error ? error.message : String(error)
        return /\b(?:ENOENT|ENOTDIR)\b|no such file|path not found|file not found|找不到(?:指定的)?文件|文件不存在|路径不存在/i.test(
            message
        )
    }

    /** 记录文件存在时的父目录身份，无法确认时不推断删除。 */
    function originalParent(file: OpenFile): Promise<string | null> {
        let identity = parentIdentities.get(file)
        if (!identity) {
            identity = desktopApi.file
                .probe(file.path)
                .then((probe) => (probe?.present ? probe.parentId : null))
                .catch(() => null)
            parentIdentities.set(file, identity)
        }
        return identity
    }

    /** 确认标签实例、路径和页面活动代次仍有效。 */
    function isCurrentFile(file: OpenFile, path: string, version?: number): boolean {
        return (
            findFile(path) === file &&
            file.path === path &&
            (version === undefined || (activityActive && version === activityVersion))
        )
    }

    /** 两次检查原父目录和文件状态，避免短暂替换或挂载变化误关标签。 */
    async function closeMissingFile(file: OpenFile, version?: number): Promise<boolean> {
        const path = file.path
        const content = file.content
        const savedContent = file.savedContent
        const parentId = await originalParent(file)
        if (!parentId || !isCurrentFile(file, path, version)) return false
        try {
            const first = await desktopApi.file.probe(path)
            if (!first || first.present || first.parentId !== parentId) return false
            await new Promise<void>((resolve) => setTimeout(resolve, MISSING_CONFIRM_DELAY_MS))
            if (!isCurrentFile(file, path, version)) return false
            const second = await desktopApi.file.probe(path)
            if (
                !second ||
                second.present ||
                second.parentId !== parentId ||
                !isCurrentFile(file, path, version) ||
                file.content !== content ||
                file.savedContent !== savedContent ||
                saves.has(file)
            )
                return false
            doClose(path)
            return true
        } catch {
            return false
        }
    }

    /** 文件状态不明时保留编辑，并提示可将内容复制到新文件。 */
    function warnUnavailable(file: OpenFile): void {
        if (!isDirty(file) || warnedUnavailable.has(file)) return
        warnedUnavailable.add(file)
        showToast(`「${file.name}」暂时无法确认，未保存内容已保留，可复制到新文件`, 'info')
    }

    /** 读取标签时先核实异常，失效请求和无法确认的缺失不弹错误。 */
    async function readTabFile(
        file: OpenFile,
        version?: number
    ): Promise<FileTextContent | undefined> {
        const path = file.path
        try {
            const data = await desktopApi.file.read(path)
            warnedUnavailable.delete(file)
            return data
        } catch (error) {
            if (!isCurrentFile(file, path, version)) return undefined
            if (await closeMissingFile(file, version)) return undefined
            if (!isCurrentFile(file, path, version)) return undefined
            if (isMissingFileError(error)) {
                warnUnavailable(file)
                return undefined
            }
            return callApi(() => Promise.reject(error), '读取文件失败')
        }
    }

    /**
     * 打开条目：文本开标签 / 二进制等待用户确认（目录由树节点展开处理）
     *
     * 超过可编辑上限（10MB）的文本文件不进入编辑器，与二进制文件一样走系统应用打开。
     *
     * @param entry 目录条目
     */
    async function openEntry(entry: FileEntry): Promise<void> {
        await openTab(entry)
    }

    /**
     * 打开文件为标签（已打开则仅切换激活）
     *
     * 二进制和超过可编辑上限的文件显示提示，不读取内容。
     *
     * @param entry 文件条目
     * @param opts 打开选项（temp 标记临时文件标签：不自动保存，Ctrl+S 走另存为）
     */
    async function openTab(
        entry: FileEntry,
        opts?: { temp?: boolean; paneId?: string }
    ): Promise<void> {
        const existing = findFile(entry.path)
        if (existing) {
            // 已打开：激活其所在窗格与该标签（标签可能在另一个窗格）
            getPanes().revealPath(entry.path)
            return
        }
        const external = !entry.is_text || entry.size > MAX_EDITABLE_FILE_SIZE
        const kind = fileKindOf(entry.name)
        const file: OpenFile = {
            path: entry.path,
            name: entry.name,
            isMarkdown: !external && kind.isMarkdown,
            isHtml: !external && kind.isHtml,
            content: '',
            savedContent: '',
            mode: 'edit',
            loading: !external,
            renderedHtml: '',
            scrollTop: 0,
            temp: opts?.temp ?? false,
            external,
            encoding: 'utf-8',
            bom: false
        }
        openFiles.value.push(file)
        getPanes().addPathToPane(entry.path, opts?.paneId)
        const openedFile = findFile(entry.path)
        if (openedFile && !openedFile.temp) void originalParent(openedFile)
        if (external) return
        if (!openedFile) return
        const data = await readTabFile(openedFile)
        // 必须通过数组重新获取响应式代理再赋值：
        // 直接改 push 前的原始对象不会触发视图更新，内容会一直停留在加载态
        const opened = findFile(entry.path)
        if (opened !== openedFile) return
        opened.loading = false
        if (!data) {
            // 读取失败：移除该标签
            doClose(entry.path)
            return
        }
        opened.content = data.text
        opened.savedContent = data.text
        opened.encoding = data.encoding
        opened.bom = data.bom
        // 默认进入编辑状态，不自动进预览；需要阅读时点右上角预览按钮手动切换。
        // 预览结果延迟到预览模式第一次展示时再渲染（打开文件不再同步转换）
        opened.mode = 'edit'
        opened.renderedHtml = ''
    }

    /**
     * 新建临时文件标签，打开后直接聚焦编辑器。
     *
     * 在主进程临时文件目录下创建下一个可用临时文件（临时文件.md、临时文件1.md…），
     * 打开为临时标签：不自动保存，Ctrl+S 时弹出另存为对话框选择保存位置；
     * 关闭标签时删除缓存文件。
     */
    async function createTempTab(): Promise<void> {
        if (creatingTemp) return
        creatingTemp = true
        const version = activityVersion
        const paneId = getPanes().activePaneId.value
        try {
            const entry = await callApi(() => desktopApi.file.createTemp(), '新建临时文件失败')
            if (!entry) return
            await openTab(entry, { temp: true, paneId })
            await nextTick()
            if (activePath.value === entry.path && activityVersion === version) {
                currentEditor()?.focusEditor()
            }
        } finally {
            creatingTemp = false
        }
    }

    /** 切换草稿的显示后缀，不碰磁盘路径、编辑器历史或窗格引用。 */
    function updateDraftFormat(file: OpenFile, choice?: string): void {
        if (!file.temp) return
        if (choice) file.draftFormatLocked = choice !== 'auto'
        const ext = file.draftFormatLocked ? choice : detectDraftExtension(file.content)
        if (ext) setFileName(file, `${file.name.replace(/\.[^.]+$/, '')}.${ext}`)
    }

    /**
     * 保存当前激活标签的内容
     *
     * 临时文件标签走「另存为」，优先使用目录树当前选中的目录；
     * 普通标签直接写入原路径。
     */
    async function saveActive(): Promise<void> {
        const file = activeFile.value
        if (!file || (!file.temp && !isDirty(file))) return
        if (await saveFile(file)) {
            showToast(`已保存 ${file.name}`, 'success')
            await browser.refreshTree()
        }
    }

    /**
     * 串行保存同一标签，自动保存与手动保存共用队列。
     *
     * @param file 标签实例
     * @param options 保存方式
     * @returns 是否已写入磁盘
     * @author xiangwei
     */
    function saveFile(file: OpenFile, options: SaveOptions = {}): Promise<boolean> {
        const previous = saves.get(file) ?? Promise.resolve(false)
        const task = previous.catch(() => false).then(() => persistFile(file, options))
        saves.set(file, task)
        return task.finally(() => {
            if (saves.get(file) === task) saves.delete(file)
        })
    }

    /**
     * 保存前核对磁盘基线；写入后只确认本次实际发送的内容。
     *
     * @param file 标签实例
     * @param options 保存方式
     * @returns 是否保存成功
     * @author xiangwei
     */
    async function persistFile(file: OpenFile, options: SaveOptions): Promise<boolean> {
        if (findFile(file.path) !== file || file.loading || file.external) return false
        if (file.temp) return options.automatic ? false : saveTempAs(file)
        if (!isDirty(file)) return true
        const path = file.path
        const expected = options.overwrite
            ? undefined
            : { text: file.savedContent, encoding: file.encoding, bom: file.bom }
        // 字符串快照不会随保存期间的键盘输入变化，磁盘校验交给主进程在写入前执行。
        const content = file.content
        let ok: boolean | undefined
        try {
            ok = await desktopApi.file.write(path, content, file.encoding, file.bom, expected)
        } catch (error) {
            if (!isCurrentFile(file, path)) return false
            if (isMissingFileError(error)) {
                setTimeout(() => {
                    void closeMissingFile(file).then((closed) => {
                        if (!closed && isCurrentFile(file, path)) warnUnavailable(file)
                    })
                }, 0)
            } else {
                await callApi(
                    () => Promise.reject(error),
                    options.automatic ? '自动保存失败' : '保存文件失败'
                )
            }
            return false
        }
        if (findFile(path) !== file || file.path !== path) return false
        if (ok === false) {
            warnDiskConflict(file)
            if (!options.automatic) {
                diskConflict.value = { file, closeAfterSave: options.closeAfterSave === true }
            }
        }
        if (!ok) return false
        file.savedContent = content
        warnedConflicts.delete(file)
        return true
    }

    /**
     * 比较磁盘内容与上次确认的保存基线，编码变化也视为外部变更。
     *
     * @param file 标签实例
     * @param disk 磁盘读取结果
     * @returns 基线是否一致
     * @author xiangwei
     */
    function matchesSavedFile(file: OpenFile, disk: FileTextContent): boolean {
        return (
            disk.text === file.savedContent &&
            disk.encoding === file.encoding &&
            disk.bom === file.bom
        )
    }

    /**
     * 每个未处理冲突只提示一次，保留本地内容供用户选择。
     *
     * @param file 冲突标签
     * @author xiangwei
     */
    function warnDiskConflict(file: OpenFile): void {
        if (warnedConflicts.has(file)) return
        warnedConflicts.add(file)
        showToast(
            `「${file.name}」已在外部修改，已暂停该文件的自动保存；手动保存时可选择处理方式`,
            'info'
        )
    }

    /**
     * 临时文件另存为，保存期间新增的编辑仍保持未保存状态。
     *
     * @param file 临时文件标签
     * @returns 是否保存成功
     * @author xiangwei
     */
    async function saveTempAs(file: OpenFile): Promise<boolean> {
        updateDraftFormat(file)
        const oldPath = file.path
        const content = file.content
        const defaultDir = browser.selectedDir.value || browser.dataRoot.value
        const result = await callApi(
            () => desktopApi.file.saveAs(oldPath, content, defaultDir, file.name),
            '保存文件失败'
        )
        if (!result?.saved || findFile(oldPath) !== file) return false
        file.temp = false
        file.draftFormatLocked = undefined
        file.path = result.path
        setFileName(file, baseName(result.path))
        parentIdentities.delete(file)
        void originalParent(file)
        getPanes().remapPath(oldPath, result.path)
        file.savedContent = content
        return true
    }

    /**
     * 明确选择覆盖磁盘或重新读取；异步操作期间新增输入不会被静默关闭。
     *
     * @param overwrite 是否以本地内容覆盖磁盘
     * @author xiangwei
     */
    async function resolveDiskConflict(overwrite: boolean): Promise<void> {
        const conflict = diskConflict.value
        if (!conflict || resolvingConflict.value) return
        resolvingConflict.value = true
        try {
            const { file, closeAfterSave } = conflict
            const ok = overwrite
                ? await saveFile(file, { overwrite: true })
                : await reloadTabContent(file, true)
            if (!ok) return
            if (diskConflict.value === conflict) diskConflict.value = null
            warnedConflicts.delete(file)
            if (overwrite && closeAfterSave && !isDirty(file)) doClose(file.path)
            showToast(overwrite ? '已覆盖保存' : '已重新读取磁盘内容', 'success')
            await browser.refreshTree()
        } finally {
            resolvingConflict.value = false
        }
    }

    /**
     * 自动保存全部存在未保存修改的标签（5 分钟定时 / 窗口失焦时触发）
     *
     * 逐个写入磁盘并同步 savedContent，全部保存后刷新一次目录树；
     * 临时文件标签不参与自动保存（未保存前内容仅缓存在临时目录）。
     */
    async function autoSaveAll(): Promise<void> {
        const dirty = openFiles.value.filter((f) => !f.temp && isDirty(f))
        if (!dirty.length) return
        for (const file of dirty) {
            await saveFile(file, { automatic: true })
        }
        await browser.refreshTree()
    }

    /**
     * 清理自动保存定时器（页签切走 / 卸载时调用）
     */
    function clearAutoSaveTimer(): void {
        if (autoSaveTimer) {
            clearInterval(autoSaveTimer)
            autoSaveTimer = null
        }
    }

    /**
     * 启停自动保存定时器（自动保存开关变化时由编排层调用）
     *
     * @param enabled 是否启用（启用则按 5 分钟间隔定时保存全部脏标签）
     */
    function setAutoSaveTimer(enabled: boolean): void {
        clearAutoSaveTimer()
        if (enabled && activityActive) {
            autoSaveTimer = setInterval(() => {
                void autoSaveAll()
            }, AUTO_SAVE_INTERVAL_MS)
        }
    }

    /**
     * 关闭标签（不检查脏状态，直接移除并维护激活标签）
     *
     * @param path 文件路径
     */
    function doClose(path: string): void {
        const index = openFiles.value.findIndex((f) => f.path === path)
        if (index === -1) return
        const closing = openFiles.value[index]
        openFiles.value.splice(index, 1)
        if (diskConflict.value?.file === closing) diskConflict.value = null
        if (closeConfirm.value?.type === 'one' && closeConfirm.value.path === path) {
            closeConfirm.value = null
        }
        // 从窗格移除标签：空窗格自动合并；窗格内激活标签的接替由窗格算法处理（优先右邻）
        getPanes().removePath(path)
        // 临时文件关闭即删除缓存文件（静默尽力而为，失败仅残留缓存，不打扰用户）
        if (closing.temp) {
            void desktopApi.file.delete([path]).catch(() => undefined)
        }
        if (!openFiles.value.length) {
            // 全部关闭后收敛回单窗格。
            getPanes().resetToSinglePane()
        }
    }

    /**
     * 请求关闭标签：有未保存修改时弹确认，否则直接关闭
     *
     * @param file 标签文件
     */
    function requestClose(file: OpenFile): void {
        if (isDirty(file)) {
            closeConfirm.value = {
                type: 'one',
                path: file.path,
                title: '未保存的更改',
                message: `「${file.name}」有未保存的修改，关闭前请选择操作。`
            }
            return
        }
        doClose(file.path)
    }

    /**
     * 确认弹窗：放弃修改并关闭（支持单标签 / 关闭其他 / 关闭全部）
     */
    function confirmDiscard(): void {
        const confirm = closeConfirm.value
        if (!confirm) return
        closeConfirm.value = null
        if (confirm.type === 'one' && confirm.path) {
            doClose(confirm.path)
            return
        }
        // 优先用弹窗打开时的路径快照（弹窗期间可能有标签被外部关闭 / 拖动换窗格）
        const targetPaths =
            confirm.scopePaths ??
            openFiles.value
                .filter((f) => (confirm.type === 'others' ? f.path !== confirm.path : true))
                .map((f) => f.path)
        targetPaths.forEach((p) => {
            if (findFile(p)) {
                doClose(p)
            }
        })
    }

    /**
     * 确认弹窗：保存当前标签后关闭（仅单标签场景）
     */
    async function confirmSaveAndClose(): Promise<void> {
        const confirm = closeConfirm.value
        if (!confirm || confirm.type !== 'one' || !confirm.path) return
        const file = findFile(confirm.path)
        closeConfirm.value = null
        if (!file) return
        if (await saveFile(file, { closeAfterSave: true })) {
            showToast(`已保存 ${file.name}`, 'success')
            // 保存期间继续输入时保留标签，下一次关闭仍会提示未保存。
            if (!isDirty(file)) doClose(file.path)
            await browser.refreshTree()
        }
    }

    /**
     * 关闭除指定标签外的全部标签（未保存的需确认）
     *
     * @param path 保留的标签路径
     */
    function closeOthers(path: string): void {
        // 窗格内语义（与 VS Code 一致：关闭同组其他标签，其他窗格不受影响）
        const pane = getPanes().findPaneByPath(path)
        if (!pane) return
        const scope = getPanes()
            .panePaths(pane.id)
            .filter((item) => item !== path)
        const dirty = scope.filter((item) => {
            const file = findFile(item)
            return file ? isDirty(file) : false
        })
        if (dirty.length) {
            // 先关闭未修改的，再对未保存的弹确认
            scope.filter((item) => !dirty.includes(item)).forEach((item) => doClose(item))
            closeConfirm.value = {
                type: 'others',
                path,
                title: '关闭其他标签',
                message: `将关闭 ${dirty.length} 个未保存的文件，未保存的修改将丢失。`,
                scopePaths: scope
            }
            return
        }
        scope.forEach((item) => doClose(item))
    }

    /**
     * 关闭全部标签（未保存的需确认）
     */
    function closeAll(): void {
        const dirty = openFiles.value.filter(isDirty)
        if (dirty.length) {
            // 快照需在关闭未修改标签之前取，保证弹窗期间布局变化也不错关
            const scopePaths = openFiles.value.map((file) => file.path)
            openFiles.value.filter((f) => !isDirty(f)).forEach((f) => doClose(f.path))
            closeConfirm.value = {
                type: 'all',
                path: null,
                title: '关闭全部标签',
                message: `将关闭 ${dirty.length} 个未保存的文件，未保存的修改将丢失。`,
                scopePaths
            }
            return
        }
        openFiles.value.slice().forEach((f) => doClose(f.path))
    }

    /**
     * 打开标签右键菜单（定位时贴近视口边缘）
     *
     * @param file 标签文件
     * @param event 鼠标事件
     */
    function openTabMenu(file: OpenFile, event: MouseEvent): void {
        const menuWidth = 150
        const menuHeight = file.temp ? 160 : 194
        const x = Math.max(8, Math.min(event.clientX, window.innerWidth - menuWidth - 8))
        const y = Math.max(8, Math.min(event.clientY, window.innerHeight - menuHeight - 8))
        tabMenu.value = { path: file.path, x, y }
    }

    /** 右键菜单：关闭当前标签 */
    function menuCloseOne(): void {
        const menu = tabMenu.value
        tabMenu.value = null
        const file = menu && findFile(menu.path)
        if (file) {
            requestClose(file)
        }
    }

    /** 右键菜单：关闭其他标签 */
    function menuCloseOthers(): void {
        const menu = tabMenu.value
        tabMenu.value = null
        if (menu) {
            closeOthers(menu.path)
        }
    }

    /** 右键菜单：关闭全部标签 */
    function menuCloseAll(): void {
        tabMenu.value = null
        closeAll()
    }

    /**
     * 关闭指定路径及其子路径下已打开的标签
     *
     * @param path 文件 / 目录路径
     */
    function closeTabsUnder(path: string): void {
        const sep = path.includes('\\') ? '\\' : '/'
        const targets = openFiles.value.filter(
            (f) => f.path === path || f.path.startsWith(path + sep)
        )
        targets.forEach((f) => doClose(f.path))
    }

    /**
     * 循环切换激活标签
     *
     * @param dir 方向：1 下一个，-1 上一个
     */
    function cycleTab(dir: 1 | -1): void {
        // 仅在激活窗格内循环（多窗格下 Ctrl+Tab 不跨窗格跳转）
        getPanes().cycleInActivePane(dir)
    }

    /**
     * 重命名后同步路径引用：已打开标签 / 激活标签 / 当前浏览目录
     *
     * @param oldPath 旧路径
     * @param newPath 新路径
     */
    function syncPathsAfterRename(oldPath: string, newPath: string): void {
        openFiles.value.forEach((f) => {
            if (
                f.path === oldPath ||
                f.path.startsWith(oldPath + (oldPath.includes('\\') ? '\\' : '/'))
            ) {
                f.path = remapPath(f.path, oldPath, newPath)
                parentIdentities.delete(f)
                if (!f.temp) void originalParent(f)
                if (f.path === newPath) {
                    setFileName(f, baseName(newPath))
                }
            }
        })
        // 窗格内的路径与激活标签同步重映射（全局 activePath 为派生值，无需单独处理）
        getPanes().remapPath(oldPath, newPath)
        if (browser.selectedDir.value) {
            browser.selectedDir.value = remapPath(browser.selectedDir.value, oldPath, newPath)
        }
    }

    /**
     * 用系统默认应用打开文件（Word / PPT / Excel 等二进制文件走此通道）
     *
     * @param path 文件路径
     * @param name 文件名
     * @returns 是否打开成功
     */
    async function openWithSystem(path: string, name: string): Promise<boolean> {
        const ok = await callApi(() => desktopApi.file.open(path), '系统打开失败')
        if (ok) {
            showToast(`已调用系统应用打开 ${name}`)
        }
        return ok ?? false
    }

    /**
     * 重载全部已打开标签的内容（回退后磁盘内容已变化）
     *
     * 文件经确认已不存在时关闭标签，其他读取失败保留内容。
     */
    async function reloadOpenTabs(): Promise<void> {
        for (const file of [...openFiles.value]) {
            if (file.external) {
                await closeMissingFile(file)
                continue
            }
            const path = file.path
            const data = await readTabFile(file)
            if (!data || !isCurrentFile(file, path)) continue
            file.content = data.text
            file.savedContent = data.text
            file.encoding = data.encoding
            file.bom = data.bom
            // 预览结果失效，交由预览模式按需重新渲染
            file.renderedHtml = ''
            getMarkdown().scheduleMarkdownRender(file)
        }
    }

    /**
     * 补读磁盘变化，读取期间新增编辑或在途保存均不得被覆盖。
     *
     * @param file 标签文件
     * @param discardLocal 用户是否明确选择放弃当前编辑
     * @param version 页面补同步所属的活动代次
     * @returns 是否已安全处理磁盘内容
     * @author xiangwei
     */
    async function reloadTabContent(
        file: OpenFile,
        discardLocal = false,
        version?: number
    ): Promise<boolean> {
        if (file.loading || file.temp || saves.has(file)) return false
        if (file.external) {
            await closeMissingFile(file, version)
            return false
        }
        const path = file.path
        const content = file.content
        const savedContent = file.savedContent
        const editor = editorRefs.get(path)
        const scrollTop = editor?.getScrollTop() ?? file.scrollTop
        const data = await readTabFile(file, version)
        if (!data) return false
        if (findFile(path) !== file || file.path !== path || saves.has(file)) return false
        if (version !== undefined && (!activityActive || version !== activityVersion)) return false
        // 另一轮保存或重载已更新基线，本次读取不再代表最新状态。
        if (file.savedContent !== savedContent) return false
        if (!discardLocal && matchesSavedFile(file, data)) return true
        if (discardLocal ? file.content !== content : isDirty(file)) {
            warnDiskConflict(file)
            return false
        }
        file.content = data.text
        file.savedContent = data.text
        file.encoding = data.encoding
        file.bom = data.bom
        file.renderedHtml = ''
        warnedConflicts.delete(file)
        if (file.path === activePath.value && file.mode === 'preview') {
            getMarkdown().clearMarkdownSearch()
            getMarkdown().scheduleMarkdownRender(file)
        }
        if (scrollTop > 0) {
            await nextTick()
            editorRefs.get(path)?.setScrollTop(scrollTop)
        }
        return true
    }

    /**
     * 每次回页重新订阅并核对标签，设置未变化也恢复定时保存。
     *
     * @param loadAutoSave 读取当前自动保存设置
     * @author xiangwei
     */
    async function resumeFileActivity(loadAutoSave: () => Promise<boolean>): Promise<void> {
        activityActive = true
        const version = ++activityVersion
        clearAutoSaveTimer()
        startFileWatch()
        const [enabled] = await Promise.all([
            loadAutoSave(),
            (async () => {
                for (const file of [...openFiles.value]) {
                    if (!activityActive || version !== activityVersion) return
                    if (!file.temp) await originalParent(file)
                    await reloadTabContent(file, false, version)
                }
            })()
        ])
        if (activityActive && version === activityVersion) setAutoSaveTimer(enabled)
    }

    /**
     * 离页使异步补同步失效，同时回收监听和自动保存计时器。
     *
     * @author xiangwei
     */
    function pauseFileActivity(): void {
        activityActive = false
        activityVersion++
        stopFileWatch()
        clearAutoSaveTimer()
        if (treeRefreshTimer) clearTimeout(treeRefreshTimer)
        treeRefreshTimer = null
    }

    /**
     * 订阅文件管理根目录变化事件（页面激活时订阅，切走 / 卸载时取消）
     */
    function startFileWatch(): void {
        fileChangeOff?.()
        fileChangeOff = desktopApi.file.onChange((paths) => {
            void onFileChanged(paths)
        })
    }

    /**
     * 取消文件变化订阅（页面缓存切走 / 卸载时调用）
     */
    function stopFileWatch(): void {
        fileChangeOff?.()
        fileChangeOff = null
    }

    /**
     * 处理外部文件变化：自动重载已打开标签内容 + 防抖刷新目录树
     *
     * 已打开标签：无未保存修改时直接重载磁盘内容并保持滚动位置；
     * 有未保存修改时不覆盖（避免丢失用户编辑），仅提示外部已变更。
     *
     * @param paths 变化条目绝对路径数组
     */
    async function onFileChanged(paths: string[]): Promise<void> {
        const version = activityVersion
        for (const file of [...openFiles.value]) {
            if (!activityActive || version !== activityVersion) return
            if (
                !paths.some((path) => {
                    const separator = path.includes('\\') ? '\\' : '/'
                    return file.path === path || file.path.startsWith(`${path}${separator}`)
                })
            )
                continue
            await saves.get(file)
            await reloadTabContent(file, false, version)
        }
        if (!activityActive || version !== activityVersion) return
        // 目录树变化（新建 / 删除 / 重命名等）：防抖自动刷新，替代手动刷新按钮
        if (treeRefreshTimer) {
            clearTimeout(treeRefreshTimer)
        }
        treeRefreshTimer = setTimeout(() => {
            treeRefreshTimer = null
            void browser.refreshTree()
        }, TREE_REFRESH_DEBOUNCE_MS)
    }

    /**
     * 获取当前激活标签的编辑器实例
     *
     * @returns 编辑器实例或 null
     */
    function currentEditor(): EditorApi | null {
        return activePath.value ? (editorRefs.get(activePath.value) ?? null) : null
    }

    // 激活标签变化：保存旧编辑器滚动位置并恢复新编辑器滚动位置
    // （watch 默认 pre 触发：回调执行时旧编辑器仍可见，滚动值有效；
    //  标签滚动到标签栏可视区由各窗格组件自行处理）
    watch(activePath, async (path, oldPath) => {
        if (oldPath) {
            const oldEditor = editorRefs.get(oldPath)
            const oldFile = findFile(oldPath)
            if (oldEditor && oldFile) {
                oldFile.scrollTop = oldEditor.getScrollTop()
            }
        }
        await nextTick()
        if (path) {
            const editor = editorRefs.get(path)
            const file = findFile(path)
            if (editor && file && file.scrollTop > 0) {
                editor.setScrollTop(file.scrollTop)
            }
        }
    })

    return {
        openFiles,
        activePath,
        activeFile,
        closeConfirm,
        diskConflict,
        resolvingConflict,
        resolveDiskConflict,
        tabMenu,
        editorRefs,
        findInputRef,
        editorSearchOpen,
        editorFindText,
        editorReplaceText,
        editorMatchInfo,
        editorReplaceOpen,
        setEditorRef,
        saveAllScrollPositions,
        restoreScrollPosition,
        findFile,
        isOpen,
        isDirty,
        openEntry,
        openTab,
        createTempTab,
        updateDraftFormat,
        saveActive,
        autoSaveAll,
        clearAutoSaveTimer,
        setAutoSaveTimer,
        doClose,
        requestClose,
        confirmDiscard,
        confirmSaveAndClose,
        closeOthers,
        closeAll,
        openTabMenu,
        menuCloseOne,
        menuCloseOthers,
        menuCloseAll,
        closeTabsUnder,
        cycleTab,
        syncPathsAfterRename,
        openWithSystem,
        reloadOpenTabs,
        reloadTabContent,
        resumeFileActivity,
        pauseFileActivity,
        currentEditor
    }
}
