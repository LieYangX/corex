<!--
    记忆管理视图（一级导航页，布局与知识库页一致）
    页头（维护徽标 + 主操作按钮）→ 统计条 → 筛选工具行 → 记忆列表。
    跨会话长期记忆：类型与状态筛选 / 列表 CRUD / 召回测试（弹窗，带分数分解）/
    手动维护（相似合并 + 过期与 LRU 清理）。关闭 AI 记忆时展示引导空态。
-->
<template>
    <div class="view-inner">
        <PageHeader
            kicker="MEMORY"
            title="AI 记忆"
            sub="保存习惯与经验，下次工作接着用"
            icon="memory"
        >
            <!-- 自动维护状态徽标：开启时显示在页头操作区，悬停查看完整说明 -->
            <span
                v-if="autoMaintain"
                class="auto-banner"
                title="已开启记忆自动维护：每 6 小时自动清理过期 / 冷落记忆、合并相似记忆并校正失效的知识库关联"
            >
                <IconCheckCircle class="auto-banner-icon" />
                已开启自动维护
            </span>
            <template v-if="memoryEnabled">
                <button class="btn ghost" :disabled="maintaining" @click="refresh">
                    <IconRefresh />
                    刷新
                </button>
                <button class="btn primary" @click="openCreate">
                    <IconPlus />
                    新建记忆
                </button>
            </template>
            <button
                class="btn ghost"
                title="功能说明"
                aria-label="功能说明"
                @click="helpOpen = true"
            >
                <IconInfo />
                怎么用
            </button>
        </PageHeader>

        <section class="usage-note">
            <p>记住你的工作习惯、项目约定和避坑经验。例如：“这个项目的注释统一用中文”。</p>
            <p class="usage-example">
                可手动记录，也可由接入的 AI 工具写入；记忆可能过时，有原文时请核对来源。
            </p>
        </section>

        <!-- 关闭 AI 记忆时的引导空态 -->
        <template v-if="!memoryEnabled">
            <EmptyState
                rail
                title="AI 记忆已关闭"
                sub="在“设置 → AI 记忆”中开启后即可保存和查找记忆。AI 工具还需通过 MCP 接入，才能读写同一份记忆。"
            />
            <div class="memory-off-actions">
                <button class="btn primary" @click="goSettings">
                    <IconSettings />
                    前往设置开启
                </button>
            </div>
        </template>

        <template v-else>
            <details class="diagnostics-panel">
                <summary>高级维护</summary>
                <div class="maintenance-actions">
                    <button class="btn ghost" :disabled="maintaining" @click="runMerge">
                        <IconVectorPolygon />
                        合并相似
                    </button>
                    <button class="btn ghost" :disabled="maintaining" @click="runCleanup">
                        <IconCheckCircle />
                        清理过期
                    </button>
                </div>
                <p class="usage-example">整理重复或过期记忆，日常查看与记录无需手动维护。</p>
            </details>

            <!-- 统计概览（与知识库页同款统计条） -->
            <section v-if="stats" class="stats-bar">
                <div class="stat-chip">
                    <span class="stat-num">{{ stats.active }}</span
                    >生效
                </div>
                <div class="stat-chip">
                    <span class="stat-num is-warn">{{ stats.expired }}</span
                    >已过期
                </div>
                <div class="stat-chip">
                    <span class="stat-num">{{ stats.forgotten }}</span
                    >已遗忘
                </div>
                <div class="stat-chip">
                    <span class="stat-num is-ok">{{ stats.linked }}</span
                    >关联文件
                </div>
                <div class="stat-chip">
                    <span class="stat-num">{{ stats.total }}</span
                    >总计
                </div>
            </section>

            <!-- 记忆列表 / 召回测试：双 tab 切换（与知识库页同款） -->
            <div class="mem-tabs" data-segmented role="tablist" aria-label="记忆视图">
                <button
                    class="mem-tab"
                    :class="{ 'is-active': view === 'list' }"
                    role="tab"
                    :aria-selected="view === 'list'"
                    @click="view = 'list'"
                >
                    <IconFormatListChecks class="mem-tab-icon" />
                    记忆列表
                </button>
                <button
                    class="mem-tab"
                    :class="{ 'is-active': view === 'recall' }"
                    role="tab"
                    :aria-selected="view === 'recall'"
                    @click="view = 'recall'"
                >
                    <IconBookSearch class="mem-tab-icon" />
                    检索诊断
                </button>
            </div>

            <!-- 记忆列表面板：筛选 + 列表 -->
            <section v-if="view === 'list'" class="mem-pane">
                <div v-if="sourceTaskId || targetMemoryId" class="mem-scope">
                    <span v-if="sourceTaskId"
                        >任务记忆：{{ taskNames.get(sourceTaskId) ?? `#${sourceTaskId}` }}</span
                    >
                    <span v-else>记忆 #{{ targetMemoryId }}</span>
                    <button class="btn ghost tiny" @click="clearMemoryScope">查看全部记忆</button>
                </div>
                <div class="mem-toolbar">
                    <AppSelect
                        :model-value="filterType"
                        :options="typeFilterOptions"
                        aria-label="记忆类型"
                        @update:model-value="(v) => (filterType = v as MemoryType | '')"
                    />
                    <AppSelect
                        :model-value="filterStatus"
                        :options="statusFilterOptions"
                        aria-label="记忆状态"
                        @update:model-value="(v) => (filterStatus = v as MemoryStatus | '')"
                    />
                    <div class="mem-keyword-wrap">
                        <IconSearch class="mem-keyword-icon" />
                        <input
                            v-model="filterKeyword"
                            class="field mem-keyword"
                            placeholder="关键字筛选（输入即过滤）"
                        />
                        <IconVectorPolygon v-if="loading" class="search-spinner" />
                    </div>
                    <input
                        v-model="filterProject"
                        class="field mem-project-filter"
                        aria-label="项目范围"
                        placeholder="项目标识（留空查看全部）"
                    />
                </div>
                <p v-if="filterProject.trim()" class="mem-project-hint">
                    已显示该项目和全局记忆。范围未指定的记忆可清空项目筛选后查看。
                </p>

                <section class="mem-list-wrap">
                    <TransitionGroup
                        v-if="sortedMemories.length"
                        name="list"
                        tag="ul"
                        class="mem-list"
                        appear
                    >
                        <li
                            v-for="(memory, index) in sortedMemories"
                            :key="memory.id"
                            class="mem-card card-hover"
                            :class="{ 'is-forgotten': memory.status === 'forgotten' }"
                            :style="{ '--item-delay': `${Math.min(index * 40, 450)}ms` }"
                        >
                            <div class="mem-card-head">
                                <span class="badge mem-type">{{
                                    MEMORY_TYPE_LABELS[memory.type]
                                }}</span>
                                <span
                                    class="mem-importance"
                                    :title="`重要度 ${memory.importance}/10`"
                                >
                                    <IconFlag class="mem-importance-icon" />
                                    {{ memory.importance }}
                                </span>
                                <span v-if="memory.expired" class="badge mem-expired">已过期</span>
                                <span
                                    v-if="memory.status === 'forgotten'"
                                    class="badge mem-forgotten"
                                    >已遗忘</span
                                >
                                <span class="mem-card-spacer" />
                                <span
                                    class="mem-access"
                                    :title="`已召回 ${memory.access_count} 次`"
                                >
                                    <IconEye class="mem-meta-icon" />
                                    {{ memory.access_count }}
                                </span>
                            </div>
                            <p class="mem-content" :title="memory.content">{{ memory.content }}</p>
                            <div class="mem-card-meta">
                                <button
                                    v-if="
                                        memory.source === 'task' &&
                                        memory.source_id &&
                                        taskNames.has(memory.source_id)
                                    "
                                    class="btn ghost tiny"
                                    @click="router.push(`/tasks/${memory.source_id}`)"
                                >
                                    来源任务：{{ taskNames.get(memory.source_id) }}
                                </button>
                                <span v-else-if="memory.source !== 'manual'" class="mem-meta-item">
                                    {{ SOURCE_LABELS[memory.source] ?? memory.source
                                    }}<template v-if="memory.source_id"
                                        >·{{ memory.source_id }}</template
                                    >
                                </span>
                                <span v-else class="mem-meta-item">手动记录</span>
                                <span class="mem-meta-item">
                                    {{
                                        memory.project_key === null
                                            ? '范围未指定'
                                            : memory.project_key === ''
                                              ? '全局'
                                              : `项目：${memory.project_key}`
                                    }}
                                </span>
                                <span
                                    v-if="memory.ttl_hours"
                                    class="mem-meta-item"
                                    :title="`过期时间 ${memory.expires_at}`"
                                >
                                    <IconClock class="mem-meta-icon" />
                                    {{ ttlText(memory) }}
                                </span>
                                <span class="mem-meta-item" :title="memory.created_at">
                                    {{ memory.created_at.slice(5, 16) }}
                                </span>
                                <span class="mem-card-spacer" />
                                <button
                                    v-if="memory.link_path"
                                    class="btn ghost tiny"
                                    :title="`查看关联原文：${memory.link_path}`"
                                    @click="openLink(memory)"
                                >
                                    <IconLink />
                                    原文
                                </button>
                                <button
                                    v-if="memory.status === 'forgotten'"
                                    class="btn ghost tiny"
                                    title="恢复为生效"
                                    @click="restoreMemory(memory)"
                                >
                                    <IconUndoVariant />
                                    恢复
                                </button>
                                <button
                                    v-else
                                    class="btn ghost tiny"
                                    :disabled="markingId === memory.id"
                                    @click="markOutdated(memory)"
                                >
                                    标记过时
                                </button>
                                <button class="btn ghost tiny" @click="openEdit(memory)">
                                    <IconPencil />
                                    编辑
                                </button>
                                <button
                                    class="btn ghost tiny danger-text"
                                    @click="askDelete(memory)"
                                >
                                    <IconTrash />
                                    删除
                                </button>
                            </div>
                        </li>
                    </TransitionGroup>
                    <EmptyState
                        v-else-if="!loading"
                        :title="sourceTaskId || targetMemoryId ? '没有找到对应记忆' : '暂无记忆'"
                        :sub="
                            sourceTaskId
                                ? '该任务尚无明确关联的记忆。'
                                : '可以调整筛选条件或新建记忆。'
                        "
                    />
                </section>
            </section>

            <!-- 召回测试面板：模拟 AI 工作前召回（输入实时召回，结果内联展示） -->
            <section v-else class="mem-pane recall-pane">
                <p class="usage-example">
                    输入一段工作内容，检查能找到哪些相关记忆。不会修改记忆正文，会更新使用记录。
                </p>
                <section class="recall-bar">
                    <div class="recall-search-wrap">
                        <IconBookSearch class="mem-keyword-icon" />
                        <input
                            v-model="recallQuery"
                            class="field recall-input"
                            placeholder="例如：给当前项目补充中文注释，查找相关约定…"
                        />
                        <IconVectorPolygon v-if="recalling" class="search-spinner" />
                    </div>
                    <input
                        v-model="filterProject"
                        class="field mem-project-filter"
                        aria-label="召回项目范围"
                        placeholder="项目标识（留空查看全部）"
                    />
                </section>
                <!-- 召回结果（内联展示） -->
                <section v-if="recallRan" class="recall-results">
                    <p class="recall-query-line">
                        上下文：{{ recallQuery }}（命中 {{ recallHits.length }} 条）
                    </p>
                    <template v-if="!recallHits.length">
                        <EmptyState
                            title="没有找到相关记忆"
                            sub="可以换个更具体的说法，或检查项目范围。没有命中不代表相关内容一定不存在。"
                        />
                        <div class="empty-actions">
                            <button class="btn ghost" @click="view = 'list'">查看记忆列表</button>
                            <button class="btn ghost" @click="router.push('/kb')">
                                去知识库查资料
                            </button>
                        </div>
                    </template>
                    <TransitionGroup v-else name="list" tag="ul" class="mem-recall-list">
                        <li
                            v-for="(hit, index) in recallHits"
                            :key="hit.memory.id"
                            class="mem-recall-item card-hover"
                            :style="{ '--item-delay': `${Math.min(index * 50, 400)}ms` }"
                        >
                            <div class="mem-recall-top">
                                <span class="mem-recall-content" :title="hit.memory.content">{{
                                    hit.memory.content
                                }}</span>
                                <button class="btn ghost tiny" @click="openEdit(hit.memory)">
                                    <IconPencil />
                                    编辑
                                </button>
                            </div>
                            <details class="recall-diagnostics">
                                <summary>查看匹配与排序分数</summary>
                                <div class="mem-recall-meta">
                                    <span class="mem-recall-k"
                                        >相关度 {{ hit.relevance.toFixed(3) }}</span
                                    >
                                    <span class="mem-recall-k"
                                        >语义 {{ hit.scoreBreakdown.semantic.toFixed(3) }}</span
                                    >
                                    <span class="mem-recall-k"
                                        >融合 {{ hit.scoreBreakdown.fused.toFixed(3) }}</span
                                    >
                                    <span class="mem-recall-k"
                                        >重要度 {{ hit.scoreBreakdown.importance.toFixed(2) }}</span
                                    >
                                    <span class="mem-recall-k"
                                        >衰减 {{ hit.scoreBreakdown.decay.toFixed(2) }}</span
                                    >
                                    <span class="mem-recall-k"
                                        >活跃 {{ hit.scoreBreakdown.recency.toFixed(2) }}</span
                                    >
                                    <span class="mem-recall-k"
                                        >排序分 {{ hit.final.toFixed(3) }}</span
                                    >
                                </div>
                            </details>
                        </li>
                    </TransitionGroup>
                </section>
            </section>
        </template>

        <!-- 新建 / 编辑记忆弹窗 -->
        <Modal v-if="formOpen" :title="editing ? '编辑记忆' : '新建记忆'" @close="formOpen = false">
            <div class="mem-form">
                <label class="mem-field">
                    <span class="mem-field-label">记住什么</span>
                    <textarea
                        v-model="form.content"
                        class="field mem-content-input"
                        rows="4"
                        placeholder="一次记一件事，例如：这个项目的注释统一用中文"
                    ></textarea>
                </label>
                <label class="mem-field">
                    <span class="mem-field-label">类型</span>
                    <AppSelect
                        :model-value="form.type"
                        :options="typeOptions"
                        aria-label="记忆类型"
                        @update:model-value="(v) => (form.type = v as MemoryType)"
                    />
                </label>
                <label class="mem-field">
                    <span class="mem-field-label">适用范围</span>
                    <select v-model="form.scope" class="field">
                        <option value="unknown">未指定</option>
                        <option value="global">全局</option>
                        <option value="project">指定项目</option>
                    </select>
                </label>
                <label v-if="form.scope === 'project'" class="mem-field">
                    <span class="mem-field-label">项目标识</span>
                    <input
                        v-model="form.projectKey"
                        class="field"
                        maxlength="200"
                        placeholder="输入项目名称或约定标识"
                    />
                </label>
                <details class="diagnostics-panel">
                    <summary>更多选项：重要度、有效期与关联原文</summary>
                    <div class="mem-form advanced-fields">
                        <label class="mem-field">
                            <span class="mem-field-label">重要度（1-10）</span>
                            <AppSelect
                                :model-value="String(form.importance)"
                                :options="importanceOptions"
                                aria-label="重要度"
                                @update:model-value="(v) => (form.importance = Number(v))"
                            />
                        </label>
                        <div class="mem-form-row">
                            <label class="mem-field mem-field-half">
                                <span class="mem-field-label">过期时长（小时，留空永久）</span>
                                <input
                                    v-model="form.ttlHours"
                                    class="field"
                                    type="number"
                                    min="1"
                                    placeholder="留空则长期保留"
                                />
                            </label>
                            <label class="mem-field mem-field-half">
                                <span class="mem-field-label">关联知识库文件路径</span>
                                <input
                                    v-model="form.linkPath"
                                    class="field"
                                    placeholder="可选，填写可供核对的原文路径"
                                />
                            </label>
                        </div>
                    </div>
                </details>
            </div>
            <template #footer>
                <button class="btn ghost" @click="formOpen = false">取消</button>
                <button class="btn primary" :disabled="saving" @click="saveMemory">
                    {{ saving ? '保存中…' : '保存' }}
                </button>
            </template>
        </Modal>

        <!-- 删除确认弹窗 -->
        <Modal v-if="deleteTarget" title="删除记忆" @close="deleteTarget = null">
            <p class="mem-delete-tip">
                记忆：<span class="mem-delete-preview">{{ deleteTarget.content }}</span>
            </p>
            <p class="mem-delete-sub">
                「遗忘」软删除（可恢复、不再参与召回）；「永久删除」不可恢复。
            </p>
            <template #footer>
                <button class="btn ghost" @click="deleteTarget = null">取消</button>
                <button class="btn" @click="softDelete">遗忘</button>
                <button class="btn danger" @click="permanentDelete">永久删除</button>
            </template>
        </Modal>

        <!-- 关联原文弹窗 -->
        <Modal v-if="linkTarget" title="关联知识库原文" @close="linkTarget = null">
            <p class="mem-link-path" :title="linkTarget.path">{{ linkTarget.path }}</p>
            <pre class="mem-link-content">{{ linkTarget.content }}</pre>
            <template #footer>
                <button class="btn primary" @click="openLinkedFile">在工作空间打开</button>
            </template>
        </Modal>

        <!-- 功能说明弹窗 -->
        <Modal v-if="helpOpen" title="记忆功能说明" @close="helpOpen = false">
            <div class="usage-copy">
                <p>记忆保存你的习惯、项目约定和处理问题的经验，便于下次继续使用。</p>
                <p>
                    点击“新建记忆”，填写一件需要记住的事并选择适用范围。按项目检索时会包含该项目和全局记忆；清空项目筛选可查看全部。
                </p>
                <p>
                    AI 工具通过 MCP
                    接入后可读写记忆；是否主动记录与使用，还取决于工具的指令和实际调用。记忆可能过时，存疑时请打开原文核对。
                </p>
            </div>
            <details class="diagnostics-panel">
                <summary>运行原理与维护说明</summary>
                <!-- 运行机制：工作前召回 → 工作中核对 → 完成后沉淀 -->
                <MechanismBlock
                    :steps="mechSteps"
                    tip="接入的 AI 工具可在工作前查找经验，完成后记录结论"
                />
                <div class="help-list">
                    <div v-for="item in helps" :key="item.title" class="help-item">
                        <span class="help-ico">
                            <component :is="item.icon" class="help-ico-icon" />
                        </span>
                        <div class="help-text">
                            <p class="help-title">{{ item.title }}</p>
                            <p class="help-sub">{{ item.sub }}</p>
                        </div>
                    </div>
                </div>
            </details>
            <template #footer>
                <button class="btn primary" @click="helpOpen = false">知道了</button>
            </template>
        </Modal>

        <ScrollTopButton />
    </div>
