<!--
    内嵌插件页面容器（单个页签的页面本体）
    被 PluginPagesView 以「每页签一个实例」的方式常驻渲染，切换页签只切显隐，页面状态不丢失。

    页面与宿主之间有三条通道：
    - 动作调用：页面 → plugin.invoke（插件自己实现的业务动作）
    - 桥接能力：页面 → plugin.bridge（宿主统一能力面，按已授权权限门控）
    - 主题/元信息：宿主 → 页面（ready / theme 推送）

    页头与页签由外层 PluginPagesView 统一提供，本组件只负责页面本体与插件自己的多页面子页签。
-->
<template>
    <div class="plugin-pane" :class="{ 'is-immersive': immersive, 'is-minimal': minimal }">
        <!-- full 外壳：页签已给标题，这里补插件描述与状态元信息（独立窗口只显示内容时隐藏） -->
        <div v-if="chrome === 'full' && !minimal" class="pane-meta">
            <span class="pane-desc">{{ plugin.description || '插件页面' }}</span>
            <span class="badge" :class="plugin.enabled ? 'success' : 'stopped'">
                {{ plugin.enabled ? '已启用' : '已禁用' }}
            </span>
            <span class="plugin-key">{{ plugin.plugin_key }}</span>
        </div>

        <!-- 多页面子页签（manifest.pages 声明） -->
        <div v-if="pageTabs.length > 1" class="page-tabs">
            <button
                v-for="tab in pageTabs"
                :key="tab.id"
                class="page-tab"
                :class="{ active: tab.id === activePageId }"
                @click="switchPage(tab.id)"
            >
                {{ tab.label }}
            </button>
        </div>

        <!-- 页面容器：iframe 铺满剩余高度 -->
        <div class="frame-shell">
            <div v-if="!currentUrl" class="frame-empty">
                <EmptyState title="插件页面不可用" :sub="loadError || '该插件未提供页面入口。'" />
            </div>
            <template v-else>
                <div v-if="loading" class="frame-loading">
                    <span class="badge running">加载中</span>
                    <span>正在加载插件页面…</span>
                </div>
                <iframe
                    ref="frameRef"
                    class="frame"
                    :src="currentUrl"
                    :title="plugin.name"
                    sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-popups"
                    @load="handleFrameLoad"
                ></iframe>
            </template>
        </div>

        <!-- 插件请求的宿主弹窗（插件只描述内容，宿主负责渲染 / 校验 / 回传）。
             起落点固定取最左侧：插件页面在 iframe 里点开弹窗，宿主拿不到有意义的
             页面内坐标，统一从左侧起落，方向稳定。 -->
        <Modal
            v-if="dialogState"
            :title="dialogState.spec.title"
            origin="left"
            @close="cancelDialog"
        >
            <p v-if="dialogState.spec.description" class="dialog-desc">
                {{ dialogState.spec.description }}
            </p>
            <UnifiedSchemaForm
                v-if="dialogState.spec.fields && dialogState.spec.fields.length"
                ref="dialogFormRef"
                :schema="dialogState.spec.fields"
                :id-prefix="`plugin-dialog-${plugin.plugin_key}`"
                mode="config"
                :initial-values="dialogState.spec.values ?? {}"
            />
            <template #footer>
                <button
                    v-if="dialogState.spec.cancelText !== ''"
                    class="btn ghost"
                    @click="cancelDialog"
                >
                    {{ dialogState.spec.cancelText || '取消' }}
                </button>
                <button class="btn primary" @click="submitDialog">
                    {{ dialogState.spec.submitText || '确定' }}
                </button>
            </template>
        </Modal>
    </div>
</template>

<script setup lang="ts">
/**
 * 内嵌插件页面容器
 *
 * 页面协议（iframe ↔ 宿主）：
 * - iframe → 宿主：{ __corexPlugin: 1, kind: 'call', id, action, ...参数 }   插件业务动作
 * - iframe → 宿主：{ __corexPlugin: 1, kind: 'bridge', id, method, params }  宿主通用能力
 * - 宿主 → iframe：{ __corexPlugin: 1, kind: 'result', id, ok, data, error } 结果回传
 * - 宿主 → iframe：{ __corexPlugin: 1, kind: 'ready' | 'theme', ... }        初始化 / 主题推送
 * 宿主只接受来自本 iframe 的消息（同一工作区可能有多个页签同时挂着 iframe）。
 */

