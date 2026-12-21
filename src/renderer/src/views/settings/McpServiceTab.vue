<!--
    设置 tab：MCP 服务（对外服务）
    只保留「给外部 AI 工具用」的 MCP 服务开关：开启后本机启动 streamable HTTP 服务，
    外部 AI 工具（opencode / Claude Code / Codex）可接入共享知识库、记忆、任务、待办与浏览器操作。
    外部 MCP 服务器列表与工具挂载已随内置智能体一起移除。
-->
<template>
    <div class="mcp-tab">
        <!-- 服务状态、开关和接入入口始终可见，关闭服务也可先查看配置。 -->
        <div class="mcp-item">
            <div class="mcp-service-row">
                <div class="mcp-info">
                    <div class="mcp-name-row">
                        <span class="mcp-name">AI 工具接入（MCP）</span>
                        <span class="badge" :class="mcpEnabled ? 'published' : 'draft'">{{
                            serviceStatusText
                        }}</span>
                    </div>
                    <p class="mcp-meta">
                        让你常用的 AI 工具查资料、记经验、读任务。例如，让 AI
                        查找知识库里的审批规则。
                    </p>
                </div>
                <div class="mcp-switch-control">
                    <button
                        class="switch"
                        role="switch"
                        aria-label="AI 工具接入开关"
                        :aria-checked="mcpEnabled"
                        :class="{ 'is-on': mcpEnabled }"
                        :disabled="!mcpLoaded || loading || mcpSwitching"
                        @click="toggleMcpEnabled"
                    >
                        <span class="switch-knob"></span>
                    </button>
                    <span class="save-status" :class="switchState" role="status">{{
                        switchStatusText
                    }}</span>
                </div>
            </div>
            <div class="mcp-connection-row">
                <div class="mcp-info">
                    <div class="mcp-address">
                        {{ mcpInfo?.url ?? '服务地址可在接入配置中查看' }}
                    </div>
                    <p class="mcp-meta">
                        {{
                            mcpEnabled
                                ? '已允许外部 AI 工具接入。还需添加接入配置，再实际调用一次确认服务可用。'
                                : '关闭后 AI 工具无法连接，并会关闭受控浏览器；仍可查看和复制配置。'
                        }}
                    </p>
                </div>
                <div class="mcp-actions">
                    <button
                        class="btn primary tiny"
                        title="查看外部 AI 工具的接入配置"
                        @click="openConfig"
                    >
                        <IconLink />
                        接入配置
                    </button>
                    <button
                        class="btn ghost tiny"
                        title="查看 MCP 功能清单"
                        @click="capOpen = true"
                    >
                        <IconAlertCircle />
                        功能清单
                    </button>
                    <button
                        v-if="loadFailed"
                        class="btn ghost tiny"
                        :disabled="loading"
                        @click="load"
                    >
                        重新加载
                    </button>
                </div>
            </div>
        </div>

        <!-- MCP 功能清单弹窗（MCP 服务对外暴露的工具与资源） -->
        <Modal v-if="capOpen" title="MCP 功能清单" wide @close="capOpen = false">
            <p class="mcp-intro">
                MCP 服务开启后，接入的外部 AI 工具可用以下工具与资源（与 CoreX 知识库 / 记忆 /
                任务共用同一数据源）。
            </p>
            <div class="mcp-cap-list">
                <div v-for="domain in mcpCapabilities" :key="domain.name" class="mcp-cap-domain">
                    <p class="mcp-cap-name">{{ domain.name }}</p>
                    <ul class="mcp-cap-tools">
                        <li v-for="tool in domain.tools" :key="tool.name" class="mcp-cap-tool">
                            <code class="mcp-cap-code">{{ tool.name }}</code>
                            <span class="mcp-cap-desc">{{ tool.desc }}</span>
                        </li>
                    </ul>
                </div>
            </div>
        </Modal>

        <!-- 每次仅展示所选客户端的配置，令牌仅在用户复制时进入剪贴板。 -->
        <Modal v-if="configOpen" title="AI 工具接入配置" wide @close="configOpen = false">
            <div v-if="configLoading" class="mcp-intro" role="status">正在读取接入信息…</div>
            <div v-else-if="configFailed" class="config-error" role="status">
                接入信息读取失败，请重试。
                <button class="btn ghost tiny" @click="openConfig">重新读取</button>
            </div>
            <div v-else-if="mcpInfo" class="mcp-config">
                <p class="mcp-intro">
                    选择 AI 工具，复制配置到对应文件，再重新连接。最后让 AI
                    查询一次知识库，确认工具能正常返回结果。
                </p>
                <p v-if="!mcpEnabled" class="mcp-offline-note">
                    服务当前已关闭。可以先复制配置，开启 AI 工具接入后即可连接。
                </p>

                <div class="mcp-row">
                    <span class="mcp-label">服务地址</span>
                    <div class="mcp-value-row">
                        <code class="mcp-code-inline">{{ mcpInfo.url }}</code>
                        <button
                            class="btn ghost tiny"
                            :disabled="copying"
                            @click="copyText(mcpInfo.url)"
                        >
                            <IconContentCopy />
                            复制地址
                        </button>
                    </div>
                </div>
                <div class="mcp-row">
                    <span class="mcp-label">访问令牌</span>
                    <div class="mcp-value-row">
                        <code class="mcp-code-inline mcp-token">已隐藏，复制时包含完整令牌</code>
                        <button
                            class="btn ghost tiny"
                            :disabled="copying"
                            @click="copyText(mcpInfo.token)"
                        >
                            <IconContentCopy />
                            复制令牌
                        </button>
                    </div>
                </div>
                <div class="mcp-row">
                    <label class="mcp-label" for="mcp-client">AI 工具</label>
                    <AppSelect
                        id="mcp-client"
                        v-model="selectedClient"
                        class="mcp-client-select"
                        :options="clientOptions"
                        aria-label="选择接入的 AI 工具"
                    />
                </div>
                <div class="mcp-client">
                    <div class="mcp-client-head">
                        <span class="mcp-client-name">{{ selectedClientInfo.label }}</span>
                        <span class="mcp-client-file">{{ selectedClientInfo.file }}</span>
                        <button class="btn ghost tiny" :disabled="copying" @click="copyConfig">
                            <IconContentCopy />
                            复制配置
                        </button>
                    </div>
                    <pre class="mcp-code">{{ configPreview }}</pre>
                </div>
                <p class="mcp-hint">预览中的令牌已隐藏；复制配置会自动填入完整令牌。</p>
                <span class="save-status" :class="copyState" role="status">{{
                    copyStatusText
                }}</span>
                <p class="mcp-hint">
                    找不到 CoreX 工具时，检查服务是否开启、配置文件位置是否正确，然后在 AI
                    工具中重新连接。这里的开关状态表示接入意愿，实际连接需以调用结果为准。
                </p>
                <details class="protocol-details">
                    <summary>让 AI 沿用检索和记忆习惯</summary>
                    <p class="mcp-hint">
                        可把 AI 工作协议加入工具的系统提示词或 AGENTS.md。协议位置：<code
                            class="mcp-code-inline"
                            >{{ mcpInfo.promptPath }}</code
                        >，也可读取资源 <code class="mcp-code-inline">corex://prompt</code>。 记忆由
                        AI 调用工具写入，接入后仍需确认它实际执行了保存操作。
                    </p>
                </details>
            </div>
        </Modal>
    </div>