</template>

<script setup lang="ts">
/**
 * 记忆管理页面：布局与知识库页一致（页头操作 → 统计条 → 筛选工具行 → 列表）
 */
import { computed, onActivated, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { AiMemory, MemoryHit, MemoryStatus, MemoryType } from '@shared/types'
import { MEMORY_TYPE_LABELS } from '@shared/types'
import {
    IconBookSearch,
    IconBrain,
    IconCheckCircle,
    IconClock,
    IconEye,
    IconFlag,
    IconFormatListChecks,
    IconInfo,
    IconLink,
    IconPencil,
    IconPlus,
    IconRefresh,
    IconSearch,
    IconSettings,
    IconTrash,
    IconUndoVariant,
    IconVectorPolygon
} from '../components/icons'
import PageHeader from '../components/PageHeader.vue'
import AppSelect from '../components/AppSelect.vue'
import Modal from '../components/Modal.vue'
import EmptyState from '../components/EmptyState.vue'
import ScrollTopButton from '../components/ScrollTopButton.vue'
import MechanismBlock, { type MechanismStep } from '../components/MechanismBlock.vue'
import { desktopApi } from '../api'
import { callApi } from '../utils/api-call'
import { showToast } from '../components/toast'

/** 路由实例（跳转设置页） */
const router = useRouter()
const route = useRoute()

/** 当前只展示指定任务或指定记忆时，路由携带的筛选条件。 */
const sourceTaskId = computed(() => {
    const value = route.path === '/memories' ? route.query.task : null
    return typeof value === 'string' && /^[1-9]\d*$/.test(value) ? value : ''
})
const targetMemoryId = computed(() => {
    const value = route.path === '/memories' ? route.query.memory : null
    return typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : 0
})
const taskNames = ref(new Map<string, string>())

/** 清除任务和记忆筛选。 */
function clearMemoryScope(): void {
    void router.replace({ path: '/memories' })
}

/** 来源中文标签 */
const SOURCE_LABELS: Record<string, string> = {
    manual: '手动',
    ai: 'AI',
    task: '任务',
    flow: '流程',
    kb: '知识库'
}

/** AI 记忆是否启用（关闭时展示引导空态并隐藏操作） */
const memoryEnabled = ref(true)
/** 是否开启记忆自动维护（页头徽标） */
const autoMaintain = ref(false)
/** 功能说明弹窗开关 */
const helpOpen = ref(false)
/** 当前面板：list 记忆列表 / recall 召回测试（与知识库页 tab 同模式） */
const view = ref<'list' | 'recall'>('list')

/** 功能说明条目（图标 / 标题 / 说明） */
/** 运行机制步骤（功能说明弹窗顶部：工作前召回 → 工作中核对 → 完成后沉淀） */
const mechSteps: MechanismStep[] = [
    {
        title: '工作前召回',
        icon: IconBrain,
        sub: '接入的 AI 工具调用 mem_recall 后，系统按语义、重要度、时间与近期使用情况筛选相关记忆。是否在工作前主动调用，取决于 AI 工具的指令。'
    },
    {
        title: '工作中核对',
        icon: IconBookSearch,
        sub: '召回的记忆不足或存疑时，AI 会转查知识库（人工维护、经常更新，是最终标准）；涉及具体文档的记忆可点「原文」直接核对源文件，不盲信记忆。'
    },
    {
        title: '完成后沉淀',
        icon: IconCheckCircle,
        sub: 'AI 工具可调用记忆工具记录工作过程、可复用结论和避坑经验；写入时会处理相似内容。开启自动维护后，每 6 小时整理过期与冷落记忆。'
    }
]

const helps = [
    {
        title: '什么是记忆',
        icon: IconBrain,
        sub: '一条记忆记录一件事，供后续工作参考。你可以手动添加，也可让接入的 opencode / Claude Code / Codex 通过 MCP 读取和记录同一份记忆。'
    },
    {
        title: '记忆类型',
        icon: IconFlag,
        sub: '事实：客观环境；偏好：工作方式；经验：可复用结论；任务状态：当前进度；交互摘要：过往协作过程；提醒：临时事项（可设过期）。'
    },
    {
        title: '重要度',
        icon: IconFlag,
        sub: '1-10，参与召回加权（重要度越高越靠前）。踩坑 / 强约束请给 8-10，普通记录 4-6。'
    },
    {
        title: '检索诊断',
        icon: IconBookSearch,
        sub: '输入工作内容后自动检索相关记忆，用于查看 AI 可能获得的参考信息。每条结果可展开匹配与排序分数，排查“为什么这条排前面”。'
    },
    {
        title: '合并相似',
        icon: IconVectorPolygon,
        sub: '扫描余弦相似度超过阈值的记忆自动合并（保留高重要度、内容拼接）。写入重复记忆时也会自动去重，防止记忆膨胀。'
    },
    {
        title: '清理过期',
        icon: IconCheckCircle,
        sub: '过期记忆（临时记忆到期）与冷落记忆（超 90 天未访问且重要度 ≤ 3）软删为「已遗忘」；遗忘可随时恢复，不参与召回。'
    },
    {
        title: '关联原文',
        icon: IconLink,
        sub: '记忆可通过 link_path 关联知识库文档。记忆只是参考（AI 自己维护、可能过期），知识库是最终标准（人工维护、经常更新）——存疑时点「原文」核对。'
    },
    {
        title: '自动维护',
        icon: IconRefresh,
        sub: '在「设置 → AI 记忆」开启后，每 6 小时自动清理过期 / 冷落记忆、合并相似记忆并校正失效的知识库关联；也可点页头按钮手动触发。'
    }
]

/** 记忆列表 */
const memories = ref<AiMemory[]>([])

/**
 * 展示排序：已遗忘的记忆排最后，其余保持新建在前（同组内 id 降序）
 */
const sortedMemories = computed(() =>
    memories.value
        .filter((memory) => !sourceTaskId.value || memory.source === 'task')
        .filter((memory) => !targetMemoryId.value || memory.id === targetMemoryId.value)
        .sort((a, b) => {
            if (a.status === b.status) {
                return b.id - a.id
            }
            return a.status === 'forgotten' ? 1 : -1
        })
)
/** 统计概览 */
const stats = ref<Awaited<ReturnType<typeof desktopApi.mem.stats>> | null>(null)
/** 加载中 */
const loading = ref(false)
/** 维护中（合并 / 清理） */
const maintaining = ref(false)
/** 正在标记过时的记忆 */
const markingId = ref<number | null>(null)

/** 类型筛选（空 = 全部） */
const filterType = ref<MemoryType | ''>('')
/** 状态筛选（空 = 全部） */
const filterStatus = ref<MemoryStatus | ''>('')
/** 关键字筛选 */
const filterKeyword = ref('')
/** 项目筛选仅包含该项目和明确标为全局的记忆。 */
const filterProject = ref('')

/** 类型筛选选项 */
const typeFilterOptions = computed(() => [
    { label: '全部类型', value: '' },
    ...Object.entries(MEMORY_TYPE_LABELS).map(([value, label]) => ({ label, value }))
])
/** 状态筛选选项 */
const statusFilterOptions = [
    { label: '全部状态', value: '' },
    { label: '生效', value: 'active' },
    { label: '已遗忘', value: 'forgotten' }
]
/** 表单类型选项 */
const typeOptions = computed(() =>
    Object.entries(MEMORY_TYPE_LABELS).map(([value, label]) => ({ label, value }))
)
/** 重要度选项（1-10） */
const importanceOptions = Array.from({ length: 10 }, (_, i) => ({
    label: String(i + 1),
    value: String(i + 1)
}))

/** 召回测试状态 */
const recallQuery = ref('')
const recalling = ref(false)
const recallHits = ref<MemoryHit[]>([])
/** 是否已执行过召回（控制结果区显隐） */
const recallRan = ref(false)

/** 表单弹窗状态 */
const formOpen = ref(false)
const saving = ref(false)
/** 正在编辑的记忆（null = 新建） */
const editing = ref<AiMemory | null>(null)
/** 表单数据 */
const form = ref({
    content: '',
    type: 'fact' as MemoryType,
    importance: 5,
    ttlHours: '',
    linkPath: '',
    scope: 'unknown' as 'unknown' | 'global' | 'project',
    projectKey: ''
})

/** 删除确认目标 */
const deleteTarget = ref<AiMemory | null>(null)
/** 关联原文弹窗内容 */
const linkTarget = ref<{ path: string; content: string } | null>(null)

/**
 * 页面激活时刷新（KeepAlive 缓存，切回页签自动拉取最新设置与数据）
 */
onActivated(() => {
    if (sourceTaskId.value || targetMemoryId.value) view.value = 'list'
    void loadSettings()
    void desktopApi.task
        .list()
        .then((tasks) => {
            taskNames.value = new Map(tasks.map((task) => [String(task.id), task.title]))
        })
        .catch(() => {
            taskNames.value = new Map()
        })
})

/**
 * 读取设置（记忆开关 / 自动维护开关），随后刷新数据
 */
async function loadSettings(): Promise<void> {
    const settings = await desktopApi.settings.get().catch(() => null)
    memoryEnabled.value = settings?.aiMemoryEnabled !== false
    autoMaintain.value = settings?.memoryAutoMaintain === true
    if (memoryEnabled.value) {
        await refresh()
    }
}

/**
 * 刷新统计与列表
 */
async function refresh(): Promise<void> {
    stats.value = (await callApi(() => desktopApi.mem.stats(), '获取记忆统计失败')) ?? stats.value
    await refreshList()
}

/**
 * 按筛选条件刷新列表（seq 为竞态消歧序号：仅最后一次请求的结果生效）
 */
async function refreshList(seq = ++listSeq): Promise<void> {
    if (seq !== listSeq) return
    loading.value = true
    const result = await callApi(
        () =>
            desktopApi.mem.list({
                type: filterType.value || undefined,
                status: filterStatus.value || undefined,
                keyword: filterKeyword.value.trim() || undefined,
                sourceId: sourceTaskId.value || undefined,
                projectKey: filterProject.value.trim() || undefined
            }),
        '获取记忆列表失败'
    )
    if (seq !== listSeq) return
    if (result) {
        memories.value = result
    }
    loading.value = false
}

/** 实时刷新防抖时长（毫秒） */
const DEBOUNCE_MS = 400

/** 列表筛选请求序号（竞态消歧：仅最后一次请求的结果生效） */
let listSeq = 0
// 类型 / 状态为离散下拉选择：变更后立即执行查询，无需防抖
watch([filterType, filterStatus], () => {
    void refreshList(++listSeq)
})

// 全局搜索或任务页跳转时更新作用范围，避免旧筛选隐藏目标。
watch([sourceTaskId, targetMemoryId], () => {
    if (route.path !== '/memories') return
    view.value = 'list'
    filterType.value = ''
    filterStatus.value = ''
    filterKeyword.value = ''
    filterProject.value = ''
    void refreshList(++listSeq)
})

/** 关键字输入防抖定时器（连续输入期间不请求） */
let filterTimer: ReturnType<typeof setTimeout> | null = null
watch([filterKeyword, filterProject], () => {
    const seq = ++listSeq
    if (filterTimer) {
        clearTimeout(filterTimer)
    }
    filterTimer = setTimeout(() => {
        filterTimer = null
        void refreshList(seq)
    }, DEBOUNCE_MS)
})

/** 召回防抖定时器与请求序号 */
let recallTimer: ReturnType<typeof setTimeout> | null = null
let recallSeq = 0
watch([recallQuery, filterProject], () => {
    recallSeq++
    if (recallTimer) clearTimeout(recallTimer)
    const query = recallQuery.value.trim()
    if (!query) {
        // 清空输入即清空结果区
        recallHits.value = []
        recallRan.value = false
        return
    }
    recallTimer = setTimeout(() => {
        recallTimer = null
        void runRecall(recallSeq)
    }, DEBOUNCE_MS)
})

/**
 * 打开新建记忆弹窗
 */
function openCreate(): void {
    editing.value = null
    form.value = {
        content: '',
        type: 'fact',
        importance: 5,
        ttlHours: '',
        linkPath: '',
        scope: 'unknown',
        projectKey: ''
    }
    formOpen.value = true
}

/**
 * 打开编辑记忆弹窗
 *
 * @param memory 待编辑记忆
 */
function openEdit(memory: AiMemory): void {
    editing.value = memory
    form.value = {
        content: memory.content,
        type: memory.type,
        importance: memory.importance,
        ttlHours: memory.ttl_hours ? String(memory.ttl_hours) : '',
        linkPath: memory.link_path ?? '',
        scope:
            memory.project_key === null
                ? 'unknown'
                : memory.project_key === ''
                  ? 'global'
                  : 'project',
        projectKey: memory.project_key ?? ''
    }
    formOpen.value = true
}

/**
 * 保存记忆（新建 / 编辑共用）
 */
async function saveMemory(): Promise<void> {
    if (!form.value.content.trim()) {
        showToast('记忆内容不能为空', 'error')
        return
    }
    if (form.value.scope === 'project' && !form.value.projectKey.trim()) {
        showToast('请输入项目标识', 'error')
        return
    }
    saving.value = true
    const ttlHours = form.value.ttlHours.trim() ? Number(form.value.ttlHours) : null
    const linkPath = form.value.linkPath.trim() || null
    const projectKey =
        form.value.scope === 'unknown'
            ? null
            : form.value.scope === 'global'
              ? ''
              : form.value.projectKey.trim()
    let saved = false
    if (editing.value) {
        const ok = await callApi(
            () =>
                desktopApi.mem.update(editing.value!.id, {
                    content: form.value.content,
                    type: form.value.type,
                    importance: form.value.importance,
                    ttlHours,
                    linkPath,
                    projectKey
                }),
            '更新记忆失败'
        )
        if (ok) {
            saved = true
            showToast('记忆已更新', 'success')
        }
    } else {
        const ok = await callApi(
            () =>
                desktopApi.mem.add({
                    content: form.value.content,
                    type: form.value.type,
                    importance: form.value.importance,
                    ttlHours: ttlHours ?? undefined,
                    linkPath: linkPath ?? undefined,
                    ...(sourceTaskId.value
                        ? { source: 'task' as const, sourceId: sourceTaskId.value }
                        : {}),
                    projectKey
                }),
            '写入记忆失败'
        )
        if (ok) {
            saved = true
            showToast('记忆已写入', 'success')
        }
    }
    saving.value = false
    if (!saved) return
    formOpen.value = false
    await refresh()
}

/**
 * 弹出删除确认
 *
 * @param memory 待删除记忆
 */
function askDelete(memory: AiMemory): void {
    deleteTarget.value = memory
}

/**
 * 软删除（遗忘，可恢复）
 */
async function softDelete(): Promise<void> {
    if (!deleteTarget.value) {
        return
    }
    const target = deleteTarget.value
    const ok = await callApi(async () => {
        await desktopApi.mem.remove(target.id)
        return true
    }, '删除记忆失败')
    if (!ok) return
    if (deleteTarget.value === target) deleteTarget.value = null
    showToast('已遗忘该记忆', 'success')
    await refresh()
}

/** 将过时记忆移出召回，后续可在已遗忘列表恢复。 */
async function markOutdated(memory: AiMemory): Promise<void> {
    if (markingId.value !== null) return
    markingId.value = memory.id
    const ok = await callApi(async () => {
        await desktopApi.mem.remove(memory.id)
        return true
    }, '标记过时失败')
    markingId.value = null
    if (!ok) return
    showToast('已标记过时，可在已遗忘列表恢复', 'success')
    await refresh()
}

/**
 * 永久删除
 */
async function permanentDelete(): Promise<void> {
    if (!deleteTarget.value) {
        return
    }
    const target = deleteTarget.value
    const ok = await callApi(async () => {
        await desktopApi.mem.remove(target.id, { permanent: true })
        return true
    }, '删除记忆失败')
    if (!ok) return
    if (deleteTarget.value === target) deleteTarget.value = null
    showToast('已永久删除', 'success')
    await refresh()
}

/**
 * 恢复已遗忘记忆
 *
 * @param memory 待恢复记忆
 */
async function restoreMemory(memory: AiMemory): Promise<void> {
    const ok = await callApi(
        () => desktopApi.mem.update(memory.id, { status: 'active' }),
        '恢复记忆失败'
    )
    if (ok) {
        showToast('记忆已恢复', 'success')
        await refresh()
    }
}

/**
 * 执行召回（由输入防抖触发；seq 为竞态消歧序号）
 *
 * @param seq 请求序号
 */
async function runRecall(seq?: number): Promise<void> {
    const query = recallQuery.value.trim()
    if (!query) {
        return
    }
    recalling.value = true
    const result = await callApi(
        () =>
            desktopApi.mem.recall(query, {
                top: 5,
                projectKey: filterProject.value.trim() || undefined
            }),
        '召回失败'
    )
    if (seq !== undefined && seq !== recallSeq) {
        recalling.value = false
        return
    }
    recallHits.value = result ?? []
    recalling.value = false
    recallRan.value = true
}

/**
 * 相似合并去重
 */
async function runMerge(): Promise<void> {
    maintaining.value = true
    const result = await callApi(() => desktopApi.mem.merge(), '合并失败')
    if (result) {
        showToast(`相似合并完成：合并 ${result.merged} 条`, 'success')
    }
    maintaining.value = false
    await refresh()
}

/**
 * 清理过期与 LRU 冷落
 */
async function runCleanup(): Promise<void> {
    maintaining.value = true
    const result = await callApi(() => desktopApi.mem.cleanup(), '清理失败')
    if (result) {
        showToast(
            `清理完成：过期 ${result.expired} · 冷落 ${result.lru} · 保留 ${result.kept}`,
            'success'
        )
    }
    maintaining.value = false
    await refresh()
}

/**
 * 查看关联知识库原文
 *
 * @param memory 带 link_path 的记忆
 */
async function openLink(memory: AiMemory): Promise<void> {
    const result = await callApi(() => desktopApi.mem.resolveLink(memory.id), '读取关联原文失败')
    if (result) {
        linkTarget.value = result
    }
}

/** 在工作台打开关联的原文文件。 */
function openLinkedFile(): void {
    if (!linkTarget.value) return
    const path = linkTarget.value.path
    linkTarget.value = null
    void router.push({ path: '/files', query: { file: path } })
}

/**
 * 临时记忆剩余时长文案
 *
 * @param memory 记忆
 * @returns 如「剩余 3 天」/「已过期」
 */
function ttlText(memory: AiMemory): string {
    if (memory.expired) {
        return '已过期'
    }
    if (!memory.expires_at) {
        return ''
    }
    const remainDays = Math.max(
        0,
        (new Date(memory.expires_at).getTime() - Date.now()) / 86_400_000
    )
    if (remainDays >= 1) {
        return `剩余 ${Math.floor(remainDays)} 天`
    }
    return `剩余 ${Math.max(1, Math.ceil(remainDays * 24))} 小时`
}

/**
 * 直达记忆设置，方便从关闭提示继续开启。
 * @author xiangwei
 */
function goSettings(): void {
    void router.push({ path: '/settings', query: { tab: 'memory' } })
}
</script>

<style scoped>
.usage-note {
    padding: 12px 16px;
    margin-bottom: 12px;
    border-left: 2px solid var(--accent);
    background: var(--soft);
}

.usage-note p,
.usage-copy p {
    margin: 0;
    font-size: 13px;
    line-height: 1.7;
    color: var(--ink-soft);
}

.usage-example {
    margin: 4px 0 12px;
    font-size: 12px;
    line-height: 1.7;
    color: var(--ink-faint);
}

.usage-note .usage-example {
    margin-bottom: 0;
}

.usage-copy {
    display: grid;
    gap: 8px;
    margin-bottom: 16px;
}

.diagnostics-panel {
    margin-bottom: 12px;
    font-size: 12px;
    color: var(--ink-soft);
}

.diagnostics-panel > summary,
.recall-diagnostics > summary {
    cursor: pointer;
    padding: 8px 0;
}

.diagnostics-panel > summary:focus-visible,
.recall-diagnostics > summary:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 3px;
}

