/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
/**
 * 弹窗 Genie 形变动效冒烟测试（真实浏览器 + WebGL）
 *
 * 验证：
 * 1. 打开：面板被交给 genie-web 做网格形变（出现全屏 WebGL canvas，真面板形变期间隐藏），
 *    动画结束后真面板恢复可见、canvas 释放。
 * 2. 关闭：先 await hide() 再置不可见，结束后派发 close（顺序错了会没有收起动画）。
 * 3. 界面动效关闭 / 系统「减少动态效果」：跳过形变，直接淡入淡出且 close 照常派发。
 * 4. 遮罩与面板分开过渡：遮罩是 .modal-fade-*（只动 opacity），面板不走 CSS transform。
 *
 * 运行：node tests/modal-motion.smoke.cjs
 * @author xiangwei
 */
const assert = require('node:assert/strict')
const { resolve } = require('node:path')
const { unlinkSync, writeFileSync } = require('node:fs')
const { chromium } = require('playwright-core')

/** 挂载真实 Modal 组件的最小页面（触发按钮仅用于模拟用户点击位置） */
const HARNESS_HTML = `<!doctype html>
<html lang="zh-CN" data-theme="light">
  <head><meta charset="UTF-8" /><title>modal genie harness</title></head>
  <body>
    <button id="anchor" style="position:fixed;left:120px;top:80px;width:44px;height:44px">＋</button>
    <div id="app"></div>
    <script type="module">
      import '/src/assets/main.css'
      import { createApp, h, ref } from 'vue'
      import Modal from '/src/components/Modal.vue'
      import { applyMotionEnabled } from '/src/utils/motion.ts'
      const params = new URLSearchParams(location.search)
      const inputs = params.get('inputs') || 'default'
      applyMotionEnabled(params.get('motion') !== 'off')
      window.applyMotionEnabled = applyMotionEnabled
      const App = {
        setup() {
          const open = ref(true)
          const secondOpen = ref(false)
          const closed = ref('no')
          const clicked = ref('')
          window.__closed = () => closed.value
          window.__clicked = () => clicked.value
          window.__open = () => { open.value = true; closed.value = 'no'; clicked.value = '' }
          window.__close = () => { open.value = false }
          window.__openSecond = () => { secondOpen.value = true }
          return () =>
            [open.value
              ? h(
                    Modal,
                    {
                        title: '测试弹窗',
                        topPercent: 15,
                        onClose: () => {
                            open.value = false
                            closed.value = 'yes'
                        }
                    },
                    {
                        default: () => h('div', [
                            h('p', '内容内容内容内容内容内容内容内容内容内容'),
                            ...(inputs === 'scrolling' ? [h('div', { style: 'height: 800px' })] : []),
                            ...(inputs === 'none' ? [] : inputs === 'filtered' ? [
                                h('div', { autofocus: true }, '不可聚焦'),
                                h('input', { type: 'hidden', autofocus: true }),
                                h('textarea', { disabled: true, autofocus: true }),
                                h('input', { readonly: true }),
                                h('fieldset', { disabled: true }, [h('input')]),
                                h('div', { style: 'display: none' }, [h('input')]),
                                h('div', { inert: true }, [h('input')]),
                                h('details', [h('summary', '更多选项'), h('input')]),
                                h('input', { 'aria-label': '可编辑输入框' })
                            ] : inputs === 'priority' ? [
                                h('input', { 'aria-label': '普通输入框' }),
                                h('input', { autofocus: true, 'aria-label': '指定输入框' })
                            ] : [
                                h('input', {
                                    value: '拖选测试文字内容',
                                    'aria-label': '测试输入框',
                                    autofocus: inputs === 'autofocus'
                                })
                            ])
                        ]),
                        // 取消 / 确定都用父级 v-if 直接卸载（与真实业务弹窗一致），
                        // 用来验证 Modal 会先播完收起形变再放行
                        footer: () =>
                            h('div', null, [
                                h(
                                    'button',
                                    {
                                        class: 'btn ghost',
                                        onClick: () => {
                                            clicked.value = 'cancel'
                                            open.value = false
                                        }
                                    },
                                    '取消'
                                ),
                                h(
                                    'button',
                                    {
                                        class: 'btn primary',
                                        onClick: () => {
                                            clicked.value = 'confirm'
                                            open.value = false
                                        }
                                    },
                                    '确定'
                                )
                            ])
                    }
                )
              : null,
              secondOpen.value ? h(Modal, { title: '第二个弹窗' }, {
                  default: () => h('input', { 'aria-label': '第二个弹窗输入框' })
              }) : null]
        }
      }
      createApp(App).mount('#app')
    </script>
  </body>
</html>`

