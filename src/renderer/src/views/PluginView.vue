<!--
    插件管理视图
    以列表形式统一展示插件：支持按名称 / key / 描述搜索，按类型 / 来源 / 启用状态过滤。
    插件自己的配置由插件页面维护，宿主不再提供插件级配置编辑。
-->
<template>
    <div class="view-inner">
        <PageHeader
            kicker="PLUGIN REGISTRY"
            title="插件"
            sub="扩展日常工具，或在任务步骤中执行自动动作"
            icon="plugin"
        >
            <button
                v-if="openTabCount > 0"
                class="btn tiny ghost"
                title="回到已打开的插件页面"
                @click="openWorkspace"
            >
                <IconPuzzle />
                已打开的插件（{{ openTabCount }}）
            </button>
            <button
                class="btn tiny ghost"
                :disabled="loading"
                title="重新加载插件清单"
                @click="load"
            >
                <IconRefresh v-if="loading" class="is-spinning" />
                {{ loading ? '加载中…' : '刷新' }}
            </button>
            <button class="btn tiny primary" @click="importPlugin">
                <IconFileImport />
                导入插件
            </button>
        </PageHeader>

        <!-- 筛选条：类型 + 来源 + 启用状态 + 关键字（与任务页一致；选中即过滤） -->
        <section class="filter-bar">
            <div class="filter-item type-filter">
                <AppSelect
                    :model-value="typeFilter"
                    :options="typeOptions"
                    placeholder="全部类型"
                    @update:model-value="onTypeChange"
                />
            </div>
            <div class="filter-item">
                <AppSelect
                    :model-value="sourceFilter"
                    :options="sourceOptions"
                    placeholder="全部来源"
                    @update:model-value="onSourceChange"
                />
            </div>
            <div class="filter-item">
                <AppSelect
                    :model-value="statusFilter"
                    :options="statusOptions"
                    placeholder="全部状态"
                    @update:model-value="onStatusChange"
                />
            </div>
            <div class="search-wrap">
                <IconSearch class="search-icon" />
                <input
                    v-model="keyword"
                    class="field search-field"
                    type="text"
                    placeholder="搜索插件名称或用途…"
                    aria-label="搜索插件"
                />
            </div>
            <div class="filter-summary">
                共 {{ plugins.length }} 个，匹配 {{ filteredPlugins.length }} 个
            </div>
            <button v-if="hasFilters" class="btn tiny ghost" @click="clearFilters">清除筛选</button>
        </section>
        <!-- 插件列表 -->
        <p v-if="loading && !plugins.length" class="list-loading">正在加载插件…</p>
        <section v-else-if="filteredPlugins.length" class="plugin-table">
            <TransitionGroup name="list">
                <article
                    v-for="(plugin, index) in filteredPlugins"
                    :key="plugin.plugin_key"
                    class="plugin-row card-hover"
                    :style="{ '--item-delay': `${Math.min(index, 12) * 30}ms` }"
                >
                    <div class="col-main plugin-cell">
                        <span class="plugin-glyph"><IconPuzzle /></span>
                        <div class="plugin-info">
                            <div class="plugin-name-row">
                                <h3 class="plugin-name">{{ plugin.name }}</h3>
                            </div>
                            <p v-if="plugin.description" class="plugin-desc">
                                {{ plugin.description }}
                            </p>
                            <p class="plugin-usage">
                                {{
                                    plugin.page_url
                                        ? '点击打开使用，相关设置在插件页面内调整。'
                                        : '在流程模板的步骤中添加，随任务推进执行。'
                                }}
                            </p>
                        </div>
                    </div>

                    <div class="col-status">
                        <span class="badge" :class="plugin.enabled ? 'success' : 'stopped'">
                            {{ plugin.enabled ? '已启用' : '已禁用' }}
                        </span>
                    </div>

                    <div class="col-actions">
                        <button
                            v-if="plugin.page_url"
                            class="btn tiny primary"
                            :disabled="!plugin.enabled"
                            :title="
                                plugin.enabled
                                    ? '按记住的方式打开，默认页签'
                                    : '插件已禁用，启用后可打开'
                            "
                            @click="openPage(plugin)"
                        >
                            打开
                        </button>
                        <MoreActions
                            v-if="
                                plugin.page_url ||
                                plugin.source === 'external' ||
                                plugin.type === 'embed'
                            "
                        >
                            <button
                                v-if="plugin.page_url"
                                type="button"
                                class="popover-item"
                                :disabled="!plugin.enabled"
                                @click="openPage(plugin, 'window')"
                            >
                                <IconOpenInNew /> <span>新窗口打开</span>
                            </button>
                            <button
                                v-if="plugin.page_url"
                                type="button"
                                class="popover-item"
                                :disabled="!plugin.enabled"
                                @click="openPage(plugin, 'choose')"
                            >
                                <IconSettings /> <span>更改打开方式</span>
                            </button>
                            <button
                                v-if="plugin.source === 'external' || plugin.type === 'embed'"
                                type="button"
                                class="popover-item"
                                @click="reload(plugin.plugin_key)"
                            >
                                <IconRefresh /> <span>重载</span>
                            </button>
                            <button
                                v-if="plugin.source === 'external'"
                                type="button"
                                class="popover-item"
                                @click="openGrant(plugin)"
                            >
                                <IconShieldCheck /> <span>重新授权</span>
                            </button>
                            <button
                                v-if="plugin.source === 'external'"
                                type="button"
                                class="popover-item is-danger"
                                @click="uninstallTarget = plugin"
                            >
                                <IconTrash /> <span>卸载</span>
                            </button>
                        </MoreActions>
                        <!-- 已禁用的内嵌插件可先在列表启用，服务开关仍在插件页面内操作。 -->
                        <button
                            v-if="plugin.type !== 'embed' || !plugin.enabled"
                            class="btn tiny"
                            :class="plugin.enabled ? 'ghost' : 'primary'"
                            @click="toggle(plugin)"
                        >
                            {{ plugin.enabled ? '禁用' : '启用' }}
                        </button>
                    </div>

                    <details class="plugin-details">
                        <summary :aria-label="`查看${plugin.name}的详情与权限`">详情与权限</summary>
                        <div class="plugin-details-body">
                            <dl class="plugin-facts">
                                <div>
                                    <dt>插件类型</dt>
                                    <dd>{{ typeLabel(plugin.type) }}</dd>
                                </div>
                                <div>
                                    <dt>来源</dt>
                                    <dd>{{ sourceLabel(plugin.source) }}</dd>
                                </div>
                                <div>
                                    <dt>版本</dt>
                                    <dd>v{{ plugin.version }}</dd>
                                </div>
                                <div>
                                    <dt>插件标识</dt>
                                    <dd>
                                        <code>{{ plugin.plugin_key }}</code>
                                    </dd>
                                </div>
                            </dl>
                            <p class="permission-note">以下是插件请求的能力，未授权项已标明。</p>
                            <div class="capability-chips">
                                <span
                                    v-for="perm in plugin.permissions"
                                    :key="perm"
                                    class="cap-chip"
                                    :class="{
                                        'cap-chip-high': permissionRisk(perm) === 'high',
                                        'cap-chip-denied':
                                            !plugin.approved_permissions.includes(perm)
                                    }"
                                    :title="permissionDescription(perm)"
                                >
                                    {{ permissionLabel(perm)
                                    }}{{
                                        plugin.approved_permissions.includes(perm)
                                            ? ''
                                            : '（未授权）'
                                    }}
                                </span>
                                <span
                                    v-if="!plugin.permissions.length"
                                    class="cap-chip cap-chip-none"
                                >
                                    未声明额外能力
                                </span>
                            </div>
                        </div>
                    </details>
                </article>
            </TransitionGroup>
        </section>

        <!-- 空状态：区分「没有插件」与「过滤无匹配」 -->
        <section v-if="!loading && !plugins.length">
            <EmptyState
                title="还没有可用的插件"
                sub="选择插件压缩包导入，即可使用扩展工具；流程插件也可以添加到任务步骤中。"
            />
            <div class="empty-actions">
                <button class="btn primary" @click="importPlugin">导入插件</button>
            </div>
        </section>
        <section v-else-if="!loading && !filteredPlugins.length">
            <EmptyState
                title="没有匹配的插件"
                sub="换个名称或用途搜索，也可以清除筛选后查看全部。"
            />
            <div class="empty-actions">
                <button class="btn ghost" @click="clearFilters">清除筛选</button>
            </div>
        </section>

        <!-- 导入确认弹窗 -->
        <ImportConfirmModal
            v-if="importPreviewState"
            :preview="importPreviewState"
            @confirm="(approved) => doConfirmImport(importPreviewState!, approved)"
            @cancel="importPreviewState = null"
        />

        <!-- 重新授权弹窗（复用导入确认弹窗，回显当前已授权） -->
        <ImportConfirmModal
            v-if="grantState"
            :preview="grantState.preview"
            mode="grant"
            :initial-approved="grantState.plugin.approved_permissions"
            @confirm="doGrant"
            @cancel="grantState = null"
        />

        <!-- 卸载确认弹窗 -->
        <Modal
            v-if="uninstallTarget"
            :title="`卸载插件「${uninstallTarget.name}」`"
            @close="uninstallTarget = null"
        >
            <p class="uninstall-warn">
                卸载会停止该插件、删除授权记录，并删除磁盘上的插件目录
                <code>{{ uninstallTarget.plugin_key }}</code
                >，不可恢复。
            </p>
            <template #footer>
                <button class="btn ghost" @click="uninstallTarget = null">取消</button>
                <button class="btn danger" @click="doUninstall">确定卸载</button>
            </template>
        </Modal>
    </div>
