<!--
    设置 tab：决策模型（本地决策模型 Laya，供外部 HTTP 调用的模型 API）
    本地决策模型 = 原生问答式推理（choice 选择 / score 打分 / noul 是否判定）：
    模型安装 / 卸载 / 测试、推理进程空闲退出、模型 API 开关与说明在此维护。
    模型厂商（connections）与模型目录（models）随内置智能体一起移除。
-->
<template>
    <div class="settings-body">
        <!-- 本地决策模型（Laya） -->
        <section class="setting-card laya-card">
            <div class="card-head">
                <div class="setting-title">本地决策模型（Laya）</div>
                <div class="card-actions">
                    <button
                        class="btn ghost tiny"
                        :disabled="layaInstalling"
                        @click="installLayaModel"
                    >
                        <IconDownload />
                        导入模型
                    </button>
                    <button
                        class="btn ghost tiny"
                        :disabled="!layaModel?.installed || layaTesting"
                        @click="openLayaTest"
                    >
                        <IconPlay />
                        {{ layaTesting ? '测试中…' : '测试模型' }}
                    </button>
                    <button
                        class="btn ghost tiny danger-text"
                        :disabled="!layaModel?.installed"
                        @click="layaRemoveOpen = true"
                    >
                        <IconTrash />
                        卸载模型
                    </button>
                </div>
            </div>
            <p class="setting-desc">
                离线完成选择、打分和是否判断，可在此测试或通过本机 API 提供给其他程序。
                使用前请导入模型压缩包
                <span class="mono">{{ layaModel?.zipName ?? 'laya-model.zip' }}</span>
                （{{ layaModel?.sizeHint ?? '约 270MB / 1.3GB' }}）。
            </p>

            <div class="model-status">
                <span class="status-dot" :class="`is-${layaModel?.state ?? 'uninstalled'}`"></span>
                <span>状态：{{ layaStateLabel }}</span>
                <span v-if="layaModel?.message" class="status-error">{{ layaModel.message }}</span>
            </div>
            <div v-if="layaModel?.dir" class="model-dir">{{ layaModel.dir }}</div>

            <!-- 推理进程生命周期：与「卸载模型」（删除模型文件）不是一回事 -->
            <div class="form-row">
                <span class="form-label">释放内存</span>
                <input
                    v-model.number="idleUnloadDraft"
                    type="number"
                    min="0"
                    max="1440"
                    class="field field-number"
                    aria-label="Laya 模型空闲分钟数"
                    :disabled="idleSaving || !browserCfg"
                    @change="saveIdleUnload"
                />
                <span class="form-hint"
                    >分钟；推理进程空闲超过该时长自动退出释放内存（0 = 常驻），模型文件保留</span
                >
            </div>

            <p class="setting-desc" role="status" aria-live="polite">{{ idleSaveMessage }}</p>
        </section>

        <!-- 测试模型弹窗：原生能力测试（任意上下文 + 任意数量 / 类型的问题） -->
        <Modal v-if="layaTestOpen" title="测试模型原生能力" wide @close="closeLayaTest">
            <div class="editor-form">
                <div class="form-row">
                    <span class="form-label">上下文（state，可选）</span>
                    <textarea
                        v-model="layaTestDraft.context"
                        class="field test-textarea"
                        rows="2"
                        placeholder="原样作为 state 传给模型留空 = 无上下文"
                    ></textarea>
                </div>
            </div>

            <!-- 问题列表（可增删；类型 choice / score / noul） -->
            <div class="test-questions">
                <div
                    v-for="(item, index) in layaTestDraft.questions"
                    :key="item.key"
                    class="test-question"
                >
                    <div class="test-question-head">
                        <span class="test-question-title">问题 {{ index + 1 }}</span>
                        <span class="test-question-type">{{ typeLabel(item.type) }}</span>
                        <button
                            v-if="layaTestDraft.questions.length > 1"
                            class="icon-btn tiny danger-text"
                            title="删除该问题"
                            @click="removeTestQuestion(index)"
                        >
                            <IconTrash />
                        </button>
                    </div>
                    <div class="editor-form">
                        <div class="form-row">
                            <span class="form-label">类型</span>
                            <AppSelect
                                class="test-type-select"
                                :model-value="item.type"
                                :options="questionTypeOptions"
                                aria-label="问题类型"
                                @update:model-value="onSelectQuestionType(item, $event)"
                            />
                        </div>
                        <div class="form-row">
                            <span class="form-label">指令</span>
                            <input
                                v-model="item.instructions"
                                class="field"
                                placeholder="模型要回答的指令（instructions）"
                            />
                        </div>
                        <div class="form-row">
                            <span class="form-label">{{ criteriaLabel(item.type) }}</span>
                            <textarea
                                v-model="item.criteria"
                                class="field test-textarea"
                                rows="3"
                                :placeholder="criteriaPlaceholder(item.type)"
                            ></textarea>
                            <span class="form-hint">{{ criteriaHint(item.type) }}</span>
                        </div>
                    </div>
                </div>
                <button class="btn ghost tiny test-add-question" @click="addTestQuestion">
                    <IconPlus />
                    添加问题
                </button>
            </div>

            <!-- 模型返回结果（就地展示：问题头 + 主答案 + 概率分布） -->
            <div v-if="layaTestResult" class="test-result">
                <div class="test-head">
                    <span>{{ layaTestResult.ok ? '模型已作答' : '模型未作答' }}</span>
                    <span class="test-head-meta">总耗时 {{ layaTestResult.totalMs }}ms</span>
                    <button
                        v-if="hasTestDebug"
                        class="btn ghost tiny test-debug-btn"
                        @click="debugOpen = true"
                    >
                        <IconCodeJson />
                        查看 JSON
                    </button>
                </div>
                <p v-if="layaTestResult.message" class="status-error">
                    {{ layaTestResult.message }}
                </p>
                <TransitionGroup name="list" tag="div" appear>
                    <div v-for="item in layaTestResult.cases" :key="item.name" class="test-case">
                        <!-- 问题头：类型徽章 + 指令 + 置信度 / 耗时 -->
                        <div class="test-case-head">
                            <span class="test-question-type">{{ typeLabel(item.type) }}</span>
                            <span class="test-case-title" :title="item.name">{{ item.name }}</span>
                            <span class="test-case-meta">
                                置信度 {{ formatPercent(item.confidence) }} · {{ item.latencyMs }}ms
                            </span>
                        </div>
                        <!-- 主答案（按类型给语义：选择项 / 期望等级 / 判定结论） -->
                        <div class="test-answer-line">
                            <span class="test-answer-label">{{ answerLabel(item.type) }}</span>
                            <span class="test-answer-value">{{ answerText(item) }}</span>
                        </div>
                        <!-- 概率分布（choice 各选项 / score 各等级 / noul true·false） -->
                        <div v-if="probabilityRowsOf(item).length" class="test-probs">
                            <div
                                v-for="row in probabilityRowsOf(item)"
                                :key="row.label"
                                class="test-prob-row"
                                :class="{ 'is-picked': row.picked }"
                            >
                                <span class="test-prob-label" :title="row.label">
                                    {{ row.label }}
                                </span>
                                <span class="test-prob-bar"
                                    ><span
                                        class="test-prob-fill"
                                        :style="{ width: `${row.value * 100}%` }"
                                    ></span
                                ></span>
                                <span class="test-prob-value">
                                    {{ formatPercent(row.value) }}
                                </span>
                            </div>
                        </div>
                    </div>
                </TransitionGroup>
            </div>

            <template #footer>
                <button class="btn ghost" @click="closeLayaTest">关闭</button>
                <button class="btn primary" :disabled="layaTesting" @click="runLayaTest">
                    {{ layaTesting ? '测试中…' : '开始测试' }}
                </button>
            </template>
        </Modal>

        <!-- 调试弹窗：实际入参 / 出参原始 JSON -->
        <Modal v-if="debugOpen" title="模型入参 / 出参（JSON）" wide @close="debugOpen = false">
            <div class="debug-block">
                <div class="debug-head">
                    <span class="debug-title">入参（state + questions）</span>
                    <button class="btn ghost tiny" @click="copyJson(testDebug?.input)">
                        <IconContentCopy />
                        复制
                    </button>
                </div>
                <pre class="debug-code">{{ formatJson(testDebug?.input) }}</pre>
            </div>
            <div class="debug-block">
                <div class="debug-head">
                    <span class="debug-title">出参（模型原始返回）</span>
                    <button class="btn ghost tiny" @click="copyJson(testDebug?.output)">
                        <IconContentCopy />
                        复制
                    </button>
                </div>
                <pre class="debug-code">{{ formatJson(testDebug?.output) }}</pre>
            </div>
            <template #footer>
                <button class="btn primary" @click="debugOpen = false">关闭</button>
            </template>
        </Modal>

        <!-- 卸载 Laya 模型确认弹窗 -->
        <Modal v-if="layaRemoveOpen" title="卸载决策模型" @close="layaRemoveOpen = false">
            <p class="delete-tip">
                将删除本地模型目录（data/models/laya-model），之后可重新导入。确定卸载？
            </p>
            <p class="delete-sub">
                卸载后推理进程停止、模型 API 与「测试模型」不可用；重新导入即可恢复。
            </p>
            <template #footer>
                <button class="btn ghost" @click="layaRemoveOpen = false">取消</button>
                <button class="btn danger" @click="confirmRemoveLaya">卸载</button>
            </template>
        </Modal>
    </div>