</template>

<script setup lang="ts">
/**
 * MCP 服务 tab：对外 MCP 服务的开关、功能清单与外部 AI 工具接入配置
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { McpInfo } from '@shared/types'
import { IconAlertCircle, IconContentCopy, IconLink } from '../../components/icons'
import Modal from '../../components/Modal.vue'
import AppSelect from '../../components/AppSelect.vue'
import { desktopApi } from '../../api'
import { callApi } from '../../utils/api-call'
import { showToast } from '../../components/toast'

/** 向设置外层同步保存状态，用于阻止启停中切换分类或离开页面。 */
const emit = defineEmits<{ saving: [value: boolean] }>()

/** MCP 服务是否开启（对外服务启停的总开关） */
const mcpEnabled = ref(false)

/** MCP 服务状态是否已加载（加载完成前禁用开关，避免基于默认值误切换） */
const mcpLoaded = ref(false)

/** 服务加载、启停及复制反馈，避免重复请求。 */
type ActionState = 'idle' | 'saving' | 'saved' | 'error'
const loading = ref(false)
const loadFailed = ref(false)
const mcpSwitching = ref(false)
const switchState = ref<ActionState>('idle')
const configLoading = ref(false)
const configFailed = ref(false)
const copying = ref(false)
const copyState = ref<ActionState>('idle')

/** 同步通知外层，确保同一轮交互内的离开保护也能读取到启停状态。 */
watch(mcpSwitching, (value) => emit('saving', value), { flush: 'sync' })
onUnmounted(() => emit('saving', false))