.maintenance-actions,
.empty-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
}

.empty-actions {
    justify-content: center;
}

.advanced-fields {
    margin-top: 8px;
}

.recall-diagnostics {
    color: var(--ink-faint);
    font-size: 11px;
}

.mem-scope {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 12px;
    color: var(--ink-soft);
}
.mem-project-filter {
    max-width: 240px;
}
.mem-project-hint {
    color: var(--ink-soft);
    font-size: 12px;
    margin: 0 0 12px;
}
/* ---------- 页头状态徽标（与知识库页同款，药丸、无描边） ---------- */
.auto-banner {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    padding: 0 11px;
    border-radius: 999px;
    background: var(--accent-pale);
    color: var(--accent);
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
    cursor: default;
}

.auto-banner-icon {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
}

.stat-num.is-ok {
    color: var(--success);
}

.stat-num.is-warn {
    color: var(--running);
}

/* ---------- 筛选工具行 ---------- */
.mem-toolbar {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    padding: 14px 16px;
    margin-bottom: 14px;
}

/* 类型 / 状态下拉：固定等宽不收缩（与知识库页筛选器一致，避免 flex 挤压导致两个下拉不等宽） */
.mem-toolbar .app-select {
    width: 122px;
    flex-shrink: 0;
}

.mem-keyword-wrap {
    position: relative;
    /* 关键字输入自适应占满剩余宽度 */
    flex: 1;
    min-width: 0;
}