</template>

<script setup lang="ts">
/**
 * 决策模型 tab：本地决策模型（Laya）的安装 / 卸载 / 测试、推理进程空闲退出与模型 API
 */
import {
    computed,
    onActivated,
    onDeactivated,
    onMounted,
    onUnmounted,
    reactive,
    ref,
    watch
} from 'vue'
import type {
    BrowserModelStatus,
    BrowserModelTestCase,
    BrowserModelTestQuestion,
    BrowserModelTestQuestionType,
    BrowserModelTestResult,
    BrowserSettings
} from '@shared/types'
import AppSelect, { type AppSelectOption } from '../../components/AppSelect.vue'
import Modal from '../../components/Modal.vue'
import {
    IconCodeJson,
    IconContentCopy,
    IconDownload,
    IconPlay,
    IconPlus,
    IconTrash
} from '../../components/icons'
import { desktopApi } from '../../api'
import { reportRenderError } from '../../api/report-error'
import { callApi } from '../../utils/api-call'
import { showToast } from '../../components/toast'

/** 浏览器设置（本页用其 Laya 推理进程参数：空闲退出分钟数） */
const browserCfg = ref<BrowserSettings | null>(null)

/** Laya 本地决策模型状态与操作标志 */
const layaModel = ref<BrowserModelStatus | null>(null)
const layaInstalling = ref(false)
const layaTesting = ref(false)
const layaTestResult = ref<BrowserModelTestResult | null>(null)
const layaRemoveOpen = ref(false)
const layaRemoving = ref(false)

