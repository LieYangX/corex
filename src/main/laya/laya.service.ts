/**
 * Laya 本地决策模型服务（由程序托管：懒启动 → 就绪 → 空闲卸载 → 退出清理）
 *
 * 推理跑在 utilityProcess（out/main/laya-worker.js，与 RAG worker 同模式），
 * 主进程只做编排：状态机 / 请求配对 / 超时 / 空闲卸载 / 安装与测试入口。
 */

import { join } from 'node:path'
import { dialog, utilityProcess, type UtilityProcess } from 'electron'
import type {
    BrowserModelStatus,
    BrowserModelTestCase,
    BrowserModelTestInput,
    BrowserModelTestQuestion,
    BrowserModelTestResult
} from '@shared/types'
import type { LayaTestQuestionInput } from './protocol'
import { getAppDataPath } from '../utils/app-data-path'
import { logger } from '../utils/logger'
import { getBrowserSettings } from '../services/settings.service'
import {
    getLayaFileStatus,
    installLayaModelFiles,
    removeLayaModelFiles,
    LAYA_SIZE_HINT,
    LAYA_ZIP_NAME
} from './laya-model'
import type { LayaWorkerReply, LayaWorkerRequest } from './protocol'

/** 推理 worker 状态 */
export type LayaState = 'stopped' | 'loading' | 'ready' | 'error'

/** 模型加载超时（毫秒，首次加载大模型可能较慢） */
const LOAD_TIMEOUT_MS = 300_000

/** 单次决策超时（毫秒） */
const DECIDE_TIMEOUT_MS = 60_000

/** 测试超时（毫秒） */
const TEST_TIMEOUT_MS = 180_000

/** 选择问题的最少选项数（至少两个才有选择意义） */
const MIN_CHOICE_OPTIONS = 2

/** 打分问题的最少等级数（至少两级才有区分度） */
const MIN_SCORE_LEVELS = 2

/** 推理 worker 实例 */
let worker: UtilityProcess | null = null

/** 状态机 */
let state: LayaState = 'stopped'

/** 最近一次错误 */
let lastError: string | null = null

/** 进行中的加载（去重并发加载） */
let loading: Promise<void> | null = null

/** 空闲卸载定时器 */
let idleTimer: NodeJS.Timeout | null = null

/** 请求配对表 */
const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
>()

/** 请求编号 */
let nextRequestId = 1

/** 模型根目录（data/models） */
function getModelsDir(): string {
    return getAppDataPath('models')
}

/**
 * 读取模型状态（文件 + 运行状态）
 *
 * @returns 模型状态
 */
export function getLayaModelStatus(): BrowserModelStatus {
    const fileStatus = getLayaFileStatus(getModelsDir())
    const effectiveState: BrowserModelStatus['state'] = !fileStatus.installed
        ? 'uninstalled'
        : state
    return {
        installed: fileStatus.installed,
        dir: fileStatus.dir,
        zipName: LAYA_ZIP_NAME,
        sizeHint: LAYA_SIZE_HINT,
        state: effectiveState,
        message: lastError ?? undefined
    }
}

/**
 * Laya 推理进程运行状态（首页「本地模型」卡片用）
 *
 * @returns 模型是否安装 + 推理状态 + 进程号（未启动为 null）
 */
export function getLayaRuntimeStats(): {
    installed: boolean
    state: LayaState
    pid: number | null
} {
    const fileStatus = getLayaFileStatus(getModelsDir())
    return {
        installed: fileStatus.installed,
        state,
        pid: worker?.pid ?? null
    }
}

/**
 * 安装模型（zip 路径缺省时弹系统选择框）
 *
 * @param zipPath zip 绝对路径
 * @returns 安装后的模型状态；用户取消选择压缩包时返回 null
 */
export async function installLayaModel(zipPath?: string): Promise<BrowserModelStatus | null> {
    const source = zipPath ?? (await pickZipFile())
    if (!source) {
        // 用户取消选择属正常操作，不是错误（调用方按 null 静默处理）
        logger.info('[Laya] 已取消选择模型压缩包')
        return null
    }
    stopLaya('安装新模型前先停止推理')
    installLayaModelFiles(getModelsDir(), source)
    logger.info(`[Laya] 模型安装完成：${getLayaFileStatus(getModelsDir()).dir}`)
    return getLayaModelStatus()
}

/**
 * 卸载模型（先停推理进程）
 *
 * @returns 卸载后的模型状态
 */
export function removeLayaModel(): BrowserModelStatus {
    stopLaya('卸载模型')
    removeLayaModelFiles(getModelsDir())
    logger.info('[Laya] 模型已卸载')
    return getLayaModelStatus()
}

