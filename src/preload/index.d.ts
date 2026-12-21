/**
 * 渲染进程全局类型声明
 * 在 window 上注入 preload 暴露的 electronAPI
 * 浏览器直接打开前端时不存在该对象，渲染层据此切换 HTTP 传输
 */

import type { ElectronAPI } from '../shared/types'

declare global {
    interface Window {
        electronAPI?: ElectronAPI
    }
}