/** 测试问题草稿（criteria 为多行文本，提交时按类型解析） */
interface TestQuestionDraft {
    /** 稳定 key（v-for 复用） */
    key: number
    type: BrowserModelTestQuestionType
    instructions: string
    criteria: string
}

/** 问题草稿自增 key */
let testQuestionSeq = 0

/**
 * 新建问题草稿（默认样例：登录页选元素，可直接运行）
 *
 * @returns 问题草稿
 */
function createTestQuestionDraft(): TestQuestionDraft {
    testQuestionSeq += 1
    return {
        key: testQuestionSeq,
        type: 'choice',
        instructions: '登录网站时，下一步最应该操作哪个元素？',
        criteria: '用户名输入框\n密码输入框\n登录按钮'
    }
}

/** 测试模型弹窗开关与表单草稿（保留上次填写，便于改参数复测） */
const layaTestOpen = ref(false)
const layaTestDraft = reactive({
    context: '',
    questions: [createTestQuestionDraft()] as TestQuestionDraft[]
})

/** 问题类型选项（引擎原生三种） */
const questionTypeOptions: AppSelectOption[] = [
    { label: 'choice（选择）', value: 'choice' },
    { label: 'score（打分）', value: 'score' },
    { label: 'noul（是否判定）', value: 'noul' }
]

/** 调试弹窗开关（实际入参 / 出参 JSON） */
const debugOpen = ref(false)

/** 最近一次测试的调试信息（入参 / 出参原始 JSON） */
const testDebug = computed(() => layaTestResult.value?.cases[0]?.debug ?? null)

