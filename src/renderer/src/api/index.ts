/**
 * 桌面能力统一入口
 *
 * 根据运行环境自动选择传输方式：
 * - Electron 应用内：使用 preload 暴露的 window.electronAPI（Electron IPC）
 * - 浏览器直接打开前端（开发环境）：使用本地 HTTP API
 */

import type { ElectronAPI } from '@shared/types'
import { HttpApi } from './http-api'

/**
 * 统一的桌面能力 API 单例
 *
 * 有 window.electronAPI 说明运行在 Electron 内，直接复用；否则退化为 HTTP。
 */
export const desktopApi: ElectronAPI = window.electronAPI ?? new HttpApi()
