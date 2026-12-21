<template>
    <div class="view-inner settings-page">
        <PageHeader
            kicker="SETTINGS"
            title="设置"
            sub="调整日常偏好，管理 AI 能力与外部接入"
            icon="settings"
        />
        <div class="settings-layout">
            <nav class="settings-sidebar" aria-label="设置分类">
                <section
                    v-for="group in navigationGroups"
                    :key="group.label"
                    class="navigation-group"
                >
                    <h2>{{ group.label }}</h2>
                    <button
                        v-for="tab in group.tabs"
                        :key="tab.key"
                        class="navigation-item"
                        :disabled="autoSaving"
                        :class="{ 'is-active': activeTab === tab.key }"
                        :aria-current="activeTab === tab.key ? 'page' : undefined"
                        @click="activeTab = tab.key"
                    >
                        <component :is="tab.icon" />
                        <span>{{ tab.label }}</span>
                        <span
                            v-if="tab.key === 'kb' && retrievalDirty"
                            class="unsaved-dot"
                            aria-label="有未保存修改"
                        ></span>
                    </button>
                </section>
                <p class="sidebar-note">普通选项自动保存<br />高级参数需手动保存</p>
            </nav>

            <main class="settings-content">
                <header class="section-heading">
                    <div>
                        <h2>{{ currentTab.label }}</h2>
                        <p>{{ currentTab.description }}</p>
                    </div>
                    <span
                        v-if="activeTab !== 'shortcuts'"
                        class="save-status"
                        :class="{ 'is-error': autoSaveState === 'error' }"
                        role="status"
                        aria-live="polite"
                        >{{ autoSaveMessage }}</span
                    >
                </header>
                <ShortcutSettings v-if="activeTab === 'shortcuts'" />
                <div v-else-if="!settings" class="loading-state">
                    {{ loadError ? '设置加载失败，请重试。' : '正在读取设置…' }}
                    <button v-if="loadError" class="btn ghost" @click="load">重新加载</button>
                </div>
                <template v-else>
                    <section v-if="activeTab === 'general'" class="settings-section">
                        <div class="setting-row">
                            <div class="row-copy">
                                <h3>开机自启</h3>
                                <p>
                                    {{
                                        settings.openAtLoginSupported
                                            ? '登录电脑后自动启动 CoreX。'
                                            : '开机自启仅支持 Windows 和 macOS 安装版。'
                                    }}
                                </p>
                            </div>
                            <button
                                class="switch"
                                role="switch"
                                aria-label="开机自启"
                                :aria-checked="settings.openAtLogin"
                                :class="{ 'is-on': settings.openAtLogin }"
                                :disabled="autoSaving || !settings.openAtLoginSupported"
                                @click="toggleOpenAtLogin"
                            >
                                <span class="switch-knob"></span>
                            </button>
                        </div>
                        <div class="setting-row">
                            <div class="row-copy">
                                <h3>界面动效</h3>
                                <p>
                                    弹窗从点击位置以 macOS
                                    神灯（漏斗）特效展开与收回；关闭后直接切换。
                                </p>
                            </div>
                            <button
                                class="switch"
                                role="switch"
                                aria-label="界面动效"
                                :aria-checked="settings.motionEnabled"
                                :class="{ 'is-on': settings.motionEnabled }"
                                :disabled="autoSaving"
                                @click="toggleMotionEnabled"
                            >
                                <span class="switch-knob"></span>
                            </button>
                        </div>
                    </section>
                    <section v-if="activeTab === 'appearance'" class="settings-section">
                        <div class="setting-row">
                            <div class="row-copy">
                                <h3>主题</h3>
                                <p>选择亮色、暗色，或跟随系统自动切换。</p>
                            </div>
                            <div
                                class="theme-segment"
                                data-segmented
                                role="radiogroup"
                                aria-label="主题模式"
                            >
                                <button
                                    v-for="option in themeOptions"
                                    :key="option.value"
                                    role="radio"
                                    :aria-checked="themeMode === option.value"
                                    :class="{ 'is-active': themeMode === option.value }"
                                    @click="changeTheme(option.value)"
                                >
                                    <component :is="option.icon" />{{ option.label }}
                                </button>
                            </div>
                        </div>
                        <div class="setting-row">
                            <div class="row-copy">
                                <h3>界面字体</h3>
                                <p>
                                    当前：{{
                                        settings.fontFamily || '默认（Maple Mono CN）'
                                    }}。文件编辑器使用固定等宽字体。
                                </p>
                            </div>
                            <button
                                class="btn ghost"
                                :disabled="autoSaving"
                                @click="fontPickerOpen = true"
                            >
                                更改字体
                            </button>
                        </div>
                    </section>

                    <template v-if="activeTab === 'files'">
                        <section class="settings-section directory-section">
                            <h3>文件管理根目录</h3>
                            <p class="section-description">文件页与插件共用的工作目录。</p>
                            <div class="path-box">
                                <span class="path-value" :title="settings.fileRoot">{{
                                    settings.fileRoot
                                }}</span
                                ><span v-if="isDefault" class="badge">默认</span>
                            </div>
                            <div class="card-actions">
                                <button
                                    class="btn primary"
                                    :disabled="autoSaving"
                                    @click="chooseRoot"
                                >
                                    更改目录
                                </button>
                                <button
                                    class="btn ghost"
                                    :disabled="isDefault || autoSaving"
                                    @click="resetRoot"
                                >
                                    恢复默认
                                </button>
                                <button class="btn ghost" @click="openRootInExplorer">
                                    打开目录
                                </button>
                            </div>
                        </section>
                        <section class="settings-section">
                            <div class="setting-row">
                                <div class="row-copy">
                                    <h3>显示隐藏文件</h3>
                                    <p>在目录树和搜索中显示 .git、.env 等隐藏条目。</p>
                                </div>
                                <button
                                    class="switch"
                                    role="switch"
                                    aria-label="显示隐藏文件"
                                    :aria-checked="settings.showHiddenFiles"
                                    :class="{ 'is-on': settings.showHiddenFiles }"
                                    :disabled="autoSaving"
                                    @click="toggleShowHiddenFiles"
                                >
                                    <span class="switch-knob"></span>
                                </button>
                            </div>
                            <div class="setting-row">
                                <div class="row-copy">
                                    <h3>自动保存文件</h3>
                                    <p>
                                        每 5 分钟或窗口失焦时保存已修改文件，临时文件需手动另存为。
                                    </p>
                                </div>
                                <button
                                    class="switch"
                                    role="switch"
                                    aria-label="自动保存文件"
                                    :aria-checked="settings.autoSave"
                                    :class="{ 'is-on': settings.autoSave }"
                                    :disabled="autoSaving"
                                    @click="toggleAutoSave"
                                >
                                    <span class="switch-knob"></span>
                                </button>
                            </div>
                            <div class="setting-row">
                                <div class="row-copy">
                                    <h3>文件标签多行显示</h3>
                                    <p>开启后标签自动换行；关闭后保持单行，可横向滚动。</p>
                                </div>
                                <button
                                    class="switch"
                                    role="switch"
                                    aria-label="文件标签多行显示"
                                    :aria-checked="settings.wrapFileTabs !== false"
                                    :class="{ 'is-on': settings.wrapFileTabs !== false }"
                                    :disabled="autoSaving"
                                    @click="toggleWrapFileTabs"
                                >
                                    <span class="switch-knob"></span>
                                </button>
                            </div>
                            <div class="setting-row">
                                <div class="row-copy">
                                    <h3>编辑器字号</h3>
                                    <p>仅调整文件编辑器显示，立即生效。</p>
                                </div>
                                <AppSelect
                                    class="size-select"
                                    :model-value="settings.editorFontSize"
                                    :options="fontSizeOptions"
                                    aria-label="编辑器字号"
                                    :disabled="autoSaving"
                                    @update:model-value="changeEditorFontSize"
                                />
                            </div>
                        </section>
                        <section class="settings-section" aria-label="自动配对">
                            <div class="setting-row" v-for="pair in pairOptions" :key="pair.key">
                                <div class="row-copy">
                                    <h3>{{ pair.label }}</h3>
                                    <p>{{ pair.description }}</p>
                                </div>
                                <button
                                    class="switch"
                                    role="switch"
                                    :aria-label="pair.label"
                                    :aria-checked="editorPairs[pair.key]"
                                    :class="{ 'is-on': editorPairs[pair.key] }"
                                    :disabled="autoSaving"
                                    @click="toggleEditorPair(pair.key)"
                                >
                                    <span class="switch-knob"></span>
                                </button>
                            </div>
                        </section>
                        <section class="settings-section">
                            <div class="setting-row">
                                <div class="row-copy">
                                    <h3>文件版本控制</h3>
                                    <p>
                                        使用 Git 记录文件快照、查看历史和回退版本。{{
                                            vcStatusText
                                        }}
                                    </p>
                                </div>
                                <button
                                    class="switch"
                                    role="switch"
                                    aria-label="文件版本控制"
                                    :aria-checked="settings.versionControl"
                                    :class="{ 'is-on': settings.versionControl }"
                                    :disabled="autoSaving"
                                    @click="toggleVersionControl"
                                >
                                    <span class="switch-knob"></span>
                                </button>
                            </div>
                            <p class="danger-note">
                                开启需要安装 Git；关闭会删除当前根目录的全部版本记录，文件内容保留。
                            </p>
                        </section>
                    </template>

                    <template v-if="activeTab === 'kb'">
                        <section class="settings-section">
                            <div class="setting-row">
                                <div class="row-copy">
                                    <h3>自动维护知识库</h3>
                                    <p>
                                        约
                                        {{ KB_MAINTAIN_INTERVAL_MIN }}
                                        分钟合并处理文档变更，自动转换并建立索引；仍可手动操作。
                                    </p>
                                </div>
                                <button
                                    class="switch"
                                    role="switch"
                                    aria-label="自动维护知识库"
                                    :aria-checked="settings.kbAutoMaintain"
                                    :class="{ 'is-on': settings.kbAutoMaintain }"
                                    :disabled="autoSaving"
                                    @click="toggleKbAutoMaintain"
                                >
                                    <span class="switch-knob"></span>
                                </button>
                            </div>
                            <div class="setting-row">
                                <div class="row-copy">
                                    <h3>智能检索</h3>
                                    <p>
                                        用本地模型优化查询和搜索排序，首次使用时加载，可能占用约 2GB
                                        内存。
                                    </p>
                                    <span class="row-detail"
                                        >{{ modelStatusText }} · 关闭后仍可使用基础检索</span
                                    >
                                </div>
                                <button
                                    class="switch"
                                    role="switch"
                                    aria-label="智能检索"
                                    :aria-checked="settings.kbRetrievalConfig.smartRetrievalEnabled"
                                    :class="{
                                        'is-on': settings.kbRetrievalConfig.smartRetrievalEnabled
                                    }"
                                    :disabled="autoSaving"
                                    @click="toggleSmartRetrieval"
                                >
                                    <span class="switch-knob"></span>
                                </button>
                            </div>
                            <div class="setting-row">
                                <div class="row-copy">
                                    <h3>检索模型</h3>
                                    <p>查看安装状态、导入模型，以及调整空闲内存释放时间。</p>
                                </div>
                                <button class="btn ghost" @click="activeTab = 'laya'">
                                    管理本地模型
                                </button>
                            </div>
                        </section>
                        <section class="settings-section advanced-section">
                            <button
                                class="advanced-toggle"
                                :aria-expanded="advancedOpen"
                                aria-controls="retrieval-advanced"
                                @click="advancedOpen = !advancedOpen"
                            >
                                <span
                                    ><strong>高级检索设置</strong
                                    ><small>查询改写、召回排序、文档分块与缓存</small></span
                                ><span class="advanced-action">{{
                                    advancedOpen ? '收起' : '展开'
                                }}</span>
                            </button>
                            <div
                                v-if="advancedOpen && retrievalForm"
                                id="retrieval-advanced"
                                class="advanced-body"
                            >
                                <RetrievalSettings
                                    v-model="retrievalForm"
                                    :disabled="autoSaving || savingRetrieval"
                                    @reset="resetRetrievalConfig"
                                />
                            </div>
                        </section>
                    </template>

                    <template v-if="activeTab === 'memory'">
                        <section class="settings-section">
                            <div class="setting-row">
                                <div class="row-copy">
                                    <h3>启用 AI 记忆</h3>
                                    <p>
                                        让接入的 AI 工具共享跨会话经验。关闭后停用记忆管理与 MCP
                                        记忆工具。
                                    </p>
                                </div>
                                <button
                                    class="switch"
                                    role="switch"
                                    aria-label="启用 AI 记忆"
                                    :aria-checked="settings.aiMemoryEnabled"
                                    :class="{ 'is-on': settings.aiMemoryEnabled }"
                                    :disabled="autoSaving"
                                    @click="toggleMemoryEnabled"
                                >
                                    <span class="switch-knob"></span>
                                </button>
                            </div>
                            <div class="setting-row">
                                <div class="row-copy">
                                    <h3>自动维护记忆</h3>
                                    <p>每 6 小时清理过期记忆、合并相似内容并检查知识库关联。</p>
                                </div>
                                <button
                                    class="switch"
                                    role="switch"
                                    aria-label="自动维护记忆"
                                    :aria-checked="settings.memoryAutoMaintain"
                                    :class="{ 'is-on': settings.memoryAutoMaintain }"
                                    :disabled="autoSaving || !settings.aiMemoryEnabled"
                                    @click="toggleMemoryMaintain"
                                >
                                    <span class="switch-knob"></span>
                                </button>
                            </div>
                        </section>
                        <details class="settings-section memory-advanced">
                            <summary>高级记忆设置</summary>
                            <div class="setting-row">
                                <div class="row-copy">
                                    <h3>相似记忆合并阈值</h3>
                                    <p>
                                        超过该相似度视为重复内容。范围
                                        0.5～0.99；离开输入框时自动保存。
                                    </p>
                                </div>
                                <input
                                    class="field number-input"
                                    type="number"
                                    step="0.01"
                                    min="0.5"
                                    max="0.99"
                                    aria-label="相似记忆合并阈值"
                                    :value="settings.memoryMergeThreshold"
                                    :disabled="autoSaving || !settings.aiMemoryEnabled"
                                    @change="saveMergeThreshold"
                                />
                            </div>
                        </details>
                    </template>

                    <template v-if="activeTab === 'laya'">
                        <ModelRuntimeList />
                        <section class="settings-section">
                            <div class="setting-row">
                                <div class="row-copy">
                                    <h3>知识库模型</h3>
                                    <p>嵌入模型内置；智能检索另外需要查询改写和排序模型。</p>
                                    <span class="row-detail">{{ modelStatusText }}</span>
                                </div>
                                <button class="btn ghost" @click="openModelManager">
                                    管理检索模型
                                </button>
                            </div>
                            <div class="setting-row">
                                <div class="row-copy">
                                    <h3>空闲后释放内存</h3>
                                    <p>
                                        知识库三个模型空闲后释放内存，文件保留；下次使用时重新加载。0
                                        表示常驻。
                                    </p>
                                </div>
                                <div class="number-control">
                                    <input
                                        v-model.number="kbIdleUnloadDraft"
                                        class="field number-input"
                                        type="number"
                                        min="0"
                                        max="1440"
                                        aria-label="知识库模型空闲分钟数"
                                        :disabled="autoSaving"
                                        @change="saveKbIdleUnload"
                                    /><span>分钟</span>
                                </div>
                            </div>
                        </section>
                        <section class="settings-section">
                            <div class="setting-row">
                                <div class="row-copy">
                                    <h3>让其他程序调用模型</h3>
                                    <p>向量生成、结果排序与 Laya 决策通过同一个本机服务接入。</p>
                                </div>
                                <button
                                    class="btn ghost"
                                    :disabled="autoSaving"
                                    @click="activeTab = 'model-api'"
                                >
                                    查看模型 API
                                </button>
                            </div>
                        </section>
                        <LayaModelTab @saving="childSaving = $event" />
                    </template>
                    <ModelApiTab
                        v-if="activeTab === 'model-api'"
                        @saving="childSaving = $event"
                        @manage-models="activeTab = 'laya'"
                    />
                    <McpServiceTab v-if="activeTab === 'mcp'" @saving="childSaving = $event" />
                    <BrowserToolTab v-if="activeTab === 'browser'" @saving="childSaving = $event" />
                    <section v-if="activeTab === 'data'" class="settings-section directory-section">
                        <h3>程序数据目录</h3>
                        <p class="section-description">
                            存放数据库、日志、插件与本地模型，和文件管理根目录用途不同。
                        </p>
                        <div class="path-box">
                            <span class="path-value" :title="settings.dataDir">{{
                                settings.dataDir
                            }}</span
                            ><span class="badge">只读</span>
                        </div>
                    </section>
                </template>

                <footer
                    v-if="retrievalDirty || (activeTab === 'kb' && advancedOpen)"
                    class="draft-bar"
                >
                    <div role="status" aria-live="polite">
                        <strong>{{
                            savingRetrieval
                                ? '正在保存…'
                                : retrievalDirty
                                  ? '知识库参数有未保存修改'
                                  : retrievalMessage || '参数已与保存值同步'
                        }}</strong
                        ><span>{{
                            retrievalError || '保存后下次检索生效；分块参数需要重新向量化。'
                        }}</span>
                    </div>
                    <div class="card-actions">
                        <button
                            class="btn ghost"
                            :disabled="!retrievalDirty || autoSaving || savingRetrieval"
                            @click="discardRetrieval"
                        >
                            撤销修改</button
                        ><button
                            class="btn primary"
                            :disabled="!retrievalDirty || autoSaving || savingRetrieval"
                            @click="saveRetrievalConfig"
                        >
                            保存更改
                        </button>
                    </div>
                </footer>
            </main>
        </div>
        <Modal v-if="confirmDisable" title="关闭文件版本控制" @close="confirmDisable = false"
            ><p class="modal-text">将删除当前文件根目录的全部版本记录，无法恢复。文件内容保留。</p>
            <template #footer
                ><button class="btn ghost" @click="confirmDisable = false">取消</button
                ><button class="btn danger" @click="confirmDisableVersionControl">
                    删除版本记录并关闭
                </button></template
            ></Modal
        >
        <Modal v-if="leaveOpen" title="知识库参数尚未保存" @close="finishLeave(false)"
            ><p class="modal-text">保存后离开，或放弃本次参数修改。留在此页可继续编辑。</p>
            <p v-if="retrievalError" class="danger-note">{{ retrievalError }}</p>
            <template #footer
                ><button class="btn ghost" :disabled="savingRetrieval" @click="finishLeave(false)">
                    继续编辑</button
                ><button class="btn ghost" :disabled="savingRetrieval" @click="discardAndLeave">
                    放弃修改</button
                ><button
                    class="btn primary"
                    :disabled="savingRetrieval || autoSaving"
                    @click="saveAndLeave"
                >
                    {{ savingRetrieval ? '保存中…' : '保存并离开' }}
                </button></template
            ></Modal
        >
        <FontPickerModal
            v-if="fontPickerOpen"
            :current="settings?.fontFamily ?? ''"
            @select="applyFontFamilySetting"
            @close="fontPickerOpen = false"
        />
        <ModelInstallModal
            v-if="modelInstallOpen"
            :enable-mode="modelEnableMode"
            @close="closeModelManager"
            @enable="enableSmartRetrievalAfterInstall"
        />
    </div>
