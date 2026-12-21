<!--
    全局文件搜索弹窗
    在 App 级渲染，任意页签可用，打开时不切换页面；
    点击结果后跳转工作台：文件在编辑器打开并展开目录树定位（与知识库打开一致），
    目录在树中定位；需系统应用打开的文件先在编辑器中确认。
-->
<template>
    <Modal
        v-if="fileSearchOpen"
        title="搜索工作内容"
        :top-percent="15"
        wide
        @close="closeFileSearch"
    >
        <div class="file-search">
            <div class="search-box">
                <IconSearch class="search-leading" />
                <input
                    ref="searchInput"
                    v-model="keyword"
                    class="field search-input"
                    placeholder="搜索任务、文件、记忆、插件或流程模板；输入 > 查找操作"
                    autofocus
                />
                <IconVectorPolygon v-if="searching" class="search-spinner" />
                <button
                    v-else-if="keyword"
                    class="icon-btn search-clear"
                    title="清空关键字"
                    aria-label="清空关键字"
                    @click="keyword = ''"
                >
                    <IconX />
                </button>
            </div>

            <div v-if="pendingFileOpen" class="search-workspace-notice">
                <p role="status">所选结果位于当前锁定的任务工作区之外，请退出任务工作区后打开。</p>
                <button class="btn ghost tiny" @click="leaveWorkspaceAndOpen">
                    退出任务工作区并打开
                </button>
            </div>

            <!-- 结果 tab：知识库命中 / 内容匹配 / 文件名匹配；右侧为 RAG 重排状态或匹配口径 -->
            <div v-if="keyword && !commandMode" class="search-tabs-row">
                <div class="search-tabs" data-segmented role="tablist" aria-label="搜索结果类型">
                    <button
                        class="search-tab"
                        :class="{ 'is-active': tab === 'all' }"
                        role="tab"
                        :aria-selected="tab === 'all'"
                        @click="switchTab('all')"
                    >
                        工作内容
                        <span v-if="workspaceResults.length" class="search-tab-count">{{
                            workspaceResults.length
                        }}</span>
                    </button>
                    <button
                        class="search-tab"
                        :class="{ 'is-active': tab === 'kb' }"
                        role="tab"
                        :aria-selected="tab === 'kb'"
                        @click="switchTab('kb')"
                    >
                        知识库命中
                        <span v-if="kbHits.length" class="search-tab-count">{{
                            kbHits.length
                        }}</span>
                    </button>
                    <button
                        class="search-tab"
                        :class="{ 'is-active': tab === 'grep' }"
                        role="tab"
                        :aria-selected="tab === 'grep'"
                        title="直接扫描文件原文匹配关键字（不走向量索引，未索引 / 仅元信息的文件同样能搜到）"
                        @click="switchTab('grep')"
                    >
                        内容匹配
                        <span v-if="grepResult?.file_count" class="search-tab-count">{{
                            grepResult.file_count
                        }}</span>
                    </button>
                    <button
                        class="search-tab"
                        :class="{ 'is-active': tab === 'file' }"
                        role="tab"
                        :aria-selected="tab === 'file'"
                        @click="switchTab('file')"
                    >
                        文件名匹配
                        <span v-if="results?.length" class="search-tab-count">{{
                            results.length
                        }}</span>
                    </button>
                </div>
                <span
                    v-if="tab === 'kb' && kbRerankMeta"
                    class="badge match-badge rerank-badge"
                    :class="{ 'is-on': kbRerankMeta.enabled }"
                    :title="kbRerankBadgeTitle"
                    >{{ kbRerankMeta.enabled ? '智能检索' : '未使用智能检索' }}</span
                >
                <span v-else-if="tab === 'grep' && grepResult" class="grep-meta">{{
                    grepMetaText
                }}</span>
            </div>

            <div v-if="keyword && !commandMode && tab === 'all'" class="workspace-options">
                <label for="workspace-memory-project">记忆项目范围</label>
                <input
                    id="workspace-memory-project"
                    v-model="projectFilter"
                    class="field"
                    placeholder="项目标识（留空查看全部）"
                />
            </div>

            <div v-if="keyword && !commandMode && tab === 'grep'" class="grep-options">
                <button
                    class="opt-chip"
                    :class="{ 'is-on': grepCaseSensitive }"
                    @click="toggleGrepOption('caseSensitive')"
                >
                    Aa 区分大小写
                </button>
                <button
                    class="opt-chip"
                    :class="{ 'is-on': grepUseRegex }"
                    @click="toggleGrepOption('useRegex')"
                >
                    .* 正则
                </button>
                <button
                    class="opt-chip"
                    :class="{ 'is-on': grepWholeWord }"
                    @click="toggleGrepOption('wholeWord')"
                >
                    全词
                </button>
                <span class="grep-option-hint">直接扫描原文，不经过知识库索引</span>
            </div>

            <div class="search-body">
                <p v-if="searchFailures.length" class="search-hint">
                    搜索失败：{{ searchFailures.join('、') }}。
                    <button class="btn ghost tiny" @click="runSearch(true)">重试</button>
                </p>
                <!-- 已有分支返回结果时立即展示，其余分支继续加载。 -->
                <div v-if="commandMode" class="workspace-recent">
                    <div class="workspace-group">快捷操作 · ↑↓ 选择，Enter 执行</div>
                    <button
                        v-for="(command, index) in visibleCommands"
                        :key="command.key"
                        class="workspace-result card-hover"
                        :class="{ 'is-selected': selected === index }"
                        @click="command.run()"
                    >
                        <span class="search-name">{{ command.title }}</span>
                        <span class="search-path">{{ command.detail }}</span>
                    </button>
                    <p v-if="!visibleCommands.length" class="search-hint">没有匹配的操作。</p>
                </div>
                <p v-else-if="searching && !hasAnyResults()" class="search-hint">搜索中…</p>
                <div v-else-if="!keyword" class="workspace-recent">
                    <p class="search-hint">输入关键字搜索任务、资料和工具。</p>
                    <template v-if="recentTasks.length">
                        <div class="workspace-group">最近工作</div>
                        <button
                            v-for="task in recentTasks"
                            :key="task.id"
                            class="workspace-result card-hover"
                            @click="focusTask(task)"
                        >
                            <span class="search-name">{{ task.title }}</span>
                            <span class="search-path">{{
                                `聚焦任务 · ${task.current_node_name || '待处理'}`
                            }}</span>
                        </button>
                    </template>
                    <div class="workspace-group">常用操作</div>
                    <div class="workspace-quick-actions">
                        <button
                            class="btn ghost tiny"
                            @click="openQuickRoute('/tasks', { create: '1' })"
                        >
                            新建任务
                        </button>
                        <button class="btn ghost tiny" @click="openQuickRoute('/files')">
                            打开工作空间
                        </button>
                        <button
                            class="btn ghost tiny"
                            @click="openQuickRoute('/todos', { create: '1' })"
                        >
                            新建待办
                        </button>
                        <button
                            class="btn ghost tiny"
                            @click="openQuickRoute('/files', { draft: '1' })"
                        >
                            新建临时文件
                        </button>
                        <button class="btn ghost tiny" @click="openCommands">
                            切换标签 / 更多操作
                        </button>
                    </div>
                </div>
                <template v-else-if="tab === 'all'">
                    <ul v-if="workspaceResults.length" class="kb-hit-list">
                        <li v-for="(item, index) in workspaceResults" :key="item.key">
                            <div
                                v-if="
                                    index === 0 || workspaceResults[index - 1].group !== item.group
                                "
                                class="workspace-group"
                            >
                                {{ item.group }}
                            </div>
                            <button
                                class="workspace-result card-hover"
                                :class="{ 'is-selected': selected === index }"
                                @click="openWorkspaceResult(item)"
                            >
                                <span class="search-name">{{ item.title }}</span>
                                <span class="search-path">{{ item.description }}</span>
                            </button>
                            <button
                                v-if="
                                    item.kind === 'flow' &&
                                    (item.item as FlowSummary).latest_version_no > 0 &&
                                    (item.item as FlowSummary).enabled
                                "
                                class="btn ghost tiny workspace-flow-action"
                                @click="createTaskFromFlow(item.item as FlowSummary)"
                            >
                                用此模板新建任务
                            </button>
                        </li>
                    </ul>
                    <p v-else-if="!searchFailures.length" class="search-hint">
                        没有找到匹配的工作内容。
                    </p>
                </template>
                <!-- 内容匹配 tab：直读原文，按需触发（切到该 tab 或回车时才扫描） -->
                <template v-else-if="tab === 'grep'">
                    <KbGrepResultView
                        v-if="grepResult && grepResult.files.length"
                        :files="grepResult.files"
                        :max-lines="3"
                        :selected="selected"
                        @open="openGrepFile"
                    />
                    <p v-else-if="!grepBranch.state.failed" class="search-hint">
                        没有文件内容包含「{{ keyword }}」（单文件超过 4MB 的内容不参与匹配）。
                    </p>
                </template>
                <!-- 知识库命中 tab（默认优先展示） -->
                <template v-else-if="tab === 'kb'">
                    <TransitionGroup
                        v-if="kbHits.length"
                        name="list"
                        tag="ul"
                        class="kb-hit-list"
                        appear
                    >
                        <li
                            v-for="(hit, index) in kbHits"
                            :key="hit.file_path"
                            class="kb-hit-item card-hover"
                            :class="{ 'is-selected': index === selected }"
                            :style="{ '--item-delay': `${Math.min(index * 60, 600)}ms` }"
                            :title="hit.file_path"
                            @click="openKbHit(hit)"
                        >
                            <span class="badge score-badge" :title="scoreTitle(hit)">
                                相关度分 {{ (hit.score * 100).toFixed(0) }}
                            </span>
                            <span
                                v-if="hit.match_type"
                                class="badge match-badge"
                                :class="'match-' + hit.match_type"
                                :title="kbMatchHint(hit.match_type)"
                                >{{ kbMatchLabel(hit.match_type) }}</span
                            >
                            <span
                                v-if="hit.meta_hit"
                                class="badge match-badge meta-badge"
                                title="由文件元信息（文件名 / 路径 / 目录）召回"
                                >元信息</span
                            >
                            <div class="kb-hit-main">
                                <span class="search-name">{{ hit.file_name }}</span>
                                <span class="search-path">{{
                                    searchRelativePath(hit.file_path)
                                }}</span>
                                <span v-if="hit.preview" class="search-preview">{{
                                    hit.preview
                                }}</span>
                            </div>
                        </li>
                    </TransitionGroup>
                    <p
                        v-else-if="!kbBranch.state.failed && kbIndexed === false"
                        class="search-hint"
                    >
                        知识库尚未索引文件，内容检索暂不可用；可在知识库页向量化文件后启用。
                    </p>
                    <p v-else-if="!kbBranch.state.failed" class="search-hint">
                        知识库中没有找到包含「{{ keyword }}」的内容。
                    </p>
                </template>
                <!-- 文件名匹配 tab（与知识库页同名搜索方式共用 FileEntryList） -->
                <template v-else>
                    <FileEntryList
                        v-if="results && results.length"
                        :entries="results"
                        :selected="selected"
                        :root="dataRoot"
                        @open="openResult"
                    />
                    <p v-else-if="!fileBranch.state.failed" class="search-hint">
                        没有找到文件名包含「{{ keyword }}」的条目。
                    </p>
                </template>
            </div>
        </div>
    </Modal>
