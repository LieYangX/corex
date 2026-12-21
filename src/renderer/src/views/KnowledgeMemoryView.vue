<template>
    <main class="view-inner knowledge-dashboard">
        <PageHeader title="知识全景" sub="检索工作资料，查看索引和 AI 记忆" icon="kb">
            <span
                class="badge"
                :class="syncFailed ? 'running' : loading ? 'draft' : 'success'"
                role="status"
            >
                {{ syncStatus }}
            </span>
            <button class="btn ghost" :disabled="loading" @click="refreshDashboard">
                <IconRefresh :class="{ spinning: loading }" />
                {{ loading ? '同步中' : '同步数据' }}
            </button>
        </PageHeader>

        <section class="dashboard-panel search-panel" aria-labelledby="knowledge-search-title">
            <div class="search-copy">
                <h2 id="knowledge-search-title">检索知识库</h2>
                <form class="knowledge-search" @submit.prevent="runSearch">
                    <div class="search-field">
                        <IconBookSearch aria-hidden="true" />
                        <input
                            v-model="query"
                            class="field"
                            type="search"
                            aria-label="检索知识库"
                            placeholder="输入关键词或问题"
                        />
                    </div>
                    <button class="btn primary" :disabled="searching || !query.trim()">
                        {{ searching ? '检索中' : '检索' }}
                    </button>
                </form>
            </div>
            <div class="search-art" aria-hidden="true">
                <span class="search-orbit"></span>
            </div>
        </section>

        <section class="stats-bar" aria-label="知识与记忆概览">
            <span class="stat-chip"
                ><strong class="stat-num">{{ formatNumber(kbStats?.file_total) }}</strong>
                份资料</span
            >
            <span class="stat-chip"
                ><strong class="stat-num">{{ formatNumber(memoryStats?.active) }}</strong>
                条生效记忆</span
            >
            <span class="stat-chip"
                ><strong class="stat-num">{{ modelReadyCount }}/3</strong> 模型就绪</span
            >
            <span class="stat-chip"
                ><strong class="stat-num">{{ formatSize(kbStats?.index_bytes ?? 0) }}</strong>
                索引占用</span
            >
        </section>

        <section class="dashboard-section" aria-labelledby="knowledge-status-title">
            <h2 id="knowledge-status-title">知识与记忆状态</h2>
            <div class="dashboard-grid">
                <div class="status-grid">
                    <section
                        v-for="group in statusGroups"
                        :key="group.kind"
                        class="dashboard-panel status-panel"
                        :class="`status-panel-${group.kind}`"
                    >
                        <button
                            class="group-trigger card-hover"
                            :aria-pressed="focusedKind === group.kind && !focusedNode"
                            @click="focusGroup(group.kind)"
                        >
                            <component :is="group.icon" aria-hidden="true" />
                            <strong>{{ group.title }}</strong>
                        </button>
                        <span class="badge" :class="group.badge">{{ group.status }}</span>
                        <div class="signal-grid">
                            <button
                                v-for="node in group.nodes"
                                :key="node.key"
                                class="signal card-hover"
                                :class="`tone-${node.tone}`"
                                :aria-pressed="
                                    focusedNode?.key === node.key && focusedNode?.kind === node.kind
                                "
                                @click="focusNode(node)"
                            >
                                <span class="signal-label">{{ node.label }}</span>
                                <strong>{{ formatNumber(node.value) }}</strong>
                            </button>
                        </div>
                    </section>
                </div>

                <aside
                    ref="statusDetails"
                    class="dashboard-panel status-details"
                    aria-labelledby="knowledge-detail-title"
                    aria-live="polite"
                >
                    <h3 id="knowledge-detail-title">状态详情</h3>
                    <div :key="focusedNode?.key ?? focusedKind" class="detail-content">
                        <div class="detail-heading">
                            <strong>{{ selectedTitle }}</strong>
                            <span class="tone-value" :class="`tone-${selectedTone}`">
                                <b>{{ selectedValue }}</b> {{ selectedValueLabel }}
                            </span>
                        </div>
                        <p class="muted">{{ selectedDescription }}</p>
                        <dl class="detail-list">
                            <div v-for="detail in selectedDetails" :key="detail.label">
                                <dt>{{ detail.label }}</dt>
                                <dd>{{ detail.value }}</dd>
                            </div>
                        </dl>
                    </div>
                    <button class="btn ghost panel-action" @click="openSelectedPage">
                        {{ focusedKind === 'memory' ? '管理记忆' : '打开知识库' }}
                        <IconArrowRight aria-hidden="true" />
                    </button>
                </aside>
            </div>
        </section>

        <section class="dashboard-section" aria-labelledby="knowledge-activity-title">
            <h2 id="knowledge-activity-title">检索与记忆动态</h2>
            <div class="dashboard-grid">
                <section
                    ref="retrievalPanel"
                    class="dashboard-panel retrieval-panel"
                    :class="{ 'is-searching': searching }"
                    aria-labelledby="knowledge-retrieval-title"
                >
                    <div class="panel-heading">
                        <h3 id="knowledge-retrieval-title">检索透视</h3>
                        <span
                            class="badge"
                            :class="searching ? 'published' : 'draft'"
                            role="status"
                        >
                            {{ searching ? '正在检索' : searchResult ? '本次检索' : '等待提问' }}
                        </span>
                    </div>
                    <ol class="pipeline" :class="{ 'has-result': searchResult }">
                        <li
                            v-for="(step, index) in pipelineSteps"
                            :key="step.key"
                            class="pipeline-step"
                            :style="{ '--step-index': index }"
                        >
                            <span class="step-marker" aria-hidden="true">{{ index + 1 }}</span>
                            <strong>{{ step.label }}</strong>
                            <small>{{ step.meta }}</small>
                        </li>
                    </ol>
                    <div v-if="searchResult" class="search-summary">
                        <strong>“{{ searchResult.query }}”</strong>
                        <span class="stat-chip">{{ searchResult.hits.length }} 条命中</span>
                        <span v-if="searchResult.rerank?.enabled" class="stat-chip">智能重排</span>
                        <span v-if="searchResult.cache?.hit" class="stat-chip">缓存命中</span>
                        <span v-if="searchResult.trace?.degraded.length" class="warning">
                            {{ searchResult.trace.degraded.join(' · ') }}
                        </span>
                    </div>
                    <div v-if="searchHits.length" class="dashboard-list result-list">
                        <button
                            v-for="hit in searchHits"
                            :key="`${hit.file_path}-${hit.chunk_index}`"
                            class="list-item card-hover"
                            @click="openFile(hit.file_path)"
                        >
                            <span class="stat-chip">{{
                                Math.round((hit.relevance ?? hit.score) * 100)
                            }}</span>
                            <span class="hit-copy">
                                <strong>{{ hit.file_name }}</strong>
                                <small>{{ hit.highlight || hit.chunk_text }}</small>
                            </span>
                            <IconOpenInNew aria-hidden="true" />
                        </button>
                    </div>
                    <p v-else class="muted panel-message">
                        {{
                            searching
                                ? '检索完成后展示原文片段。'
                                : searchResult
                                  ? '本次没有可展示的原文片段。'
                                  : '从上方发起检索，即可查看检索过程和命中的原文。'
                        }}
                    </p>
                </section>

                <section
                    class="dashboard-panel memory-panel"
                    aria-labelledby="knowledge-memory-title"
                >
                    <div class="panel-heading">
                        <h3 id="knowledge-memory-title">记忆分布</h3>
                        <button class="btn ghost" @click="router.push('/memories')">
                            管理记忆 <IconArrowRight aria-hidden="true" />
                        </button>
                    </div>
                    <p class="muted">按数量显示前四种类型，含过期记忆。</p>
                    <div class="dashboard-list">
                        <button
                            v-for="item in memoryTypeBars"
                            :key="item.key"
                            class="memory-row card-hover"
                            @click="focusNode(item.node)"
                        >
                            <span>{{ item.label }}</span>
                            <span class="memory-track" aria-hidden="true"
                                ><i :style="{ width: `${item.percent}%` }"></i
                            ></span>
                            <strong>{{ item.value }}</strong>
                        </button>
                    </div>
                    <h4>最近记忆</h4>
                    <div v-if="recentMemories.length" class="dashboard-list">
                        <button
                            v-for="memory in recentMemories"
                            :key="memory.id"
                            class="list-item card-hover"
                            @click="focusMemoryRecord(memory)"
                        >
                            <span class="badge draft">{{ memoryTypeLabel(memory.type) }}</span>
                            <span class="recent-copy">{{ memory.content }}</span>
                        </button>
                    </div>
                    <p v-else class="muted panel-message">还没有可展示的生效记忆。</p>
                </section>
            </div>
        </section>
    </main>
