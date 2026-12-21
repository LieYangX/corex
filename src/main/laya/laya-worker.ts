/**
 * Laya 推理 worker（utilityProcess 子进程，由主进程懒启动 / 空闲卸载）
 *
 * 只做推理：加载模型（Agent.load）→ 接收 load / decide / test 请求 → 配对响应。
 * 引擎为官方 laya-ts 实现的本地副本（src/main/laya/vendor/laya-ts，见 NOTICE.md）。
 * 决策能力测试（test）：直接以 choice 问题（问题文本 + 候选选项）喂模型，
 * 返回模型选择的选项与各选项概率。
 */

import { Agent } from './vendor/laya-ts/src/index.js'
import type { QuestionDef } from './vendor/laya-ts/src/index.js'
import type { LayaTestQuestionInput, LayaWorkerReply, LayaWorkerRequest } from './protocol'

/** utilityProcess 的 parentPort 最小接口 */
interface ParentPortLike {
    on: (event: 'message', listener: (event: { data: LayaWorkerRequest }) => void) => void
    postMessage: (message: LayaWorkerReply) => void
}

const parentPort = (process as unknown as { parentPort?: ParentPortLike }).parentPort

if (!parentPort) {
    // 非 utilityProcess 环境（误当普通脚本执行）：直接退出，避免悬挂
    process.exit(0)
}

/** 已加载的模型实例（懒加载后常驻） */
let agent: Agent | null = null

/**
 * 处理请求分发
 *
 * @param request 请求
 * @returns 结果
 */
async function handle(request: LayaWorkerRequest): Promise<unknown> {
    switch (request.type) {
        case 'load': {
            const modelDir = request.payload?.modelDir
            if (!modelDir) {
                throw new Error('缺少模型目录（modelDir）')
            }
            agent = await Agent.load(modelDir, { device: 'cpu' })
            return { loaded: true }
        }
        case 'decide': {
            const active = requireAgent()
            return active.systemOne(
                request.payload?.state,
                (request.payload?.questions ?? {}) as Record<string, QuestionDef>
            )
        }
        case 'test': {
            // 原生能力测试：任意上下文 + 任意数量 / 类型的问题（choice / score / noul）
            const test = request.payload?.test
            if (!test?.questions?.length) {
                throw new Error('缺少测试数据（test.questions）')
            }
            return runNativeTest(requireAgent(), test.questions, test.context ?? '')
        }
        default: {
            throw new Error(`未知请求类型：${String(request.type)}`)
        }
    }
}

/**
 * 取已加载模型（未加载时报错）
 *
 * @returns 模型实例
 */
function requireAgent(): Agent {
    if (!agent) {
        throw new Error('模型尚未加载（请先发送 load 请求）')
    }
    return agent
}

/** 测试 / API 推理的上下文文本上限（字符；超出截断，避免把状态串撑爆） */
const TEST_STATE_TEXT_LIMIT = 1200

/** 单条测试结果（与 BrowserModelTestCase 对齐；worker 侧避免跨层依赖只做结构一致） */
interface TestCaseResult {
    name: string
    type: 'choice' | 'score' | 'noul'
    answer: string
    picked?: string
    confidence: number
    latencyMs: number
    probabilities?: Record<string, number>
    debug?: { input: unknown; output: unknown }
}

/** 引擎返回的答案（三种类型字段并集；按 type 取用） */
interface RawAnswer {
    type?: string
    /** choice：选中标签 */
    choice?: string
    /** choice / score：各选项概率 */
    probabilities?: Record<string, number>
    /** score：期望等级 */
    score?: number
    /** score：等级描述（键 = 等级序号） */
    legend?: Record<string, string>
    /** noul：true 概率 */
    noul?: number
    /** 校准置信度（max(p)，跨类型可比） */
    answer_confidence?: number
}

/**
 * 用户输入 → 引擎原生的 questions（三种类型各自的 criteria 形状）
 *
 * choice：标签 → 描述（描述留空，只渲染标签本身）；
 * score：等级描述数组（自 0 级起）；
 * noul：false / true 两项描述（空串用引擎默认英文文案）。
 *
 * @param items 用户填写的问题列表
 * @returns 引擎问题表（键 q1 / q2…）
 */
function buildNativeQuestions(items: LayaTestQuestionInput[]): Record<string, QuestionDef> {
    const questions: Record<string, QuestionDef> = {}
    items.forEach((item, index) => {
        const id = `q${index + 1}`
        if (item.type === 'score') {
            questions[id] = {
                type: 'score',
                instructions: item.instructions,
                criteria: item.criteria
            }
            return
        }
        if (item.type === 'noul') {
            questions[id] = {
                type: 'noul',
                instructions: item.instructions,
                criteria: { false: item.criteria[0] ?? '', true: item.criteria[1] ?? '' }
            }
            return
        }
        const criteria: Record<string, string> = {}
        for (const label of item.criteria) {
            criteria[label] = ''
        }
        questions[id] = { type: 'choice', instructions: item.instructions, criteria }
    })
    return questions
}