</template>

<script setup lang="ts">
/**
 * 全局文件搜索弹窗
 * 三条检索路：知识库命中（向量 / 关键词）、内容匹配（直读原文）、文件名匹配（仅名称）。
 * 键盘上下键导航、结果打开统一走路由跳转工作台（/files?file= / /files?dir=），
 * 由 FileView 的 handleRouteFile / handleRouteDir 完成目录展开与文件打开。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type {
    AiMemory,
    FileEntry,
    FlowSummary,
    KbFileSearchHit,
    KbGrepResult,
    KbMatchType,
    KbRerankMeta,
    PluginSummary,
    Task
} from '@shared/types'
import { MAX_EDITABLE_FILE_SIZE } from '@shared/constants'
import { callApi } from '../utils/api-call'
import { desktopApi } from '../api'
import { fileSearchOpen, closeFileSearch, searchableWorkspaceTabs } from './search-modal'
import Modal from './Modal.vue'
import KbGrepResultView from './KbGrepResult.vue'
import FileEntryList from './FileEntryList.vue'
import { IconSearch, IconVectorPolygon, IconX } from './icons'
import { showToast } from './toast'
import { openPluginWithMode } from './plugin/plugin-open-mode'
import { pluginTabs } from '../views/plugin-pages/plugin-tabs'
import {
    enterTaskWorkspace,
    isWithinDirectory,
    leaveTaskWorkspace,
    readTaskWorkspaces,
    taskWorkspace,
    taskWorkspaceDirectory
} from '../utils/task-workspace'
import { createSearchBranch } from './search-branch'

/** 路由实例（结果点击后跳转工作台定位打开） */
const router = useRouter()