.mem-keyword-icon {
    position: absolute;
    left: 9px;
    top: 50%;
    transform: translateY(-50%);
    width: 15px;
    height: 15px;
    color: var(--ink-faint);
    pointer-events: none;
}

.mem-keyword {
    width: 100%;
    padding-left: 30px;
    padding-right: 28px;
}

/* ---------- 双 tab 切换（与知识库页 kb-tabs 同款） ---------- */
.mem-tabs {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    background: var(--soft);
    border-radius: var(--radius-sm);
    padding: 4px;
    margin-bottom: 14px;
}

.mem-tab {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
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

.mem-tab:hover {
    color: var(--ink);
}

.mem-tab.is-active {
    background: var(--card);
    border-color: var(--line);
    color: var(--ink);
}

.mem-tab-icon {
    width: 16px;
    height: 16px;
}

.mem-pane {
    min-width: 0;
}

/* ---------- 召回测试面板 ---------- */
/* 召回检索条：统一填充底（inset），聚焦时转面板色 + 蓝色描边 */
.recall-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    background: var(--surface-inset);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    padding: 6px 8px 6px 12px;
    margin-bottom: 10px;
    transition:
        border-color var(--dur-fast) var(--ease-motion),
        background var(--dur-fast) var(--ease-motion);
}