</template>

<script setup lang="ts">
/**
 * 插件管理视图
 *
 * 列表 + 搜索 + 过滤（类型 / 来源 / 启用状态）；插件配置由插件页面自己维护。
 */

import { computed, onActivated, ref } from 'vue'
import { useRouter } from 'vue-router'
import type {
    PermissionInfo,
    PluginImportPreview,
    PluginPermission,
    PluginSource,
    PluginSummary,
    PluginTypeDef
} from '@shared/types'
import { permissionInfoOf } from '@shared/permissions'
import {
    IconFileImport,
    IconOpenInNew,
    IconPuzzle,
    IconRefresh,
    IconSettings,
    IconShieldCheck,
    IconTrash,
    IconSearch
} from '../components/icons'
import AppSelect, { type AppSelectOption } from '../components/AppSelect.vue'
import PageHeader from '../components/PageHeader.vue'
import MoreActions from '../components/MoreActions.vue'
import Modal from '../components/Modal.vue'
import EmptyState from '../components/EmptyState.vue'
import ImportConfirmModal from '../components/flow/ImportConfirmModal.vue'
import { openPluginWithMode, type PluginOpenAction } from '../components/plugin/plugin-open-mode'
import { pluginTabs } from './plugin-pages/plugin-tabs'
import { desktopApi } from '../api'
import { callApi } from '../utils/api-call'
import { PLUGIN_SOURCE_LABELS } from '../utils/flow-meta'
import { showToast } from '../components/toast'

