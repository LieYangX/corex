<!--
    设置 tab：受控浏览器，外部 AI 工具通过 MCP 服务使用。
-->
<template>
    <div v-if="settings" class="settings-body">
        <section class="setting-card">
            <div class="card-head">
                <div class="setting-title">受控浏览器</div>
                <span class="badge" :class="mcpEnabled ? 'published' : 'draft'">
                    {{ mcpStatusText }}
                </span>
            </div>
            <p class="setting-desc">
                AI 工具通过 MCP 操作专用浏览器，首次使用时自动打开。关闭 AI
                工具接入会同时关闭受控浏览器。
            </p>
            <p class="setting-note">以下设置自动保存，下次启动受控浏览器时生效。</p>

            <div class="form-row">
                <div class="form-meta">
                    <label class="form-label" for="controlled-browser-channel">使用的浏览器</label>
                    <span class="form-hint">使用本机已安装的 Chrome 或 Edge。</span>
                </div>
                <div class="form-control">
                    <AppSelect
                        id="controlled-browser-channel"
                        class="form-select"
                        :model-value="settings.channel"
                        :options="channelOptions"
                        :disabled="saving"
                        aria-label="使用的浏览器"
                        @update:model-value="
                            patch('channel', String($event) as BrowserSettings['channel'])
                        "
                    />
                    <span class="save-status" :class="saveStates.channel" role="status">{{
                        saveStatusText('channel')
                    }}</span>
                </div>
            </div>
            <div class="form-row">
                <div class="form-meta">
                    <span id="browser-headless-label" class="form-label"
                        >后台运行（不显示窗口）</span
                    >
                    <span class="form-hint">关闭后可看到操作过程，方便登录或完成验证码。</span>
                </div>
                <div class="form-control">
                    <button
                        class="switch"
                        role="switch"
                        aria-labelledby="browser-headless-label"
                        :aria-checked="settings.headless"
                        :class="{ 'is-on': settings.headless }"
                        :disabled="saving"
                        @click="patch('headless', !settings.headless)"
                    >
                        <span class="switch-knob"></span>
                    </button>
                    <span class="save-status" :class="saveStates.headless" role="status">{{
                        saveStatusText('headless')
                    }}</span>
                </div>
            </div>
            <div class="form-row profile-row">
                <div class="form-meta">
                    <label class="form-label" for="controlled-browser-profile">配置目录</label>
                    <span class="form-hint"
                        >保存专用浏览器的登录信息，不影响日常浏览器。留空使用默认目录。</span
                    >
                </div>
                <div class="form-control profile-control">
                    <input
                        id="controlled-browser-profile"
                        v-model="profileDirDraft"
                        class="field"
                        placeholder="默认：data/browser/profile"
                        :disabled="saving"
                        @input="saveStates.profileDir = 'idle'"
                        @change="saveProfileDir"
                    />
                    <span class="save-status" :class="saveStates.profileDir" role="status">{{
                        saveStatusText('profileDir')
                    }}</span>
                </div>
            </div>
        </section>

        <section class="setting-card">
            <div class="card-head">
                <div class="setting-title">工具权限</div>
            </div>
            <div class="form-row">
                <div class="form-meta">
                    <span id="browser-evaluate-label" class="form-label"
                        >允许执行页面脚本（JS）</span
                    >
                    <span class="form-hint"
                        >允许 AI 读取或修改网页内容，请仅向可信的 AI 工具开放。</span
                    >
                </div>
                <div class="form-control">
                    <button
                        class="switch"
                        role="switch"
                        aria-labelledby="browser-evaluate-label"
                        :aria-checked="settings.allowEvaluate"
                        :class="{ 'is-on': settings.allowEvaluate }"
                        :disabled="saving"
                        @click="patch('allowEvaluate', !settings.allowEvaluate)"
                    >
                        <span class="switch-knob"></span>
                    </button>
                    <span class="save-status" :class="saveStates.allowEvaluate" role="status">{{
                        saveStatusText('allowEvaluate')
                    }}</span>
                </div>
            </div>
            <p class="permission-note">
                默认关闭。开启后提供 browser_evaluate
                工具；关闭后客户端看不到此工具，下一次工具请求生效。
            </p>
        </section>
    </div>
    <div v-else class="settings-loading" role="status">
        {{ loadFailed ? '浏览器设置加载失败' : '加载中…' }}
        <button v-if="loadFailed" class="btn ghost tiny" @click="loadAll">重新加载</button>
    </div>
</template>

<script setup lang="ts">
/**
 * 受控浏览器设置：按字段反馈自动保存结果，串行提交以避免旧响应覆盖新值。
 * @author xiangwei
 */
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import type { BrowserSettings } from '@shared/types'
import AppSelect, { type AppSelectOption } from '../../components/AppSelect.vue'
import { desktopApi } from '../../api'
import { callApi } from '../../utils/api-call'

/** 向设置外层同步保存状态，用于阻止保存中切换分类或离开页面。 */
const emit = defineEmits<{ saving: [value: boolean] }>()

/** 页面支持编辑的字段与保存状态。 */
type SettingKey = 'channel' | 'headless' | 'profileDir' | 'allowEvaluate'
type SaveState = 'idle' | 'saving' | 'saved' | 'error'