/** 单一客户端配置入口，切换时仅改变预览，不请求服务。 */
const selectedClient = ref('claude')
const clientOptions = [
    { value: 'claude', label: 'Claude Code', file: '.mcp.json（项目根目录）' },
    { value: 'opencode', label: 'opencode', file: 'opencode.json（~/.config/opencode/）' },
    { value: 'codex', label: 'Codex', file: 'config.toml（~/.codex/）' }
]
const selectedClientInfo = computed(
    () => clientOptions.find((client) => client.value === selectedClient.value) ?? clientOptions[0]
)

/** 显示接口返回的接入开关状态，不将配置值标为真实连通检测结果。 */
const serviceStatusText = computed(() => {
    if (mcpSwitching.value) return mcpEnabled.value ? '正在关闭…' : '正在开启…'
    if (!mcpLoaded.value) return loadFailed.value ? '状态读取失败' : '读取中…'
    return mcpEnabled.value ? '接入开关已开启' : '接入开关已关闭'
})
const switchStatusText = computed(() => {
    if (switchState.value === 'saving') return '保存中…'
    if (switchState.value === 'saved') return '已保存'
    if (switchState.value === 'error') return '操作失败，请重试'
    return ''
})
const copyStatusText = computed(() => {
    if (copyState.value === 'saving') return '复制中…'
    if (copyState.value === 'saved') return '已复制到剪贴板'
    if (copyState.value === 'error') return '复制失败，请重试'
    return ''
})

/** MCP 功能清单弹窗开关 */
const capOpen = ref(false)

/** MCP 接入配置弹窗开关 */
const configOpen = ref(false)

/** MCP 服务信息（地址 / 令牌 / 协议路径，接入配置弹窗用） */
const mcpInfo = ref<McpInfo | null>(null)

/** MCP 功能清单（与 src/main/mcp/ 工具注册保持同步，新增工具时在此补充） */
const mcpCapabilities = [
    {
        name: '知识库（智能检索）',
        tools: [
            {
                name: 'kb_search',
                desc: '按问题查找资料，返回相关片段和可核对的原文'
            },
            {
                name: 'kb_grep',
                desc: '原文匹配：直读文件扫关键字，返回路径 + 行号 + 行内容（覆盖表格正文与精确字段）'
            },
            { name: 'kb_similar', desc: '相似文件推荐' },
            { name: 'kb_stats', desc: '索引占用 / 文件与模型状态' },
            { name: 'kb_vectorize', desc: '将新资料处理为可搜索内容' }
        ]
    },
    {
        name: '记忆（AI 自动沉淀）',
        tools: [
            { name: 'mem_recall', desc: '工作前召回相关记忆（核心）' },
            { name: 'mem_search', desc: '记忆定向检索' },
            { name: 'mem_add', desc: '完成任务后沉淀经验（绑定任务）' },
            { name: 'mem_update / mem_remove', desc: '修正 / 遗忘记忆' },
            { name: 'mem_resolve', desc: '记忆 → 知识库原文核对' },
            { name: 'mem_stats', desc: '记忆健康度' }
        ]
    },
    {
        name: '任务（感知当前工作）',
        tools: [
            { name: 'task_current', desc: '当前任务：描述 + 工作目录 + 进度' },
            { name: 'task_list / task_get', desc: '任务列表 / 详情' }
        ]
    },
    {
        name: '待办（与工作台同步）',
        tools: [
            { name: 'todo_list / todo_stats', desc: '待办列表 / 统计（今日到期 / 逾期）' },
            { name: 'todo_add', desc: '新建待办（与首页待办实时同步）' },
            { name: 'todo_update / todo_remove', desc: '完成勾选 / 编辑 / 删除' }
        ]
    },
    {
        name: '浏览器（操作本机 Chrome / Edge）',
        tools: [
            { name: 'browser_open / browser_close', desc: '打开目标地址 / 关闭浏览器实例' },
            { name: 'browser_observe', desc: '页面快照：编号元素表 + 可见文本' },
            {
                name: 'browser_click / browser_type / browser_select',
                desc: '精确操作（点击 / 输入 / 下拉）'
            },
            { name: 'browser_press / browser_scroll / browser_hover', desc: '按键 / 滚动 / 悬停' },
            { name: 'browser_extract / browser_screenshot', desc: '提取文本 / 页面截图' },
            { name: 'browser_network / browser_wait_for_response', desc: '抓包查询 / 等待响应' },
            {
                name: 'browser_evaluate',
                desc: '执行页面 JS（高危，需在「浏览器」tab 开启「允许执行 JS」才暴露）'
            }
        ]
    },
    {
        name: '资源（可引用内容）',
        tools: [
            { name: 'kb://doc / chunk', desc: '知识库文档全文 / 命中文本块' },
            { name: 'mem:// / task://', desc: '单条记忆 / 任务上下文' },
            {
                name: 'file://',
                desc: '锚定文件内容；图片按 base64 blob 返回（docx 转换图在 data/images）'
            },
            { name: 'corex://prompt', desc: 'AI 工作协议（接入后先读）' }
        ]
    }
]