/** 插件清单 */
const plugins = ref<PluginSummary[]>([])
/** 插件列表加载状态 */
const loading = ref(false)
/** 过滤条件是否已设置 */
const hasFilters = computed(
    () =>
        Boolean(keyword.value.trim()) ||
        typeFilter.value !== 'all' ||
        sourceFilter.value !== 'all' ||
        statusFilter.value !== 'all'
)

/** 插件类型注册表（驱动类型过滤与标签） */
const typeDefs = ref<PluginTypeDef[]>([])

/** 搜索关键字（名称 / key / 描述） */
const keyword = ref('')

/** 类型过滤（all 或具体类型 id） */
const typeFilter = ref<string>('all')

/** 来源过滤 */
const sourceFilter = ref<PluginSource | 'all'>('all')

/** 状态过滤 */
const statusFilter = ref<'all' | 'enabled' | 'disabled'>('all')

/** 导入预览状态（null 表示关闭确认弹窗） */
const importPreviewState = ref<PluginImportPreview | null>(null)

/** 重新授权弹窗状态（null 表示关闭） */
const grantState = ref<{ plugin: PluginSummary; preview: PluginImportPreview } | null>(null)

/** 待卸载的插件（null 表示未打开确认弹窗） */
const uninstallTarget = ref<PluginSummary | null>(null)

