/**
 * AI 桌面操作遮罩窗口
 *
 * 独立的透明置顶窗口，覆盖每个显示器的整个屏幕，用来提示「AI 正在操作电脑」。
 *
 * 三条硬性约束：
 * 1. 不拦截鼠标：setIgnoreMouseEvents(true, { forward: true })，否则会把 AI 的点击吃掉
 * 2. 不进截图：setContentProtection(true)，让窗口对截屏 / 录屏不可见，
 *    保证 AI 通过 computer_screenshot 读到的是干净画面
 * 3. 不抢焦点：focusable: false + showInactive()，不打断用户当前窗口
 *
 * 显隐策略：每次 computer_* 调用都重置 5 秒静默计时器；超过 5 秒没有新调用才关闭。
 */

import { BrowserWindow, screen } from 'electron'
import { logger } from '../utils/logger'

/** 无新调用后自动关闭的等待时长（毫秒） */
const IDLE_HIDE_MS = 5000

/** 遮罩窗口实例（每个显示器一个） */
let windows: BrowserWindow[] = []

/** 静默关闭定时器 */
let hideTimer: ReturnType<typeof setTimeout> | null = null

/** 遮罩页面（内联，避免额外打包资源） */
const OVERLAY_HTML = `<!doctype html>
<html><head><meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; background: transparent;
    font-family: "Microsoft YaHei", -apple-system, "Segoe UI", sans-serif; user-select: none; }
  .glow { position: fixed; inset: 0;
    background: radial-gradient(circle at 50% 0%, rgba(43,108,255,.20), rgba(43,108,255,.04) 46%, transparent 74%); }
  .frame { position: fixed; inset: 0; box-shadow: inset 0 0 0 2px rgba(43,108,255,.7);
    animation: breathe 2.4s ease-in-out infinite; }
  .badge { position: fixed; left: 50%; top: 30px; transform: translateX(-50%);
    display: flex; align-items: center; gap: 10px; padding: 10px 20px; border-radius: 999px;
    background: rgba(255,255,255,.97); border: 1px solid rgba(43,108,255,.28);
    box-shadow: 0 12px 34px -12px rgba(16,24,40,.4); color: #14161a;
    font-size: 14px; font-weight: 600; white-space: nowrap; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: #2b6cff; animation: pulse 1.4s ease-out infinite; }
  .act { color: #1e4fd8; font-weight: 500; }
  .hint { position: fixed; left: 50%; top: 80px; transform: translateX(-50%);
    padding: 5px 14px; border-radius: 999px; background: rgba(255,255,255,.94);
    border: 1px solid rgba(16,24,40,.12); color: #5b6472; font-size: 12px; white-space: nowrap; }
  @keyframes pulse { 0% { box-shadow: 0 0 0 0 rgba(43,108,255,.45); }
    70% { box-shadow: 0 0 0 8px rgba(43,108,255,0); }
    100% { box-shadow: 0 0 0 0 rgba(43,108,255,0); } }
  @keyframes breathe { 0%, 100% { opacity: .45; } 50% { opacity: .9; } }
</style></head>
<body>
  <div class="glow"></div>
  <div class="frame"></div>
  <div class="badge"><span class="dot"></span><span>AI 正在操作您的电脑</span><span class="act" id="act"></span></div>
  <div class="hint">请勿移动鼠标或敲击键盘，避免打断操作</div>
  <script>
    window.__setAction = function (text) {
      document.getElementById('act').textContent = text ? '· ' + text : ''
    }
  </script>
</body></html>`

/**
 * 为每个显示器创建一个遮罩窗口
 */
function createWindows(): void {
    for (const display of screen.getAllDisplays()) {
        const win = new BrowserWindow({
            x: display.bounds.x,
            y: display.bounds.y,
            width: display.bounds.width,
            height: display.bounds.height,
            frame: false,
            transparent: true,
            backgroundColor: '#00000000',
            resizable: false,
            movable: false,
            minimizable: false,
            maximizable: false,
            closable: false,
            skipTaskbar: true,
            focusable: false,
            hasShadow: false,
            alwaysOnTop: true,
            show: false,
            webPreferences: {
                nodeIntegration: false,
                contextIsolation: true,
                sandbox: true
            }
        })
        // 置顶到最高层，覆盖全屏应用之外的所有窗口
        win.setAlwaysOnTop(true, 'screen-saver')
        // 不拦截鼠标：点击穿透到下面的真实窗口，AI 的点击才能落到目标上
        win.setIgnoreMouseEvents(true, { forward: true })
        // 对截屏 / 录屏不可见：保证 AI 截图读到的是干净画面
        win.setContentProtection(true)
        win.setVisibleOnAllWorkspaces(true)
        void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(OVERLAY_HTML)}`)
        // 透明窗口在 Windows 上 ready-to-show 不可靠，直接以不抢焦点的方式显示
        win.showInactive()
        win.on('closed', () => {
            windows = windows.filter((item) => item !== win)
        })
        windows.push(win)
        logger.info(
            `[桌面操作] 遮罩窗口：${display.bounds.width}x${display.bounds.height} @ ${display.bounds.x},${display.bounds.y} visible=${win.isVisible()}`
        )
    }
    logger.info(`[桌面操作] 遮罩窗口已创建（${windows.length} 个显示器）`)
}

/**
 * 重置静默计时器：超时后关闭全部遮罩窗口
 */
function resetHideTimer(): void {
    if (hideTimer) {
        clearTimeout(hideTimer)
    }
    hideTimer = setTimeout(() => {
        hideTimer = null
        hideComputerOverlay()
    }, IDLE_HIDE_MS)
}

/**
 * 确保遮罩显示，并更新当前动作
 *
 * 每次 computer_* 调用都会走到这里：有窗口就只更新文案，没有就现建。
 *
 * @param action 当前动作（截图 / 点击 / 输入…），缺省保持原样
 */
export function touchComputerOverlay(action?: string): void {
    if (windows.length === 0 && action) {
        createWindows()
    }
    if (action) {
        for (const win of windows) {
            if (!win.isDestroyed()) {
                void win.webContents
                    .executeJavaScript(`window.__setAction(${JSON.stringify(action)})`)
                    .catch(() => undefined)
            }
        }
    }
    resetHideTimer()
}

/**
 * 关闭全部遮罩窗口
 */
export function hideComputerOverlay(): void {
    if (hideTimer) {
        clearTimeout(hideTimer)
        hideTimer = null
    }
    for (const win of windows) {
        if (!win.isDestroyed()) {
            win.destroy()
        }
    }
    windows = []
}