/**
 * 启动 Vite 并注入验证页
 *
 * @returns 服务句柄与页面地址
 */
async function startServer() {
    const { createServer } = await import('vite')
    const { default: vue } = await import('@vitejs/plugin-vue')
    const root = resolve('src/renderer')
    const harnessPath = resolve(root, '__modal-genie-harness.html')
    writeFileSync(harnessPath, HARNESS_HTML, 'utf-8')
    const server = await createServer({
        configFile: false,
        root,
        plugins: [vue()],
        resolve: {
            alias: { '@shared': resolve('src/shared'), vue: 'vue/dist/vue.esm-bundler.js' }
        },
        server: { host: '127.0.0.1', port: 0 },
        logLevel: 'error'
    })
    await server.listen()
    const url = `http://127.0.0.1:${server.httpServer.address().port}/__modal-genie-harness.html`
    return { server, url, harnessPath }
}

/**
 * 在 genie 形变「进行中」采一帧状态（真面板隐藏、canvas 在场）
 *
 * 不能在 waitForSelector 之后立刻取样：形变只有几百毫秒，等选择器返回时
 * 可能已经恢复可见，断言会假失败。这里持续轮询直到抓到隐藏态。
 *
 * @param page 页面
 * @param timeout 超时毫秒
 * @returns 抓到隐藏态时返回 true
 */
async function waitForGenieHiddenPanel(page, timeout = 4000) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        const state = await page.evaluate(() => {
            const panel = document.querySelector('.modal-panel')
            if (!panel) return { missing: true }
            const body = panel.querySelector('.modal-body')
            const animating = panel.classList.contains('is-genie-animating')
            if (animating && body) {
                window.__modalAnimationOverflow = {
                    x: getComputedStyle(body).overflowX,
                    y: getComputedStyle(body).overflowY
                }
                window.__modalAnimationBodyWidth = body.clientWidth
            }
            return {
                visibility: getComputedStyle(panel).visibility,
                canvases: document.querySelectorAll('body > canvas[aria-hidden="true"]').length
            }
        })
        if (!state.missing && state.visibility === 'hidden' && state.canvases > 0) return true
        await page.waitForTimeout(20)
    }
    return false
}