.recall-bar:focus-within {
    border-color: var(--accent);
    background: var(--board);
}

.recall-search-wrap {
    position: relative;
    flex: 1;
}

.search-spinner {
    position: absolute;
    right: 10px;
    top: 50%;
    width: 16px;
    height: 16px;
    color: var(--accent);
    pointer-events: none;
    animation: search-spin var(--dur-base) var(--ease-motion) infinite;
}

/* 检索指示旋转动画（translateY 保持垂直居中，仅绕自身旋转） */
@keyframes search-spin {
    from {
        transform: translateY(-50%) rotate(0deg);
    }
    to {
        transform: translateY(-50%) rotate(360deg);
    }
}

/* 输入框融入检索条本身：透明底、透明描边，聚焦反馈由 .recall-bar:focus-within 承担 */
.recall-input,
.recall-input:focus {
    width: 100%;
    padding-left: 30px;
    border-color: transparent;
    background: transparent;
    box-shadow: none;
}

/* ---------- 召回结果（内联） ---------- */
.recall-query-line {
    margin: 0 0 8px;
    font-size: 12px;
    color: var(--ink-soft);
    word-break: break-word;
}

/* ---------- 记忆列表 ---------- */
.mem-list-wrap {
    min-height: 120px;
}

.mem-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.mem-card {
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    padding: 14px 16px;
}