type SearchFileTarget = {
    path: string
    query: 'dir' | 'file' | 'external'
    trackKbClick?: boolean
}
const pendingFileOpen = ref<SearchFileTarget | null>(null)

/** 搜索关键字 */
const keyword = ref('')
const searchInput = ref<HTMLInputElement | null>(null)
/** 搜索结果（null 表示尚未搜索） */
const results = ref<FileEntry[] | null>(null)
/** 知识库内容检索命中（hybrid 混合检索，文件级显示） */
const kbHits = ref<KbFileSearchHit[]>([])
/** 知识库是否已索引文件（null 未知 / true 有 / false 无，控制内容检索提示） */
const kbIndexed = ref<boolean | null>(null)
/** 搜索页签：综合工作内容 / 知识库 / 原文 / 文件名。 */
type SearchTab = 'all' | 'kb' | 'grep' | 'file'
const tab = ref<SearchTab>('all')
type WorkspaceSearchResult = {
    key: string
    group: string
    title: string
    description: string
    kind: 'task' | 'memory' | 'plugin' | 'flow' | 'file' | 'kb'
    item: Task | AiMemory | PluginSummary | FlowSummary | FileEntry | KbFileSearchHit
}
const taskResults = ref<Task[]>([])
const memoryResults = ref<AiMemory[]>([])
const pluginResults = ref<PluginSummary[]>([])
const flowResults = ref<FlowSummary[]>([])
const objectFailures = ref<string[]>([])
const projectFilter = ref('')
const recentTasks = ref<Task[]>([])
const focusableTasks = ref<Task[]>([])
const commandMode = computed(() => keyword.value.trimStart().startsWith('>'))
type QuickCommand = { key: string; title: string; detail: string; run: () => void }
const visibleCommands = computed<QuickCommand[]>(() => {
    if (!commandMode.value) return []
    const query = keyword.value.trimStart().slice(1).trim().replace(/\\/g, '/').toLocaleLowerCase()
    return [
        {
            key: 'todo',
            title: '新建待办',
            detail: '待办',
            run: () => openQuickRoute('/todos', { create: '1' })
        },
        {
            key: 'draft',
            title: '新建临时文件',
            detail: '工作空间',
            run: () => openQuickRoute('/files', { draft: '1' })
        },
        ...searchableWorkspaceTabs.value.map(({ path, name }) => ({
            key: `tab:${path}`,
            title: `切换标签：${name}`,
            detail: path,
            run: () => openQuickRoute('/files', { tab: path })
        })),
        ...focusableTasks.value.map((task) => ({
            key: `task:${task.id}`,
            title: `聚焦任务：${task.title}`,
            detail: task.workdir ?? '',
            run: () => void focusTask(task)
        }))
    ]
        .filter((command) =>
            `${command.title} ${command.detail}`
                .replace(/\\/g, '/')
                .toLocaleLowerCase()
                .includes(query)
        )
        .slice(0, 40)
})
/** 将各类结果分组，文件去重后复用原有打开逻辑。 */
const workspaceResults = computed<WorkspaceSearchResult[]>(() => {
    const seen = new Set<string>()
    const files: WorkspaceSearchResult[] = []
    for (const hit of kbHits.value) {
        seen.add(hit.file_path)
        files.push({
            key: `file:${hit.file_path}`,
            group: '资料',
            title: hit.file_name,
            description: hit.preview || hit.file_path,
            kind: 'kb',
            item: hit
        })
    }
    for (const entry of results.value ?? []) {
        if (seen.has(entry.path)) continue
        files.push({
            key: `file:${entry.path}`,
            group: '资料',
            title: entry.name,
            description: entry.path,
            kind: 'file',
            item: entry
        })
    }
    return [
        ...taskResults.value.map((item): WorkspaceSearchResult => ({
            key: `task:${item.id}`,
            group: '任务',
            title: item.title,
            description: `${item.flow_name} · ${item.current_node_name || '待处理'}`,
            kind: 'task',
            item
        })),
        ...files.slice(0, 10),
        ...memoryResults.value.map((item): WorkspaceSearchResult => ({
            key: `memory:${item.id}`,
            group: '记忆',
            title: item.content,
            description:
                item.link_path ||
                (item.source_id ? `来源 ${item.source} #${item.source_id}` : '未关联原文'),
            kind: 'memory',
            item
        })),
        ...pluginResults.value.map((item): WorkspaceSearchResult => ({
            key: `plugin:${item.plugin_key}`,
            group: '插件',
            title: item.name,
            description: item.enabled ? item.description : `已禁用 · ${item.description}`,
            kind: 'plugin',
            item
        })),
        ...flowResults.value.map((item): WorkspaceSearchResult => ({
            key: `flow:${item.id}`,
            group: '流程模板',
            title: item.name,
            description:
                item.description ||
                (item.latest_version_no ? `已发布 v${item.latest_version_no}` : '草稿'),
            kind: 'flow',
            item
        }))
    ]
})
/** 搜索结果选中索引（-1 无选中，键盘上下键导航） */
const selected = ref(-1)
/** 知识库内容检索的重排元信息（展示「智能检索 / 未使用智能检索」徽章） */
const kbRerankMeta = ref<KbRerankMeta | null>(null)
/** 数据目录根路径（相对路径展示用，挂载时加载） */
const dataRoot = ref('')
/** 内容匹配结果（直读原文，切到内容匹配 tab 时才扫描） */
const grepResult = ref<KbGrepResult | null>(null)
/** 内容匹配选项，与知识库页保持一致 */
const grepCaseSensitive = ref(false)
const grepUseRegex = ref(false)
const grepWholeWord = ref(false)
/** 项目范围和原文选项分别参与对应分支的查询标识。 */
const objectKey = computed(() => JSON.stringify([keyword.value.trim(), projectFilter.value.trim()]))
const grepKey = computed(() =>
    JSON.stringify([
        keyword.value.trim(),
        grepCaseSensitive.value,
        grepUseRegex.value,
        grepWholeWord.value
    ])
)
/** 各分支独立回填；切换页签不使当前关键词的在途请求失效。 */
const fileBranch = createSearchBranch((key) => fileSearchOpen.value && key === keyword.value.trim())
const kbBranch = createSearchBranch((key) => fileSearchOpen.value && key === keyword.value.trim())
const objectBranch = createSearchBranch((key) => fileSearchOpen.value && key === objectKey.value)
const grepBranch = createSearchBranch((key) => fileSearchOpen.value && key === grepKey.value)
const searchBranches = [fileBranch, kbBranch, objectBranch, grepBranch]
/** 搜索防抖窗口也显示进行中，避免尚未发请求时闪现「无结果」。 */
const searchScheduled = ref(false)
let searchTimer: ReturnType<typeof setTimeout> | null = null
/** 弹窗会话代次，隔离关闭后才返回的辅助数据。 */
let popupSeq = 0
/** 只展示当前页签的加载状态，后台知识库请求不会遮住文件名结果。 */
const searching = computed(() => {
    if (searchScheduled.value) return true
    if (tab.value === 'file') return fileBranch.state.pending
    if (tab.value === 'kb') return kbBranch.state.pending
    if (tab.value === 'grep') return grepBranch.state.pending
    return fileBranch.state.pending || kbBranch.state.pending || objectBranch.state.pending
})
/** 单类失败保持其它已返回结果可用，并提供重试入口。 */
const searchFailures = computed(() => {
    const failures: string[] = []
    if ((tab.value === 'all' || tab.value === 'file') && fileBranch.state.failed)
        failures.push('文件名')
    if ((tab.value === 'all' || tab.value === 'kb') && kbBranch.state.failed)
        failures.push('知识库')
    if (tab.value === 'all') failures.push(...objectFailures.value)
    if (tab.value === 'grep' && grepBranch.state.failed) failures.push('内容匹配')
    return failures
})