</template>

<script setup lang="ts">
import { computed, onActivated, onDeactivated, onUnmounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import { KB_MAINTAIN_INTERVAL_MIN } from '@shared/constants'
import type { AppSettings, GitStatus, KbLocalModelsStatus, KbRetrievalConfig } from '@shared/types'
import PageHeader from '../components/PageHeader.vue'
import Modal from '../components/Modal.vue'
import AppSelect from '../components/AppSelect.vue'
import FontPickerModal from '../components/FontPickerModal.vue'
import ModelInstallModal from '../components/ModelInstallModal.vue'
import McpServiceTab from './settings/McpServiceTab.vue'
import LayaModelTab from './settings/LayaModelTab.vue'
import ModelApiTab from './settings/ModelApiTab.vue'
import ModelRuntimeList from './settings/ModelRuntimeList.vue'
import BrowserToolTab from './settings/BrowserToolTab.vue'
import RetrievalSettings from './settings/RetrievalSettings.vue'
import ShortcutSettings from './settings/ShortcutSettings.vue'
import {
    cloneRetrieval,
    hasRetrievalChanges,
    reconcileRetrievalDraft
} from './settings/retrieval-draft'
import { retrievalGroups } from './settings/retrieval-fields'
import {
    IconApplication,
    IconBookSearch,
    IconBrain,
    IconDatabaseSearch,
    IconFolderOpen,
    IconFormatFont,
    IconKeyboard,
    IconLink,
    IconSettings,
    IconWeb,
    MoonIcon,
    SunIcon
} from '../components/icons'
import { setThemeMode, themeMode, type ThemeMode } from '../utils/theme'
import { desktopApi } from '../api'
import { callApi } from '../utils/api-call'
import { applyEditorFontSize } from '../utils/editor-font-size'
import { applyEditorPairs, editorPairs } from '../utils/editor-pairs'
import { applyFontFamily } from '../utils/font-family'
import { applyMotionEnabled } from '../utils/motion'

const route = useRoute()
const router = useRouter()
const tabs = [
    {
        key: 'general',
        label: '通用',
        icon: IconSettings,
        description: '设置应用的启动行为。'
    },
    {
        key: 'appearance',
        label: '外观',
        icon: IconFormatFont,
        description: '调整界面配色和文字显示。'
    },
    {
        key: 'files',
        label: '文件与编辑器',
        icon: IconFolderOpen,
        description: '管理工作目录、编辑习惯和文件版本。'
    },
    {
        key: 'shortcuts',
        label: '快捷键',
        icon: IconKeyboard,
        description: '点击键帽修改绑定，变更自动保存并立即生效。'
    },
    { key: 'kb', label: '知识库', icon: IconBookSearch, description: '设置文档维护和搜索方式。' },
    {
        key: 'memory',
        label: 'AI 记忆',
        icon: IconBrain,
        description: '管理跨会话记忆的启用与维护规则。'
    },
    {
        key: 'laya',
        label: '本地模型',
        icon: IconSettings,
        description: '统一管理检索模型与 Laya 决策模型。'
    },
    {
        key: 'mcp',
        label: 'AI 工具接入',
        icon: IconLink,
        description: '通过 MCP 让外部 AI 工具使用 CoreX 的能力。'
    },
    {
        key: 'browser',
        label: '受控浏览器',
        icon: IconWeb,
        description: '设置 AI 工具操作的独立浏览器。'
    },
    {
        key: 'model-api',
        label: '模型 API',
        icon: IconLink,
        description: '让其他程序调用本机向量、排序与决策模型。'
    },
    {
        key: 'data',
        label: '程序数据',
        icon: IconDatabaseSearch,
        description: '查看应用运行数据的存放位置。'
    }
] as const

type SettingsTabKey = (typeof tabs)[number]['key']
/** 按使用目的归类，避免新增入口时依赖数组位置。 */
const navigationGroups = [
    { label: '日常偏好', keys: ['general', 'appearance', 'files', 'shortcuts'] },
    { label: '知识与 AI', keys: ['kb', 'memory', 'mcp'] },
    { label: '高级能力', keys: ['laya', 'model-api', 'browser', 'data'] }
].map((group) => ({
    label: group.label,
    tabs: group.keys.map((key) => tabs.find((tab) => tab.key === key)!)
}))
const activeTab = ref<SettingsTabKey>('general')
const currentTab = computed(() => tabs.find((tab) => tab.key === activeTab.value) ?? tabs[0])
const themeOptions: { value: ThemeMode; label: string; icon: unknown }[] = [
    { value: 'light', label: '亮色', icon: SunIcon },
    { value: 'dark', label: '暗色', icon: MoonIcon },
    { value: 'system', label: '跟随系统', icon: IconApplication }
]
const fontSizeOptions = [10, 11, 12, 13, 14, 15, 16, 18, 20, 22].map((size) => ({
    label: `${size}px`,
    value: size
}))
const pairOptions = [
    { key: 'brackets', label: '括号', description: '输入圆括号、方括号或花括号时补上另一半。' },
    { key: 'quotes', label: '引号', description: '输入双引号、单引号或反引号时补上另一半。' },
    {
        key: 'chinese',
        label: '中文括号和引号',
        description: '在 Markdown 中输入中文括号或引号时补上另一半。'
    }
] as const
const settings = ref<AppSettings | null>(null)
const gitStatus = ref<GitStatus | null>(null)
const models = ref<KbLocalModelsStatus | null>(null)
const modelInstallOpen = ref(false)
const modelEnableMode = ref(false)
const fontPickerOpen = ref(false)
const confirmDisable = ref(false)
const loadError = ref(false)
const advancedOpen = ref(false)
const retrievalForm = ref<KbRetrievalConfig | null>(null)
const savedRetrieval = ref<KbRetrievalConfig | null>(null)
const kbIdleUnloadDraft = ref(10)
const savingRetrieval = ref(false)
const retrievalError = ref('')
const retrievalMessage = ref('')
const retrievalDirty = computed(() =>
    hasRetrievalChanges(retrievalForm.value, savedRetrieval.value)
)
const isDefault = computed(() => settings.value?.fileRoot === settings.value?.defaultFileRoot)
const modelStatusText = computed(() =>
    !models.value
        ? '模型状态读取中'
        : models.value.bothReady
          ? '改写与排序模型均已就绪'
          : '智能检索模型未全部安装'
)
const vcStatusText = computed(() =>
    gitStatus.value?.initialized
        ? `已记录 ${gitStatus.value.commitCount} 个版本${gitStatus.value.dirty ? '，有未提交更改' : ''}。`
        : ''
)
const autoSaveState = ref<'idle' | 'saving' | 'saved' | 'error'>('idle')
const autoSaveMessage = ref('普通选项自动保存')
const childSaving = ref(false)
const autoSaving = computed(
    () => autoSaveState.value === 'saving' || savingRetrieval.value || childSaving.value
)

const DEFAULT_RETRIEVAL_CONFIG: KbRetrievalConfig = {
    rewriteTriggerLen: 10,
    rewriteOralThreshold: 25,
    rewriteSimilarityMin: 0.55,
    vectorSimilarityMin: 0.5,
    rrfK: 60,
    rrfTopN: 50,
    halfLifeDays: 30,
    weights: { model: 0.7, time: 0.2, click: 0.1 },
    clickCap: 0.8,
    rerankCandidates: 20,
    rerankTimeoutMs: 8000,
    relBand: 0.05,
    bandCap: 0.15,
    smartRetrievalEnabled: true,
    rewriteTimeoutMs: 3000,
    chunkSize: 400,
    chunkOverlap: 80,
    parentMaxLen: 4000,
    keywordQualityGate: 2,
    keywordBM25Quantile: 0.25,
    fuseWeights: { vector: 1.0, keyword: 0.85 },
    rewriteLazyThreshold: 10,
    timeFloor: 0.25,
    clickHalfLifeDays: 90,
    dwellPositiveMs: 10000,
    semanticCacheThreshold: 0.95,
    semanticCacheMax: 200,
    kwQueryStyle: 'both',
    cache: { ttlSeconds: 900, maxEntries: 2000 }
}

/** 同步服务端快照；普通选项保存与页面重新激活都不能覆盖参数草稿。 */
function acceptSettings(next: AppSettings, preserveDraft = true): void {
    retrievalForm.value = preserveDraft
        ? reconcileRetrievalDraft(retrievalForm.value, savedRetrieval.value, next.kbRetrievalConfig)
        : cloneRetrieval(next.kbRetrievalConfig)
    savedRetrieval.value = cloneRetrieval(next.kbRetrievalConfig)
    settings.value = next
    applyEditorPairs(next.editorPairs)
    kbIdleUnloadDraft.value = next.kbIdleUnloadMin
}

/** 普通设置统一串行保存，失败保留原值并显示状态。 */
async function saveSetting(
    request: () => Promise<AppSettings>,
    message = '已保存，立即生效'
): Promise<boolean> {
    if (autoSaving.value) return false
    autoSaveState.value = 'saving'
    autoSaveMessage.value = '正在保存…'
    const updated = await callApi(request, '保存设置失败')
    if (!updated) {
        autoSaveState.value = 'error'
        autoSaveMessage.value = '保存失败，原设置保留，请重试'
        return false
    }
    acceptSettings(updated)
    autoSaveState.value = 'saved'
    autoSaveMessage.value = message
    return true
}

/** 加载设置，刷新过程中保留尚未保存的检索参数。 */
async function load(): Promise<void> {
    loadError.value = false
    const data = await callApi(() => desktopApi.settings.get(), '读取设置失败')
    if (data) acceptSettings(data)
    else loadError.value = true
    await Promise.all([loadGitStatus(), loadModels()])
}
async function loadModels(): Promise<void> {
    models.value =
        (await callApi(() => desktopApi.settings.kbModelStatus(), '读取模型状态失败')) ?? null
}
async function loadGitStatus(): Promise<void> {
    gitStatus.value = settings.value?.versionControl
        ? ((await callApi(() => desktopApi.git.status(), '读取版本状态失败')) ?? null)
        : null
}

/** 高级参数先本地校验，再由后端完整校验并提交。 */
async function saveRetrievalConfig(): Promise<boolean> {
    if (!retrievalForm.value || autoSaving.value) return false
    const draft = cloneRetrieval(retrievalForm.value)
    for (const group of retrievalGroups) {
        for (const field of group.items) {
            const [key, child] = field.path.split('.')
            const raw = draft[key as keyof KbRetrievalConfig]
            const value = child ? (raw as unknown as Record<string, number>)[child] : raw
            if (
                typeof value !== 'number' ||
                !Number.isFinite(value) ||
                value < field.min ||
                value > field.max
            ) {
                retrievalError.value = `${field.label}：请输入 ${field.min}～${field.max} 之间的数字。`
                return false
            }
        }
    }
    const { model, time, click } = draft.weights
    if (Math.abs(model + time + click - 1) > 0.000001) {
        retrievalError.value = '相关度、时间和点击权重合计必须为 1。'
        return false
    }
    savingRetrieval.value = true
    retrievalError.value = ''
    const updated = await callApi(
        () => desktopApi.settings.setKbRetrievalConfig(draft),
        '保存检索参数失败'
    )
    savingRetrieval.value = false
    if (!updated) {
        retrievalError.value = '保存失败，修改已保留，请检查参数后重试。'
        return false
    }
    acceptSettings(updated, false)
    retrievalMessage.value = '更改已保存'
    return true
}

/** 推荐值只写入草稿，点击保存才生效，保持即时开关状态。 */
function resetRetrievalConfig(): void {
    retrievalForm.value = cloneRetrieval({
        ...DEFAULT_RETRIEVAL_CONFIG,
        smartRetrievalEnabled: settings.value?.kbRetrievalConfig.smartRetrievalEnabled ?? false
    })
    retrievalError.value = ''
    retrievalMessage.value = ''
}
function discardRetrieval(): void {
    if (savedRetrieval.value) retrievalForm.value = cloneRetrieval(savedRetrieval.value)
    retrievalError.value = ''
    retrievalMessage.value = '已撤销修改'
}
async function saveKbIdleUnload(): Promise<void> {
    const current = settings.value?.kbIdleUnloadMin ?? 10
    const raw = kbIdleUnloadDraft.value
    if (
        typeof raw !== 'number' ||
        !Number.isFinite(raw) ||
        raw < 0 ||
        raw > 1440 ||
        !Number.isInteger(raw)
    ) {
        kbIdleUnloadDraft.value = current
        autoSaveState.value = 'error'
        autoSaveMessage.value = '请输入 0～1440 之间的整数分钟'
        return
    }
    if (!(await saveSetting(() => desktopApi.settings.setKbIdleUnload(raw), '内存释放时间已保存')))
        kbIdleUnloadDraft.value = current
}
function changeTheme(mode: ThemeMode): void {
    try {
        setThemeMode(mode)
        autoSaveState.value = 'saved'
        autoSaveMessage.value = '主题已保存，立即生效'
    } catch {
        autoSaveState.value = 'error'
        autoSaveMessage.value = '主题保存失败，请重试'
    }
}
async function chooseRoot(): Promise<void> {
    const dir = await callApi(() => desktopApi.settings.chooseDir(), '选择目录失败')
    if (dir)
        await saveSetting(() => desktopApi.settings.setFileRoot(dir), '工作目录已保存，立即生效')
}
async function resetRoot(): Promise<void> {
    await saveSetting(() => desktopApi.settings.resetFileRoot())
}
async function openRootInExplorer(): Promise<void> {
    if (settings.value)
        await callApi(() => desktopApi.file.open(settings.value!.fileRoot), '打开目录失败')
}
function toggleVersionControl(): void {
    if (settings.value?.versionControl) confirmDisable.value = true
    else void setVersionControl(true)
}
async function setVersionControl(enabled: boolean): Promise<void> {
    if (await saveSetting(() => desktopApi.settings.setVersionControl(enabled)))
        await loadGitStatus()
}
async function confirmDisableVersionControl(): Promise<void> {
    confirmDisable.value = false
    await setVersionControl(false)
}

/**
 * 切换系统开机自启，保存成功后同步系统返回的实际状态。
 * @returns 保存操作完成
 * @author xiangwei
 */
async function toggleOpenAtLogin(): Promise<void> {
    if (settings.value?.openAtLoginSupported)
        await saveSetting(() => desktopApi.settings.setOpenAtLogin(!settings.value!.openAtLogin))
}

async function toggleShowHiddenFiles(): Promise<void> {
    if (settings.value)
        await saveSetting(() =>
            desktopApi.settings.setShowHiddenFiles(!settings.value!.showHiddenFiles)
        )
}
async function toggleAutoSave(): Promise<void> {
    if (settings.value)
        await saveSetting(() => desktopApi.settings.setAutoSave(!settings.value!.autoSave))
}

/** 随其他文件设置一起持久化标签栏布局。 */
async function toggleWrapFileTabs(): Promise<void> {
    if (!settings.value) return
    const enabled = settings.value.wrapFileTabs === false
    await saveSetting(() => desktopApi.settings.setWrapFileTabs(enabled))
}

/** 保存对应的配对开关，成功后同步到已打开的编辑器。 */
async function toggleEditorPair(key: keyof AppSettings['editorPairs']): Promise<void> {
    const current = editorPairs.value
    await saveSetting(() =>
        desktopApi.settings.setEditorPairs({ ...current, [key]: !current[key] })
    )
}

/**
 * 切换界面动效开关，保存成功后立即应用到根元素（弹窗动效随之启停）。
 * @author xiangwei
 */
async function toggleMotionEnabled(): Promise<void> {
    if (!settings.value) return
    const enabled = !settings.value.motionEnabled
    if (await saveSetting(() => desktopApi.settings.setMotionEnabled(enabled)))
        applyMotionEnabled(enabled)
}
async function toggleKbAutoMaintain(): Promise<void> {
    if (settings.value)
        await saveSetting(() =>
            desktopApi.settings.setKbAutoMaintain(!settings.value!.kbAutoMaintain)
        )
}
async function toggleMemoryEnabled(): Promise<void> {
    if (settings.value)
        await saveSetting(() =>
            desktopApi.settings.setMemorySettings({ enabled: !settings.value!.aiMemoryEnabled })
        )
}
async function toggleMemoryMaintain(): Promise<void> {
    if (settings.value)
        await saveSetting(() =>
            desktopApi.settings.setMemorySettings({
                autoMaintain: !settings.value!.memoryAutoMaintain
            })
        )
}
async function saveMergeThreshold(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement
    const value = input.value.trim() ? Number(input.value) : NaN
    if (!Number.isFinite(value) || value < 0.5 || value > 0.99) {
        autoSaveState.value = 'error'
        autoSaveMessage.value = '合并阈值必须在 0.5～0.99 之间'
    } else await saveSetting(() => desktopApi.settings.setMemorySettings({ mergeThreshold: value }))
    input.value = String(settings.value?.memoryMergeThreshold ?? 0.9)
}
async function changeEditorFontSize(next: string | number): Promise<void> {
    const size = Number(next)
    if (await saveSetting(() => desktopApi.settings.setEditorFontSize(size)))
        applyEditorFontSize(size)
}
async function applyFontFamilySetting(family: string): Promise<void> {
    if (await saveSetting(() => desktopApi.settings.setFontFamily(family))) {
        applyFontFamily(family)
        fontPickerOpen.value = false
    }
}
function openModelManager(): void {
    modelEnableMode.value = false
    modelInstallOpen.value = true
}
async function closeModelManager(): Promise<void> {
    modelInstallOpen.value = false
    await load()
}
async function toggleSmartRetrieval(): Promise<void> {
    if (!settings.value) return
    if (!settings.value.kbRetrievalConfig.smartRetrievalEnabled) {
        modelEnableMode.value = true
        modelInstallOpen.value = true
    } else
        await saveSetting(
            () => desktopApi.settings.setSmartRetrieval(false),
            '智能检索已关闭，下次检索使用基础排序'
        )
}
async function enableSmartRetrievalAfterInstall(): Promise<void> {
    if (
        await saveSetting(
            () => desktopApi.settings.setSmartRetrieval(true),
            '智能检索已开启，下次检索加载模型'
        )
    ) {
        modelInstallOpen.value = false
        await loadModels()
    }
}

/** 离开设置页先处理未保存草稿，导航取消时保留编辑现场。 */
const leaveOpen = ref(false)
let resolveLeave: ((allowed: boolean) => void) | null = null
function finishLeave(allowed: boolean): void {
    leaveOpen.value = false
    resolveLeave?.(allowed)
    resolveLeave = null
}
function discardAndLeave(): void {
    discardRetrieval()
    finishLeave(true)
}
async function saveAndLeave(): Promise<void> {
    if (await saveRetrievalConfig()) finishLeave(true)
}
onBeforeRouteLeave(() => {
    if (autoSaving.value) return false
    if (!retrievalDirty.value) return true
    if (resolveLeave) finishLeave(false)
    leaveOpen.value = true
    return new Promise<boolean>((resolve) => {
        resolveLeave = resolve
    })
})
function protectUnload(event: BeforeUnloadEvent): void {
    if (!retrievalDirty.value && !autoSaving.value) return
    event.preventDefault()
    event.returnValue = ''
}
function applyRouteTab(): void {
    const tab = route.query.tab
    if (typeof tab === 'string' && tabs.some((item) => item.key === tab))
        activeTab.value = tab as SettingsTabKey
    if (route.query.tab !== undefined) void router.replace({ path: route.path, query: {} })
}
watch(() => route.query.tab, applyRouteTab)
watch(
    retrievalForm,
    () => {
        retrievalError.value = ''
        retrievalMessage.value = ''
    },
    { deep: true, flush: 'sync' }
)
watch(activeTab, () => {
    if (!autoSaving.value) {
        autoSaveState.value = 'idle'
        autoSaveMessage.value = '普通选项自动保存'
    }
})
onActivated(() => {
    void load()
    applyRouteTab()
    window.addEventListener('beforeunload', protectUnload)
})
onDeactivated(() => {
    window.removeEventListener('beforeunload', protectUnload)
})
onUnmounted(() => {
    window.removeEventListener('beforeunload', protectUnload)
    finishLeave(false)
})
</script>

<style scoped>
.settings-page {
    min-width: 0;
}
.settings-layout {
    display: grid;
    grid-template-columns: 188px minmax(0, 1fr);
    gap: 32px;
    align-items: start;
}
.settings-sidebar {
    position: sticky;
    top: 0;
    padding-right: 18px;
    border-right: 1px solid var(--line);
}
.navigation-group {
    margin-bottom: 22px;
}
.navigation-group h2 {
    margin: 0 0 8px 12px;
    color: var(--ink-faint);
    font-size: 11px;
    font-weight: 500;
}
.navigation-item {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 11px 12px;
    margin: 3px 0;
    background: transparent;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    color: var(--ink-soft);
    font-size: 13px;
    text-align: left;
    cursor: pointer;
}
.navigation-item svg {
    width: 17px;
    height: 17px;
    flex-shrink: 0;
}
.navigation-item:hover {
    background: var(--soft);
    color: var(--ink);
}
.navigation-item.is-active {
    color: var(--accent);
    background: var(--accent-pale);
    border-color: var(--line);
    font-weight: 600;
}
.unsaved-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--accent);
    margin-left: auto;
}
.sidebar-note {
    margin: 28px 12px 0;
    font-size: 11px;
    color: var(--ink-faint);
    line-height: 1.8;
}
.settings-content {
    container-type: inline-size;
    min-width: 0;
    width: 100%;
    max-width: 960px;
    padding-bottom: 24px;
}
.section-heading {
    display: flex;
    justify-content: space-between;
    align-items: start;
    gap: 18px;
    margin-bottom: 22px;
}
.section-heading h2 {
    margin: 0 0 7px;
    font-size: 18px;
    font-weight: 600;
    color: var(--ink);
}
.section-heading p {
    margin: 0;
    font-size: 12px;
    color: var(--ink-soft);
    line-height: 1.7;
}
.save-status {
    max-width: 240px;
    text-align: right;
    color: var(--ink-faint);
    font-size: 11px;
    line-height: 1.7;
}
.save-status.is-error {
    color: var(--danger);
}
.settings-section {
    margin-bottom: 18px;
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--card);
    overflow: hidden;
}
.setting-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 24px;
    padding: 19px 22px;
}
.setting-row + .setting-row {
    border-top: 1px solid var(--line);
}
.row-copy {
    min-width: 0;
    flex: 1;
}
.row-copy h3,
.directory-section h3 {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
}
.row-copy p,
.section-description {
    margin: 6px 0 0;
    color: var(--ink-soft);
    font-size: 12px;
    line-height: 1.7;
}
.row-detail {
    display: block;
    margin-top: 7px;
    color: var(--ink-faint);
    font-size: 11px;
    line-height: 1.6;
}
.setting-row > .switch,
.setting-row > .btn {
    flex-shrink: 0;
}
.number-input {
    width: 86px;
    flex: none;
}
.number-control {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    color: var(--ink-soft);
}
.size-select {
    width: 110px;
    flex-shrink: 0;
}
.directory-section {
    padding: 22px;
}
.path-box {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
    margin: 16px 0;
    padding: 12px;
    border: 1px solid var(--line);
    background: var(--soft);
    border-radius: var(--radius-sm);
}
.path-value {
    flex: 1;
    overflow-wrap: anywhere;
    min-width: 0;
    font: 12px/1.7 var(--font-mono);
    color: var(--ink);
}
.card-actions {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
}
.theme-segment {
    display: flex;
    gap: 3px;
    padding: 3px;
    background: var(--soft);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    flex-shrink: 0;
}
.theme-segment button {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 7px 10px;
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--ink-soft);
    cursor: pointer;
    font-size: 12px;
}
.theme-segment button svg {
    width: 14px;
    height: 14px;
}
.theme-segment button.is-active {
    background: var(--card);
    color: var(--accent);
}
.danger-note {
    margin: 0;
    padding: 0 22px 18px;
    color: var(--danger);
    font-size: 11px;
    line-height: 1.7;
}
.advanced-toggle {
    padding: 20px 22px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 20px;
    width: 100%;
    border: 0;
    background: transparent;
    cursor: pointer;
    color: var(--ink);
    text-align: left;
}
.advanced-toggle strong {
    font-size: 13px;
    font-weight: 600;
}
.advanced-toggle small {
    display: block;
    margin-top: 6px;
    color: var(--ink-soft);
    font-size: 12px;
}
.advanced-action {
    font-size: 12px;
    color: var(--accent);
}
.advanced-body {
    padding: 22px;
    border-top: 1px solid var(--line);
}
.memory-advanced summary {
    padding: 20px 22px;
    cursor: pointer;
    color: var(--ink);
    font-size: 13px;
}
.draft-bar {
    position: sticky;
    bottom: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 18px;
    padding: 16px 18px;
    margin-top: 22px;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--card);
    z-index: 2;
}
.draft-bar strong {
    display: block;
    color: var(--ink);
    font-size: 12px;
    font-weight: 600;
}
.draft-bar span {
    display: block;
    margin-top: 6px;
    color: var(--ink-soft);
    font-size: 11px;
    line-height: 1.6;
}
.draft-bar .card-actions {
    flex-shrink: 0;
}
.modal-text {
    font-size: 13px;
    line-height: 1.8;
    color: var(--ink-soft);
}
.loading-state {
    padding: 48px 16px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 16px;
    font-size: 13px;
    color: var(--ink-soft);
}
.settings-content :deep(.settings-body),
.settings-content :deep(.mcp-item) {
    max-width: 100%;
}
.settings-content :deep(.setting-card) {
    padding: 20px 22px;
}
.settings-content :deep(.form-row) {
    flex-wrap: wrap;
    min-height: 38px;
}
@container (max-width: 560px) {
    .settings-content :deep(.form-meta) {
        flex-basis: 100%;
    }
    .settings-content :deep(.form-control) {
        max-width: 100%;
    }
    .settings-content :deep(.card-head) {
        flex-wrap: wrap;
    }
}
button:focus-visible,
summary:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 3px;
}
@media (max-width: 1000px) {
    .settings-layout {
        grid-template-columns: 164px minmax(0, 1fr);
        gap: 20px;
    }
    .setting-row {
        gap: 16px;
        flex-wrap: wrap;
    }
    .theme-segment {
        flex-wrap: wrap;
    }
}
@media (max-width: 720px) {
    .settings-layout {
        grid-template-columns: minmax(0, 1fr);
        gap: 24px;
    }
    .settings-sidebar {
        position: static;
        border-right: 0;
        padding: 0;
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 8px;
    }
    .navigation-group {
        margin: 0;
        min-width: 0;
    }
    .navigation-group h2 {
        margin-left: 7px;
    }
    .navigation-item {
        padding: 9px 7px;
        gap: 5px;
        font-size: 11px;
    }
    .navigation-item svg {
        width: 14px;
        height: 14px;
    }
    .sidebar-note {
        display: none;
    }
    .section-heading {
        flex-direction: column;
        gap: 8px;
    }
    .save-status {
        text-align: left;
        max-width: none;
    }
    .setting-row {
        padding: 16px;
    }
    .row-copy {
        flex-basis: 65%;
    }
    .theme-segment {
        margin-left: auto;
    }
    .draft-bar {
        align-items: stretch;
        flex-direction: column;
    }
    .draft-bar .card-actions {
        justify-content: flex-end;
    }
    .directory-section,
    .advanced-body {
        padding: 16px;
    }
}
</style>