/** 是否存在可查看的调试信息 */
const hasTestDebug = computed(() => testDebug.value !== null)

/**
 * 问题类型中文标签
 *
 * @param type 问题类型
 * @returns 标签文本
 */
function typeLabel(type: BrowserModelTestQuestionType): string {
    if (type === 'score') return '打分'
    if (type === 'noul') return '是否判定'
    return '选择'
}

/**
 * criteria 输入框标签（按类型）
 *
 * @param type 问题类型
 * @returns 标签文本
 */
function criteriaLabel(type: BrowserModelTestQuestionType): string {
    if (type === 'score') return '等级描述（每行一级）'
    if (type === 'noul') return '判定描述（两行：false / true）'
    return '选项（每行一个）'
}

/**
 * criteria 输入框占位提示（按类型）
 *
 * @param type 问题类型
 * @returns 占位文本
 */
function criteriaPlaceholder(type: BrowserModelTestQuestionType): string {
    if (type === 'score') return '完全不符合\n部分符合\n完全符合'
    if (type === 'noul') return '第一行 = 不成立时的描述\n第二行 = 成立时的描述'
    return '每行一个选项标签（如 1 / CLICK / [1] 用户名）'
}

/**
 * criteria 输入框说明（按类型）
 *
 * @param type 问题类型
 * @returns 说明文本
 */
function criteriaHint(type: BrowserModelTestQuestionType): string {
    if (type === 'score') {
        return '程度打分：等级自 0 级起递增（如 完全不饿 → 有点饿 → 非常饿），返回期望等级与各级概率；二选一请用 choice / noul'
    }
    if (type === 'noul') {
        return '判定指令是否成立：返回 true 的概率（0~1）；描述可留空用引擎默认文案'
    }
    return '从选项中选一个（分类 / 二选一）；标签即模型输出取值，至少两个'
}

/**
 * 切换问题类型（收窄为合法值）
 *
 * @param item 问题草稿
 * @param value AppSelect 值
 */
function onSelectQuestionType(item: TestQuestionDraft, value: string | number): void {
    const next = String(value)
    if (next === 'choice' || next === 'score' || next === 'noul') {
        item.type = next
    }
}

/** 追加一个问题（choice 空模板） */
function addTestQuestion(): void {
    testQuestionSeq += 1
    layaTestDraft.questions.push({
        key: testQuestionSeq,
        type: 'choice',
        instructions: '',
        criteria: ''
    })
}

/**
 * 删除一个问题（至少保留一个）
 *
 * @param index 问题下标
 */
function removeTestQuestion(index: number): void {
    if (layaTestDraft.questions.length > 1) {
        layaTestDraft.questions.splice(index, 1)
    }
}

/**
 * 主答案文本（按类型给语义：选择项 / 期望等级 / 判定结论）
 *
 * @param item 测试结果
 * @returns 展示文本
 */
function answerText(item: BrowserModelTestCase): string {
    if (item.type === 'noul') {
        const value = Number(item.answer)
        if (!Number.isFinite(value)) {
            return item.answer
        }
        return value >= 0.5 ? '成立' : '不成立'
    }
    return item.answer
}

/**
 * 主答案标签（按类型）
 *
 * @param type 问题类型
 * @returns 标签文本
 */
function answerLabel(type: BrowserModelTestQuestionType): string {
    if (type === 'score') return '期望等级'
    if (type === 'noul') return '判定'
    return '选择'
}

/**
 * 百分比格式化（保留一位小数，如 97.9%）
 *
 * @param value 0~1 的概率值
 * @returns 展示文本
 */
function formatPercent(value: number): string {
    return `${(value * 100).toFixed(1)}%`
}

/**
 * 单条结果的概率行（保持选项 / 等级 / 判定的原始顺序）
 *
 * 高亮规则：choice 高亮模型选中项；score / noul 高亮概率最高的那一项。
 *
 * @param item 测试结果
 * @returns 概率行列表
 */
function probabilityRowsOf(
    item: BrowserModelTestCase
): { label: string; value: number; picked: boolean }[] {
    if (!item.probabilities) {
        return []
    }
    const entries = Object.entries(item.probabilities)
    const max = entries.reduce((best, [, value]) => Math.max(best, value), 0)
    return entries.map(([label, value]) => ({
        label,
        value,
        picked: item.type === 'choice' ? item.picked === label : value === max && value > 0
    }))
}