/** 内容匹配扫描量文案（命中数 / 扫描量与耗时） */
const grepMetaText = computed(() => {
    const result = grepResult.value
    if (!result) return ''
    return `${result.match_count} 处命中 · 扫描 ${result.scanned_files} 文件 · ${result.took_ms}ms`
})

/**
 * 加载知识库索引状态（搜索弹窗内容检索提示用）
 */
async function loadKbStatus(): Promise<void> {
    const session = popupSeq
    const stats = await callApi(() => desktopApi.kb.stats(), '读取知识库状态失败')
    if (session !== popupSeq || !fileSearchOpen.value) return
    kbIndexed.value = stats ? stats.indexed > 0 : null
}

/**
 * 原文匹配仅由对应页签发起；选项参与查询标识，旧扫描不能覆盖新选项。
 * @param force 是否重试已完成的查询
 * @author xiangwei
 */
function runGrep(force = false): Promise<void> {
    const options = {
        query: keyword.value.trim(),
        useRegex: grepUseRegex.value,
        caseSensitive: grepCaseSensitive.value,
        wholeWord: grepWholeWord.value
    }
    return grepBranch.run(
        grepKey.value,
        () => callApi(() => desktopApi.kb.grep(options), '内容匹配失败'),
        (result) =>
            updateSearchResults(() => {
                grepResult.value = result ?? null
            }),
        force
    )
}

/** 文件名结果独立回填，不等待模型或工作对象查询。 @author xiangwei */
function runFileSearch(query: string, force: boolean): Promise<void> {
    return fileBranch.run(
        query,
        () => callApi(() => desktopApi.file.search(query), '文件名搜索失败'),
        (result) =>
            updateSearchResults(() => {
                results.value = result ?? []
            }),
        force
    )
}

/** 知识库结果独立回填，切换页签复用在途请求。 @author xiangwei */
function runKbSearch(query: string, force: boolean): Promise<void> {
    return kbBranch.run(
        query,
        () => callApi(() => desktopApi.kb.search(query, 10, 'hybrid', 'file'), '内容检索失败'),
        (result) =>
            updateSearchResults(() => {
                kbHits.value = (result?.hits as KbFileSearchHit[] | undefined) ?? []
                kbRerankMeta.value = result?.rerank ?? null
            }),
        force
    )
}

/**
 * 立即查询当前页签需要的分支；综合页并发请求，各分支完成后自行回填。
 * @param force 是否重新查询已完成的分支，在途请求仍复用
 * @author xiangwei
 */
async function runSearch(force = false): Promise<void> {
    clearSearchTimer()
    const query = keyword.value.trim()
    if (!query || !fileSearchOpen.value || commandMode.value) return
    if (tab.value === 'grep') return runGrep(force)
    if (tab.value === 'file') return runFileSearch(query, force)
    if (tab.value === 'kb') return runKbSearch(query, force)
    await Promise.all([
        runFileSearch(query, force),
        runKbSearch(query, force),
        runObjectSearch(query, force)
    ])
}