/**
 * 测试模型的原生能力（任意上下文 + 任意数量 / 类型的问题）
 *
 * 直接映射引擎的 `systemOne(state, questions)`：state 原样传入（不做浏览器结构包装），
 * questions 支持引擎全部三种类型（choice / score / noul），一次前向全部作答；
 * 返回逐问题的答案、概率分布与原始入参 / 出参 JSON（调试用）。
 *
 * @param input 测试输入（questions 至少一个，各类型按其约束校验）
 * @returns 测试结果（逐问题答案 / 置信度 / 概率 / 耗时 / 调试 JSON）
 */
export async function testLayaModel(
    input?: BrowserModelTestInput
): Promise<BrowserModelTestResult> {
    const startedAt = Date.now()
    const fileStatus = getLayaFileStatus(getModelsDir())
    if (!fileStatus.installed) {
        return {
            ok: false,
            totalMs: 0,
            cases: [],
            message: '模型未安装：请先导入 laya-model.zip'
        }
    }
    // 原生能力测试：逐问题按类型校验（UI 已拦截，这里兜底 IPC / HTTP 直调）
    const normalized = normalizeTestQuestions(input?.questions)
    if ('error' in normalized) {
        return { ok: false, totalMs: 0, cases: [], message: normalized.error }
    }
    const context = typeof input?.context === 'string' ? input.context.trim() : ''
    try {
        await ensureLayaReady()
    } catch (error) {
        return {
            ok: false,
            totalMs: Date.now() - startedAt,
            cases: [],
            message: `模型加载失败：${getErrorMessage(error)}`
        }
    }
    try {
        const cases = await request<BrowserModelTestCase[]>(
            'test',
            { test: { questions: normalized.questions, context } },
            TEST_TIMEOUT_MS
        )
        return {
            ok: cases.length > 0 && cases.every((item) => !item.answer.startsWith('失败')),
            totalMs: Date.now() - startedAt,
            cases
        }
    } catch (error) {
        return {
            ok: false,
            totalMs: Date.now() - startedAt,
            cases: [],
            message: getErrorMessage(error)
        }
    }
}

/**
 * 校验并规范化测试问题（三种类型各自的约束）
 *
 * 任一问题不合法即整体报错（静默丢弃会让"少跑了一个问题"难以察觉）。
 *
 * @param items 用户填写的问题列表
 * @returns 规范化后的问题列表，或中文错误提示
 */
function normalizeTestQuestions(
    items: BrowserModelTestQuestion[] | undefined
): { questions: LayaTestQuestionInput[] } | { error: string } {
    if (!Array.isArray(items) || items.length === 0) {
        return { error: '缺少测试问题：请至少填写一个问题' }
    }
    const questions: LayaTestQuestionInput[] = []
    for (let index = 0; index < items.length; index++) {
        const item = items[index]
        const at = `问题 ${index + 1}`
        const instructions = typeof item?.instructions === 'string' ? item.instructions.trim() : ''
        if (!instructions) {
            return { error: `${at} 缺少指令文本` }
        }
        const type = item.type === 'score' || item.type === 'noul' ? item.type : ('choice' as const)
        const criteria = (Array.isArray(item.criteria) ? item.criteria : []).map((value) =>
            typeof value === 'string' ? value.trim() : ''
        )
        if (type === 'choice') {
            const labels = criteria.filter(Boolean)
            if (labels.length < MIN_CHOICE_OPTIONS) {
                return { error: `${at}（选择）至少需要 ${MIN_CHOICE_OPTIONS} 个选项` }
            }
            questions.push({ type, instructions, criteria: labels })
            continue
        }
        if (type === 'score') {
            const levels = criteria.filter(Boolean)
            if (levels.length < MIN_SCORE_LEVELS) {
                return { error: `${at}（打分）至少需要 ${MIN_SCORE_LEVELS} 个等级描述` }
            }
            questions.push({ type, instructions, criteria: levels })
            continue
        }
        // noul：false / true 两行描述（空串用引擎默认英文文案）
        questions.push({ type, instructions, criteria: [criteria[0] ?? '', criteria[1] ?? ''] })
    }
    return { questions }
}

/**
 * 原生推理（对外 API 用）：state 与 questions 原样透传引擎 systemOne
 *
 * 与测试弹窗同一条原生路径（不经浏览器决策层封装）；questions 的合法性
 * 由引擎校验（checkQuestion），非法时抛出带定位的异常。
 *
 * @param state 上下文（任意可序列化值，字符串直接用）
 * @param questions 引擎原生问题表（choice / score / noul）
 * @returns 引擎原始返回（model / answers / usage）
 * @throws 模型未安装 / 加载失败 / 推理超时
 */
export async function decideNative(
    state: unknown,
    questions: Record<string, unknown>
): Promise<{ model?: string; answers?: Record<string, unknown>; usage?: unknown }> {
    await ensureLayaReady()
    resetIdleTimer()
    return request('decide', { state, questions }, DECIDE_TIMEOUT_MS)
}