/** Laya 推理进程空闲退出草稿（提交时写回浏览器设置） */
const idleUnloadDraft = ref(10)

/** Laya 模型状态文案 */
const layaStateLabel = computed(() => {
    if (!layaModel.value) {
        return '加载中…'
    }
    switch (layaModel.value.state) {
        case 'uninstalled':
            return '未安装（导入模型后可用）'
        case 'loading':
            return '加载中…'
        case 'ready':
            return '就绪（推理在独立子进程运行）'
        case 'error':
            return '错误'
        default:
            return '已停止（首次使用时自动启动）'
    }
})

/**
 * 首次挂载加载（设置页 tab 用 v-if 切换会销毁重建本组件，重建走挂载流程）
 * 与 onActivated 配合：KeepAlive 恢复整棵树时激活钩子触发，两种路径都刷新数据。
 */
onMounted(() => {
    void load()
    startLayaStatusPolling()
})

/** 页面激活时刷新（KeepAlive 恢复时重新拉取；首次挂载由 onMounted 负责，避免重复请求） */
onActivated(() => {
    if (activatedOnce) {
        void load()
    }
    activatedOnce = true
    startLayaStatusPolling()
})

/** 页面离开时停止状态轮询（KeepAlive 缓存下 onUnmounted 不触发，需配对钩子） */
onDeactivated(() => {
    stopLayaStatusPolling()
})

onUnmounted(() => {
    stopLayaStatusPolling()
})

/** 本实例是否已激活过（首次挂载 mounted + activated 先后触发，用标志去重） */
let activatedOnce = false

/** 模型状态轮询定时器（页面激活期间；模型懒启动 / 空闲卸载都在页面外发生，需轮询感知） */
let layaStatusTimer: number | null = null

/** 模型状态轮询间隔（毫秒）：状态变化不频繁，3s 足够"实时"且开销可忽略 */
const LAYA_STATUS_POLL_MS = 3000

/** 启动模型状态轮询（幂等：已在轮询时不重复启动） */
function startLayaStatusPolling(): void {
    if (layaStatusTimer !== null) {
        return
    }
    layaStatusTimer = window.setInterval(() => {
        void refreshLayaStatus()
    }, LAYA_STATUS_POLL_MS)
}

/** 停止模型状态轮询 */
function stopLayaStatusPolling(): void {
    if (layaStatusTimer !== null) {
        window.clearInterval(layaStatusTimer)
        layaStatusTimer = null
    }
}

/** 刷新模型状态（轮询用：失败静默保留上次状态，下一轮自动重试，不打扰用户） */
async function refreshLayaStatus(): Promise<void> {
    try {
        layaModel.value = await desktopApi.browser.modelStatus()
    } catch (error) {
        reportRenderError('browser:model-status', error, 'debug', false)
    }
}

/** 加载 Laya 模型状态、推理进程参数（空闲退出）与模型 API 状态 */
async function load(): Promise<void> {
    const [status, browserSettings] = await Promise.all([
        callApi(() => desktopApi.browser.modelStatus(), '读取模型状态失败'),
        callApi(() => desktopApi.browser.getSettings(), '读取浏览器设置失败')
    ])
    if (status) {
        layaModel.value = status
    }
    if (browserSettings) {
        browserCfg.value = browserSettings
        idleUnloadDraft.value = browserSettings.layaIdleUnloadMin
    }
}

/**
 * 保存浏览器设置补丁（Laya 推理进程参数，自动保存）
 *
 * @param partial 待保存字段
 */
const idleSaving = ref(false)
const idleSaveMessage = ref('空闲时间自动保存，模型文件保留。')
const emit = defineEmits<{ saving: [value: boolean] }>()
watch(
    () => idleSaving.value || layaInstalling.value || layaRemoving.value,
    (value) => emit('saving', value),
    { flush: 'sync' }
)
onUnmounted(() => emit('saving', false))

async function patchBrowser(partial: Partial<BrowserSettings>): Promise<boolean> {
    idleSaving.value = true
    idleSaveMessage.value = '正在保存…'
    const saved = await callApi(
        () => desktopApi.browser.updateSettings(partial),
        '保存决策设置失败'
    )
    idleSaving.value = false
    idleSaveMessage.value = saved ? '已保存，模型文件保留。' : '保存失败，原设置保留，请重试。'
    if (saved) browserCfg.value = saved
    return Boolean(saved)
}