/** 综合页专用工作对象查询；项目范围在请求发起时固定。 @author xiangwei */
function runObjectSearch(query: string, force: boolean): Promise<void> {
    const projectKey = projectFilter.value.trim() || undefined
    return objectBranch.run(
        objectKey.value,
        () =>
            Promise.allSettled([
                desktopApi.task.list({ keyword: query }),
                desktopApi.settings
                    .get()
                    .then((settings) =>
                        settings.aiMemoryEnabled === false
                            ? []
                            : desktopApi.mem.list({ keyword: query, status: 'active', projectKey })
                    ),
                desktopApi.plugin.list(),
                desktopApi.flow.list()
            ]),
        (result) => {
            if (!result) return
            const [tasks, memories, plugins, flows] = result
            const text = query.toLocaleLowerCase()
            updateSearchResults(() => {
                taskResults.value = tasks.status === 'fulfilled' ? tasks.value.slice(0, 8) : []
                memoryResults.value =
                    memories.status === 'fulfilled'
                        ? memories.value.filter((item) => !item.expired).slice(0, 8)
                        : []
                pluginResults.value =
                    plugins.status === 'fulfilled'
                        ? plugins.value
                              .filter((item) =>
                                  `${item.name} ${item.plugin_key} ${item.description}`
                                      .toLocaleLowerCase()
                                      .includes(text)
                              )
                              .slice(0, 8)
                        : []
                flowResults.value =
                    flows.status === 'fulfilled'
                        ? flows.value
                              .filter((item) =>
                                  `${item.name} ${item.description}`
                                      .toLocaleLowerCase()
                                      .includes(text)
                              )
                              .slice(0, 8)
                        : []
                objectFailures.value = [
                    tasks.status === 'rejected' ? '任务' : '',
                    memories.status === 'rejected' ? '记忆' : '',
                    plugins.status === 'rejected' ? '插件' : '',
                    flows.status === 'rejected' ? '流程' : ''
                ].filter(Boolean)
            })
        },
        force
    )
}

/** 搜索入口展示最近使用过的有效任务。 */
async function loadRecentTasks(): Promise<void> {
    const session = popupSeq
    const snapshots = readTaskWorkspaces()
    recentTasks.value = []
    focusableTasks.value = []
    const [tasks, root] = await Promise.all([
        desktopApi.task.list().catch(() => null),
        desktopApi.file.dataDir().catch(() => null)
    ])
    if (!tasks || session !== popupSeq || !fileSearchOpen.value) return
    focusableTasks.value = tasks.filter((task) => task.workdir && task.status !== 'cancelled')
    recentTasks.value = snapshots
        .map((snapshot) =>
            focusableTasks.value.find(
                (task) =>
                    task.id === snapshot.taskId &&
                    snapshot.root === root &&
                    taskWorkspaceDirectory(task, snapshot.root) === snapshot.directory
            )
        )
        .filter((task): task is Task => Boolean(task))
        .slice(0, 5)
}

/** 聚焦当前仍可访问的任务，复用任务工作区的恢复与未保存保护。 */
async function focusTask(task: Task): Promise<void> {
    const session = popupSeq
    const currentRoute = router.currentRoute.value.fullPath
    const [detail, root] = await Promise.all([
        callApi(() => desktopApi.task.get(task.id), '读取任务失败'),
        callApi(() => desktopApi.file.dataDir(), '获取数据目录失败')
    ])
    if (session !== popupSeq || currentRoute !== router.currentRoute.value.fullPath) return
    if (!detail || !root) return
    const directory = detail.task.status !== 'cancelled' && enterTaskWorkspace(detail.task, root)
    if (directory) openQuickRoute('/files', { dir: directory })
    else showToast('该任务没有可用的工作目录', 'info')
}

/** 打开命令模式后保持焦点在输入框，方便继续筛选。 */
async function openCommands(): Promise<void> {
    keyword.value = '>'
    await nextTick()
    searchInput.value?.focus()
}

/** 从搜索入口执行常用导航。 */
function openQuickRoute(path: string, query: Record<string, string> = {}): void {
    closeFileSearch()
    void router.push({ path, query })
}

/** 清理防抖任务和等待提示。 @author xiangwei */
function clearSearchTimer(): void {
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = null
    searchScheduled.value = false
}

/** 重置工作对象，不影响同关键词的文件和知识库结果。 @author xiangwei */
function clearObjectResults(): void {
    taskResults.value = []
    memoryResults.value = []
    pluginResults.value = []
    flowResults.value = []
    objectFailures.value = []
}

/** 关键词或弹窗会话变化时使全部旧请求失效。 @author xiangwei */
function resetSearch(): void {
    clearSearchTimer()
    pendingFileOpen.value = null
    searchBranches.forEach((branch) => branch.invalidate())
    results.value = []
    kbHits.value = []
    grepResult.value = null
    kbRerankMeta.value = null
    clearObjectResults()
    selected.value = -1
}

/** 防抖结束后只查询当时可见页签所需的分支。 @author xiangwei */
function scheduleSearch(): void {
    clearSearchTimer()
    if (!fileSearchOpen.value || !keyword.value.trim() || commandMode.value) return
    searchScheduled.value = true
    searchTimer = setTimeout(() => {
        void runSearch()
    }, 1000)
}

/**
 * 打开文件名匹配结果：目录跳工作台树中定位；文本文件跳工作台定位并打开；
 * 二进制 / 超限文本跳转到编辑器确认后再打开
 *
 * @param entry 搜索结果条目
 */
function openResult(entry: FileEntry): void {
    const query = entry.is_dir
        ? 'dir'
        : entry.is_text && entry.size <= MAX_EDITABLE_FILE_SIZE
          ? 'file'
          : 'external'
    openSearchFile({ path: entry.path, query })
}

function openSearchFile(target: SearchFileTarget): void {
    const workspace = taskWorkspace.value
    if (workspace && !isWithinDirectory(target.path, workspace.directory, target.query === 'dir')) {
        pendingFileOpen.value = target
        return
    }
    navigateToSearchFile(target)
}

function leaveWorkspaceAndOpen(): void {
    const target = pendingFileOpen.value
    if (!target) return
    leaveTaskWorkspace()
    navigateToSearchFile(target)
}

function navigateToSearchFile(target: SearchFileTarget): void {
    closeFileSearch()
    if (target.trackKbClick) void desktopApi.kb.click(target.path)
    void router.push({ path: '/files', query: { [target.query]: target.path } })
}

/**
 * 打开知识库内容检索命中的文件（知识库只索引根目录内文本文件）
 *
 * @param hit 知识库文件级命中
 */
/**
 * 打分标签悬浮说明（展示分 = 排序主键 + 三因子分解）
 *
 * @param hit 知识库文件级命中
 * @returns 悬浮说明文本
 */