</template>

<script setup lang="ts">
import { computed, onActivated, onDeactivated, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import type {
    AiMemory,
    KbSearchHit,
    KbSearchResult,
    KbStats,
    MemoryStats,
    MemoryType
} from '@shared/types'
import { MEMORY_TYPE_LABELS } from '@shared/types'
import { desktopApi } from '../api'
import { callApi } from '../utils/api-call'
import PageHeader from '../components/PageHeader.vue'
import {
    IconArrowRight,
    IconBookSearch,
    IconBrain,
    IconOpenInNew,
    IconRefresh
} from '../components/icons'

type FocusKind = 'system' | 'kb' | 'memory' | 'retrieval'
type NodeTone = 'cyan' | 'violet' | 'amber' | 'mint'

interface ObservatoryNode {
    key: string
    label: string
    value: number
    tone: NodeTone
    kind: 'kb' | 'memory'
    description: string
}

interface DetailRow {
    label: string
    value: string
}

const router = useRouter()
const loading = ref(false)
const searching = ref(false)
const lastSync = ref<Date | null>(null)
const syncFailed = ref(false)
const syncStatus = computed(() => {
    if (loading.value) return '正在同步'
    if (syncFailed.value) return '同步不完整'
    return lastSync.value
        ? `更新于 ${lastSync.value.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`
        : '等待同步'
})
const query = ref('')
const kbStats = ref<KbStats | null>(null)
const memoryStats = ref<MemoryStats | null>(null)
const recentMemories = ref<AiMemory[]>([])
const searchResult = ref<KbSearchResult | null>(null)
const focusedKind = ref<FocusKind>('system')
const focusedNode = ref<ObservatoryNode | null>(null)
const statusDetails = ref<HTMLElement | null>(null)
const retrievalPanel = ref<HTMLElement | null>(null)
let refreshTimer: ReturnType<typeof setInterval> | null = null

const kbNodes = computed<ObservatoryNode[]>(() => {
    const stats = kbStats.value
    return [
        {
            key: 'indexed',
            label: '已索引',
            value: stats?.indexed ?? 0,
            tone: 'cyan',
            kind: 'kb',
            description: '已经完成向量化，可以参与知识库智能检索的文件。'
        },
        {
            key: 'stale',
            label: '待更新',
            value: stats?.stale ?? 0,
            tone: 'amber',
            kind: 'kb',
            description: '原文发生变化，当前索引与磁盘内容存在时间差。'
        },
        {
            key: 'not-indexed',
            label: '待准备',
            value: stats?.not_indexed ?? 0,
            tone: 'violet',
            kind: 'kb',
            description: '已经进入知识库目录，但还没有建立向量索引的文件。'
        },
        {
            key: 'meta-only',
            label: '仅结构',
            value: stats?.meta_only ?? 0,
            tone: 'mint',
            kind: 'kb',
            description: '只保留文件名、路径和结构摘要的资料。'
        }
    ]
})

const memoryNodes = computed<ObservatoryNode[]>(() => {
    const counts = memoryStats.value?.byType ?? {}
    const entries = Object.entries(MEMORY_TYPE_LABELS)
        .map(([key, label]) => ({ key, label, value: counts[key] ?? 0 }))
        .sort((a, b) => b.value - a.value)
        .slice(0, 4)
    const tones: NodeTone[] = ['violet', 'mint', 'cyan', 'amber']
    return entries.map((entry, index) => ({
        ...entry,
        tone: tones[index],
        kind: 'memory',
        description: `${entry.label}类型的长期记忆，参与后续工作中的召回和排序。`
    }))
})

const memoryTypeBars = computed(() => {
    const nodes = memoryNodes.value
    const total = Math.max(...nodes.map((node) => node.value), 1)
    return nodes.map((node) => ({
        key: node.key,
        label: node.label,
        value: node.value,
        percent: Math.round((node.value / total) * 100),
        node
    }))
})

const modelReadyCount = computed(() => {
    const stats = kbStats.value
    if (!stats) return 0
    return [stats.ready, stats.rewrite_model.ready, stats.rerank_model.ready].filter(Boolean).length
})

const kbHealthText = computed(() => {
    if (!kbStats.value) return '正在连接数据源'
    if (kbStats.value.stale + kbStats.value.not_indexed + kbStats.value.skipped === 0) {
        return '索引状态稳定'
    }
    return `${kbStats.value.stale + kbStats.value.not_indexed + kbStats.value.skipped} 项待处理`
})

const memoryHealthText = computed(() => {
    if (!memoryStats.value) return '正在连接数据源'
    return memoryStats.value.expired > 0 ? `${memoryStats.value.expired} 条待清理` : '记忆状态稳定'
})

const statusGroups = computed(
    () =>
        [
            {
                kind: 'kb',
                title: '知识库',
                icon: IconBookSearch,
                status: kbHealthText.value,
                badge: !kbStats.value
                    ? 'draft'
                    : kbStats.value.stale + kbStats.value.not_indexed + kbStats.value.skipped > 0
                      ? 'running'
                      : 'success',
                nodes: kbNodes.value
            },
            {
                kind: 'memory',
                title: 'AI 记忆',
                icon: IconBrain,
                status: memoryHealthText.value,
                badge: !memoryStats.value
                    ? 'draft'
                    : memoryStats.value.expired > 0
                      ? 'running'
                      : 'success',
                nodes: memoryNodes.value
            }
        ] as const
)

const selectedTitle = computed(() => {
    if (focusedNode.value) return focusedNode.value.label
    if (focusedKind.value === 'kb') return '知识库'
    if (focusedKind.value === 'memory') return 'AI 记忆'
    if (focusedKind.value === 'retrieval') return '检索透视'
    return '知识与记忆'
})

const selectedDescription = computed(() => {
    if (focusedNode.value) return focusedNode.value.description
    if (focusedKind.value === 'kb')
        return '知识库保存工作资料，并通过索引和检索链路为 AI 提供原文依据。'
    if (focusedKind.value === 'memory')
        return '记忆保存可复用经验、偏好和任务上下文，供后续工作按需召回。'
    if (focusedKind.value === 'retrieval')
        return '每次搜索都可以沿着改写、召回、融合和重排链路检查结果来源。'
    return '选择一项索引状态或记忆类型，查看统计和说明。'
})

const selectedTone = computed<NodeTone>(() => {
    if (focusedNode.value) return focusedNode.value.tone
    if (focusedKind.value === 'memory') return 'violet'
    if (focusedKind.value === 'retrieval') return 'mint'
    return 'cyan'
})

const selectedValue = computed(() => {
    if (focusedNode.value) return formatNumber(focusedNode.value.value)
    if (focusedKind.value === 'memory') return formatNumber(memoryStats.value?.active)
    if (focusedKind.value === 'retrieval')
        return searchResult.value ? `${searchResult.value.hits.length}` : '—'
    return formatNumber(kbStats.value?.file_total)
})

const selectedValueLabel = computed(() => {
    if (focusedNode.value?.key.startsWith('memory-')) return '重要度'
    if (focusedNode.value?.kind === 'kb') return '份文件'
    if (focusedNode.value) return '条记忆'
    if (focusedKind.value === 'memory') return '条生效记忆'
    if (focusedKind.value === 'retrieval') return '条命中结果'
    return '份资料'
})

const selectedDetails = computed<DetailRow[]>(() => {
    if (focusedNode.value?.kind === 'kb') {
        return [
            { label: '索引块', value: formatNumber(kbStats.value?.vector_total) },
            { label: '索引占用', value: formatSize(kbStats.value?.index_bytes ?? 0) },
            { label: '当前模型', value: `${modelReadyCount.value}/3 就绪` }
        ]
    }
    if (focusedNode.value?.kind === 'memory' || focusedKind.value === 'memory') {
        return [
            { label: '总量', value: formatNumber(memoryStats.value?.total) },
            { label: '关联原文', value: formatNumber(memoryStats.value?.linked) },
            { label: '已过期', value: formatNumber(memoryStats.value?.expired) }
        ]
    }
    if (focusedKind.value === 'retrieval') {
        return [
            { label: '改写', value: searchResult.value?.rewrite?.source ?? '等待输入' },
            { label: '重排', value: searchResult.value?.rerank?.enabled ? '已启用' : '未使用' },
            { label: '缓存', value: searchResult.value?.cache?.hit ? '命中' : '未命中' }
        ]
    }
    return [
        { label: '知识库', value: `${formatNumber(kbStats.value?.file_total)} 份资料` },
        { label: 'AI 记忆', value: `${formatNumber(memoryStats.value?.active)} 条生效` },
        { label: '关联原文', value: `${formatNumber(memoryStats.value?.linked)} 条` }
    ]
})

const pipelineSteps = computed(() => {
    const result = searchResult.value
    const trace = new Map(result?.trace?.steps.map((step) => [step.name, step.took_ms]) ?? [])
    return [
        {
            key: 'rewrite',
            label: '查询改写',
            meta: result
                ? `${result.rewrite?.source ?? '未触发'} · ${formatStepTime(trace.get('rewrite'))}`
                : '等待输入'
        },
        {
            key: 'recall',
            label: '双路召回',
            meta: result
                ? `${formatNumber((result.trace?.routes.vector ?? 0) + (result.trace?.routes.keyword ?? 0))} 路候选 · ${formatStepTime(trace.get('recall'))}`
                : '向量 + 关键词'
        },
        {
            key: 'fuse',
            label: 'RRF 融合',
            meta: result ? formatStepTime(trace.get('fuse')) : '排名合并'
        },
        {
            key: 'rerank',
            label: '模型重排',
            meta: result
                ? `${result.rerank?.enabled ? '已启用' : '未使用'} · ${formatStepTime(trace.get('rerank'))}`
                : '可选模型'
        },
        {
            key: 'assemble',
            label: '上下文组装',
            meta: result
                ? `${result.context?.parents ?? result.hits.length} 个上下文 · ${formatStepTime(trace.get('assemble'))}`
                : '准备引用'
        }
    ]
})

const searchHits = computed<KbSearchHit[]>(() => {
    const hits = searchResult.value?.hits ?? []
    return hits.filter((hit): hit is KbSearchHit => 'chunk_text' in hit).slice(0, 4)
})

onMounted(() => {
    void refreshDashboard()
    startRefresh()
})

onActivated(startRefresh)
onDeactivated(stopRefresh)

async function refreshDashboard(): Promise<void> {
    if (loading.value) return
    loading.value = true
    const [nextKbStats, nextMemoryStats, nextMemories] = await Promise.all([
        callApi(() => desktopApi.kb.stats(), '读取知识库状态失败'),
        callApi(() => desktopApi.mem.stats(), '读取记忆状态失败'),
        callApi(() => desktopApi.mem.list({ status: 'active' }), '读取最近记忆失败')
    ])
    syncFailed.value = !nextKbStats || !nextMemoryStats || !nextMemories
    if (!syncFailed.value) lastSync.value = new Date()
    if (nextKbStats) kbStats.value = nextKbStats
    if (nextMemoryStats) memoryStats.value = nextMemoryStats
    if (nextMemories) recentMemories.value = nextMemories.slice(0, 4)
    loading.value = false
}

function startRefresh(): void {
    if (refreshTimer) return
    refreshTimer = setInterval(() => void refreshDashboard(), 30_000)
}

function stopRefresh(): void {
    if (!refreshTimer) return
    clearInterval(refreshTimer)
    refreshTimer = null
}

function focusGroup(kind: 'kb' | 'memory'): void {
    focusedKind.value = kind
    focusedNode.value = null
    revealDetails()
}

/** 窄窗下详情可能排在状态卡片之后，仍把本次选中的详情带入视野。 */
function revealDetails(): void {
    statusDetails.value?.scrollIntoView({ block: 'nearest' })
}

function focusNode(node: ObservatoryNode): void {
    focusedKind.value = node.kind
    focusedNode.value = node
    revealDetails()
}

function focusMemoryRecord(memory: AiMemory): void {
    focusedKind.value = 'memory'
    focusedNode.value = {
        key: `memory-${memory.id}`,
        label: memoryTypeLabel(memory.type),
        value: memory.importance,
        tone: 'violet',
        kind: 'memory',
        description: memory.content
    }
    revealDetails()
}

function openSelectedPage(): void {
    if (focusedKind.value === 'memory') {
        void router.push('/memories')
        return
    }
    void router.push('/kb')
}

async function runSearch(): Promise<void> {
    const value = query.value.trim()
    if (!value || searching.value) return
    searching.value = true
    searchResult.value = null
    focusedKind.value = 'retrieval'
    focusedNode.value = null
    retrievalPanel.value?.scrollIntoView({ block: 'nearest' })
    const result = await callApi(
        () => desktopApi.kb.search(value, 6, 'hybrid', 'content'),
        '检索失败'
    )
    if (result) searchResult.value = result
    searching.value = false
}

function openFile(path: string): void {
    void router.push({ path: '/files', query: { file: path } })
}

function memoryTypeLabel(type: MemoryType): string {
    return MEMORY_TYPE_LABELS[type] ?? type
}

function formatNumber(value: number | undefined | null): string {
    return new Intl.NumberFormat('zh-CN').format(value ?? 0)
}

function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

function formatStepTime(value: number | undefined): string {
    return value === undefined ? 'trace 未开启' : `${value.toFixed(0)} ms`
}
</script>

<style scoped src="./knowledge-memory.css"></style>
