/**
 * 渲染进程入口
 *
 * 注册全局异常兜底：window 错误、未处理 Promise 拒绝、Vue 组件错误
 * 统一通过专门接口上报主进程保存到日志文件，并弹出消息提示。
 */

import { createApp } from 'vue'
import App from './App.vue'
import ToastHost from './components/ToastHost.vue'
import { router } from './router'
import { reportRenderError } from './api/report-error'
import { desktopApi } from './api'
import { applyTheme, getThemeMode } from './utils/theme'
import { initSegmentedMotion } from './utils/segmented-motion'
import './assets/main.css'
import './assets/card-art.css'

/** 启动遮罩最短展示时长（毫秒）：避免「挂载极快时遮罩一闪而过」的闪烁感；
 * 只做防闪，不做品牌停留 —— 遮罩的真实作用是遮住白屏，页面就绪即淡出 */
const SPLASH_MIN_MS = 400
/** 遮罩出现时刻（模块加载即记录，接近页面首帧绘制） */
const splashStart = Date.now()

// 防白闪：挂载前按已保存的主题模式（含「跟随系统」）写入 <html data-theme>
;(() => {
    applyTheme(getThemeMode())
})()

// 全局捕获未处理的 Promise 拒绝（如后端接口失败）
window.addEventListener('unhandledrejection', (event) => {
    reportRenderError('unhandledrejection', event.reason)
})

// 全局捕获未处理的运行时错误
window.addEventListener('error', (event) => {
    reportRenderError('window', event.error ?? event.message)
})

const app = createApp(App)

// Vue 组件渲染 / 生命周期钩子异常统一上报
app.config.errorHandler = (error, _instance, info) => {
    reportRenderError(`vue:${info}`, error)
}

app.use(router)
app.component('ToastHost', ToastHost)
app.mount('#app')
initSegmentedMotion()

// 启动耗时埋点（信息级，仅落盘主进程日志、不打 console.error）：
// 观察渲染进程挂载耗时，与主进程 [启动] 时间线对照可定位「启动慢」发生在哪一段
desktopApi.app.reportError({
    level: 'info',
    source: 'startup',
    message: `渲染进程挂载完成 +${Date.now() - splashStart}ms`
})

// 遮罩由 index.html 静态提供，JS 未加载时首帧即绘制，消除启动白屏；
// 挂载完成后淡出并移除。最短展示 SPLASH_MIN_MS：
// - 加载快于该时长 → 等到满时长再淡出（避免一闪而过）；
// - 加载慢于该时长 → 挂载完成即淡出（延长到加载好为止）。
const splash = document.getElementById('app-splash')
if (splash) {
    const dismiss = (): void => {
        splash.classList.add('is-leaving')
        splash.addEventListener('transitionend', () => splash.remove(), { once: true })
        // 兜底：过渡未触发（如系统禁用动效 / 事件丢失）时也确保移除
        window.setTimeout(() => splash.remove(), 500)
        // 启动耗时终点埋点：遮罩淡出即用户看到首屏（与主进程 [启动] 时间线对照）
        desktopApi.app.reportError({
            level: 'info',
            source: 'startup',
            message: `首屏就绪（遮罩淡出） +${Date.now() - splashStart}ms`
        })
    }
    const remain = SPLASH_MIN_MS - (Date.now() - splashStart)
    if (remain > 0) {
        window.setTimeout(dismiss, remain)
    } else {
        dismiss()
    }
}