.mem-card.is-forgotten {
    opacity: 0.55;
}

.mem-card-head {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 6px;
}

.mem-type {
    background: var(--accent-pale);
    color: var(--accent-deep);
}

.mem-expired {
    background: var(--running-tint);
    color: var(--status-running);
}

.mem-forgotten {
    background: var(--soft);
    color: var(--ink-faint);
}

.mem-importance {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--running);
}

.mem-importance-icon {
    width: 13px;
    height: 13px;
}

.mem-card-spacer {
    flex: 1;
}

.mem-access {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-faint);
}

.mem-content {
    margin: 0 0 8px;
    font-size: 13px;
    line-height: 1.6;
    color: var(--ink);
    white-space: pre-wrap;
    word-break: break-word;
}

.mem-card-meta {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-faint);
}

.mem-meta-item {
    display: inline-flex;
    align-items: center;
    gap: 3px;
}

.mem-meta-icon {
    width: 12px;
    height: 12px;
}

.danger-text {
    color: var(--danger);
}

/* ---------- 表单 ---------- */
.mem-form {
    display: flex;
    flex-direction: column;
    gap: 12px;
}

.mem-field {
    display: flex;
    flex-direction: column;
    gap: 5px;
}

.mem-field-label {
    font-size: 12px;
    color: var(--ink-soft);
}