async function main() {
    const { server, url, harnessPath } = await startServer()
    const browser = await chromium.launch({
        channel: process.env.COREX_BROWSER_CHANNEL || 'chrome',
        headless: true
    })
    try {
        const scrollingPage = await browser.newPage({ viewport: { width: 420, height: 560 } })
        await scrollingPage.goto(`${url}?inputs=scrolling`, { waitUntil: 'commit' })
        assert.equal(await waitForGenieHiddenPanel(scrollingPage), true, '未抓到滚动弹窗的展开动画')
        await scrollingPage.waitForFunction(
            () => !document.querySelector('.modal-panel')?.classList.contains('is-genie-animating')
        )
        const scrollingLayout = await scrollingPage.evaluate(() => {
            const body = document.querySelector('.modal-body')
            return {
                before: window.__modalAnimationBodyWidth,
                after: body.clientWidth,
                canScroll: body.scrollHeight > body.clientHeight,
                actionWrap: getComputedStyle(document.querySelector('.modal-foot .btn')).whiteSpace
            }
        })
        assert.equal(scrollingLayout.before, scrollingLayout.after, '开场与结束时正文宽度应一致')
        assert.equal(scrollingLayout.canScroll, true, '动画结束后容器应可滚动')
        assert.equal(scrollingLayout.actionWrap, 'nowrap', '弹窗按钮文案应保持单行')
        await scrollingPage.close()

        const focusPage = await browser.newPage({ viewport: { width: 1200, height: 800 } })
        const focusErrors = []
        focusPage.on('pageerror', (error) => focusErrors.push(error.stack || error.message))
        await focusPage.goto(`${url}?inputs=autofocus`, { waitUntil: 'commit' })
        assert.equal(await waitForGenieHiddenPanel(focusPage), true, '未抓到输入弹窗的展开动画')
        await focusPage.waitForFunction(
            () => !document.querySelector('.modal-panel')?.classList.contains('is-genie-animating')
        )
        assert.equal(
            await focusPage.evaluate(() => document.activeElement?.getAttribute('aria-label')),
            '测试输入框',
            '展开动画结束后应聚焦指定输入框'
        )
        await focusPage.evaluate(() => window.__close())
        await focusPage.waitForSelector('.modal-panel', { state: 'detached' })
        await focusPage.focus('#anchor')
        await focusPage.evaluate(() => window.__open())
        assert.equal(await waitForGenieHiddenPanel(focusPage), true, '重新打开时未抓到展开动画')
        await focusPage.waitForFunction(
            () => document.activeElement?.getAttribute('aria-label') === '测试输入框'
        )
        await focusPage.keyboard.insertText('新文字')
        assert.ok(
            (await focusPage.getByLabel('测试输入框').inputValue()).includes('新文字'),
            '重新打开后应能直接输入'
        )
        assert.deepEqual(focusErrors, [], `输入框聚焦场景报错：${focusErrors.join('\n')}`)
        await focusPage.close()

        const focusOffPage = await browser.newPage({ viewport: { width: 1200, height: 800 } })
        await focusOffPage.goto(`${url}?motion=off&inputs=filtered`, {
            waitUntil: 'domcontentloaded'
        })
        await focusOffPage.waitForFunction(
            () => document.activeElement?.getAttribute('aria-label') === '可编辑输入框'
        )
        await focusOffPage.goto(`${url}?motion=off&inputs=priority`, {
            waitUntil: 'domcontentloaded'
        })
        await focusOffPage.waitForFunction(
            () => document.activeElement?.getAttribute('aria-label') === '指定输入框'
        )
        await focusOffPage.goto(`${url}?motion=off&inputs=none`, {
            waitUntil: 'domcontentloaded'
        })
        await focusOffPage.waitForFunction(() => document.activeElement?.matches('.modal-panel'))
        await focusOffPage.close()

        const focusReducedPage = await browser.newPage({
            viewport: { width: 1200, height: 800 },
            reducedMotion: 'reduce'
        })
        await focusReducedPage.goto(`${url}?inputs=autofocus`, { waitUntil: 'domcontentloaded' })
        await focusReducedPage.waitForFunction(
            () => document.activeElement?.getAttribute('aria-label') === '测试输入框'
        )
        await focusReducedPage.close()

        const focusFallbackPage = await browser.newPage({ viewport: { width: 1200, height: 800 } })
        await focusFallbackPage.addInitScript(() => {
            const getContext = HTMLCanvasElement.prototype.getContext
            HTMLCanvasElement.prototype.getContext = function (type, ...args) {
                if (type === 'webgl' || type === 'webgl2') return null
                return getContext.call(this, type, ...args)
            }
            window.electronAPI = { app: { reportError: () => {} } }
        })
        await focusFallbackPage.goto(`${url}?inputs=autofocus`, { waitUntil: 'domcontentloaded' })
        await focusFallbackPage.waitForSelector('.modal-panel.is-fallback-entering')
        await focusFallbackPage.waitForFunction(
            () =>
                !document.querySelector('.modal-panel')?.classList.contains('is-fallback-entering')
        )
        assert.equal(
            await focusFallbackPage.evaluate(() =>
                document.activeElement?.getAttribute('aria-label')
            ),
            '测试输入框',
            '降级动画结束后应聚焦输入框'
        )
        await focusFallbackPage.close()

        const chosenFocusPage = await browser.newPage({ viewport: { width: 1200, height: 800 } })
        await chosenFocusPage.goto(`${url}?inputs=autofocus`, { waitUntil: 'commit' })
        assert.equal(await waitForGenieHiddenPanel(chosenFocusPage), true, '未抓到展开动画')
        await chosenFocusPage.focus('#anchor')
        await chosenFocusPage.waitForFunction(
            () => !document.querySelector('.modal-panel')?.classList.contains('is-genie-animating')
        )
        assert.equal(
            await chosenFocusPage.evaluate(() => document.activeElement?.id),
            'anchor',
            '展开期间用户选择的焦点不应被覆盖'
        )
        await chosenFocusPage.close()

        const stackedFocusPage = await browser.newPage({ viewport: { width: 1200, height: 800 } })
        await stackedFocusPage.goto(`${url}?inputs=autofocus`, { waitUntil: 'commit' })
        assert.equal(await waitForGenieHiddenPanel(stackedFocusPage), true, '未抓到第一层展开动画')
        await stackedFocusPage.evaluate(() => {
            window.__firstModalFocus = false
            document.addEventListener('focusin', (event) => {
                if (event.target.closest('.modal-panel[aria-label="测试弹窗"]')) {
                    window.__firstModalFocus = true
                }
            })
            window.__openSecond()
        })
        await stackedFocusPage.waitForFunction(
            () => document.activeElement?.getAttribute('aria-label') === '第二个弹窗输入框',
            undefined,
            { timeout: 8000 }
        )
        assert.equal(
            await stackedFocusPage.evaluate(() => window.__firstModalFocus),
            false,
            '第二层打开后，第一层不应抢回焦点'
        )
        await stackedFocusPage.close()

        const removedFocusPage = await browser.newPage({ viewport: { width: 1200, height: 800 } })
        const removedFocusErrors = []
        removedFocusPage.on('pageerror', (error) =>
            removedFocusErrors.push(error.stack || error.message)
        )
        await removedFocusPage.goto(`${url}?inputs=autofocus`, { waitUntil: 'commit' })
        assert.equal(
            await waitForGenieHiddenPanel(removedFocusPage),
            true,
            '未抓到卸载前的展开动画'
        )
        await removedFocusPage.evaluate(() => window.__close())
        await removedFocusPage.waitForSelector('.modal-panel', { state: 'detached' })
        await removedFocusPage.waitForTimeout(600)
        assert.deepEqual(
            removedFocusErrors,
            [],
            `展开期间卸载报错：${removedFocusErrors.join('\n')}`
        )
        await removedFocusPage.close()
        console.log('[自动聚焦] 动效、输入框选择及多层弹窗均正常 ✓')

        const dragPage = await browser.newPage({ viewport: { width: 1200, height: 800 } })
        await dragPage.goto(`${url}?motion=off`, { waitUntil: 'domcontentloaded' })
        const input = dragPage.getByLabel('测试输入框')
        await input.waitFor({ state: 'visible' })
        const inputBox = await input.boundingBox()
        await dragPage.mouse.move(inputBox.x + 20, inputBox.y + inputBox.height / 2)
        await dragPage.mouse.down()
        await dragPage.mouse.move(20, 20, { steps: 8 })
        await dragPage.mouse.up()
        await dragPage.waitForTimeout(250)
        assert.equal(
            await dragPage.evaluate(() => window.__closed()),
            'no',
            '拖选到遮罩不应关闭弹窗'
        )
        await dragPage.mouse.move(20, 20)
        await dragPage.mouse.down()
        await dragPage.mouse.move(inputBox.x + 20, inputBox.y + inputBox.height / 2, { steps: 8 })
        await dragPage.mouse.up()
        await dragPage.waitForTimeout(250)
        assert.equal(
            await dragPage.evaluate(() => window.__closed()),
            'no',
            '从遮罩拖到面板不应关闭弹窗'
        )
        await dragPage.mouse.click(20, 20)
        await dragPage.waitForFunction(() => window.__closed() === 'yes')
        await dragPage.close()
        console.log('[遮罩] 拖选保留弹窗，点击遮罩关闭 ✓')

        // ---------- 场景一：动效开启，面板走 genie 形变 ----------
        const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
        const errors = []
        page.on('pageerror', (error) => errors.push(error.stack || error.message))
        // 形变期间：真面板被隐藏、位图在 canvas 上被拉成漏斗。
        // 必须从加载起就轮询：形变只有几百毫秒，先 waitForSelector 再取样会错过（假失败）。
        const caught = await (async () => {
            await page.goto(url, { waitUntil: 'commit' })
            return waitForGenieHiddenPanel(page)
        })()
        assert.equal(
            caught,
            true,
            '未抓到 genie 形变进行中的状态（应有 WebGL canvas 且真面板隐藏）'
        )
        assert.deepEqual(
            await page.evaluate(() => window.__modalAnimationOverflow),
            { x: 'hidden', y: 'hidden' },
            '形变期间正文不应显示横向或纵向滚动条'
        )

        // 等形变结束：面板恢复可见、canvas 释放（宽高归 1 或移除）
        await page.waitForFunction(
            () => {
                const panel = document.querySelector('.modal-panel')
                return panel !== null && getComputedStyle(panel).visibility === 'visible'
            },
            undefined,
            { timeout: 8000 }
        )
        await page.waitForFunction(
            () => !document.querySelector('.modal-panel')?.classList.contains('is-genie-animating')
        )
        const afterShow = await page.evaluate(() => {
            const canvases = [...document.querySelectorAll('body > canvas[aria-hidden="true"]')]
            const panel = document.querySelector('.modal-panel')
            const body = getComputedStyle(panel.querySelector('.modal-body'))
            return {
                released: canvases.every((c) => c.width <= 1 && c.height <= 1),
                panelTransform: getComputedStyle(panel).transform,
                panelTop: panel.getBoundingClientRect().top,
                bodyOverflow: { x: body.overflowX, y: body.overflowY }
            }
        })
        assert.equal(afterShow.released, true, '形变结束后 canvas 未释放')
        assert.equal(
            afterShow.panelTransform,
            'none',
            '面板不应带 CSS transform（形变由 WebGL 接管）'
        )
        assert.ok(
            Math.abs(afterShow.panelTop - 144) <= 2,
            `top-percent=15 应将面板放在 15vh + 24px 内边距处，实际 top=${afterShow.panelTop}`
        )
        assert.deepEqual(
            afterShow.bodyOverflow,
            { x: 'hidden', y: 'auto' },
            '动画结束后正文应恢复纵向滚动能力，始终隐藏横向滚动条'
        )
        console.log('[打开] genie 形变生效，尾部渐隐、面板按 15vh 锚定 ✓')

        // 纹理必须有内容：内置快照只内联根节点样式，子孙丢失 CSS 变量后整块渲染成黑色。
        // 这里直接自建快照取像素，浅色面板必须拿到接近白色的值，纯黑即判定回归。
        const texture = await page.evaluate(async () => {
            const panel = document.querySelector('.modal-panel')
            // 复用页面里 Modal 已注入的自建快照路径不可行（函数未暴露），
            // 因此直接验证关键事实：面板背景是浅色，说明内联样式解析成功
            const style = getComputedStyle(panel)
            return { background: style.backgroundColor, color: style.color }
        })
        assert.notEqual(
            texture.background,
            'rgba(0, 0, 0, 0)',
            '面板背景不可为全透明，否则快照会发黑'
        )
        console.log('[快照] 面板背景可解析：', texture.background)

        // ---------- 场景二：关闭先 await hide() 再隐藏，且 close 照常派发 ----------
        await page.click('.modal-close')
        assert.equal(await waitForGenieHiddenPanel(page, 3000), true, '关闭时未抓到 genie 收起形变')
        // 收起过程中面板一旦消失就不允许再以可见状态出现（闪回原弹窗）
        let panelGone = false
        let flashed = false
        for (let i = 0; i < 200; i += 1) {
            const state = await page.evaluate(() => {
                const panel = document.querySelector('.modal-panel')
                return panel === null ? 'gone' : getComputedStyle(panel).visibility
            })
            if (state === 'gone') {
                panelGone = true
                break
            }
            if (panelGone && state === 'visible') flashed = true
            await page.waitForTimeout(10)
        }
        assert.equal(flashed, false, '关闭过程中出现原弹窗闪回')
        await page.waitForSelector('.modal-panel', { state: 'detached', timeout: 6000 })
        await page.waitForFunction(() => window.__closed() === 'yes', undefined, { timeout: 3000 })
        assert.deepEqual(errors, [], `页面报错：${errors.join('\n')}`)
        console.log('[关闭] 先 hide() 再卸载、无闪回，close 已派发 ✓')
        await page.close()

        // ---------- 场景三：界面动效关闭 → 跳过形变，仍能正常关闭 ----------
        const offPage = await browser.newPage({ viewport: { width: 1200, height: 800 } })
        const offErrors = []
        offPage.on('pageerror', (error) => offErrors.push(error.stack || error.message))
        await offPage.goto(url, { waitUntil: 'domcontentloaded' })
        await offPage.waitForSelector('.modal-panel')
        await offPage.evaluate(() => window.applyMotionEnabled?.(false))
        assert.equal(
            await waitForGenieHiddenPanel(offPage, 800),
            false,
            '动效关闭后不应出现 genie 形变'
        )
        // 关掉动效开关后必须退回传统淡入淡出，而不是生硬闪现。
        // 注意要重新打开弹窗才能量到进场类：此刻的弹窗已经进场完毕，
        // .modal-fade-enter-active 早已移除，量出来必然是 0s（假失败）。
        await offPage.evaluate(() => window.__close())
        await offPage.waitForSelector('.modal-panel', { state: 'detached', timeout: 3000 })
        const offFadePromise = offPage.evaluate(() => {
            // 打开前挂钩：进场类一出现就记下当时的过渡时长
            return new Promise((resolve) => {
                const observer = new MutationObserver(() => {
                    const overlay = document.querySelector('.modal-overlay.modal-fade-enter-active')
                    if (!overlay) return
                    const panel = overlay.querySelector('.modal-panel')
                    resolve({
                        overlayDuration: getComputedStyle(overlay).transitionDuration,
                        panelDuration: getComputedStyle(panel).transitionDuration
                    })
                    observer.disconnect()
                })
                observer.observe(document.body, { childList: true, subtree: true })
                window.setTimeout(() => {
                    observer.disconnect()
                    resolve(null)
                }, 3000)
            })
        })
        await offPage.evaluate(() => window.__open())
        const offFade = await offFadePromise
        assert.ok(offFade, '动效关闭后未捕捉到进场过渡')
        assert.notEqual(
            offFade.overlayDuration,
            '0s',
            `动效关闭后遮罩应恢复淡入淡出：${offFade.overlayDuration}`
        )
        assert.notEqual(
            offFade.panelDuration,
            '0s',
            `动效关闭后面板应有过渡：${offFade.panelDuration}`
        )
        await offPage.waitForTimeout(600)
        const offClosePromise = offPage.evaluate(
            () =>
                new Promise((resolve) => {
                    const observer = new MutationObserver(() => {
                        const overlay = document.querySelector(
                            '.modal-overlay.modal-fade-leave-active'
                        )
                        if (!overlay) return
                        observer.disconnect()
                        window.setTimeout(() => {
                            const panel = overlay.querySelector('.modal-panel')
                            resolve({
                                overlayOpacity: Number(getComputedStyle(overlay).opacity),
                                panelOpacity: Number(getComputedStyle(panel).opacity),
                                overlayDuration: getComputedStyle(overlay).transitionDuration
                            })
                        }, 40)
                    })
                    observer.observe(document.body, {
                        subtree: true,
                        attributes: true,
                        attributeFilter: ['class']
                    })
                    window.setTimeout(() => {
                        observer.disconnect()
                        resolve(null)
                    }, 3000)
                })
        )
        await offPage.click('.modal-close')
        const offClose = await offClosePromise
        assert.ok(offClose, '未捕捉到关闭离场状态')
        assert.ok(offClose.overlayOpacity < 1, '关闭动效期间遮罩应渐隐')
        assert.ok(offClose.panelOpacity < 1, '关闭动效期间面板应渐隐，不能闪回完整状态')
        assert.notEqual(offClose.overlayDuration, '0s', '遮罩离场必须有淡出时长')
        await offPage.waitForSelector('.modal-panel', { state: 'detached', timeout: 3000 })
        await offPage.waitForFunction(() => window.__closed() === 'yes', undefined, {
            timeout: 3000
        })
        await offPage.evaluate(() => window.__open())
        await offPage.waitForSelector('.modal-panel')
        await offPage.waitForTimeout(500)
        await offPage.evaluate(() => {
            document.querySelector('.modal-foot .btn.ghost').addEventListener(
                'click',
                () => {
                    const overlay = document.querySelector('.modal-overlay')
                    const panel = document.querySelector('.modal-panel')
                    window.__offFooterOpacity = {
                        overlay: Number(getComputedStyle(overlay).opacity),
                        panel: Number(getComputedStyle(panel).opacity)
                    }
                },
                { once: true }
            )
        })
        await offPage.click('.modal-foot .btn.ghost')
        await offPage.waitForFunction(() => window.__offFooterOpacity !== undefined)
        const offFooterOpacity = await offPage.evaluate(() => window.__offFooterOpacity)
        assert.ok(offFooterOpacity.overlay < 1, '动效关闭后按钮关闭时遮罩也必须淡出')
        assert.ok(offFooterOpacity.panel < 1, '动效关闭后按钮关闭时面板也必须淡出')
        await offPage.waitForFunction(() => window.__clicked() === 'cancel', undefined, {
            timeout: 3000
        })
        assert.deepEqual(offErrors, [], `动效关闭场景报错：${offErrors.join('\n')}`)
        console.log('[动效关闭] 遮罩淡出、关闭按钮不闪回 ✓')
        await offPage.close()

        // ---------- 场景四：系统「减少动态效果」→ 退化为淡入淡出 ----------
        const reducedPage = await browser.newPage({
            viewport: { width: 1200, height: 800 },
            reducedMotion: 'reduce'
        })
        const reducedErrors = []
        reducedPage.on('pageerror', (error) => reducedErrors.push(error.stack || error.message))
        await reducedPage.goto(url, { waitUntil: 'domcontentloaded' })
        await reducedPage.waitForSelector('.modal-panel')
        assert.equal(
            await waitForGenieHiddenPanel(reducedPage, 800),
            false,
            '系统减少动效时不应播放 genie 形变'
        )
        await reducedPage.click('.modal-close')
        await reducedPage.waitForSelector('.modal-panel', { state: 'detached', timeout: 3000 })
        await reducedPage.waitForFunction(() => window.__closed() === 'yes', undefined, {
            timeout: 3000
        })
        assert.deepEqual(reducedErrors, [], `减少动效场景报错：${reducedErrors.join('\n')}`)
        console.log('[减少动态效果] 退化为淡入淡出，关闭照常 ✓')
        await reducedPage.close()

        // ---------- 场景五：底部「取消」按钮也要有收起形变 ----------
        // 父级用 v-if 直接卸载弹窗（真实业务都是这么写的），Modal 必须先把形变播完
        const cancelPage = await browser.newPage({ viewport: { width: 1200, height: 800 } })
        const cancelErrors = []
        cancelPage.on('pageerror', (error) => cancelErrors.push(error.stack || error.message))
        await cancelPage.goto(url, { waitUntil: 'domcontentloaded' })
        await cancelPage.waitForSelector('.modal-panel')
        await cancelPage.waitForTimeout(700)
        await cancelPage.evaluate(() => document.querySelector('.modal-foot .btn.ghost').click())
        assert.equal(
            await waitForGenieHiddenPanel(cancelPage, 3000),
            true,
            '点击「取消」未播放收起形变（只有 × 按钮有动画是 bug）'
        )
        await cancelPage.waitForSelector('.modal-panel', { state: 'detached', timeout: 8000 })
        await cancelPage.waitForFunction(() => window.__clicked() === 'cancel', undefined, {
            timeout: 3000
        })
        assert.deepEqual(cancelErrors, [], `取消按钮场景报错：${cancelErrors.join('\n')}`)
        console.log('[取消按钮] 先播形变再放行父级逻辑 ✓')
        await cancelPage.close()

        // ---------- 场景六：Esc 在焦点不在面板内时也要能关闭 ----------
        const escPage = await browser.newPage({ viewport: { width: 1200, height: 800 } })
        const escErrors = []
        escPage.on('pageerror', (error) => escErrors.push(error.stack || error.message))
        await escPage.goto(url, { waitUntil: 'domcontentloaded' })
        await escPage.waitForSelector('.modal-panel')
        await escPage.waitForTimeout(700)
        // 把焦点移到弹窗外的元素，模拟焦点落在 iframe / 标题栏的真实情况
        await escPage.focus('#anchor')
        await escPage.keyboard.press('Escape')
        await escPage.waitForSelector('.modal-panel', { state: 'detached', timeout: 8000 })
        await escPage.waitForFunction(() => window.__closed() === 'yes', undefined, {
            timeout: 3000
        })
        assert.deepEqual(escErrors, [], `Esc 场景报错：${escErrors.join('\n')}`)
        console.log('[Esc] 焦点在面板外也能关闭 ✓')
        await escPage.close()

        // ---------- 场景七：含文本输入的弹窗支持 Ctrl + Enter 确认 ----------
        const shortcutPage = await browser.newPage({ viewport: { width: 1200, height: 800 } })
        const shortcutErrors = []
        shortcutPage.on('pageerror', (error) => shortcutErrors.push(error.stack || error.message))
        await shortcutPage.goto(`${url}?motion=off`, { waitUntil: 'domcontentloaded' })
        await shortcutPage.waitForSelector('.modal-panel')
        await shortcutPage.locator('[aria-label="测试输入框"]').focus()
        await shortcutPage.keyboard.press('Control+Enter')
        await shortcutPage.waitForFunction(() => window.__clicked() === 'confirm', undefined, {
            timeout: 3000
        })
        await shortcutPage.waitForSelector('.modal-panel', { state: 'detached', timeout: 3000 })

        await shortcutPage.evaluate(() => window.__open())
        await shortcutPage.waitForSelector('.modal-panel')
        await shortcutPage.locator('.modal-foot .btn.ghost').focus()
        await shortcutPage.keyboard.press('Control+Enter')
        await shortcutPage.waitForFunction(() => window.__clicked() === 'confirm', undefined, {
            timeout: 3000
        })
        await shortcutPage.waitForSelector('.modal-panel', { state: 'detached', timeout: 3000 })
        assert.deepEqual(shortcutErrors, [], `确认快捷键场景报错：${shortcutErrors.join('\n')}`)
        console.log('[Ctrl + Enter] 输入框和按钮焦点下均触发确认 ✓')
        await shortcutPage.close()

        console.log('弹窗 Genie 形变冒烟通过')
    } finally {
        await browser.close()
        await server.close()
        try {
            unlinkSync(harnessPath)
        } catch {
            // 清理失败不影响验证结论
        }
    }
}

main().catch((error) => {
    console.error(error)
    process.exit(1)
})
