/**
 * 文件管理视图 - 目录树与布局逻辑
 * 目录树（懒加载展开 / 收起、任务工作目录标记、转换产物关联）、
 * 目录面板（宽度拖拽 / 收起）的状态与操作。
 */
import { computed, nextTick, onActivated, onDeactivated, reactive, ref } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import { useRouter } from 'vue-router'
import type { FileEntry, KbDocLink, TaskWorkdirInfo } from '@shared/types'
import { callApi } from '../../utils/api-call'
import { desktopApi } from '../../api'
import { showToast } from '../../components/toast'
import { baseName } from '../../utils/file-util'
import { taskWorkspace } from '../../utils/task-workspace'
import type { FlatNode, TreeNode } from './types'
import { isVisibleInDirectoryView, type DirectoryView } from './directory-view'

/** 目录面板默认宽度（当前宽度，可拖拽调整；与最小宽度保持一致） */
const DEFAULT_BROWSER_WIDTH = 330
/** 目录面板宽度拖拽范围（最大宽度为容器宽度的 80%，见 updateBrowserMaxWidth） */
const BROWSER_MIN_WIDTH = 330
/** 目录面板宽度占容器宽度的上限比例（可拖拽到路由页面宽度的 80%） */
const BROWSER_MAX_RATIO = 0.8

/** 文件管理视图目录树与布局逻辑接口 */
export interface FileBrowserApi {
    dataRoot: Ref<string>
    rootNode: Ref<TreeNode | null>
    treeRootPath: ComputedRef<string>
    globalSelectedDir: Ref<string>
    selectedDir: Ref<string>
    selectedDirText: ComputedRef<string>
    browserCollapsed: Ref<boolean>
    browserWidth: Ref<number>
    browserMaxWidth: Ref<number>
    isResizing: Ref<boolean>
    /** 批量树变更进行中（期间挂起树列表进场 / 离场 / 移动动画，避免多轮写回动画反复重放抖动） */
    treeRefreshing: Ref<boolean>
    panelRef: Ref<HTMLElement | null>
    taskWorkdirs: Ref<TaskWorkdirInfo[]>
    convertLinks: Ref<KbDocLink[]>
    directoryView: Ref<DirectoryView>
    hasExpandedNodes: ComputedRef<boolean>
    visibleNodes: ComputedRef<FlatNode[]>
    isConvertedSource: (path: string) => boolean
    convertedFrom: (path: string) => KbDocLink | null
    loadConvertLinks: () => Promise<void>
    setDataRoot: (path: string) => void
    initTree: () => Promise<void>
    loadChildren: (node: TreeNode) => Promise<void>
    refreshTree: () => Promise<void>
    toggleNode: (node: TreeNode) => Promise<void>
    collapseNodes: (node: TreeNode) => void
    collapseAll: () => void
    ensureNodeLoaded: (path: string) => Promise<void>
    revealInTree: (path: string) => Promise<TreeNode | null>
    ownerOf: (path: string) => TaskWorkdirInfo | null
    /** 统计目录下（不含自身）的任务数量与标题（任务目录的祖先目录聚合标记用） */
    taskCountUnder: (path: string) => { count: number; titles: string[] } | null
    loadTaskWorkdirs: () => Promise<void>
    openInExplorer: () => Promise<void>
    openTaskDetail: (taskId: number) => void
    updateBrowserMaxWidth: () => void
    startResize: (event: MouseEvent) => void
    cancelResize: () => void
}

/**
 * 文件管理视图目录树与布局逻辑
 */