/** 挂载时加载 */
onMounted(() => {
    void load()
})

/** 加载接入开关和地址，失败时保留重试入口。 */
async function load(): Promise<void> {
    if (loading.value || mcpSwitching.value) return
    loading.value = true
    loadFailed.value = false
    try {
        const [settings, info] = await Promise.all([
            callApi(() => desktopApi.settings.get(), '读取 AI 工具接入状态失败'),
            callApi(() => desktopApi.mcp.info(), '获取接入配置失败')
        ])
        if (settings) {
            mcpEnabled.value = settings.mcpEnabled === true
            mcpLoaded.value = true
        }
        if (info) mcpInfo.value = info
        loadFailed.value = !settings || !info
    } finally {
        loading.value = false
    }
}

/**
 * 切换 MCP 服务开关
 *
 * 开启：本机服务启动，外部 AI 工具可接入；关闭：服务停止监听。
 */
async function toggleMcpEnabled(): Promise<void> {
    if (!mcpLoaded.value || loading.value || mcpSwitching.value) return
    const target = !mcpEnabled.value
    mcpSwitching.value = true
    switchState.value = 'saving'
    try {
        const updated = await callApi(
            () => desktopApi.mcp.setEnabled(target),
            target ? '开启 AI 工具接入失败' : '关闭 AI 工具接入失败'
        )
        if (updated) {
            mcpEnabled.value = updated.mcpEnabled === true
            switchState.value = mcpEnabled.value === target ? 'saved' : 'error'
            if (switchState.value === 'saved') {
                showToast(target ? 'AI 工具接入已开启' : 'AI 工具接入已关闭', 'success')
            } else {
                showToast('服务状态未更新，请重试', 'error')
            }
        } else {
            switchState.value = 'error'
        }
    } finally {
        mcpSwitching.value = false
    }
}

/** 无论服务是否开启都可读取配置，弹窗内展示加载和失败反馈。 */
async function openConfig(): Promise<void> {
    if (configLoading.value) return
    configOpen.value = true
    configLoading.value = true
    configFailed.value = false
    copyState.value = 'idle'
    try {
        const info = await callApi(() => desktopApi.mcp.info(), '获取接入配置失败')
        if (info) mcpInfo.value = info
        configFailed.value = !info
    } finally {
        configLoading.value = false
    }
}

/**
 * 复制文本到系统剪贴板
 *
 * @param text 待复制文本
 */
async function copyText(text: string): Promise<void> {
    if (copying.value) return
    copying.value = true
    copyState.value = 'saving'
    try {
        await navigator.clipboard.writeText(text)
        copyState.value = 'saved'
        showToast('已复制到剪贴板', 'success')
    } catch {
        copyState.value = 'error'
        showToast('复制失败，请重试', 'error')
    } finally {
        copying.value = false
    }
}

/** 构建所选客户端配置；预览传入占位令牌，复制时才使用完整值。 */
function buildConfig(token: string): string {
    const info = mcpInfo.value
    if (!info) return ''
    if (selectedClient.value === 'codex') {
        return `[mcp_servers.corex]
type = "http"
url = "${info.url}"
headers = { Authorization = "Bearer ${token}" }`
    }
    if (selectedClient.value === 'opencode') {
        return `{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "corex": {
      "type": "http",
      "url": "${info.url}",
      "headers": { "Authorization": "Bearer ${token}" },
      "enabled": true
    }
  }
}`
    }
    return `{
  "mcpServers": {
    "corex": {
      "type": "http",
      "url": "${info.url}",
      "headers": { "Authorization": "Bearer ${token}" }
    }
  }
}`
}

/** 页面只渲染遮罩后的配置，真实令牌不进入预览。 */
const configPreview = computed(() => buildConfig('<复制时自动填入访问令牌>'))