import { computed, onActivated, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { PluginDialogSpec, PluginSummary } from '@shared/types'
import EmptyState from '../EmptyState.vue'
import Modal from '../Modal.vue'
import UnifiedSchemaForm from '../flow/UnifiedSchemaForm.vue'
import { desktopApi } from '../../api'

/** 组件属性 */
const props = withDefaults(
    defineProps<{
        /** 插件概要（由外层工作区统一加载，变化时页面地址随动） */
        summary: PluginSummary
        /** 是否隐藏宿主的描述元信息行（独立窗口只显示插件内容时关闭） */
        minimal?: boolean
        /**
         * 是否由页面容器上报页面生命周期（pageOpen / pageClose）
         *
         * 独立窗口由主进程按窗口存活配对管理，关闭后渲染进程直接销毁、
         * 卸载钩子不会执行，因此置 false 避免重复上报与泄漏。
         */
        manageLifecycle?: boolean
    }>(),
    { minimal: false, manageLifecycle: true }
)

/** 跨帧消息标记（防止与其它 postMessage 混淆） */
const MESSAGE_FLAG = '__corexPlugin'
/** 消息类型：页面发起调用 */
const MESSAGE_CALL = 'call'
/** 消息类型：页面调用宿主桥接能力 */
const MESSAGE_BRIDGE = 'bridge'
/** 消息类型：宿主回传结果 */
const MESSAGE_RESULT = 'result'
/** 消息类型：页面请求宿主弹窗 */
const MESSAGE_DIALOG = 'dialog'

/** 插件概要（响应外层清单刷新） */
const plugin = computed(() => props.summary)

/** 当前激活的多页面 id（未声明 pages 时为空） */
const activePageId = ref('')

/** 页头外壳形态（manifest ui.chrome，缺省 full） */
const chrome = computed(() => plugin.value.ui?.chrome ?? 'full')

/** 是否沉浸模式 */
const immersive = computed(() => plugin.value.ui?.immersive === true)

/** 多页面页签列表 */
const pageTabs = computed(() => plugin.value.pages ?? [])

/** 页面协议基址（corex-plugin://<插件目录名>） */
const pageBase = computed(() => {
    const url = plugin.value.page_url ?? ''
    const schemeEnd = url.indexOf('://')
    if (schemeEnd < 0) {
        return url
    }
    const pathStart = url.indexOf('/', schemeEnd + 3)
    return pathStart < 0 ? url : url.slice(0, pathStart)
})

/** 当前 iframe 地址（多页面时按激活页面拼接） */
const currentUrl = computed(() => {
    const tabs = pageTabs.value
    if (tabs.length === 0) {
        return plugin.value.page_url ?? ''
    }
    const active = tabs.find((tab) => tab.id === activePageId.value) ?? tabs[0]
    return `${pageBase.value}/${active.entry.replace(/\\/g, '/')}`
})

/** 页面是否加载中 */
const loading = ref(true)

/** 页面不可用原因 */
const loadError = computed(() => {
    if (!plugin.value.enabled) {
        return '插件已禁用，请在插件列表中启用后再打开。'
    }
    if (!plugin.value.page_url) {
        return '该插件未声明页面入口。'
    }
    return ''
})

/** iframe 引用 */
const frameRef = ref<HTMLIFrameElement | null>(null)

/** 主题观察者（跟随宿主主题变化推送给页面） */
let themeObserver: MutationObserver | null = null

/** 插件请求的弹窗（null 表示未打开） */
const dialogState = ref<{ id: unknown; spec: PluginDialogSpec } | null>(null)

/** 弹窗内表单引用 */
const dialogFormRef = ref<InstanceType<typeof UnifiedSchemaForm> | null>(null)

/**
 * 选中默认页面（多页面插件首次加载时取第一个）
 */
function ensureActivePage(): void {
    const tabs = pageTabs.value
    if (tabs.length > 0 && !tabs.some((tab) => tab.id === activePageId.value)) {
        activePageId.value = tabs[0].id
    }
}

/**
 * 打开插件请求的弹窗
 *
 * @param data 页面消息（dialog 字段为弹窗描述）
 */
function openDialog(data: Record<string, unknown>): void {
    const spec = data.dialog as PluginDialogSpec | undefined
    if (!spec || typeof spec !== 'object' || !spec.title) {
        postResult(data.id, { ok: false, error: '弹窗描述非法：缺少 title' })
        return
    }
    dialogState.value = { id: data.id, spec }
}

/**
 * 提交弹窗：校验表单后把值回传给插件页面
 */
function submitDialog(): void {
    const state = dialogState.value
    if (!state) {
        return
    }
    const form = dialogFormRef.value
    if (form && !form.validate()) {
        return
    }
    const values = (form?.getValues() ?? {}) as Record<string, unknown>
    dialogState.value = null
    postResult(state.id, { ok: true, data: { values } })
}

/**
 * 取消弹窗：以「已取消」拒绝，插件侧可据此区分用户主动取消
 */
function cancelDialog(): void {
    const state = dialogState.value
    if (!state) {
        return
    }
    dialogState.value = null
    postResult(state.id, { ok: false, error: '已取消', canceled: true })
}

/**
 * 切换多页面（同一插件内的不同页面）
 *
 * @param id 页面 id
 */
function switchPage(id: string): void {
    if (id === activePageId.value) {
        return
    }
    activePageId.value = id
    loading.value = true
}

/**
 * 重新加载 iframe（丢弃页面内状态）
 */
function reload(): void {
    const frame = frameRef.value
    if (!frame) {
        return
    }
    loading.value = true
    // 重新赋值 src 触发整页重载（比 contentWindow.location.reload 更稳，跨源也可用）
    const src = currentUrl.value
    frame.src = 'about:blank'
    window.setTimeout(() => {
        frame.src = src
    }, 30)
}

/**
 * iframe 加载完成：关闭加载态并下发插件元信息（SDK 据此渲染可用能力）
 *
 * postMessage 走结构化克隆，Vue 响应式代理（Proxy）不可克隆，
 * 因此消息体必须先转成纯 JSON 数据再发送，否则 DataCloneError。
 */
function handleFrameLoad(): void {
    loading.value = false
    const summary = plugin.value
    const payload = {
        [MESSAGE_FLAG]: 1,
        kind: 'ready',
        theme: currentTheme(),
        plugin: {
            key: summary.plugin_key,
            name: summary.name,
            version: summary.version,
            description: summary.description,
            permissions: summary.permissions,
            approved: summary.approved_permissions,
            pages: summary.pages,
            pageId: activePageId.value,
            ui: summary.ui
        }
    }
    frameRef.value?.contentWindow?.postMessage(toPlain(payload), '*')
}

/**
 * 转成结构化克隆可接受的纯数据（剥离 Vue 响应式代理 / 不可克隆值）
 *
 * @param value 待转换值
 * @returns 纯 JSON 数据
 */
function toPlain(value: unknown): unknown {
    return JSON.parse(JSON.stringify(value)) as unknown
}

/**
 * 读取当前主题（html data-theme）
 *
 * @returns light / dark
 */
function currentTheme(): 'light' | 'dark' {
    return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
}

/**
 * 向插件页面推送主题变化（页面自己切换 data-theme）
 */
function pushTheme(): void {
    frameRef.value?.contentWindow?.postMessage(
        { [MESSAGE_FLAG]: 1, kind: 'theme', theme: currentTheme() },
        '*'
    )
}

/**
 * 处理插件页面发起的消息（业务动作 / 桥接能力）
 *
 * @param event 消息事件
 */
function handleMessage(event: MessageEvent): void {
    const frame = frameRef.value
    // 只接受本 iframe 的消息，其它来源（含其它插件的页签）一律忽略
    if (!frame || event.source !== frame.contentWindow) {
        return
    }
    const data = event.data as Record<string, unknown> | null
    if (!data || data[MESSAGE_FLAG] !== 1) {
        return
    }
    if (data.kind === MESSAGE_CALL) {
        void dispatchCall(data)
    } else if (data.kind === MESSAGE_BRIDGE) {
        void dispatchBridge(data)
    } else if (data.kind === MESSAGE_DIALOG) {
        openDialog(data)
    }
}

/**
 * 转发业务动作到插件实例并回传结果
 *
 * @param data 页面消息
 */
async function dispatchCall(data: Record<string, unknown>): Promise<void> {
    const id = data.id
    const action = String(data.action ?? '')
    // 动作参数有两种写法：SDK 用嵌套 payload（推荐），旧页面把参数平铺在消息上（兼容）
    const payload: Record<string, unknown> = {}
    const nested = data.payload
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
        Object.assign(payload, nested as Record<string, unknown>)
    }
    for (const [key, value] of Object.entries(data)) {
        if (
            key === MESSAGE_FLAG ||
            key === 'kind' ||
            key === 'id' ||
            key === 'action' ||
            key === 'payload'
        ) {
            continue
        }
        payload[key] = value
    }
    let response: { ok: boolean; data?: unknown; error?: string }
    try {
        response = await desktopApi.plugin.invoke({
            key: plugin.value.plugin_key,
            action,
            payload
        })
    } catch (error: unknown) {
        response = { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    postResult(id, response)
}

/**
 * 转发桥接能力调用到宿主（权限门控在主进程执行）
 *
 * @param data 页面消息
 */
async function dispatchBridge(data: Record<string, unknown>): Promise<void> {
    const id = data.id
    const method = String(data.method ?? '')
    const params = (data.params as Record<string, unknown> | undefined) ?? {}
    let response: { ok: boolean; data?: unknown; error?: string }
    try {
        response = await desktopApi.plugin.bridge({
            key: plugin.value.plugin_key,
            method,
            params
        })
    } catch (error: unknown) {
        response = { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    postResult(id, response)
}

/**
 * 回传结果到插件页面
 *
 * @param id 消息 id
 * @param response 处理结果
 */
function postResult(
    id: unknown,
    response: { ok: boolean; data?: unknown; error?: string; canceled?: boolean }
): void {
    frameRef.value?.contentWindow?.postMessage(
        {
            [MESSAGE_FLAG]: 1,
            kind: MESSAGE_RESULT,
            id,
            ok: response.ok,
            data: response.ok ? response.data : undefined,
            error: response.ok ? undefined : (response.error ?? '操作失败'),
            canceled: response.canceled === true
        },
        '*'
    )
}

// 插件清单刷新（启用状态 / 页面地址可能变化）时同步多页面默认项
watch(
    () => plugin.value.pages,
    () => ensureActivePage()
)

// 页面地址变化（插件重载后）视为新页面，重新进入加载态
watch(currentUrl, () => {
    loading.value = true
})

onMounted(() => {
    ensureActivePage()
    window.addEventListener('message', handleMessage)
    if (props.manageLifecycle) {
        void desktopApi.plugin.pageOpen(plugin.value.plugin_key).catch(() => undefined)
    }
    // 主题切换（标题栏按钮 / 跟随系统）实时同步到插件页面
    themeObserver = new MutationObserver(pushTheme)
    themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme']
    })
})

// 页签所在工作区从其它一级页签切回来时，页面 iframe 一直挂载，无需重载
onActivated(() => {
    ensureActivePage()
})

onBeforeUnmount(() => {
    window.removeEventListener('message', handleMessage)
    themeObserver?.disconnect()
    themeObserver = null
    if (props.manageLifecycle) {
        void desktopApi.plugin.pageClose(plugin.value.plugin_key).catch(() => undefined)
    }
})

defineExpose({ reload })
</script>

<style scoped>
/* 页面本体铺满所在页签的槽位 */
.plugin-pane {
    display: flex;
    flex-direction: column;
    gap: 10px;
    height: 100%;
    box-sizing: border-box;
    padding: 14px 16px 16px;
}

/* 沉浸模式：去掉外层留白，页面直接坐在画布上 */
.plugin-pane.is-immersive,
.plugin-pane.is-minimal {
    padding: 0;
    gap: 0;
}

/* full 外壳的元信息行（标题由外层页签提供） */
.pane-meta {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
}

.pane-desc {
    flex: 1;
    min-width: 0;
    font-size: 12px;
    color: var(--ink-soft);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.plugin-key {
    font-family: var(--font-mono);
    font-size: 11.5px;
    color: var(--ink-faint);
}

/* 多页面子页签 */
.page-tabs {
    display: flex;
    gap: 4px;
    overflow-x: auto;
    overflow-y: hidden;
    padding-bottom: 2px;
}

.page-tab {
    flex: none;
    height: 26px;
    padding: 0 12px;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--ink-soft);
    font-size: 12px;
    cursor: pointer;
}

.page-tab:hover {
    background: var(--soft);
}

.page-tab.active {
    background: var(--accent-pale);
    border-color: var(--accent-soft);
    color: var(--accent);
}

/* 页面容器：占据元信息 / 子页签之外的剩余高度 */
.frame-shell {
    position: relative;
    flex: 1;
    min-height: 0;
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--card);
    overflow: hidden;
}

.is-immersive .frame-shell,
.is-minimal .frame-shell {
    border: 0;
    border-radius: 0;
}

.frame {
    width: 100%;
    height: 100%;
    border: 0;
    display: block;
    background: var(--card);
}

.frame-loading {
    position: absolute;
    inset: 0;
    z-index: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    color: var(--ink-faint);
    font-size: 13px;
    background: var(--card);
}

.frame-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
}

/* 弹窗说明文案 */
.dialog-desc {
    margin: 0 0 10px;
    font-size: 12px;
    color: var(--ink-soft);
    line-height: 1.6;
}
</style>