function scoreTitle(hit: KbFileSearchHit): string {
    const parts = [`相关度分 ${(hit.score * 100).toFixed(0)}（用于排序，不代表正确概率）`]
    if (hit.rerank_score !== undefined && Math.abs(hit.rerank_score - hit.score) > 0.001) {
        parts.push(`语义 ${(hit.rerank_score * 100).toFixed(1)}%`)
    }
    if (hit.time_score !== undefined) {
        parts.push(`时间 ${(hit.time_score * 100).toFixed(0)}%`)
    }
    if (hit.click_score !== undefined) {
        parts.push(`点击 ${(hit.click_score * 100).toFixed(0)}%`)
    }
    return parts.join(' · ')
}

function openKbHit(hit: KbFileSearchHit): void {
    openSearchFile({ path: hit.file_path, query: 'file', trackKbClick: true })
}

/**
 * 当前 tab 对应的搜索结果列表（键盘导航用）
 *
 * @returns 知识库命中 / 内容匹配文件 / 文件名匹配的当前列表
 */
function currentSearchList(): Array<
    FileEntry | KbFileSearchHit | KbGrepResult['files'][number] | WorkspaceSearchResult
> {
    if (tab.value === 'all') return workspaceResults.value
    if (tab.value === 'grep') return grepResult.value?.files ?? []
    return tab.value === 'kb' ? kbHits.value : (results.value ?? [])
}

/**
 * 分支回填时保持选中对象，避免慢结果插到前面后 Enter 打开另一个条目。
 * @param apply 本次分支结果写入
 * @author xiangwei
 */
function updateSearchResults(apply: () => void): void {
    const chosen = currentSearchList()[selected.value]
    const keyOf = (item: ReturnType<typeof currentSearchList>[number]): string =>
        'key' in item ? item.key : 'file_path' in item ? item.file_path : item.path
    const chosenKey = chosen ? keyOf(chosen) : null
    apply()
    const list = currentSearchList()
    const index = chosenKey === null ? -1 : list.findIndex((item) => keyOf(item) === chosenKey)
    selected.value = index >= 0 ? index : list.length ? 0 : -1
}

/** 按当前页签或综合结果来源判定所选结果是否属于当前查询。 @author xiangwei */
function selectedResultIsFresh(): boolean {
    const query = keyword.value.trim()
    if (!query) return false
    if (tab.value === 'file') return fileBranch.isFresh(query)
    if (tab.value === 'kb') return kbBranch.isFresh(query)
    if (tab.value === 'grep') return grepBranch.isFresh(grepKey.value)
    const result = workspaceResults.value[selected.value]
    if (!result) return false
    if (result.kind === 'file') return fileBranch.isFresh(query)
    if (result.kind === 'kb') return kbBranch.isFresh(query)
    return objectBranch.isFresh(objectKey.value)
}

/**
 * 当前 tab 是否已有搜索结果（搜索中保留旧结果时，判断是否显示「搜索中…」提示）
 *
 * @returns 是否有结果
 */
function hasAnyResults(): boolean {
    return currentSearchList().length > 0
}

/**
 * 重置搜索结果选中索引：当前 tab 列表非空时选中第一项，否则无选中
 */
function resetSearchSelection(): void {
    const list = currentSearchList()
    selected.value = list.length > 0 ? 0 : -1
}

/** 切换原文选项只使原文扫描失效。 @author xiangwei */
function toggleGrepOption(key: 'caseSensitive' | 'useRegex' | 'wholeWord'): void {
    if (key === 'caseSensitive') grepCaseSensitive.value = !grepCaseSensitive.value
    if (key === 'useRegex') grepUseRegex.value = !grepUseRegex.value
    if (key === 'wholeWord') grepWholeWord.value = !grepWholeWord.value
    grepBranch.invalidate()
    grepResult.value = null
    if (tab.value === 'grep') {
        resetSearchSelection()
        void runSearch()
    }
}

/** 切换结果页签，复用已完成及在途分支，只补缺少的查询。 @author xiangwei */
function switchTab(next: SearchTab): void {
    tab.value = next
    resetSearchSelection()
    void runSearch()
}

/**
 * 键盘上下键移动搜索结果选中项（越界循环，选中项滚入可视区）
 *
 * @param dir 方向：1 下一个，-1 上一个
 */
function moveSelection(dir: 1 | -1): void {
    const list = currentSearchList()
    if (!list.length) return
    if (selected.value < 0) {
        // 未选中时按下：向下选第一项，向上选最后一项
        selected.value = dir > 0 ? 0 : list.length - 1
    } else {
        selected.value = (selected.value + dir + list.length) % list.length
    }
    // 让选中项就近滚入可视区（不跳动）
    const el = document.querySelector<HTMLElement>(
        '.entry-item.is-selected, .kb-hit-item.is-selected, .grep-file, .workspace-result.is-selected'
    )
    el?.scrollIntoView({ block: 'nearest' })
}

/**
 * 打开内容匹配命中的文件（内容匹配只覆盖文本文件，直接在工作台打开）
 *
 * @param path 文件绝对路径
 */
function openGrepFile(path: string): void {
    openSearchFile({ path, query: 'file' })
}

/** 打开选中的任务、资料、记忆、插件或流程。 */
function openWorkspaceResult(result: WorkspaceSearchResult): void {
    if (result.kind === 'file') return openResult(result.item as FileEntry)
    if (result.kind === 'kb') return openKbHit(result.item as KbFileSearchHit)
    closeFileSearch()
    if (result.kind === 'task') {
        void router.push(`/tasks/${(result.item as Task).id}`)
    } else if (result.kind === 'memory') {
        void router.push({
            path: '/memories',
            query: { memory: String((result.item as AiMemory).id) }
        })
    } else if (result.kind === 'flow') {
        void router.push(`/flows/${(result.item as FlowSummary).id}/edit`)
    } else {
        void openWorkspacePlugin(result.item as PluginSummary)
    }
}

/** 打开前刷新插件状态，失效时引导到插件管理。 */
async function openWorkspacePlugin(result: PluginSummary): Promise<void> {
    const previousRoute = router.currentRoute.value.fullPath
    const plugins = await callApi(() => desktopApi.plugin.list(), '读取插件状态失败')
    if (!plugins || router.currentRoute.value.fullPath !== previousRoute) return
    const plugin = plugins.find((item) => item.plugin_key === result.plugin_key)
    if (!plugin || !plugin.enabled || !plugin.page_url) {
        showToast('插件不可直接打开，请在插件管理中查看', 'info')
        await router.push('/plugins')
        return
    }
    await openPluginWithMode({
        key: plugin.plugin_key,
        name: plugin.name,
        tabOpened: pluginTabs.keys.includes(plugin.plugin_key),
        openInTab: () =>
            void router.push({ name: 'plugin-page', query: { key: plugin.plugin_key } })
    })
}

