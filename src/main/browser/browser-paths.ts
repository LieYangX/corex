/**
 * 浏览器路径与通道解析（主进程专用：依赖应用数据目录）
 */

import { existsSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { BrowserSettings } from '@shared/types'
import { getAppDataPath } from '../utils/app-data-path'

/** Chrome 常见安装路径（Windows） */
const CHROME_PATHS = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
]

/** Edge 常见安装路径（Windows） */
const EDGE_PATHS = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
]

/**
 * 解析浏览器通道（auto：Chrome 优先，Edge 兜底——Win10/11 必有 Edge）
 *
 * @param preference 设置中的通道偏好
 * @returns 实际使用的通道
 */
export function detectBrowserChannel(preference: BrowserSettings['channel']): 'chrome' | 'msedge' {
    if (preference === 'chrome' || preference === 'msedge') {
        return preference
    }
    return CHROME_PATHS.some((path) => existsSync(path)) ? 'chrome' : 'msedge'
}

/**
 * 解析专用自动化配置目录（登录态持久；不碰日常浏览器配置）
 *
 * @param settings 浏览器设置
 * @returns 配置目录绝对路径
 */
export function resolveBrowserProfileDir(settings: BrowserSettings): string {
    const configured = settings.profileDir.trim()
    if (configured) {
        return isAbsolute(configured) ? configured : getAppDataPath(configured)
    }
    return getAppDataPath('browser', 'profile')
}

/**
 * 浏览器产物目录（截图等，data/browser/artifacts）
 *
 * @returns 产物目录绝对路径
 */
export function resolveBrowserArtifactsDir(): string {
    return getAppDataPath('browser', 'artifacts')
}

/** 检测本机是否装了 Chrome（供状态展示 / 排障） */
export function hasChrome(): boolean {
    return CHROME_PATHS.some((path) => existsSync(path))
}

/** 检测本机是否装了 Edge */
export function hasEdge(): boolean {
    return EDGE_PATHS.some((path) => existsSync(path))
}