/** 保存空闲释放分钟数，失败或非法输入回退当前值。 */
async function saveIdleUnload(): Promise<void> {
    if (idleSaving.value) return
    const current = browserCfg.value?.layaIdleUnloadMin ?? 10
    const value = idleUnloadDraft.value
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 1440) {
        idleUnloadDraft.value = current
        idleSaveMessage.value = '请输入 0～1440 之间的整数分钟。'
        return
    }
    if (!(await patchBrowser({ layaIdleUnloadMin: value }))) idleUnloadDraft.value = current
}

/** 导入 Laya 模型（主进程弹文件选择框） */
async function installLayaModel(): Promise<void> {
    if (layaInstalling.value) {
        return
    }
    layaInstalling.value = true
    try {
        const status = await callApi(
            () => desktopApi.browser.installModel(),
            '安装模型失败（请确认选择的是 laya-model.zip）'
        )
        // 用户取消选择压缩包：非错误路径，静默返回
        if (status) {
            layaModel.value = status
            if (status.installed) {
                showToast('模型安装完成', 'success')
            }
        }
    } finally {
        layaInstalling.value = false
    }
}

/** 打开测试弹窗（表单默认带可直测样例；同时刷新一次模型状态） */
function openLayaTest(): void {
    layaTestOpen.value = true
    void refreshLayaStatus()
}

/** 关闭测试弹窗（不打断进行中的测试，结果仍会写回卡片） */
function closeLayaTest(): void {
    layaTestOpen.value = false
}

/** 按弹窗表单运行原生能力测试（逐问题按类型校验；结果就地展示并同步卡片） */
async function runLayaTest(): Promise<void> {
    if (layaTesting.value) {
        return
    }
    const questions = layaTestDraft.questions.map((item) => buildTestQuestion(item))
    for (let index = 0; index < questions.length; index++) {
        const error = validateTestQuestion(questions[index], index)
        if (error) {
            showToast(error, 'error')
            return
        }
    }
    layaTesting.value = true
    layaTestResult.value = null
    try {
        const result = await callApi(
            () =>
                desktopApi.browser.testModel({
                    questions,
                    context: layaTestDraft.context.trim()
                }),
            '测试模型失败（可查看模型状态）'
        )
        if (result) {
            layaTestResult.value = result
            showToast(result.ok ? '模型已作答' : '模型未作答', result.ok ? 'success' : 'error')
        }
    } finally {
        layaTesting.value = false
        // 测试会触发模型加载（或暴露加载失败）：立即刷新状态点，不必等下一轮轮询
        void refreshLayaStatus()
    }
}

/**
 * 草稿 → 提交载荷（criteria 按类型解析：noul 保留两行位置，其余过滤空行）
 *
 * @param item 问题草稿
 * @returns 提交用问题
 */
function buildTestQuestion(item: TestQuestionDraft): BrowserModelTestQuestion {
    const lines = item.criteria.split('\n').map((line) => line.trim())
    return {
        type: item.type,
        instructions: item.instructions.trim(),
        criteria: item.type === 'noul' ? lines.slice(0, 2) : lines.filter(Boolean)
    }
}

/**
 * 单个问题的提交前校验（与主进程约束一致，给出定位到问题的提示）
 *
 * @param item 提交用问题
 * @param index 问题下标（从 0 起）
 * @returns 错误提示（合法返回空串）
 */
function validateTestQuestion(item: BrowserModelTestQuestion, index: number): string {
    const at = `问题 ${index + 1}`
    if (!item.instructions) {
        return `${at} 缺少指令文本`
    }
    const filled = item.criteria.filter(Boolean).length
    if (item.type === 'choice' && filled < 2) {
        return `${at}（选择）至少填写两个选项`
    }
    if (item.type === 'score' && filled < 2) {
        return `${at}（打分）至少填写两个等级描述`
    }
    return ''
}

/**
 * JSON 序列化（调试展示；循环引用等异常回退原文本）
 *
 * @param value 待序列化值
 * @returns 缩进后的 JSON 文本
 */
