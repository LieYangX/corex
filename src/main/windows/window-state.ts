/**
 * 主窗口状态记忆
 *
 * 持久化主窗口的位置 / 尺寸 / 最大化状态到 data/window-state.json，
 * 下次启动时恢复：上次最大化则启动即最大化，否则恢复上次的窗口位置与大小。
 * 最小化属于瞬时状态，不恢复（避免应用启动后藏进任务栏）。
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { screen, type BrowserWindow, type Rectangle } from 'electron'
import { getAppDataPath } from '../utils/app-data-path'

/** 窗口状态文件名（位于程序数据目录） */
const WINDOW_STATE_FILE = 'window-state.json'

/** 窗口最小宽高（与主窗口 minWidth / minHeight 一致，用于校验持久化值） */
const MIN_WIDTH = 800
const MIN_HEIGHT = 600

/** 持久化的窗口状态 */
export interface WindowState {
    x: number
    y: number
    width: number
    height: number
    /** 上次是否处于最大化 */
    isMaximized: boolean
}

/** 读取到的窗口状态缓存（避免重复读盘） */
let cached: WindowState | null = null

/**
 * 读取并校验持久化的窗口状态
 *
 * 校验：字段齐全且为数字、尺寸不低于最小合理值、窗口至少部分落在某个屏幕内；
 * 不合法时返回 null，由调用方回退默认居中尺寸（如外接屏被拔掉、记录损坏）。
 *
 * @returns 窗口状态（无记录或不合法时为 null）
 */
export function loadWindowState(): WindowState | null {
    if (cached) {
        return cached
    }
    let raw: unknown
    try {
        raw = JSON.parse(readFileSync(getAppDataPath(WINDOW_STATE_FILE), 'utf-8'))
    } catch {
        // 文件不存在或内容损坏：按首次启动处理
        return null
    }
    const state = raw as Partial<WindowState>
    if (
        typeof state.x !== 'number' ||
        typeof state.y !== 'number' ||
        typeof state.width !== 'number' ||
        typeof state.height !== 'number' ||
        state.width < MIN_WIDTH ||
        state.height < MIN_HEIGHT
    ) {
        return null
    }
    // 校验窗口至少部分可见（避免恢复到已拔出的外接屏上）
    const rect: Rectangle = { x: state.x, y: state.y, width: state.width, height: state.height }
    const visible = screen.getAllDisplays().some((display) => {
        const area = display.workArea
        return (
            rect.x < area.x + area.width &&
            rect.x + rect.width > area.x &&
            rect.y < area.y + area.height &&
            rect.y + rect.height > area.y
        )
    })
    if (!visible) {
        return null
    }
    cached = {
        x: state.x,
        y: state.y,
        width: state.width,
        height: state.height,
        isMaximized: state.isMaximized === true
    }
    return cached
}

/**
 * 采集当前窗口状态并持久化
 *
 * 最大化时保存的是「还原后的正常边界」（getNormalBounds），
 * 这样下次取消最大化能回到原来的位置与大小。
 *
 * @param win 主窗口
 */
export function persistWindowState(win: BrowserWindow): void {
    if (win.isDestroyed()) {
        return
    }
    const bounds = win.isMaximized() ? win.getNormalBounds() : win.getBounds()
    const state: WindowState = {
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        isMaximized: win.isMaximized()
    }
    cached = state
    const file = getAppDataPath(WINDOW_STATE_FILE)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(state, null, 2), 'utf-8')
}

/**
 * 挂接窗口状态跟踪：移动 / 缩放 / 最大化变化时防抖保存，关闭时立即保存
 *
 * @param win 主窗口
 */
export function trackWindowState(win: BrowserWindow): void {
    let timer: ReturnType<typeof setTimeout> | null = null
    // 移动 / 缩放高频触发，防抖合并后保存
    const schedule = (): void => {
        if (timer) {
            clearTimeout(timer)
        }
        timer = setTimeout(() => {
            timer = null
            persistWindowState(win)
        }, 400)
    }
    win.on('resize', schedule)
    win.on('move', schedule)
    win.on('maximize', schedule)
    win.on('unmaximize', schedule)
    // 关闭前立即保存最终状态（防抖定时器可能尚未触发）
    win.on('close', () => {
        if (timer) {
            clearTimeout(timer)
            timer = null
        }
        persistWindowState(win)
    })
}