/** 类型筛选选项（全部 + 注册表各类型，带数量角标） */
const typeOptions = computed<AppSelectOption[]>(() => [
    { label: '全部类型', value: 'all' },
    ...typeDefs.value.map((def) => ({
        label: `${def.label}（${countOfType(def.id)}）`,
        value: def.id
    }))
])

/** 来源筛选选项 */
const sourceOptions: AppSelectOption[] = [
    { label: '全部来源', value: 'all' },
    { label: '内置', value: 'builtin' },
    { label: '外部', value: 'external' }
]

/** 启用状态筛选选项 */
const statusOptions: AppSelectOption[] = [
    { label: '全部状态', value: 'all' },
    { label: '已启用', value: 'enabled' },
    { label: '已禁用', value: 'disabled' }
]

/**
 * 类型筛选变化
 *
 * @param value 选中的类型 id（all 表示不过滤）
 */
function onTypeChange(value: string | number): void {
    typeFilter.value = String(value)
}

/**
 * 来源筛选变化
 *
 * @param value 选中的来源（all 表示不过滤）
 */
function onSourceChange(value: string | number): void {
    sourceFilter.value = String(value) as PluginSource | 'all'
}

/**
 * 启用状态筛选变化
 *
 * @param value 选中的状态（all 表示不过滤）
 */
function onStatusChange(value: string | number): void {
    statusFilter.value = String(value) as 'all' | 'enabled' | 'disabled'
}

/** 清除插件列表所有筛选条件 */
function clearFilters(): void {
    keyword.value = ''
    typeFilter.value = 'all'
    sourceFilter.value = 'all'
    statusFilter.value = 'all'
}

/** 路由（内嵌插件页面跳转） */
const router = useRouter()

/**
 * 展示优先级（越小越靠前）
 *
 * 规则：内嵌插件（用户自己导入、最常用）→ 0；外部流程插件 → 1；内置（随包分发）流程插件 → 2。
 *
 * @param plugin 插件概要
 * @returns 排序权重
 */
function displayPriority(plugin: PluginSummary): number {
    if (plugin.source === 'builtin') {
        return 2
    }
    return plugin.type === 'embed' ? 0 : 1
}

/**
 * 过滤后的插件列表（类型 → 来源 → 名称排序）
 */
const filteredPlugins = computed(() => {
    const text = keyword.value.trim().toLowerCase()
    const order = new Map(typeDefs.value.map((def, index) => [def.id, index]))
    return plugins.value
        .filter((plugin) => {
            if (typeFilter.value !== 'all' && plugin.type !== typeFilter.value) {
                return false
            }
            if (sourceFilter.value !== 'all' && plugin.source !== sourceFilter.value) {
                return false
            }
            if (statusFilter.value === 'enabled' && !plugin.enabled) {
                return false
            }
            if (statusFilter.value === 'disabled' && plugin.enabled) {
                return false
            }
            if (!text) {
                return true
            }
            return [plugin.name, plugin.plugin_key, plugin.description]
                .join('\n')
                .toLowerCase()
                .includes(text)
        })
        .sort((a, b) => {
            // 展示优先级：内嵌插件 → 外部流程插件 → 内置（随包分发）流程插件
            const priorityDiff = displayPriority(a) - displayPriority(b)
            if (priorityDiff !== 0) {
                return priorityDiff
            }
            const typeDiff = (order.get(a.type) ?? 99) - (order.get(b.type) ?? 99)
            return typeDiff !== 0 ? typeDiff : a.name.localeCompare(b.name, 'zh-CN')
        })
})