function formatJson(value: unknown): string {
    if (value === undefined || value === null) {
        return '（无）'
    }
    try {
        return JSON.stringify(value, null, 2)
    } catch {
        return String(value)
    }
}

/**
 * 复制 JSON 到系统剪贴板
 *
 * @param value 待复制的值
 */
async function copyJson(value: unknown): Promise<void> {
    try {
        await navigator.clipboard.writeText(formatJson(value))
        showToast('已复制到剪贴板', 'success')
    } catch {
        showToast('复制失败，请手动选择复制', 'error')
    }
}

/** 卸载 Laya 模型（推理进程随之停止，模型文件删除） */
async function confirmRemoveLaya(): Promise<void> {
    if (layaRemoving.value) return
    layaRemoving.value = true
    try {
        const status = await callApi(() => desktopApi.browser.removeModel(), '卸载模型失败')
        if (!status) return
        layaModel.value = status
        layaRemoveOpen.value = false
        layaTestResult.value = null
        showToast('模型已卸载', 'success')
    } finally {
        layaRemoving.value = false
    }
}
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

/* 卡片标题行：标题左 + 操作按钮右 */
.card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 14px;
}

.card-head .setting-title {
    margin-bottom: 0;
}

.setting-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--ink);
    letter-spacing: 0.02em;
}

/* ---------- 本地决策模型（Laya） ---------- */
.card-actions {
    display: flex;
    align-items: center;
    gap: 6px;
}

.setting-desc {
    margin: 0 0 12px;
    font-size: 12px;
    line-height: 1.6;
    color: var(--ink-soft);
}

.setting-desc .mono {
    font-family: var(--font-mono);
    font-size: 11px;
}

/* 卡片内设置行：水平布局（label + 控件 + 提示），覆盖弹窗表单的垂直 form-row */
.laya-card .form-row {
    flex-direction: row;
    align-items: center;
    gap: 10px;
    margin-bottom: 10px;
}

/* 状态块 / 测试结果与首个设置行之间留出间距（这些块只有上边距，与 form-row 相邻会贴住） */
.laya-card .model-status + .form-row,
.laya-card .model-dir + .form-row,
.laya-card .test-result + .form-row {
    margin-top: 12px;
}

/* 末行不再叠加底部外边距（卡片 padding 已提供留白） */
.laya-card .form-row:last-child {
    margin-bottom: 0;
}

/* 测试弹窗候选元素输入（等宽便于对齐「角色 名称」） */
.test-textarea {
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 1.6;
}

.laya-card .form-label {
    flex-shrink: 0;
    width: 76px;
    font-weight: 400;
    color: var(--ink-soft);
}

.laya-card .field {
    flex: 1;
    min-width: 0;
}

.laya-card .field-number {
    flex: 0 0 120px;
}

.form-hint {
    font-size: 11px;
    color: var(--ink-faint);
}

.model-status {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 6px;
    font-size: 12px;
    color: var(--ink);
}

.status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--ink-faint);
    flex-shrink: 0;
}

.status-dot.is-ready {
    background: var(--success);
}

.status-dot.is-loading {
    background: var(--running);
}

.status-dot.is-error {
    background: var(--danger);
}

.status-error {
    font-size: 11px;
    color: var(--danger);
}

.model-dir {
    margin-top: 6px;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-faint);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.test-result {
    margin-top: 12px;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    padding: 10px 12px;
}

.test-head {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 12px;
    font-weight: 600;
    color: var(--ink);
    margin-bottom: 8px;
}

.test-head-meta {
    font-size: 11px;
    font-weight: 400;
    color: var(--ink-faint);
}

.test-debug-btn {
    margin-left: auto;
}

/* ---------- 原生能力测试：问题列表 ---------- */
.test-questions {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-top: 12px;
}

.test-question {
    background: var(--soft);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    padding: 12px 14px;
}

.test-question-head {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
}

.test-question-title {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink);
}

.test-question-type {
    font-size: 11px;
    color: var(--accent);
    background: var(--accent-pale);
    border-radius: 999px;
    padding: 1px 8px;
}

.test-question-head .icon-btn {
    margin-left: auto;
}

.test-add-question {
    align-self: flex-start;
}

.test-type-select {
    width: 180px;
}