/** 使用已发布流程打开新建任务表单。 */
function createTaskFromFlow(flow: FlowSummary): void {
    closeFileSearch()
    void router.push({ path: '/tasks', query: { create: '1', flow: String(flow.id) } })
}

/**
 * 打开当前选中的搜索结果（知识库命中 / 内容匹配 / 文件名匹配）
 */
function openSelected(): void {
    if (tab.value === 'all') {
        const result = workspaceResults.value[selected.value]
        if (result) openWorkspaceResult(result)
        return
    }
    if (tab.value === 'grep') {
        const file = grepResult.value?.files[selected.value]
        if (file) openGrepFile(file.path)
        return
    }
    if (tab.value === 'kb') {
        const hit = kbHits.value[selected.value]
        if (hit) openKbHit(hit)
        return
    }
    const entry = results.value?.[selected.value]
    if (entry) openResult(entry)
}

/**
 * 搜索弹窗打开期间的全局键盘导航：↑↓ 切换选中，Enter 打开选中项
 *
 * 绑定在 document 上并限定焦点在搜索弹窗面板内，保证焦点在输入框 / tab 按钮 /
 * 面板任意位置时上下键与回车都可用（点击 tab 后焦点落在按钮上也不会失效）。
 * 结果尚未对应当前输入（刚改关键字还在防抖窗口）时，Enter 先执行搜索。
 *
 * @param event 键盘事件
 */
function onKeydown(event: KeyboardEvent): void {
    if (!fileSearchOpen.value) return
    // 仅处理焦点在搜索弹窗面板内的键盘事件（不影响其他弹窗 / 页面）
    const target = event.target as HTMLElement | null
    if (!target?.closest('.file-search')) return
    if (commandMode.value && !event.isComposing) {
        const commands = visibleCommands.value
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            if (!commands.length) return
            const direction = event.key === 'ArrowDown' ? 1 : -1
            const current = selected.value >= 0 ? selected.value : direction === 1 ? -1 : 0
            selected.value = (current + direction + commands.length) % commands.length
            void nextTick(() =>
                target
                    .closest('.file-search')
                    ?.querySelector('.is-selected')
                    ?.scrollIntoView({ block: 'nearest' })
            )
        } else if (event.key === 'Enter' && target === searchInput.value) {
            event.preventDefault()
            commands[Math.max(0, selected.value)]?.run()
        }
        return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        moveSelection(event.key === 'ArrowDown' ? 1 : -1)
        return
    }
    if (event.key === 'Enter') {
        // 中文输入法候选词确认（isComposing）不拦截
        if (event.isComposing) return
        if (target.closest('button')) return
        if (target.id === 'workspace-memory-project') {
            event.preventDefault()
            void runSearch()
            return
        }
        event.preventDefault()
        if (selected.value >= 0 && selectedResultIsFresh()) {
            openSelected()
            return
        }
        // 只有无可打开结果时才重试；同查询的在途请求仍复用。
        void runSearch(true)
    }
}

/**
 * 知识库混合检索命中来源的中文标记
 *
 * @param type 命中来源类型
 * @returns 中文标记文案
 */
function kbMatchLabel(type: KbMatchType): string {
    if (type === 'semantic') return '语义'
    if (type === 'keyword') return '关键词'
    return '双路'
}

/**
 * 知识库混合检索命中来源标记的悬浮说明
 *
 * @param type 命中来源类型
 * @returns 说明文案
 */
function kbMatchHint(type: KbMatchType): string {
    if (type === 'semantic') {
        return '该命中由语义向量相似度召回：与查询语义相近，未必含原文关键词'
    }
    if (type === 'keyword') {
        return '该命中由关键词全文匹配召回：原文包含查询关键词'
    }
    return '该命中同时被语义与关键词两路召回，相关度更可靠'
}

/** 重排徽章的悬浮说明（展示智能检索打分参数与耗时） */
const kbRerankBadgeTitle = computed(() => {
    if (!kbRerankMeta.value) return ''
    if (!kbRerankMeta.value.enabled) {
        return '未使用智能检索：开关关闭或模型缺失 / 超时，相关度回退 RRF 融合分'
    }
    return `智能检索：bge-reranker-base 交叉编码器打分（${
        kbRerankMeta.value.candidates
    } 候选，${kbRerankMeta.value.took_ms}ms）`
})

/**
 * 计算搜索结果的相对根目录路径（展示用）
 *
 * @param path 条目绝对路径
 * @returns 相对根目录的路径（根目录本身显示为 /）
 */
function searchRelativePath(path: string): string {
    const root = dataRoot.value
    if (!root) return path
    if (path === root) return '/'
    const sep = root.includes('\\') ? '\\' : '/'
    const rel = path.startsWith(root + sep) ? path.slice(root.length) : path
    return rel.replace(/^[\\/]+/, '') || path
}

// 挂载时加载数据目录根（相对路径展示用），并注册全局键盘导航
onMounted(() => {
    void callApi(() => desktopApi.file.dataDir(), '获取数据目录失败').then((root) => {
        if (root) dataRoot.value = root
    })
    document.addEventListener('keydown', onKeydown)
})

onUnmounted(() => {
    document.removeEventListener('keydown', onKeydown)
    popupSeq++
    resetSearch()
})

// 打开和关闭都切换会话代次，旧请求不能污染再次打开的同关键词搜索。
watch(
    fileSearchOpen,
    (open) => {
        popupSeq++
        resetSearch()
        if (open) {
            keyword.value = ''
            tab.value = 'all'
            projectFilter.value = ''
            kbIndexed.value = null
            void loadRecentTasks()
            void loadKbStatus()
        }
    },
    { flush: 'sync' }
)