/**
 * 某类型插件数量（类型下拉选项上的数量角标）
 *
 * @param type 插件类型
 * @returns 数量
 */
function countOfType(type: string): number {
    return plugins.value.filter((plugin) => plugin.type === type).length
}

/**
 * 加载插件清单与类型注册表
 */
async function load(): Promise<void> {
    if (loading.value) return
    loading.value = true
    const [data, types] = await Promise.all([
        callApi(() => desktopApi.plugin.list(), '加载插件失败'),
        callApi(() => desktopApi.plugin.types(), '加载插件类型失败')
    ])
    if (data) {
        plugins.value = data
    }
    if (types) {
        typeDefs.value = types
    }
    loading.value = false
}

/**
 * 启用 / 禁用插件
 *
 * @param plugin 插件
 */
async function toggle(plugin: PluginSummary): Promise<void> {
    const updated = plugin.enabled
        ? await callApi(() => desktopApi.plugin.disable(plugin.plugin_key), '禁用失败')
        : await callApi(() => desktopApi.plugin.enable(plugin.plugin_key), '启用失败')
    if (updated) {
        showToast(`插件「${updated.name}」已${updated.enabled ? '启用' : '禁用'}`, 'success')
        await load()
    }
}

/**
 * 重载外部插件
 *
 * @param key 插件 key
 */
async function reload(key: string): Promise<void> {
    const updated = await callApi(() => desktopApi.plugin.reload(key), '重载失败')
    if (updated) {
        showToast(`插件「${updated.name}」已重载`, 'success')
        await load()
    }
}

/**
 * 打开内嵌插件页面，默认使用该插件偏好，也可主动选择方式
 *
 * @param plugin 插件概要
 * @param mode 一次性打开方式或主动询问
 * @author xiangwei
 */
function openPage(plugin: PluginSummary, mode?: PluginOpenAction): void {
    if (!plugin.enabled || !plugin.page_url) {
        return
    }
    void openPluginWithMode({
        key: plugin.plugin_key,
        mode,
        name: plugin.name,
        tabOpened: pluginTabs.keys.includes(plugin.plugin_key),
        openInTab: () => {
            void router.push({ name: 'plugin-page', query: { key: plugin.plugin_key } })
        }
    })
}

/** 页签工作区里已打开的插件数量（决定是否展示「工作区」入口） */
const openTabCount = computed(() => pluginTabs.keys.length)

/**
 * 回到插件页签工作区（沿用已打开的页签与当前激活项）
 */
function openWorkspace(): void {
    void router.push({ name: 'plugin-page' })
}

/**
 * 导入外部插件：第一步选插件 zip，主进程解压解析 manifest 返回权限预览，
 * 有权限请求时弹出确认弹窗，用户勾选授权后第二步确认导入（落位 data/plugins/<key>）
 */
async function importPlugin(): Promise<void> {
    const preview = await callApi(() => desktopApi.plugin.importPreview(), '导入插件失败')
    if (!preview) {
        // 用户取消选择压缩包
        return
    }
    if (!preview.requiresConfirm) {
        await doConfirmImport(preview, [])
        return
    }
    importPreviewState.value = preview
}

/**
 * 第二步确认导入：按用户勾选的权限子集复制插件包并加载
 *
 * @param preview 导入预览
 * @param approved 用户确认授权的权限
 */
async function doConfirmImport(
    preview: PluginImportPreview,
    approved: PluginPermission[]
): Promise<void> {
    importPreviewState.value = null
    const imported = await callApi(
        () =>
            desktopApi.plugin.importConfirm({
                sourceDir: preview.sourceDir,
                approved,
                ...(preview.stagingDir ? { stagingDir: preview.stagingDir } : {})
            }),
        '导入插件失败'
    )
    if (imported) {
        showToast(`插件「${imported.name}」导入成功`, 'success')
        await load()
    }
}

/**
 * 把已安装插件转成「授权预览」结构（复用导入确认弹窗）
 *
 * @param plugin 插件概要
 * @returns 导入预览结构
 */