.mem-content-input {
    resize: vertical;
    min-height: 80px;
    line-height: 1.6;
}

.mem-form-row {
    display: flex;
    gap: 12px;
}

.mem-field-half {
    flex: 1;
    min-width: 0;
}

/* ---------- 删除确认 ---------- */
.mem-delete-tip {
    margin: 0 0 8px;
    font-size: 13px;
    color: var(--ink);
}

.mem-delete-preview {
    color: var(--danger);
    word-break: break-word;
}

.mem-delete-sub {
    margin: 0;
    font-size: 12px;
    color: var(--ink-faint);
}

/* ---------- 关联原文 ---------- */
.mem-link-path {
    margin: 0 0 8px;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-soft);
    word-break: break-all;
}

.mem-link-content {
    margin: 0;
    max-height: 50vh;
    overflow: auto;
    background: var(--soft);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    padding: 10px;
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 1.6;
    color: var(--ink);
    white-space: pre-wrap;
    word-break: break-word;
}

/* ---------- 召回结果列表 ---------- */
.mem-recall-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.mem-recall-item {
    background: var(--soft);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    padding: 8px 10px;
}

.mem-recall-top {
    display: flex;
    align-items: center;
    gap: 8px;
}

.mem-recall-score {
    font-family: var(--font-mono);
    background: var(--accent-pale);
    color: var(--accent-deep);
    flex-shrink: 0;
}

.mem-recall-content {
    flex: 1;
    min-width: 0;
    font-size: 12px;
    color: var(--ink);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.mem-recall-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 12px;
    margin-top: 6px;
}

.mem-recall-k {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-faint);
}

/* ---------- 功能说明弹窗（与知识库页同款） ---------- */
.help-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
}

.help-item {
    display: flex;
    align-items: flex-start;
    gap: 10px;
}

.help-ico {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    border-radius: var(--radius-sm);
    background: var(--accent-pale);
    color: var(--accent);
    flex-shrink: 0;
}

.help-ico-icon {
    width: 16px;
    height: 16px;
}

.help-text {
    min-width: 0;
}

.help-title {
    margin: 0 0 3px;
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
}

.help-sub {
    margin: 0;
    font-size: 12px;
    line-height: 1.7;
    color: var(--ink-soft);
}

/* ---------- 关闭引导 ---------- */
.memory-off-actions {
    display: flex;
    justify-content: center;
    margin-top: 14px;
}
</style>