/** 用户主动复制时生成含完整令牌的配置。 */
async function copyConfig(): Promise<void> {
    if (mcpInfo.value) await copyText(buildConfig(mcpInfo.value.token))
}
</script>

<style scoped>
/* 接入状态和连接信息分成两行，窄屏下操作入口自动换行。 */
.mcp-item {
    display: flex;
    flex-direction: column;
    gap: 14px;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    padding: 16px 18px;
}

.mcp-service-row,
.mcp-connection-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
}

.mcp-connection-row {
    padding-top: 14px;
    border-top: 1px solid var(--line);
}

.mcp-switch-control {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 5px;
    flex-shrink: 0;
}

.save-status {
    font-size: 11px;
    line-height: 1.5;
    color: var(--ink-faint);
}

.save-status:empty {
    display: none;
}

.save-status.saved {
    color: var(--success);
}

.save-status.error,
.config-error {
    color: var(--danger);
}

.mcp-info {
    min-width: 0;
    flex: 1;
}

.mcp-name-row {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 5px;
}

.mcp-name {
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
}

.mcp-address {
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--ink-soft);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.mcp-meta {
    margin: 4px 0 0;
    font-size: 12px;
    line-height: 1.6;
    color: var(--ink-faint);
}

.mcp-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
}

/* ---------- MCP 功能清单弹窗 ---------- */
.mcp-intro {
    margin: 0 0 12px;
    font-size: 12px;
    color: var(--ink-soft);
}

.protocol-details > summary {
    color: var(--ink-soft);
    font-size: 12px;
    cursor: pointer;
}

.protocol-details .mcp-hint {
    margin-top: 10px;
}

.mcp-cap-list {
    display: flex;
    flex-direction: column;
    gap: 14px;
    max-height: 60vh;
    overflow-y: auto;
}

.mcp-cap-domain {
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.mcp-cap-name {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
    color: var(--ink);
}

.mcp-cap-tools {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
}

.mcp-cap-tool {
    display: flex;
    align-items: baseline;
    gap: 10px;
    min-width: 0;
}

.mcp-cap-code {
    flex-shrink: 0;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--accent-deep);
    background: var(--accent-pale);
    border-radius: var(--radius-sm);
    padding: 2px 7px;
}

.mcp-cap-desc {
    font-size: 12px;
    color: var(--ink-soft);
}

/* ---------- MCP 接入配置弹窗 ---------- */
.mcp-config {
    display: flex;
    flex-direction: column;
    gap: 12px;
}

.mcp-row {
    display: flex;
    align-items: center;
    gap: 10px;
}

.mcp-label {
    flex-shrink: 0;
    font-size: 12px;
    color: var(--ink-soft);
    width: 64px;
}

.mcp-value-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    flex: 1;
}

.mcp-code-inline {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    background: var(--soft);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    padding: 5px 8px;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink);
}

.mcp-token {
    color: var(--accent-deep);
}

.mcp-client {
    background: var(--soft);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    padding: 10px 12px;
}

.mcp-client-head {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
}

.mcp-client-name {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink);
}

.mcp-client-file {
    flex: 1;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-faint);
}

.mcp-code {
    margin: 0;
    overflow-x: auto;
    background: var(--board);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    padding: 10px 12px;
    font-family: var(--font-mono);
    font-size: 11px;
    line-height: 1.6;
    color: var(--ink);
    white-space: pre;
}

.mcp-hint {
    margin: 0;
    font-size: 12px;
    line-height: 1.7;
    color: var(--ink-soft);
}

.mcp-client-select {
    width: 240px;
    max-width: 100%;
}

.mcp-offline-note {
    margin: 0;
    padding: 8px 10px;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--soft);
    color: var(--ink-soft);
    font-size: 12px;
    line-height: 1.6;
}

.config-error {
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: 12px;
}

@media (max-width: 640px) {
    .mcp-service-row,
    .mcp-connection-row,
    .mcp-name-row,
    .mcp-client-head,
    .mcp-cap-tool {
        flex-wrap: wrap;
    }

    .mcp-service-row > .mcp-info {
        flex-basis: 70%;
    }

    .mcp-connection-row > .mcp-info {
        flex-basis: 100%;
    }

    .mcp-cap-code {
        max-width: 100%;
        overflow-wrap: anywhere;
        flex-shrink: 1;
    }

    .mcp-value-row {
        flex-wrap: wrap;
    }

    .mcp-value-row > .mcp-code-inline {
        flex-basis: 100%;
    }
}
</style>