export function useFileBrowser(): FileBrowserApi {
    const router = useRouter()

    /** 数据目录根路径（空表示未加载，列表接口内部默认数据目录） */
    const dataRoot = ref('')
    /** 全部文件目录树根节点，用于普通浏览和会话恢复。 */
    const rootNode = ref<TreeNode | null>(null)
    const globalSelectedDir = ref('')

    /** 任务现场与全部文件分别保留树节点和选中目录。 @author xiangwei */
    const taskDirectory = computed(() => {
        const context = taskWorkspace.value
        return context?.root === dataRoot.value ? context.directory : ''
    })
    const taskTree = computed(() => {
        const directory = taskDirectory.value
        if (!directory) return null
        return { root: reactive(createRootNode(directory)), selection: ref(directory) }
    })
    const treeRoot = computed(() => (taskWorkspace.value ? taskTree.value?.root : rootNode.value))
    const treeRootPath = computed(() => treeRoot.value?.entry.path ?? '')
    const selectedDir = computed({
        get: () => taskTree.value?.selection.value ?? globalSelectedDir.value,
        set(path: string) {
            const scoped = taskTree.value
            if (scoped) scoped.selection.value = path || scoped.root.entry.path
            else globalSelectedDir.value = path
        }
    })
    /** 目录面板是否收起（编辑文件时自动收起弱化） */
    const browserCollapsed = ref(false)
    /** 目录面板宽度（默认当前宽度，可拖拽调整） */
    const browserWidth = ref(DEFAULT_BROWSER_WIDTH)
    /** 批量树变更进行中（置位期间挂起树列表进场 / 离场 / 移动动画，见 withTreeSuspended） */
    const treeRefreshing = ref(false)
    /** 批量变更的嵌套深度（批量操作可嵌套，避免内层结束时提前解除外层的挂起） */
    let suspendDepth = 0
    /** 目录面板最大宽度（容器宽度的 80%，容器尺寸变化时由 ResizeObserver 更新） */
    const browserMaxWidth = ref(Math.round(DEFAULT_BROWSER_WIDTH * 2))
    /** 目录面板所在容器的引用（用于计算可拖拽的最大宽度） */
    const panelRef = ref<HTMLElement | null>(null)
    /** 是否正在拖拽调整目录宽度 */
    const isResizing = ref(false)
    /** 拖拽结束清理函数（切页签时兜底移除 document 监听） */
    let dragCleanup: (() => void) | null = null
    /** 任务工作目录映射（标记目录树中任务工作目录的归属，含后续手动加入的文件） */
    const taskWorkdirs = ref<TaskWorkdirInfo[]>([])
    /** 「原始文档 ↔ 产物 md」转换关联（标记产物 / 过滤已转换源文档用） */
    const convertLinks = ref<KbDocLink[]>([])
    /** 当前目录视图：人类查看源文件，AI 查看转换产物。 */
    const directoryView = ref<DirectoryView>('human')
    /** 知识库维护进度订阅（转换完成事件刷新转换关联用） */
    let unsubMaintain: (() => void) | null = null

    /** 选中目录显示文本（完整路径，根时显示数据目录） */
    const selectedDirText = computed(() => {
        if (!dataRoot.value) return '正在加载…'
        if (!selectedDir.value) return dataRoot.value
        return selectedDir.value
    })

    /** 转换产物 .md 路径 → 源文档关联（标记产物用） */
    const sourceByMd = computed(
        () => new Map(convertLinks.value.map((link) => [link.md_path, link]))
    )
    /** 已转换的源文档路径集合（过滤源文档用） */
    const convertedSources = computed(
        () => new Set(convertLinks.value.map((link) => link.source_path))
    )

    /**
     * 判断路径是否为已转换的源文档（.doc/.docx/.xls/.xlsx 且已有 .md 产物）
     *
     * @param path 文件绝对路径
     * @returns 是否为已转换的源文档
     */
    function isConvertedSource(path: string): boolean {
        return convertedSources.value.has(path)
    }

    /**
     * 取路径对应转换产物 .md 的源文档关联（非产物返回 null）
     *
     * @param path 文件绝对路径
     * @returns 转换关联或 null
     */
    function convertedFrom(path: string): KbDocLink | null {
        return sourceByMd.value.get(path) ?? null
    }

    /**
     * 加载「原始文档 ↔ 产物 md」转换关联（目录过滤与标记用，页面激活 / 目录刷新时调用）
     */
    async function loadConvertLinks(): Promise<void> {
        const links = await callApi(() => desktopApi.kb.docLinks(), '读取转换关联失败')
        convertLinks.value = links ?? []
    }

    // 知识库自动维护进度订阅：维护轮次实际转换了文档时刷新转换关联，
    // 让「复制进来 → 自动转换」后的已转换标记即时更新（否则要等目录刷新才出现）
    onActivated(() => {
        unsubMaintain?.()
        unsubMaintain = desktopApi.kb.onProgress((event) => {
            if (event.running) return
            if (event.result && (event.result.converted > 0 || event.result.vectorized > 0)) {
                void loadConvertLinks()
            }
        })
    })

    onDeactivated(() => {
        unsubMaintain?.()
        unsubMaintain = null
    })

    /** 是否存在已展开的目录节点（全部折叠时「一键折叠」按钮置灰）。
     * 根节点强制保持展开不计入，仅判断根以下的目录是否有展开 */
    const hasExpandedNodes = computed(() => {
        const walk = (node: TreeNode | null): boolean => {
            if (!node) return false
            if (node.expanded) return true
            return (node.children ?? []).some(walk)
        }
        return (treeRoot.value?.children ?? []).some(walk)
    })

    /** 扁平化可见节点列表（根节点恒展开，其余按 expanded 展开，附加任务归属标记） */
    const visibleNodes = computed<FlatNode[]>(() => {
        const result: FlatNode[] = []
        const convertedPaths = new Set(sourceByMd.value.keys())
        const walk = (node: TreeNode): void => {
            if (
                !isVisibleInDirectoryView(
                    node.entry.path,
                    node.entry.is_dir,
                    directoryView.value,
                    convertedPaths
                )
            ) {
                return
            }
            result.push({
                entry: node.entry,
                depth: node.depth,
                node,
                owner: ownerOf(node.entry.path)
            })
            if (node.expanded && node.children) {
                node.children.forEach(walk)
            }
        }
        if (treeRoot.value) {
            walk(treeRoot.value)
        }
        return result
    })

    /**
     * 创建树节点（初始未展开、未加载子节点）
     *
     * @param entry 目录条目
     * @param depth 缩进层级
     * @returns 树节点
     */
    function createNode(entry: FileEntry, depth: number): TreeNode {
        return {
            entry,
            depth,
            expanded: false,
            loading: false,
            children: null
        }
    }

    /** 创建默认展开的目录根，子条目由目录刷新加载。 @author xiangwei */
    function createRootNode(root: string): TreeNode {
        const node = createNode(
            { name: baseName(root), path: root, is_dir: true, is_text: false, size: 0, mtime: '' },
            0
        )
        node.expanded = true
        return node
    }

    /** 文件管理根目录变化后重建全部文件目录树。 @author xiangwei */
    function setDataRoot(path: string): void {
        if (dataRoot.value === path) return
        dataRoot.value = path
        rootNode.value = createRootNode(path)
        globalSelectedDir.value = ''
    }

    /** 首次加载文件管理根目录。 @author xiangwei */
    async function initTree(): Promise<void> {
        const root = await callApi(() => desktopApi.file.dataDir(), '获取数据目录失败')
        if (root) setDataRoot(root)
    }

    /**
     * 拉取目录子条目列表；合成的根节点另补磁盘时间。
     *
     * @param node 目录树节点
     * @returns 子条目列表（失败返回 null）
     */
    async function fetchChildren(node: TreeNode): Promise<FileEntry[] | null> {
        const list = await callApi(
            () => desktopApi.file.list(node.entry.path || undefined),
            '加载目录失败'
        )
        if (list && node.depth === 0) {
            void desktopApi.file.probe(node.entry.path).then(
                (info) => {
                    node.entry.mtime = info?.mtime ?? ''
                    node.entry.birthtime = info?.birthtime
                },
                () => undefined
            )
        }
        return list ?? null
    }

    /**
     * 把子条目列表写回节点（复用已加载的目录节点对象，保持其展开状态）
     *
     * @param node 目录树节点
     * @param list 子条目列表
     */
    function applyChildren(node: TreeNode, list: FileEntry[]): void {
        // 保留已加载节点的展开状态，条目信息按最新列表更新
        const prevMap = new Map((node.children ?? []).map((child) => [child.entry.path, child]))
        const next: TreeNode[] = []
        for (const entry of list) {
            const prev = prevMap.get(entry.path)
            if (prev && prev.entry.is_dir && entry.is_dir) {
                prev.entry = entry
                next.push(prev)
            } else {
                next.push(createNode(entry, node.depth + 1))
            }
        }
        // 排序：目录在前；目录内按 汇总标记（任务目录的祖先）→ 任务目录 → 普通 三档，
        // 同档按名称升序（不与非任务目录穿插）
        next.sort((a, b) => {
            if (a.entry.is_dir !== b.entry.is_dir) {
                return a.entry.is_dir ? -1 : 1
            }
            const aTier = a.entry.is_dir ? dirTierOf(a.entry.path) : 2
            const bTier = b.entry.is_dir ? dirTierOf(b.entry.path) : 2
            if (aTier !== bTier) {
                return aTier - bTier
            }
            return a.entry.name.localeCompare(b.entry.name)
        })
        node.children = next
    }

    /**
     * 加载节点子目录列表（懒加载首次展开，带加载中指示）
     *
     * @param node 目录树节点
     */
    async function loadChildren(node: TreeNode): Promise<void> {
        node.loading = true
        const list = await fetchChildren(node)
        node.loading = false
        if (!list) return
        applyChildren(node, list)
    }

    /**
     * 在「挂起树列表动画」的批量变更中执行任务
     *
     * 批量变更会连续多轮写回树数据（文件操作刷新、逐级展开定位），每轮写回各触发
     * 一次渲染；列表项的进场 / 移动动画尚未播完就被下一轮渲染重新拉起（重复播放），
     * 多轮叠加即表现为整棵树「疯狂抖动」。挂起期间数据静默就位、动画不重放，
     * 结束后统一呈现一次。挂起状态经 .list-suppress 过渡类生效（见 main.css）。
     *
     * @param task 批量变更任务
     * @returns 任务返回值
     */
    async function withTreeSuspended<T>(task: () => Promise<T>): Promise<T> {
        suspendDepth++
        treeRefreshing.value = true
        try {
            return await task()
        } finally {
            suspendDepth--
            treeRefreshing.value = suspendDepth > 0
        }
    }

    /**
     * 收集已加载过子节点的目录（含起始节点，批量刷新的范围）
     *
     * @param node 起始节点
     * @param out 收集结果（按层级先后追加）
     */
    function collectLoadedNodes(node: TreeNode, out: TreeNode[]): void {
        out.push(node)
        for (const child of node.children ?? []) {
            if (child.entry.is_dir && child.children !== null) {
                collectLoadedNodes(child, out)
            }
        }
    }

    /**
     * 刷新整个目录树：重新加载根节点与全部已加载节点的子列表
     *
     * 文件操作（移动 / 重命名 / 删除 / 撤销重做）可能改变任务工作目录位置，
     * 先重载任务工作目录标记数据，保证任务标记即时跟随（无需切页签刷新）。
     */
    async function refreshTree(): Promise<void> {
        const root = treeRoot.value
        if (!root) return
        // 拉取阶段挂起列表动画：并行拉取期间可能有多轮渲染，动画反复重放会抖动
        const fetched = await withTreeSuspended(async () => {
            await loadTaskWorkdirs()
            // 并行拉取全部已加载目录的子列表，再统一返回：
            // 逐个 await 写回是「一轮写回 = 一次渲染」，目录越多渲染越密
            const nodes: TreeNode[] = []
            collectLoadedNodes(root, nodes)
            const lists = await Promise.all(nodes.map((node) => fetchChildren(node)))
            return nodes.map((node, index) => ({ node, list: lists[index] }))
        })
        // 写回在挂起解除后进行（同步单次写回只渲染一次，不会反复重放动画）：
        // 若连写回也挂起，本次新增 / 删除的条目会被 .list-suppress 抹掉过渡起点而直接闪现
        if (root !== treeRoot.value) return
        for (const { node, list } of fetched) {
            if (list) {
                applyChildren(node, list)
            }
        }
    }

    /**
     * 展开 / 收起目录节点（首次展开时懒加载子节点）
     *
     * @param node 目录树节点
     */
    async function toggleNode(node: TreeNode): Promise<void> {
        if (!node.entry.is_dir) return
        selectedDir.value = node.entry.path
        node.expanded = !node.expanded
        if (node.expanded && node.children === null) {
            await loadChildren(node)
        }
    }

    /**
     * 收拢节点及其全部子节点（保留加载状态，仅折叠展开标记）
     *
     * @param node 起始节点
     */
    function collapseNodes(node: TreeNode): void {
        node.expanded = false
        node.children?.forEach(collapseNodes)
    }

    /**
     * 收起全部目录节点并回到数据目录根（根节点保持展开）
     */
    function collapseAll(): void {
        const root = treeRoot.value
        if (root) {
            collapseNodes(root)
            root.expanded = true
            selectedDir.value = ''
        }
    }

    /**
     * 确保树中指定目录节点已展开加载（新建后让新条目可见）
     *
     * @param path 目录路径（空表示数据目录根）
     */
    async function ensureNodeLoaded(path: string): Promise<void> {
        const root = treeRoot.value
        if (!root) return
        const targetPath = path || root.entry.path
        const target = findNode(root, targetPath)
        if (target && target.entry.is_dir) {
            target.expanded = true
            if (target.children === null) {
                await loadChildren(target)
            }
        }
    }

    /**
     * 在目录树中按路径查找节点
     *
     * @param node 起始节点
     * @param path 目标路径
     * @returns 找到的节点或 undefined
     */
    function findNode(node: TreeNode, path: string): TreeNode | undefined {
        if (node.entry.path === path) return node
        for (const child of node.children ?? []) {
            const hit = findNode(child, path)
            if (hit) return hit
        }
        return undefined
    }

    /**
     * 沿路径逐级展开目录节点（懒加载），返回最深可达节点
     *
     * 某段目录不存在（未创建 / 已删除）时停在已展开的最深处，不报错。
     *
     * @param start 起始节点
     * @param segments 路径段数组
     * @returns 最深可达的目录节点
     */
    async function expandPath(start: TreeNode, segments: string[]): Promise<TreeNode> {
        let node = start
        node.expanded = true
        for (const seg of segments) {
            if (!seg) continue
            if (node.children === null) {
                await loadChildren(node)
            }
            const child = node.children?.find((c) => c.entry.is_dir && c.entry.name === seg)
            if (!child) {
                // 目标段不存在：停在当前最深处
                break
            }
            child.expanded = true
            if (child.children === null) {
                await loadChildren(child)
            }
            node = child
        }
        return node
    }

    /**
     * 在目录树中聚焦定位到指定路径（目录树未就绪时等待其就绪）
     *
     * 定位前收拢全部节点，只展开目标路径上的目录，聚焦到目标目录本身。
     *
     * @param path 根目录内的绝对路径
     * @returns 定位到的目录节点，目标不存在或不在当前树内时返回 null
     */
    async function revealInTree(path: string): Promise<TreeNode | null> {
        let tries = 0
        while (!treeRoot.value && tries < 20) {
            await nextTick()
            tries++
        }
        const root = treeRoot.value
        if (!root) return null
        const normalized = path.replace(/[\\/]+$/, '')
        const sep = root.entry.path.includes('\\') ? '\\' : '/'
        // 范围外的文件仍可打开，目录定位只作用于当前树根内的路径。
        if (normalized !== root.entry.path && !normalized.startsWith(root.entry.path + sep)) {
            return null
        }
        // 收拢其余全部节点，聚焦定位路径（根节点保持展开）；
        // 路径逐级懒加载是多轮写回（每级一次渲染），挂起列表动画让定位一次到位
        return await withTreeSuspended(async () => {
            collapseNodes(root)
            root.expanded = true
            if (normalized === root.entry.path) {
                selectedDir.value = ''
                return root
            }
            const rel = normalized.slice(root.entry.path.length).replace(/^[\\/]+/, '')
            const node = await expandPath(root, rel.split(/[\\/]/))
            if (root !== treeRoot.value) return null
            selectedDir.value = node.entry.path
            return normalized === node.entry.path ? node : null
        })
    }

    /**
     * 查找路径归属的任务工作目录（只在工作目录本身显示标记）
     *
     * 仅当条目就是某任务的工作目录时返回归属，其下所有子级（文件 / 目录）
     * 均不重复标记，目录树只保留一个任务入口。
     *
     * @param path 绝对路径
     * @returns 归属任务信息（非工作目录本身时 null）
     */
    function ownerOf(path: string): TaskWorkdirInfo | null {
        const root = dataRoot.value
        if (!root || !taskWorkdirs.value.length) return null
        const sep = root.includes('\\') ? '\\' : '/'
        for (const info of taskWorkdirs.value) {
            // workdir 为相对文件管理根目录的路径，拼成绝对路径后精确匹配（标记只打在任务目录上）
            const abs = `${root}${sep}${info.workdir.replace(/[\\/]+/g, sep)}`
            if (path === abs) return info
        }
        return null
    }

    /**
     * 目录路径 → 其下（不含自身）的任务数量与标题映射（祖先目录聚合标记用）
     *
     * 任务工作目录位于某目录之下时,该祖先目录显示「N 个任务」标记;
     * 根目录与任务目录本身不进入计数（任务目录自身显示归属标记）。
     */
    const taskCounts = computed<Map<string, { count: number; titles: string[] }>>(() => {
        const root = dataRoot.value
        const map = new Map<string, { count: number; titles: string[] }>()
        if (!root || !taskWorkdirs.value.length) return map
        const sep = root.includes('\\') ? '\\' : '/'
        for (const info of taskWorkdirs.value) {
            const abs = `${root}${sep}${info.workdir.replace(/[\\/]+/g, sep)}`
            if (!abs.startsWith(root + sep)) continue
            // 逐级祖先累加（不含任务目录自身与根目录）
            const parts = abs.slice(root.length + sep.length).split(/[\\/]/)
            let acc = root
            for (let i = 0; i < parts.length - 1; i++) {
                acc = `${acc}${sep}${parts[i]}`
                const entry = map.get(acc) ?? { count: 0, titles: [] }
                entry.count++
                entry.titles.push(info.task_title)
                map.set(acc, entry)
            }
        }
        return map
    })

    /**
     * 统计目录下（不含自身）的任务数量与标题
     *
     * @param path 绝对路径
     * @returns 任务数量与标题（非任务目录祖先时 null）
     */
    function taskCountUnder(path: string): { count: number; titles: string[] } | null {
        return taskCounts.value.get(path) ?? null
    }

    /**
     * 目录排序层级：汇总标记目录（任务目录的祖先）→ 任务目录 → 普通目录
     *
     * 同时是任务工作目录又是其它任务祖先时按任务目录计（与标记展示优先级一致：
     * 归属标记 chip 优先于数量标记）。
     *
     * @param path 目录绝对路径
     * @returns 排序层级（0 汇总标记 / 1 任务 / 2 普通）
     */
    function dirTierOf(path: string): number {
        if (ownerOf(path)) {
            return 1
        }
        if (taskCountUnder(path)) {
            return 0
        }
        return 2
    }

    /**
     * 加载任务工作目录映射（标记目录树中任务工作目录的归属，含后续手动加入的文件）
     */
    async function loadTaskWorkdirs(): Promise<void> {
        const list = await callApi(() => desktopApi.task.workdirs(), '读取任务工作目录失败')
        taskWorkdirs.value = list ?? []
    }

    /**
     * 在系统资源管理器中打开选中的目录（缺省为数据目录）
     */
    async function openInExplorer(): Promise<void> {
        const path = selectedDir.value || dataRoot.value
        if (!path) return
        const ok = await callApi(() => desktopApi.file.open(path, true), '在文件管理器打开失败')
        if (ok) {
            showToast('已在系统资源管理器中打开目录')
        }
    }

    /**
     * 打开任务详情（点击目录树任务标记时跳转任务页签）
     *
     * @param taskId 任务 ID
     */
    function openTaskDetail(taskId: number): void {
        void router.push(`/tasks/${taskId}`)
    }

    /**
     * 按容器实际宽度更新目录面板的最大宽度（容器宽度的 80%）
     *
     * 窗口缩放导致容器变窄时，当前宽度超出新上限则同步收窄，保证始终不超出比例。
     */
    function updateBrowserMaxWidth(): void {
        const panel = panelRef.value
        if (!panel) return
        const max = Math.max(BROWSER_MIN_WIDTH, Math.round(panel.clientWidth * BROWSER_MAX_RATIO))
        browserMaxWidth.value = max
        if (browserWidth.value > max) {
            browserWidth.value = max
        }
    }

    /**
     * 开始拖拽调整目录宽度（document 级监听，拖拽结束自动移除）
     *
     * @param event 鼠标事件
     */
    function startResize(event: MouseEvent): void {
        event.preventDefault()
        isResizing.value = true
        const startX = event.clientX
        const startWidth = browserWidth.value
        const onMove = (moveEvent: MouseEvent): void => {
            const next = startWidth + (moveEvent.clientX - startX)
            browserWidth.value = Math.round(
                Math.min(browserMaxWidth.value, Math.max(BROWSER_MIN_WIDTH, next))
            )
        }
        const onUp = (): void => {
            isResizing.value = false
            document.removeEventListener('mousemove', onMove)
            document.removeEventListener('mouseup', onUp)
            document.body.style.cursor = ''
            document.body.style.userSelect = ''
            dragCleanup = null
        }
        document.addEventListener('mousemove', onMove)
        document.addEventListener('mouseup', onUp)
        document.body.style.cursor = 'col-resize'
        document.body.style.userSelect = 'none'
        dragCleanup = onUp
    }

    /**
     * 取消拖拽（页面缓存切走 / 卸载时兜底移除 document 监听）
     */
    function cancelResize(): void {
        dragCleanup?.()
    }

    return {
        dataRoot,
        rootNode,
        treeRootPath,
        globalSelectedDir,
        selectedDir,
        selectedDirText,
        browserCollapsed,
        browserWidth,
        browserMaxWidth,
        isResizing,
        treeRefreshing,
        panelRef,
        taskWorkdirs,
        convertLinks,
        directoryView,
        hasExpandedNodes,
        visibleNodes,
        isConvertedSource,
        convertedFrom,
        loadConvertLinks,
        setDataRoot,
        initTree,
        loadChildren,
        refreshTree,
        toggleNode,
        collapseNodes,
        collapseAll,
        ensureNodeLoaded,
        revealInTree,
        ownerOf,
        taskCountUnder,
        loadTaskWorkdirs,
        openInExplorer,
        openTaskDetail,
        updateBrowserMaxWidth,
        startResize,
        cancelResize
    }
}
