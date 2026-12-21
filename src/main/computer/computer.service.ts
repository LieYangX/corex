/**
 * 桌面操作服务（computer_* 工具的执行后端）
 *
 * 用一个常驻 PowerShell 助手进程承载截屏与键鼠注入：
 * - 常驻是为了把每步开销压到几十毫秒（每次冷启动 PowerShell 要 300ms 以上）
 * - 助手通过 stdin / stdout 逐行交换 JSON，主进程不拼接任何 shell 字符串
 * - 截图为虚拟屏物理像素，鼠标同坐标系；模型看到的视图坐标按最近一次截图的缩放比换算
 * - 每次操作都会广播活动状态，渲染层据此显示「AI 正在操作」遮罩
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { clipboard, nativeImage } from 'electron'
import type { ComputerActivity } from '@shared/types'
import { getAppDataPath } from '../utils/app-data-path'
import { logger } from '../utils/logger'
import { HELPER_SCRIPT } from './helper-script'
import { hideComputerOverlay, touchComputerOverlay } from './overlay-window'

/** 截图传给模型时的最大宽度（控制图片体积，坐标按同比例换算） */
const VIEW_MAX_WIDTH = 1568

/** 单步操作等待助手响应的超时（毫秒） */
const REQUEST_TIMEOUT_MS = 15000

/** 文本粘贴后等待剪贴板生效的时长（毫秒） */
const PASTE_DELAY_MS = 150

/** 助手单条响应 */
interface HelperReply {
    /** 请求序号，与发出的命令对齐 */
    id: number
    /** 是否成功 */
    ok: boolean
    /** 成功时的业务数据 */
    data?: Record<string, unknown>
    /** 失败原因 */
    error?: string
}

/** 一次截图的完整结果 */
export interface ScreenShot {
    /** 截图文件绝对路径 */
    path: string
    /** 物理宽度 */
    width: number
    /** 物理高度 */
    height: number
    /** 视图宽度（缩放后） */
    viewWidth: number
    /** 视图高度（缩放后） */
    viewHeight: number
    /** 视图坐标 → 物理坐标的缩放比 */
    scale: number
    /** 虚拟屏原点物理坐标（多显示器时为负） */
    originX: number
    /** 虚拟屏原点物理坐标（多显示器时为负） */
    originY: number
    /** PNG 字节数 */
    bytes: number
    /** PNG 的 base64（供 MCP 图片内容块） */
    base64: string
}

/** 等待中的请求 */
interface PendingRequest {
    /** 成功回调 */
    resolve: (reply: HelperReply) => void
    /** 失败回调 */
    reject: (error: Error) => void
    /** 超时定时器 */
    timer: ReturnType<typeof setTimeout>
}

/**
 * 解析本机 PowerShell 可执行文件
 *
 * 优先 PowerShell 7（启动快、UTF-8 处理稳），退回系统自带的 Windows PowerShell。
 *
 * @returns 可执行文件路径
 */
function resolvePowerShellPath(): string {
    const programFiles = process.env['ProgramFiles']
    if (programFiles) {
        const pwsh7 = join(programFiles, 'PowerShell', '7', 'pwsh.exe')
        if (existsSync(pwsh7)) {
            return pwsh7
        }
    }
    const systemRoot = process.env['SystemRoot'] ?? 'C:\\Windows'
    const legacy = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    return existsSync(legacy) ? legacy : 'powershell.exe'
}

/**
 * 广播 AI 桌面操作活动状态
 *
 * 只驱动独立的全屏遮罩窗口（不是 CoreX 页面内的 DOM）：
 * 遮罩对截图不可见、不拦截鼠标，因此不影响 AI 读取画面和执行点击。
 *
 * @param activity 活动状态
 */
function broadcastActivity(activity: ComputerActivity): void {
    touchComputerOverlay(activity.active ? activity.action : undefined)
}

/** 桌面操作服务 */
class ComputerService {
    /** 助手进程 */
    private child: ChildProcessWithoutNullStreams | null = null

    /** 助手 stdout 行读取器 */
    private reader: ReturnType<typeof createInterface> | null = null

    /** 等待响应的请求表 */
    private pending = new Map<number, PendingRequest>()

    /** 请求序号 */
    private seq = 0

    /** 启动中的 Promise（避免并发重复启动） */
    private starting: Promise<void> | null = null

