<template>
    <div class="settings-body">
        <section class="setting-card">
            <div class="card-head">
                <div>
                    <div class="setting-title">本地模型 HTTP 接入</div>
                    <p class="setting-desc">
                        面向本机程序的向量、排序与决策接口，不提供聊天能力。首次请求会加载模型，可能较慢；请先导入对应本地模型。错误状态：400
                        参数错误、413 请求过大、503 模型未就绪。
                    </p>
                    <button class="btn ghost tiny" @click="emit('manageModels')">
                        前往本地模型安装
                    </button>
                </div>
                <span class="status-pill" :class="api.running ? 'is-on' : 'is-off'">
                    <span class="status-dot"></span>{{ api.running ? '服务运行中' : '服务未运行' }}
                </span>
            </div>
            <div class="form-row">
                <span class="form-label">服务开关</span>
                <button
                    class="switch"
                    role="switch"
                    :aria-checked="api.enabled"
                    aria-label="本地模型 HTTP 服务开关"
                    :class="{ 'is-on': api.enabled }"
                    :disabled="saving || loading || !api.url"
                    @click="toggle"
                >
                    <span class="switch-knob"></span>
                </button>
                <span class="form-hint">仅监听 127.0.0.1，关闭后仍可查看接口说明</span>
            </div>
            <div class="form-row">
                <span class="form-label">服务地址</span>
                <code class="url">{{ api.url || '未读取到服务地址' }}</code>
                <button class="btn ghost tiny" @click="copy(api.url)">
                    <IconContentCopy />复制
                </button>
            </div>
            <p class="save-message" role="status">{{ message }}</p>
            <button v-if="!api.url" class="btn ghost tiny" @click="load()">重试读取服务状态</button>
        </section>

        <section class="setting-card">
            <div class="setting-title">接入 Magpie · System One</div>
            <p class="setting-desc">
                在 Magpie 添加自定义供应商，协议选 System One。Laya
                可用作路由组的分类器，帮助选择由哪个模型处理任务。
            </p>
            <div class="form-row">
                <span class="form-label">端点根地址</span
                ><code class="url">{{ api.url ? `${api.url}/v1` : '正在读取…' }}</code
                ><button class="btn ghost tiny" :disabled="!api.url" @click="copy(`${api.url}/v1`)">
                    复制地址
                </button>
            </div>
            <div class="form-row">
                <span class="form-label">模型名称</span><code>laya</code
                ><span class="form-hint"
                    >密钥留空；客户端强制要求时填 local 即可。本机服务不校验密钥。</span
                >
            </div>
            <p class="setting-desc">
                Magpie 会自动请求根地址下的
                /systemone，无需在根地址末尾重复填写。模型需先安装，服务需保持开启。
            </p>
        </section>
        <ModelRuntimeList />
        <section class="setting-card">
            <div class="setting-title">接口与用途</div>
            <div class="api-tabs">
                <button
                    v-for="item in endpoints"
                    :key="item.id"
                    class="api-tab"
                    :class="{ active: selected === item.id }"
                    @click="selected = item.id"
                >
                    {{ item.label }}
                </button>
            </div>
            <div class="endpoint-copy">
                <h3>{{ current.title }}</h3>
                <p>{{ current.description }}</p>
                <div v-if="current.id !== 'health'" class="api-table-wrap response-table">
                    <strong>请求 / 响应结构</strong>
                    <p>{{ current.response }}</p>
                </div>
                <div v-if="current.id === 'models'" class="api-table-wrap">
                    <p>
                        <code>GET /v1/models</code> 返回可用模型
                        id：<code>embedding-local</code>、<code>rerank-local</code>、<code>laya</code>。
                    </p>
                </div>
                <div
                    v-if="current.id === 'decide' || current.id === 'systemone'"
                    class="api-table-wrap"
                >
                    <table class="api-table">
                        <tbody>
                            <tr>
                                <td><code>state</code></td>
                                <td>任意</td>
                                <td>上下文，字符串原样使用；对象/数组序列化为 JSON。</td>
                            </tr>
                            <tr>
                                <td><code>questions</code></td>
                                <td>对象</td>
                                <td>
                                    问题表，键为问题 id，值含
                                    <code>type</code
                                    >、<code>instructions</code>、<code>criteria</code>。
                                </td>
                            </tr>
                            <tr>
                                <td><code>type</code></td>
                                <td>choice / score / noul</td>
                                <td>选择、等级打分、是否判定。</td>
                            </tr>
                            <tr>
                                <td><code>criteria</code></td>
                                <td>按类型</td>
                                <td>
                                    choice 选项；score 从 0 级递增的等级描述；noul 为 false/true
                                    描述。
                                </td>
                            </tr>
                        </tbody>
                    </table>
                </div>
                <div class="language-row">
                    <span>示例语言</span>
                    <AppSelect
                        v-model="language"
                        class="field-select"
                        aria-label="示例语言"
                        :options="[
                            { value: 'curl', label: 'curl' },
                            { value: 'python', label: 'Python urllib' },
                            { value: 'javascript', label: 'JavaScript fetch' }
                        ]"
                    />
                </div>
                <pre class="code-block">{{ sampleCode }}</pre>
                <div class="sample-actions">
                    <button class="btn ghost tiny" @click="copy(sampleCode)">
                        <IconContentCopy />复制示例
                    </button>
                </div>
            </div>
        </section>
    </div>