/**
 * 确保推理进程就绪（懒启动 + 并发去重）
 *
 * @throws 模型未安装 / 加载失败时抛出异常
 */
export async function ensureLayaReady(): Promise<void> {
    const fileStatus = getLayaFileStatus(getModelsDir())
    if (!fileStatus.installed) {
        throw new Error(
            'Laya 决策模型未安装：请在「设置 → 决策模型」导入 laya-model.zip，' +
                '或改用 browser_observe + 原生工具逐步操作'
        )
    }
    if (state === 'ready' && worker) {
        resetIdleTimer()
        return
    }
    if (loading) {
        return loading
    }
    state = 'loading'
    lastError = null
    loading = (async () => {
        try {
            if (!worker) {
                spawnWorker()
            }
            await request('load', { modelDir: fileStatus.dir }, LOAD_TIMEOUT_MS)
            state = 'ready'
            logger.info('[Laya] 推理进程就绪')
            resetIdleTimer()
        } catch (error) {
            lastError = getErrorMessage(error)
            state = 'error'
            if (worker) {
                worker.kill()
                worker = null
            }
            throw error
        } finally {
            loading = null
        }
    })()
    return loading
}

/**
 * 停止推理进程（空闲卸载 / 退出清理 / 卸载模型）
 *
 * @param reason 停止原因（日志用）
 */
export function stopLaya(reason = '退出清理'): void {
    if (idleTimer) {
        clearTimeout(idleTimer)
        idleTimer = null
    }
    if (worker) {
        worker.kill()
        worker = null
        logger.info(`[Laya] 推理进程已停止（${reason}）`)
    }
    for (const [id, entry] of pending) {
        entry.reject(new Error('Laya 推理进程已停止'))
        pending.delete(id)
    }
    state = 'stopped'
}

/** 进程退出清理（bootstrap before-quit 调用） */
export function stopLayaOnQuit(): void {
    stopLaya('应用退出')
}

/**
 * 启动推理子进程并挂接消息 / 退出处理
 */
function spawnWorker(): void {
    worker = utilityProcess.fork(join(__dirname, 'laya-worker.js'), [], {
        serviceName: 'corex-laya'
    })
    worker.on('message', (message: LayaWorkerReply) => {
        const entry = pending.get(message.id)
        if (!entry) {
            return
        }
        pending.delete(message.id)
        if (message.ok) {
            entry.resolve(message.result)
        } else {
            entry.reject(new Error(message.error ?? 'Laya 推理失败'))
        }
    })
    worker.on('exit', () => {
        worker = null
        for (const [id, entry] of pending) {
            entry.reject(new Error('Laya 推理进程已退出'))
            pending.delete(id)
        }
        if (state === 'ready' || state === 'loading') {
            state = 'error'
            lastError = 'Laya 推理进程意外退出'
        }
    })
}

/**
 * 发送请求并等待配对响应（带超时）
 *
 * @param type 请求类型
 * @param payload 载荷
 * @param timeoutMs 超时毫秒
 * @returns 响应结果
 */
function request<T>(
    type: LayaWorkerRequest['type'],
    payload: LayaWorkerRequest['payload'],
    timeoutMs: number
): Promise<T> {
    if (!worker) {
        return Promise.reject(new Error('Laya 推理进程未启动'))
    }
    const id = nextRequestId
    nextRequestId += 1
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
            pending.delete(id)
            reject(new Error(`Laya 推理超时（${timeoutMs}ms）`))
        }, timeoutMs)
        pending.set(id, {
            resolve: (value) => {
                clearTimeout(timer)
                resolve(value as T)
            },
            reject: (error) => {
                clearTimeout(timer)
                reject(error)
            }
        })
        const message: LayaWorkerRequest = { id, type, payload }
        worker?.postMessage(message)
    })
}

/**
 * 重置空闲卸载定时器（0 = 常驻不卸载）
 */
function resetIdleTimer(): void {
    if (idleTimer) {
        clearTimeout(idleTimer)
        idleTimer = null
    }
    const minutes = getBrowserSettings().layaIdleUnloadMin
    if (!minutes || !worker) {
        return
    }
    idleTimer = setTimeout(() => stopLaya('空闲卸载'), minutes * 60_000)
    idleTimer.unref?.()
}

/**
 * 弹出模型压缩包选择框
 *
 * @returns zip 路径（取消返回 null）
 */
async function pickZipFile(): Promise<string | null> {
    const result = await dialog.showOpenDialog({
        title: '选择 Laya 模型压缩包',
        filters: [{ name: '模型包', extensions: ['zip'] }],
        properties: ['openFile']
    })
    if (result.canceled || !result.filePaths.length) {
        return null
    }
    return result.filePaths[0]
}

/**
 * 异常转文本
 *
 * @param error 异常
 * @returns 错误信息
 */
function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}