/** 已保存设置与目录输入草稿。 */
const settings = ref<BrowserSettings | null>(null)
const profileDirDraft = ref('')
const loadFailed = ref(false)

/** 浏览器工具随 AI 工具接入服务启停。 */
const mcpEnabled = ref(false)
const mcpLoaded = ref(false)

/** 任一字段保存期间锁定编辑，避免响应覆盖或丢弃目录草稿。 */
const saving = ref(false)
const saveStates = reactive<Record<SettingKey, SaveState>>({
    channel: 'idle',
    headless: 'idle',
    profileDir: 'idle',
    allowEvaluate: 'idle'
})

/** 同步通知外层，确保同一轮交互内的离开保护也能读取到保存状态。 */
watch(saving, (value) => emit('saving', value), { flush: 'sync' })
onUnmounted(() => emit('saving', false))

/** 本机浏览器选项。 */
const channelOptions: AppSelectOption[] = [
    { label: '自动选择（优先 Chrome）', value: 'auto' },
    { label: 'Google Chrome', value: 'chrome' },
    { label: 'Microsoft Edge', value: 'msedge' }
]

/** 服务状态只在读取成功后展示，避免把未知状态误报为关闭。 */
const mcpStatusText = computed(() => {
    if (!mcpLoaded.value) return '接入状态未获取'
    return mcpEnabled.value ? 'AI 工具接入已开启' : 'AI 工具接入已关闭'
})

onMounted(() => {
    void loadAll()
})

/** 加载浏览器设置和工具接入状态。 */
async function loadAll(): Promise<void> {
    loadFailed.value = false
    const [data, appSettings] = await Promise.all([
        callApi(() => desktopApi.browser.getSettings(), '读取浏览器设置失败'),
        callApi(() => desktopApi.settings.get(), '读取 AI 工具接入状态失败')
    ])
    if (data) {
        settings.value = data
        profileDirDraft.value = data.profileDir
    } else {
        loadFailed.value = true
    }
    if (appSettings) {
        mcpEnabled.value = appSettings.mcpEnabled === true
        mcpLoaded.value = true
    }
}

/** 返回各设置行的保存反馈。 */
function saveStatusText(key: SettingKey): string {
    const state = saveStates[key]
    if (state === 'saving') return '保存中…'
    if (state === 'saved') return '已保存'
    if (state === 'error')
        return key === 'profileDir' ? '保存失败，已恢复原目录，请重试' : '保存失败，请重试'
    return ''
}

/** 保存单个字段；成功后更新已保存值，目录失败时恢复已保存内容。 */
async function patch<K extends SettingKey>(key: K, value: BrowserSettings[K]): Promise<void> {
    if (!settings.value || saving.value) return
    if (settings.value[key] === value) {
        if (key === 'profileDir') profileDirDraft.value = settings.value.profileDir
        return
    }
    saving.value = true
    saveStates[key] = 'saving'
    try {
        const saved = await callApi(
            () => desktopApi.browser.updateSettings({ [key]: value }),
            '保存浏览器设置失败'
        )
        if (saved) {
            settings.value = saved
            if (key === 'profileDir') profileDirDraft.value = saved.profileDir
            saveStates[key] = 'saved'
        } else {
            if (key === 'profileDir') profileDirDraft.value = settings.value.profileDir
            saveStates[key] = 'error'
        }
    } finally {
        saving.value = false
    }
}

/** 目录编辑完成后自动保存，去除首尾空白。 */
async function saveProfileDir(): Promise<void> {
    await patch('profileDir', profileDirDraft.value.trim())
}
</script>

<style scoped>
.settings-body {
    display: flex;
    flex-direction: column;
    gap: 14px;
}

.setting-card {
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    padding: 16px 18px;
}

.card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 8px;
}

.setting-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--ink);
}

.setting-desc,
.setting-note,
.permission-note {
    margin: 0 0 10px;
    font-size: 12px;
    line-height: 1.6;
    color: var(--ink-soft);
}

.setting-note {
    color: var(--ink-faint);
}

.form-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 18px;
    padding: 12px 0;
    border-top: 1px solid var(--line);
}

.form-meta {
    display: flex;
    flex: 1;
    min-width: 0;
    flex-direction: column;
    gap: 4px;
}

.form-label {
    font-size: 13px;
    color: var(--ink);
}

.form-hint {
    font-size: 12px;
    line-height: 1.6;
    color: var(--ink-faint);
}

.form-control {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 5px;
    flex-shrink: 0;
}

.form-select {
    width: 240px;
}

.profile-row {
    align-items: flex-start;
    flex-direction: column;
    gap: 8px;
}

.profile-control,
.field {
    width: 100%;
    min-width: 0;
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

.save-status.error {
    color: var(--danger);
}

.permission-note {
    margin: 0;
    font-size: 11px;
}

.settings-loading {
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 10px;
    padding: 40px;
    font-size: 12px;
    color: var(--ink-faint);
}

@media (max-width: 640px) {
    .form-row {
        align-items: flex-start;
        flex-wrap: wrap;
        gap: 10px;
    }

    .form-meta {
        flex-basis: 100%;
    }

    .form-select {
        width: min(240px, 100%);
    }

    .form-control {
        max-width: 100%;
    }
}
</style>