</template>

<script setup lang="ts">
import { computed, onActivated, onDeactivated, onMounted, onUnmounted, ref } from 'vue'
import type { LayaApiInfo } from '@shared/types'
import { desktopApi } from '../../api'
import { callApi } from '../../utils/api-call'
import { showToast } from '../../components/toast'
import { IconContentCopy } from '../../components/icons'
import AppSelect from '../../components/AppSelect.vue'
import ModelRuntimeList from './ModelRuntimeList.vue'

const emit = defineEmits<{ saving: [value: boolean]; manageModels: [] }>()
const api = ref<LayaApiInfo>({ enabled: false, running: false, url: '', port: 0 })
const saving = ref(false)
const loading = ref(false)
let stateRevision = 0
const message = ref('')
const selected = ref('systemone')
const language = ref('curl')
type Endpoint = { id: string; label: string; title: string; description: string; response: string }
const endpoints: Endpoint[] = [
    {
        id: 'systemone',
        label: 'System One',
        title: 'POST /v1/systemone · Magpie 决策接入',
        description:
            '兼容 TypeSafe System One：用同一上下文回答选择、打分和是否判定问题。model 填 laya。',
        response:
            '请求 { model: "laya", state, questions }；响应 { model: "laya", answers, usage }。noul 返回成立概率，choice 返回选项和概率，score 返回期望等级。'
    },
    {
        id: 'models',
        label: '模型列表',
        title: 'GET /v1/models · 可用模型',
        description: '查看向量、排序和决策模型标识。',
        response:
            '{ object: "list", data: [{ id: "embedding-local" }, { id: "rerank-local" }, { id: "laya" }] }'
    },
    {
        id: 'embeddings',
        label: '向量化',
        title: 'POST /v1/embeddings · 文本向量',
        description:
            '向量化用于知识库索引与语义召回，不是聊天。input 支持字符串或数组（最多 128 条，每条最多 8192 字符）。',
        response:
            '请求 { model: "embedding-local", input: string|string[] }；响应 { object: "list", model: "embedding-local", data: [{ object: "embedding", index, embedding }] }。'
    },
    {
        id: 'rerank',
        label: '排序',
        title: 'POST /v1/rerank · 候选排序',
        description: '排序用于知识库候选重排，不是聊天。documents 最多 128 条。',
        response:
            '请求 { model: "rerank-local", query, documents: string[], top_n? }；响应 { model: "rerank-local", results: [{ index, relevance_score }] }。'
    },
    {
        id: 'decide',
        label: '决策',
        title: 'POST /decide · 原生问题决策',
        description: 'Laya 原生 choice / score / noul：选择、打分、是否判定。',
        response: '响应 { model, answers, usage }；answers 按问题 id 返回原生结果。'
    },
    {
        id: 'health',
        label: '健康检查',
        title: 'GET /health · 服务探活',
        description: '返回模型安装状态与推理进程状态。',
        response: '返回健康状态与模型就绪信息。'
    }
]
const current = computed(() => endpoints.find((item) => item.id === selected.value) ?? endpoints[0])
const baseUrl = computed(() => api.value.url)
const sampleCode = computed(() => {
    if (!baseUrl.value) return '读取服务地址后生成示例；当前未读取到地址。'
    const path =
        current.value.id === 'systemone'
            ? '/v1/systemone'
            : current.value.id === 'models'
              ? '/v1/models'
              : current.value.id === 'embeddings'
                ? '/v1/embeddings'
                : current.value.id === 'rerank'
                  ? '/v1/rerank'
                  : current.value.id === 'health'
                    ? '/health'
                    : '/decide'
    const body =
        current.value.id === 'embeddings'
            ? { model: 'embedding-local', input: '一段文本' }
            : current.value.id === 'rerank'
              ? {
                    model: 'rerank-local',
                    query: '用户问题',
                    documents: ['候选一', '候选二'],
                    top_n: 2
                }
              : {
                    ...(current.value.id === 'systemone' ? { model: 'laya' } : {}),
                    state: '页面上下文',
                    questions: {
                        q1: {
                            type: 'choice',
                            instructions: '下一步做什么？',
                            criteria: ['继续', '返回']
                        }
                    }
                }
    const json = JSON.stringify(body)
    if (current.value.id === 'health' || current.value.id === 'models') {
        if (language.value === 'curl') return `curl ${baseUrl.value}${path}`
        if (language.value === 'python')
            return `from urllib.request import urlopen\nprint(urlopen('${baseUrl.value}${path}', timeout=120).read().decode())`
        return `fetch('${baseUrl.value}${path}').then(r => r.json()).then(console.log)`
    }
    if (language.value === 'curl')
        return `curl -X POST ${baseUrl.value}${path} -H 'Content-Type: application/json' -d '${json}'`
    if (language.value === 'python')
        return `import json\nfrom urllib.request import Request, urlopen\nreq = Request('${baseUrl.value}${path}', data=json.dumps(${json}).encode(), headers={'Content-Type':'application/json'})\nprint(json.loads(urlopen(req, timeout=120).read()))`
    return `fetch('${baseUrl.value}${path}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(${json}) }).then(r => r.json()).then(console.log)`
})
let timer: number | null = null
/** 轮询失败只显示行内提示；旧响应不能覆盖启停后的状态。 */
async function load(force = false): Promise<void> {
    if ((saving.value && !force) || loading.value) return
    const revision = stateRevision
    loading.value = true
    try {
        const info = await desktopApi.browser.layaApiInfo()
        if (revision === stateRevision) api.value = info
    } catch {
        if (revision === stateRevision) message.value = '读取服务状态失败，请重试。'
    } finally {
        loading.value = false
    }
}
async function toggle(): Promise<void> {
    if (saving.value || loading.value || !api.value.url) return
    stateRevision++
    saving.value = true
    emit('saving', true)
    const info = await callApi(
        () => desktopApi.browser.setLayaApiEnabled(!api.value.enabled),
        '切换本地模型 API 失败'
    )
    if (info) {
        api.value = info
        message.value = info.enabled ? '已开启本地模型 API。' : '已关闭本地模型 API。'
    } else {
        await load(true)
        message.value = '操作失败，请按当前状态重试。'
    }
    saving.value = false
    emit('saving', false)
}
async function copy(text: string): Promise<void> {
    try {
        await navigator.clipboard.writeText(text)
        showToast('已复制到剪贴板', 'success')
    } catch {
        showToast('复制失败，请手动选择复制', 'error')
    }
}
function start(): void {
    if (timer === null) timer = window.setInterval(() => void load(), 3000)
}
function stop(): void {
    if (timer !== null) {
        window.clearInterval(timer)
        timer = null
    }
}
onMounted(() => {
    void load()
    start()
})
onActivated(start)
onDeactivated(stop)
onUnmounted(() => {
    stop()
    emit('saving', false)
})
</script>