// 输入变化立即使旧请求失效，防抖只延迟新请求。
watch(
    keyword,
    () => {
        resetSearch()
        scheduleSearch()
    },
    { flush: 'sync' }
)
watch(
    [tab, taskWorkspace, grepKey, objectKey],
    () => {
        pendingFileOpen.value = null
    },
    { flush: 'sync' }
)
watch(
    projectFilter,
    () => {
        objectBranch.invalidate()
        updateSearchResults(clearObjectResults)
        if (tab.value === 'all') scheduleSearch()
    },
    { flush: 'sync' }
)
</script>

<style scoped>
.workspace-group {
    padding: 12px 10px 4px;
    color: var(--ink-soft);
    font-size: 12px;
}

.workspace-quick-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    padding: 6px 10px 4px;
}

.workspace-options {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 12px;
    color: var(--ink-soft);
    flex-wrap: wrap;
}

.workspace-options input {
    max-width: 260px;
}

.workspace-flow-action {
    margin: 0 10px 8px;
}

.workspace-result {
    display: flex;
    flex-direction: column;
    gap: 4px;
    width: 100%;
    padding: 9px;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--ink);
    text-align: left;
    cursor: pointer;
}

.workspace-result.is-selected {
    background: var(--soft);
}

/* ---------- 文件搜索弹窗 ---------- */
/* 内容随弹窗面板宽度自适应（面板统一占视口 70%） */
.file-search {
    width: 100%;
}

.search-workspace-notice {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 12px;
    padding: 8px 12px;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--accent-pale);
    color: var(--ink);
    font-size: 12px;
}

.search-workspace-notice p {
    margin: 0;
}

/* 结果 tab 行：左侧 tab 切换，右侧 RAG 重排状态徽章 */
.grep-options {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    margin: -4px 0 12px;
}

.opt-chip {
    padding: 4px 8px;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--soft);
    color: var(--ink-soft);
    font-size: 11px;
    cursor: pointer;
}

.opt-chip.is-on {
    border-color: var(--accent-soft);
    background: var(--accent-pale);
    color: var(--accent);
}

.grep-option-hint {
    color: var(--ink-faint);
    font-size: 11px;
}

.search-tabs-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
    margin-bottom: 14px;
}

/* 结果 tab 切换（知识库命中 / 文件名匹配）：与知识库页一致的分段控制风格 */
.search-tabs {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
    background: var(--soft);
    border-radius: var(--radius-sm);
    padding: 4px;
}

/* 重排徽章：中性底为未使用智能检索，亮绿底为智能检索 */
.rerank-badge.is-on {
    color: var(--success);
    background: var(--success-tint);
    border-color: var(--success-border);
}

.search-tab {
    display: inline-flex;
    align-items: center;
    white-space: nowrap;
    gap: 6px;
    border: 1px solid transparent;
    border-radius: 8px;
    padding: 6px 14px;
    font-size: 12px;
    font-weight: 500;
    color: var(--ink-soft);
    background: transparent;
    cursor: pointer;
    transition:
        background var(--dur-fast) var(--ease-motion),
        color var(--dur-fast) var(--ease-motion),
        border-color var(--dur-fast) var(--ease-motion);
}

.search-tab:hover {
    color: var(--ink);
}

.search-tab.is-active {
    background: var(--card);
    border-color: var(--line);
    color: var(--ink);
}

.search-tab-count {
    font-size: 10px;
    font-family: var(--font-mono);
    line-height: 16px;
    padding: 0 6px;
    border-radius: 999px;
    color: var(--ink-faint);
    background: var(--card);
}

.search-tab.is-active .search-tab-count {
    color: var(--accent);
    background: var(--accent-pale);
}

/* 知识库内容命中列表（文件级显示，与文件名匹配列表同高：同样数量表现一致） */
.kb-hit-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    max-height: 46vh;
    overflow-y: auto;
}

.kb-hit-item {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 9px;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    cursor: pointer;
}

.kb-hit-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
}

/* 知识库命中徽章（与知识库搜索页一致）：相关度 / 命中来源 / 元信息 */
.score-badge {
    flex-shrink: 0;
    font-family: var(--font-mono);
    color: var(--accent);
    background: var(--accent-pale);
    border-color: var(--accent-soft);
}

.match-badge {
    flex-shrink: 0;
    background: var(--soft);
    border-color: var(--line-strong);
}

.meta-badge {
    color: var(--ink-soft);
}

.match-semantic {
    color: var(--accent);
}

.match-keyword {
    color: var(--running);
}

.match-both {
    color: var(--success);
}

.search-box {
    position: relative;
    margin-bottom: 12px;
}

/* 输入框前置放大镜图标 */
.search-leading {
    position: absolute;
    left: 10px;
    top: 50%;
    transform: translateY(-50%);
    width: 16px;
    height: 16px;
    color: var(--ink-faint);
    pointer-events: none;
    z-index: 1;
}

.search-input {
    padding-left: 34px;
    padding-right: 34px;
}

/* 输入框右侧清空按钮 */
.search-clear {
    position: absolute;
    right: 4px;
    top: 50%;
    transform: translateY(-50%);
    width: 24px;
    height: 24px;
    z-index: 1;
}

/* 搜索进行中的旋转指示（输入框右侧，与清空按钮互斥显示） */
.search-spinner {
    position: absolute;
    right: 6px;
    top: 50%;
    width: 16px;
    height: 16px;
    color: var(--accent);
    pointer-events: none;
    animation: search-spin var(--dur-base) var(--ease-motion) infinite;
}

/* 搜索指示旋转动画（translateY 保持垂直居中，仅绕自身旋转） */
@keyframes search-spin {
    from {
        transform: translateY(-50%) rotate(0deg);
    }
    to {
        transform: translateY(-50%) rotate(360deg);
    }
}

.search-hint {
    margin: 0;
    padding: 30px 8px;
    text-align: center;
    font-size: 12px;
    line-height: 1.7;
    color: var(--ink-faint);
}

.search-name {
    font-size: 12px;
    color: var(--ink);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.search-path {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-faint);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.search-preview {
    display: -webkit-box;
    overflow: hidden;
    color: var(--ink-soft);
    font-size: 11px;
    line-height: 1.5;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
}

/* 内容匹配扫描量（tab 行右侧，替代知识库命中的重排徽章位置） */
.grep-meta {
    flex-shrink: 0;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-faint);
}

/* 键盘上下键选中的高亮项 */
.kb-hit-item.is-selected {
    background: var(--accent-pale);
}
</style>