function toGrantPreview(plugin: PluginSummary): PluginImportPreview {
    const permissions = plugin.permissions
        .map((id) => permissionInfoOf(id))
        .filter((item): item is PermissionInfo => Boolean(item))
    return {
        sourceDir: '',
        key: plugin.plugin_key,
        name: plugin.name,
        version: plugin.version,
        description: plugin.description,
        type: plugin.type,
        apiVersion: plugin.api_version,
        permissions,
        requiresConfirm: true
    }
}

/**
 * 打开重新授权弹窗
 *
 * @param plugin 插件概要
 */
function openGrant(plugin: PluginSummary): void {
    grantState.value = { plugin, preview: toGrantPreview(plugin) }
}

/**
 * 保存重新授权结果（覆盖写入已确认权限）
 *
 * @param approved 用户勾选的权限
 */
async function doGrant(approved: PluginPermission[]): Promise<void> {
    const state = grantState.value
    grantState.value = null
    if (!state) {
        return
    }
    const updated = await callApi(
        () => desktopApi.plugin.grant(state.plugin.plugin_key, approved),
        '更新授权失败'
    )
    if (updated) {
        showToast(`已更新「${updated.name}」的授权`, 'success')
        await load()
    }
}

/**
 * 卸载插件（停服务 + 删记录 + 删插件目录）
 */
async function doUninstall(): Promise<void> {
    const target = uninstallTarget.value
    uninstallTarget.value = null
    if (!target) {
        return
    }
    const done = await callApi(() => desktopApi.plugin.uninstall(target.plugin_key), '卸载插件失败')
    if (done !== undefined) {
        showToast(`插件「${target.name}」已卸载`, 'success')
        await load()
    }
}

/**
 * 插件来源中文标签
 *
 * @param source 来源
 * @returns 中文标签
 */
function sourceLabel(source: PluginSummary['source']): string {
    return PLUGIN_SOURCE_LABELS[source]
}

/**
 * 插件类型中文标签（按类型注册表动态查询）
 *
 * @param type 类型
 * @returns 中文标签
 */
function typeLabel(type: PluginSummary['type']): string {
    return typeDefs.value.find((def) => def.id === type)?.label ?? type
}

/**
 * 权限中文标签
 *
 * @param permission 权限标识
 * @returns 中文标签
 */
function permissionLabel(permission: PluginPermission): string {
    return permissionInfoOf(permission)?.label ?? permission
}

/**
 * 权限风险等级
 *
 * @param permission 权限标识
 * @returns 风险等级
 */
function permissionRisk(permission: PluginPermission): PermissionInfo['risk'] {
    return permissionInfoOf(permission)?.risk ?? 'low'
}

/**
 * 权限说明（chips 悬停提示）
 *
 * @param permission 权限标识
 * @returns 权限说明
 */
function permissionDescription(permission: PluginPermission): string {
    return permissionInfoOf(permission)?.description ?? ''
}

onActivated(load)
</script>

<style scoped>
/* 卸载确认文案 */
.uninstall-warn {
    margin: 0;
    font-size: 12.5px;
    color: var(--ink-soft);
    line-height: 1.7;
}

.uninstall-warn code {
    font-family: var(--font-mono);
    color: var(--ink);
}

.list-loading {
    margin: 48px 0;
    color: var(--ink-faint);
    font-size: 12px;
    text-align: center;
}

.is-spinning {
    animation: plugin-spin 0.9s linear infinite;
}

@keyframes plugin-spin {
    to {
        transform: rotate(360deg);
    }
}

/* 筛选条（与任务页一致：三个下拉 + 搜索框 + 计数） */
.filter-bar {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 14px;
    margin-bottom: 14px;
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--card);
}

.filter-item {
    width: 160px;
    flex-shrink: 0;
}

/* 类型下拉带数量角标，稍宽 */
.type-filter {
    width: 190px;
}

.search-wrap {
    position: relative;
    flex: 1;
    min-width: 0;
}

.search-icon {
    position: absolute;
    left: 10px;
    top: 50%;
    transform: translateY(-50%);
    width: 16px;
    height: 16px;
    color: var(--ink-faint);
    pointer-events: none;
}