<style scoped>
.settings-body {
    max-width: 720px;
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
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
}
.setting-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--ink);
}
.setting-desc {
    margin: 6px 0 12px;
    font-size: 12px;
    color: var(--ink-soft);
}
.form-row {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 10px;
    min-width: 0;
}
.form-label {
    width: 76px;
    flex-shrink: 0;
    color: var(--ink-soft);
    font-size: 12px;
}
.form-hint,
.save-message {
    color: var(--ink-faint);
    font-size: 11px;
}
.save-message {
    min-height: 16px;
    margin: 10px 0 0;
}
.status-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    color: var(--ink-faint);
    white-space: nowrap;
}
.status-pill.is-on {
    color: var(--success);
}
.status-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: currentColor;
}
.url,
.code-block {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--accent-deep);
}
.url {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.api-tabs {
    display: flex;
    gap: 4px;
    margin: 12px 0;
    flex-wrap: wrap;
}
.api-tab {
    border: 1px solid var(--line);
    background: var(--soft);
    color: var(--ink-soft);
    padding: 6px 10px;
    border-radius: var(--radius-sm);
    cursor: pointer;
    font-size: 12px;
}
.api-tab.active {
    color: var(--accent);
    border-color: var(--accent);
    background: var(--accent-pale);
}
.endpoint-copy h3 {
    margin: 8px 0 4px;
    font-size: 13px;
    color: var(--ink);
}
.endpoint-copy p {
    margin: 0 0 10px;
    font-size: 12px;
    line-height: 1.6;
    color: var(--ink-soft);
}
.api-table-wrap {
    overflow-x: auto;
}
.api-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 11px;
}
.api-table td {
    padding: 6px 8px;
    border-bottom: 1px solid var(--line);
    vertical-align: top;
    color: var(--ink-soft);
}
.api-table code {
    color: var(--accent-deep);
    font-family: var(--font-mono);
}
.code-block {
    margin: 10px 0 6px;
    padding: 10px;
    overflow: auto;
    white-space: pre-wrap;
    word-break: break-word;
    background: var(--soft);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    color: var(--ink);
}
.sample-actions {
    display: flex;
    justify-content: flex-end;
}
@media (max-width: 560px) {
    .card-head {
        flex-direction: column;
    }
    .form-row {
        align-items: flex-start;
        flex-wrap: wrap;
    }
    .form-label {
        width: 100%;
    }
    .url {
        flex-basis: calc(100% - 90px);
    }
}
</style>