/**
 * 原生能力测试：任意上下文 + 任意数量 / 类型的问题，返回模型对每个问题的答案
 *
 * 一次前向（systemOne）回答全部问题；state 原样传入（不做浏览器结构包装）。
 *
 * @param active 模型实例
 * @param items 问题列表（choice / score / noul）
 * @param context 上下文（字符串 state；空串 = 无上下文）
 * @returns 逐问题的测试结果
 */
async function runNativeTest(
    active: Agent,
    items: LayaTestQuestionInput[],
    context: string
): Promise<TestCaseResult[]> {
    const questions = buildNativeQuestions(items)
    const state = context.slice(0, TEST_STATE_TEXT_LIMIT)
    const startedAt = Date.now()
    try {
        const outcome = await active.systemOne(state, questions)
        const latencyMs = Date.now() - startedAt
        // 实际入参 / 出参原始 JSON（调试用：UI 可查看模型到底看到了什么、返回了什么）
        const debug = { input: { state, questions }, output: outcome }
        return items.map((item, index) => {
            const raw = outcome.answers?.[`q${index + 1}`] as RawAnswer | undefined
            return { ...toCase(item, raw, latencyMs), debug }
        })
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return items.map((item) => ({
            name: item.instructions,
            type: item.type,
            answer: `失败：${message}`,
            confidence: 0,
            latencyMs: Date.now() - startedAt
        }))
    }
}

/**
 * 单条答案 → 测试结果（按问题类型提取字段）
 *
 * @param item 问题输入（类型 + 指令）
 * @param raw 引擎答案
 * @param latencyMs 推理耗时（本次前向共享）
 * @returns 测试结果
 */
function toCase(
    item: LayaTestQuestionInput,
    raw: RawAnswer | undefined,
    latencyMs: number
): TestCaseResult {
    const base = {
        name: item.instructions,
        type: item.type,
        confidence: raw?.answer_confidence ?? 0,
        latencyMs
    }
    if (item.type === 'score') {
        return {
            ...base,
            // 期望等级保留两位小数（加权分，可为小数）
            answer: raw?.score !== undefined ? raw.score.toFixed(2) : '（无答案）',
            probabilities: mapScoreProbabilities(raw)
        }
    }
    if (item.type === 'noul') {
        return {
            ...base,
            answer: raw?.noul !== undefined ? String(raw.noul) : '（无答案）',
            probabilities: buildNoulProbabilities(item, raw?.noul)
        }
    }
    const picked = raw?.choice
    return {
        ...base,
        answer: picked ?? '（无答案）',
        picked,
        probabilities: raw?.probabilities
    }
}

/**
 * score 概率表 → UI 文案（等级 + 描述）
 *
 * @param raw 引擎答案
 * @returns 「第 N 级」/「第 N 级：描述」→ 概率
 */
function mapScoreProbabilities(raw: RawAnswer | undefined): Record<string, number> | undefined {
    const probabilities = raw?.probabilities
    if (!probabilities) {
        return undefined
    }
    const legend = raw?.legend ?? {}
    const mapped: Record<string, number> = {}
    for (const [level, value] of Object.entries(probabilities)) {
        const description = legend[level]
        mapped[description ? `第 ${level} 级：${description}` : `第 ${level} 级`] = value
    }
    return mapped
}

/**
 * noul 概率表（true / false 两行，带用户填的判定描述）
 *
 * @param item 问题输入（criteria[0] = false 描述，criteria[1] = true 描述）
 * @param noul true 概率（缺失时返回 undefined）
 * @returns 标签 → 概率
 */
function buildNoulProbabilities(
    item: LayaTestQuestionInput,
    noul: number | undefined
): Record<string, number> | undefined {
    if (noul === undefined) {
        return undefined
    }
    const falseDescription = item.criteria[0]
    const trueDescription = item.criteria[1]
    return {
        [`true${trueDescription ? `（${trueDescription}）` : ''}`]: noul,
        [`false${falseDescription ? `（${falseDescription}）` : ''}`]: Number((1 - noul).toFixed(4))
    }
}

parentPort.on('message', (event) => {
    void (async () => {
        const request = event.data
        try {
            const result = await handle(request)
            parentPort.postMessage({ id: request.id, ok: true, result })
        } catch (error) {
            parentPort.postMessage({
                id: request.id,
                ok: false,
                error: error instanceof Error ? error.message : String(error)
            })
        }
    })()
})