    /** 助手 stderr 尾部（启动失败时用于报错） */
    private stderrTail = ''

    /** 最近一次截图的坐标换算参数 */
    private lastShot: { scale: number; originX: number; originY: number } | null = null

    /** 正在执行的操作计数 */
    private activeCount = 0

    /** 本轮使用开始时间 */
    private activeSince = 0

    /**
     * 执行一次带活动标记的操作
     *
     * @param action 动作名（遮罩上展示）
     * @param run 实际操作
     * @returns 操作结果
     */
    private async withActivity<T>(action: string, run: () => Promise<T>): Promise<T> {
        this.beginActivity(action)
        try {
            return await run()
        } finally {
            this.endActivity()
        }
    }

    /**
     * 开始一次操作：广播遮罩显示
     *
     * @param action 动作名
     */
    private beginActivity(action: string): void {
        this.activeCount += 1
        if (this.activeCount === 1) {
            this.activeSince = Date.now()
        }
        broadcastActivity({ active: true, action, since: this.activeSince })
    }

    /**
     * 结束一次操作：全部结束后广播遮罩隐藏
     */
    private endActivity(): void {
        this.activeCount = Math.max(0, this.activeCount - 1)
        if (this.activeCount === 0) {
            broadcastActivity({ active: false })
        }
    }

    /**
     * 确保助手进程已就绪
     *
     * @returns 就绪后的 Promise
     */
    private async ensureStarted(): Promise<void> {
        if (this.child && !this.child.killed) {
            return
        }
        if (!this.starting) {
            this.starting = this.spawnHelper().finally(() => {
                this.starting = null
            })
        }
        await this.starting
    }