/* ---------- 模型 API 使用说明 ---------- */
.api-endpoints {
    margin: 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 12px;
    line-height: 1.7;
    color: var(--ink-soft);
}

.api-endpoints code {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--accent-deep);
    background: var(--accent-pale);
    border-radius: 4px;
    padding: 1px 6px;
    margin-right: 6px;
}

.api-help-note {
    margin: 0;
    font-size: 12px;
    line-height: 1.7;
    color: var(--ink-soft);
}

/* 入参 / 出参说明表（窄屏横向滚动，不撑破弹窗） */
.api-table-wrap {
    overflow-x: auto;
}

.api-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
}

.api-table th {
    text-align: left;
    font-weight: 600;
    color: var(--ink-soft);
    padding: 6px 8px;
    border-bottom: 1px solid var(--line);
    white-space: nowrap;
}

.api-table td {
    padding: 6px 8px;
    border-bottom: 1px solid var(--line);
    color: var(--ink-soft);
    line-height: 1.7;
    vertical-align: top;
}

.api-table tr:last-child td {
    border-bottom: none;
}

.api-table code {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--accent-deep);
    background: var(--accent-pale);
    border-radius: 4px;
    padding: 1px 6px;
}

/* ---------- 测试结果：单条（问题头 + 主答案 + 概率分布） ---------- */
.test-case + .test-case {
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px solid var(--line);
}

.test-case-head {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
}

.test-case-title {
    flex: 1;
    min-width: 0;
    font-size: 12px;
    color: var(--ink);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.test-case-meta {
    flex-shrink: 0;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-faint);
}

/* 主答案行：类型语义标签 + 强调值（选择项 / 期望等级 / 判定结论） */
.test-answer-line {
    display: flex;
    align-items: baseline;
    gap: 10px;
    margin-bottom: 6px;
}

.test-answer-label {
    flex-shrink: 0;
    width: 60px;
    font-size: 11px;
    color: var(--ink-faint);
}

.test-answer-value {
    font-size: 14px;
    font-weight: 600;
    color: var(--accent);
    word-break: break-word;
}

/* ---------- 概率分布（choice 各选项 / score 各等级 / noul true·false） ---------- */
.test-probs {
    display: flex;
    flex-direction: column;
    gap: 4px;
}

.test-prob-row {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 11px;
}

.test-prob-label {
    flex-shrink: 0;
    width: 190px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--ink-soft);
}

.test-prob-row.is-picked .test-prob-label {
    color: var(--ink);
    font-weight: 600;
}

.test-prob-bar {
    flex: 1;
    min-width: 0;
    height: 6px;
    border-radius: 999px;
    background: var(--soft);
    overflow: hidden;
}

.test-prob-fill {
    display: block;
    height: 100%;
    border-radius: 999px;
    background: var(--accent-soft);
    transition: width var(--dur-base) var(--ease-motion);
}

.test-prob-row.is-picked .test-prob-fill {
    background: var(--accent);
}

.test-prob-value {
    flex-shrink: 0;
    width: 52px;
    text-align: right;
    font-family: var(--font-mono);
    color: var(--ink-faint);
}

.test-prob-row.is-picked .test-prob-value {
    color: var(--ink);
}

/* ---------- 调试弹窗（入参 / 出参 JSON） ---------- */
.debug-block {
    margin-bottom: 14px;
}

.debug-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 6px;
}

.debug-title {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-soft);
}

.debug-code {
    margin: 0;
    max-height: 260px;
    overflow: auto;
    background: var(--soft);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    padding: 10px 12px;
    font-family: var(--font-mono);
    font-size: 11px;
    line-height: 1.6;
    color: var(--ink);
    white-space: pre-wrap;
    word-break: break-all;
}

/* ---------- 弹窗表单 / 删除确认 ---------- */
.editor-form {
    display: flex;
    flex-direction: column;
    gap: 12px;
}

.form-row {
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.form-label {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-soft);
}

.delete-tip {
    margin: 0 0 8px;
    font-size: 13px;
    color: var(--ink);
}

.delete-sub {
    margin: 0;
    font-size: 12px;
    color: var(--ink-faint);
}

.danger-text {
    color: var(--ink-faint);
}

.danger-text:hover:not(:disabled) {
    color: var(--danger);
}
</style>