.search-field {
    padding-left: 32px;
}

.filter-summary {
    flex-shrink: 0;
    font-size: 12px;
    color: var(--ink-faint);
    white-space: nowrap;
}
/* 列表：表头 + 行（网格对齐，窄屏自动折行） */
.plugin-table {
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.plugin-row {
    display: grid;
    grid-template-columns: minmax(200px, 1fr) 76px max-content;
    align-items: center;
    gap: 10px;
    padding: 12px 14px;
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--board);
}

.plugin-cell {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
}

.plugin-glyph {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    flex-shrink: 0;
    border-radius: var(--radius-sm);
    background: var(--soft);
    color: var(--ink-soft);
}

.plugin-info {
    min-width: 0;
}

.plugin-name-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
}

.plugin-name {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.plugin-desc {
    margin: 2px 0 0;
    font-size: 11.5px;
    color: var(--ink-soft);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    word-break: break-word;
}

.col-status,
.col-actions {
    display: flex;
    align-items: center;
    min-width: 0;
}

.plugin-usage,
.permission-note {
    margin: 5px 0 0;
    color: var(--ink-soft);
    font-size: 11.5px;
    line-height: 1.6;
}

.plugin-details {
    grid-column: 1 / -1;
    min-width: 0;
    padding-top: 2px;
}

.plugin-details summary {
    width: fit-content;
    color: var(--ink-soft);
    font-size: 11.5px;
    line-height: 1.7;
    cursor: pointer;
}

.plugin-details summary:hover {
    color: var(--ink);
}

.plugin-details-body {
    margin-top: 10px;
    padding-top: 10px;
    border-top: 1px solid var(--line);
}

.plugin-facts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 28px;
    margin: 0;
    font-size: 11.5px;
}

.plugin-facts > div {
    display: flex;
    gap: 8px;
    min-width: 0;
}

.plugin-facts dt {
    color: var(--ink-faint);
    flex-shrink: 0;
}

.plugin-facts dd {
    margin: 0;
    color: var(--ink-soft);
    overflow-wrap: anywhere;
}

.plugin-facts code {
    font-family: var(--font-mono);
}

.permission-note {
    margin: 10px 0 6px;
}

.empty-actions {
    display: flex;
    justify-content: center;
    padding-bottom: 32px;
}

.capability-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
}

.cap-chip {
    display: inline-flex;
    align-items: center;
    height: 20px;
    padding: 0 7px;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: var(--soft);
    color: var(--ink-soft);
    font-size: 11px;
    white-space: nowrap;
}

.cap-chip-high {
    border-color: var(--danger-border);
    background: var(--danger-tint);
    color: var(--danger);
}

/* 未授权权限 chip 置灰 */
.cap-chip-denied {
    opacity: 0.55;
    text-decoration: line-through;
}

.cap-chip-none {
    color: var(--ink-faint);
}

.col-actions {
    display: flex;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: 6px;
}

/* 列表进出场（沿用全局 .list 过渡，仅补延迟） */
.list-enter-active {
    transition-delay: var(--item-delay, 0ms);
}

/* 窄屏：整行变「卡片」——名称占满首行，徽章横向排列，操作在末行 */
@media (max-width: 860px) {
    .plugin-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px 10px;
        padding: 14px 16px;
    }

    .col-main {
        flex: 1 1 100%;
    }

    .col-status {
        flex: 0 0 auto;
    }

    .col-actions {
        flex: 1 1 auto;
        justify-content: flex-end;
        padding-top: 2px;
    }

    .plugin-details {
        flex: 1 1 100%;
    }
}

/* 筛选条在窄屏换行：下拉各占一行，搜索与计数另起 */
@media (max-width: 900px) {
    .filter-bar {
        flex-wrap: wrap;
    }

    .filter-item,
    .type-filter {
        flex: 1 1 140px;
        width: auto;
    }

    .search-wrap {
        flex: 1 1 100%;
        order: 3;
    }

    .filter-summary {
        flex: 1 1 100%;
        order: 4;
    }
}
</style>