    /**
     * 落盘脚本并启动助手进程
     */
    private async spawnHelper(): Promise<void> {
        const dir = getAppDataPath('computer')
        mkdirSync(dir, { recursive: true })
        const scriptPath = join(dir, 'helper.ps1')
        // 带 BOM 落盘：Windows PowerShell 5.1 只有看到 BOM 才按 UTF-8 解析中文注释
        const payload = `\uFEFF${HELPER_SCRIPT}`
        const existing = existsSync(scriptPath) ? readFileSync(scriptPath, 'utf-8') : ''
        if (existing !== payload) {
            writeFileSync(scriptPath, payload, 'utf-8')
        }

        const executable = resolvePowerShellPath()
        const child = spawn(
            executable,
            ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
            { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
        )
        this.child = child
        this.stderrTail = ''

        child.stderr.on('data', (chunk: Buffer) => {
            this.stderrTail = `${this.stderrTail}${chunk.toString('utf-8')}`.slice(-2000)
        })

        const reader = createInterface({ input: child.stdout })
        this.reader = reader
        reader.on('line', (line: string) => this.handleLine(line))

        child.on('error', (error: Error) => {
            logger.error(`[桌面操作] 助手启动失败：${error.message}`)
            this.failAll(new Error(`桌面操作助手启动失败：${error.message}`))
        })

        child.on('exit', (code) => {
            logger.warn(`[桌面操作] 助手进程退出（code=${code ?? 'null'}）`)
            this.child = null
            this.reader?.close()
            this.reader = null
            this.failAll(
                new Error(
                    `桌面操作助手已退出${this.stderrTail ? `：${this.stderrTail.trim()}` : ''}`
                )
            )
        })

        await new Promise<void>((resolvePromise, rejectPromise) => {
            const timer = setTimeout(() => {
                rejectPromise(new Error(`桌面操作助手启动超时：${this.stderrTail.trim()}`))
            }, 10000)
            const onFail = (error: Error): void => {
                clearTimeout(timer)
                rejectPromise(error)
            }
            child.once('error', onFail)
            void this.request('ping', {}, 8000)
                .then(() => {
                    clearTimeout(timer)
                    resolvePromise()
                })
                .catch((error: Error) => {
                    clearTimeout(timer)
                    rejectPromise(error)
                })
        })
        logger.info(`[桌面操作] 助手就绪：${executable}`)
    }

    /**
     * 处理助手返回的一行结果
     *
     * @param line JSON 文本
     */
    private handleLine(line: string): void {
        const text = line.trim()
        if (!text) {
            return
        }
        let reply: HelperReply
        try {
            reply = JSON.parse(text) as HelperReply
        } catch {
            logger.warn(`[桌面操作] 无法解析助手输出：${text.slice(0, 200)}`)
            return
        }
        const pending = this.pending.get(reply.id)
        if (!pending) {
            return
        }
        clearTimeout(pending.timer)
        this.pending.delete(reply.id)
        pending.resolve(reply)
    }

    /**
     * 发送一条命令并等待结果
     *
     * @param cmd 命令名
     * @param payload 参数
     * @param timeoutMs 超时毫秒
     * @returns 助手返回的业务数据
     */
    private async request(
        cmd: string,
        payload: Record<string, unknown>,
        timeoutMs = REQUEST_TIMEOUT_MS
    ): Promise<Record<string, unknown>> {
        await this.ensureStarted()
        const child = this.child
        if (!child || child.killed) {
            throw new Error('桌面操作助手未就绪')
        }
        const id = ++this.seq
        const reply = await new Promise<HelperReply>((resolvePromise, rejectPromise) => {
            const timer = setTimeout(() => {
                this.pending.delete(id)
                rejectPromise(new Error(`桌面操作超时（${cmd}）`))
            }, timeoutMs)
            this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer })
            child.stdin.write(`${JSON.stringify({ id, cmd, ...payload })}\n`)
        })
        if (!reply.ok) {
            throw new Error(reply.error || `桌面操作失败（${cmd}）`)
        }
        return reply.data ?? {}
    }

    /**
     * 让所有等待中的请求失败
     *
     * @param error 失败原因
     */
    private failAll(error: Error): void {
        for (const [, pending] of this.pending) {
            clearTimeout(pending.timer)
            pending.reject(error)
        }
        this.pending.clear()
    }

    /**
     * 视图坐标转物理坐标
     *
     * 模型给的是它在截图上看到的坐标；没有截图记录时按物理坐标原样处理。
     *
     * @param x 视图横坐标
     * @param y 视图纵坐标
     * @returns 物理坐标
     */
    private toPhysical(x: number, y: number): { x: number; y: number } {
        const shot = this.lastShot
        if (!shot || shot.scale === 1) {
            return { x: Math.round(x), y: Math.round(y) }
        }
        return {
            x: Math.round(shot.originX + x / shot.scale),
            y: Math.round(shot.originY + y / shot.scale)
        }
    }

    /**
     * 截取整个虚拟屏并返回模型可读的视图
     *
     * @returns 截图信息（含 base64）
     */
    async screenshot(): Promise<ScreenShot> {
        return this.withActivity('截图', async () => {
            const dir = getAppDataPath('computer', 'shots')
            mkdirSync(dir, { recursive: true })
            const path = join(dir, `screen-${Date.now()}.png`)
            const data = await this.request('screenshot', { path })
            const image = nativeImage.createFromPath(path)
            if (image.isEmpty()) {
                throw new Error(`截图读取失败：${path}`)
            }
            const size = image.getSize()
            const scale = size.width > VIEW_MAX_WIDTH ? VIEW_MAX_WIDTH / size.width : 1
            const view =
                scale < 1 ? image.resize({ width: VIEW_MAX_WIDTH, quality: 'good' }) : image
            const viewSize = view.getSize()
            const buffer = view.toPNG()
            this.lastShot = {
                scale,
                originX: Number(data.originX ?? 0),
                originY: Number(data.originY ?? 0)
            }
            return {
                path,
                width: size.width,
                height: size.height,
                viewWidth: viewSize.width,
                viewHeight: viewSize.height,
                scale,
                originX: Number(data.originX ?? 0),
                originY: Number(data.originY ?? 0),
                bytes: buffer.length,
                base64: buffer.toString('base64')
            }
        })
    }

    /**
     * 读取屏幕与光标信息
     *
     * @returns 屏幕尺寸与原点
     */
    async info(): Promise<Record<string, unknown>> {
        return this.withActivity('读取屏幕信息', () => this.request('info', {}))
    }

    /**
     * 移动鼠标
     *
     * @param x 视图横坐标
     * @param y 视图纵坐标
     * @returns 实际物理坐标
     */
    async move(x: number, y: number): Promise<{ x: number; y: number }> {
        return this.withActivity('移动鼠标', async () => {
            const point = this.toPhysical(x, y)
            await this.request('move', point)
            return point
        })
    }

    /**
     * 点击鼠标
     *
     * @param x 视图横坐标
     * @param y 视图纵坐标
     * @param button 按键（left / right / middle）
     * @param count 点击次数
     * @returns 实际物理坐标与次数
     */
    async click(
        x: number,
        y: number,
        button: 'left' | 'right' | 'middle',
        count: number
    ): Promise<{ x: number; y: number; button: string; count: number }> {
        return this.withActivity('点击', async () => {
            const point = this.toPhysical(x, y)
            await this.request('click', { ...point, button, count })
            return { ...point, button, count }
        })
    }

    /**
     * 滚动滚轮
     *
     * @param delta 增量（正数向上，负数向下，一格 120）
     * @param x 可选视图横坐标（先把鼠标移过去）
     * @param y 可选视图纵坐标
     * @returns 实际增量
     */
    async scroll(delta: number, x?: number, y?: number): Promise<{ delta: number }> {
        return this.withActivity('滚动', async () => {
            const payload: Record<string, unknown> = { delta }
            if (x !== undefined && y !== undefined) {
                const point = this.toPhysical(x, y)
                payload.x = point.x
                payload.y = point.y
            }
            await this.request('scroll', payload)
            return { delta }
        })
    }

    /**
     * 按住左键拖拽
     *
     * @param fromX 起点视图横坐标
     * @param fromY 起点视图纵坐标
     * @param toX 终点视图横坐标
     * @param toY 终点视图纵坐标
     * @returns 起止物理坐标
     */
    async drag(
        fromX: number,
        fromY: number,
        toX: number,
        toY: number
    ): Promise<{ fromX: number; fromY: number; toX: number; toY: number }> {
        return this.withActivity('拖拽', async () => {
            const from = this.toPhysical(fromX, fromY)
            const to = this.toPhysical(toX, toY)
            await this.request('drag', {
                fromX: from.x,
                fromY: from.y,
                toX: to.x,
                toY: to.y
            })
            return { fromX: from.x, fromY: from.y, toX: to.x, toY: to.y }
        })
    }

    /**
     * 按下组合键
     *
     * @param keys 组合键文本（如 ctrl+c / alt+tab）
     * @returns 实际按键
     */
    async pressKeys(keys: string): Promise<{ keys: string }> {
        return this.withActivity('按键', async () => {
            await this.request('key', { keys })
            return { keys }
        })
    }

    /**
     * 输入文本（走剪贴板，兼容中文；粘贴后恢复原剪贴板）
     *
     * @param text 待输入文本
     * @returns 输入字符数
     */
    /**
     * 输入文本
     *
     * 两种方式：
     * - clipboard：写剪贴板 + Ctrl+V，兼容性最好（默认）
     * - unicode：SendInput 直接投递 Unicode 字符，不碰剪贴板；
     *   部分 Chromium / 游戏自绘控件可能丢字，失败时建议换回 clipboard
     *
     * @param text 待输入文本
     * @param method 输入方式
     * @returns 输入字符数与实际方式
     */
    async typeText(
        text: string,
        method: 'clipboard' | 'unicode' = 'clipboard'
    ): Promise<{ length: number; method: string }> {
        return this.withActivity('输入文本', async () => {
            if (method === 'unicode') {
                await this.request('type_unicode', { text })
                return { length: text.length, method }
            }
            const previous = clipboard.readText()
            clipboard.writeText(text)
            try {
                await this.request('key', { keys: 'ctrl+v' })
                await new Promise<void>((resolvePromise) => {
                    setTimeout(resolvePromise, PASTE_DELAY_MS)
                })
            } finally {
                clipboard.writeText(previous)
            }
            return { length: text.length, method }
        })
    }

    /**
     * 停止助手进程（应用退出时调用）
     */
    stop(): void {
        const child = this.child
        this.child = null
        this.reader?.close()
        this.reader = null
        this.failAll(new Error('桌面操作助手已停止'))
        if (child && !child.killed) {
            child.stdin.end()
            child.kill()
        }
    }
}

/** 服务单例 */
let instance: ComputerService | null = null

/**
 * 取桌面操作服务单例
 *
 * @returns 服务实例
 */
export function getComputerService(): ComputerService {
    if (!instance) {
        instance = new ComputerService()
    }
    return instance
}

/**
 * 停止桌面操作服务（应用退出时释放助手进程）
 */
export function stopComputerService(): void {
    hideComputerOverlay()
    instance?.stop()
    instance = null
}
