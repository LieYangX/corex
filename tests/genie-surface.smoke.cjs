/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
/**
 * 选择器淡入淡出及浮层快照冒烟。
 * 运行：node tests/genie-surface.smoke.cjs
 */
const assert = require('node:assert/strict')
const { resolve } = require('node:path')
const { unlinkSync, writeFileSync } = require('node:fs')
const { chromium } = require('playwright-core')

const HARNESS_HTML = `<!doctype html>
<html lang="zh-CN" data-theme="light">
  <head><meta charset="UTF-8" /><title>genie surface harness</title></head>
  <body>
    <main id="app"></main>
    <script type="module">
      import '/src/assets/main.css'
      import { createApp, h } from 'vue'
      import AppSelect from '/src/components/AppSelect.vue'
      import AppDatePicker from '/src/components/AppDatePicker.vue'
      import { applyMotionEnabled } from '/src/utils/motion.ts'
      import { captureElementSnapshot } from '/src/utils/capture-element-snapshot.ts'
      applyMotionEnabled(new URLSearchParams(location.search).get('motion') !== 'off')
      window.captureElementSnapshot = captureElementSnapshot
      window.makeScrollableFixture = () => {
        const root = document.createElement('div')
        root.style.cssText = 'position:fixed;left:500px;top:400px;width:160px;height:100px;background:white;overflow:scroll;scrollbar-color:rgb(255,0,0) rgb(255,0,0);'
        root.innerHTML = '<div style="width:400px;height:300px;color:black">可见内容<span style="display:block;width:30px;height:30px;background:rgb(0,100,255)"></span></div>'
        document.body.appendChild(root)
        return root
      }
      const App = {
        setup() {
          return () => h('div', { style: 'display:flex;gap:40px;padding:160px' }, [
            h(AppSelect, {
              modelValue: 'one',
              options: [
                { label: '第一项', value: 'one' },
                { label: '第二项', value: 'two' }
              ],
              'onUpdate:modelValue': () => {}
            }),
            h(AppDatePicker, { modelValue: '2026-11-25' })
          ])
        }
      }
      createApp(App).mount('#app')
    </script>
  </body>
</html>`

async function startServer() {
    const { createServer } = await import('vite')
    const { default: vue } = await import('@vitejs/plugin-vue')
    const root = resolve('src/renderer')
    const harnessPath = resolve(root, '__genie-surface-harness.html')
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
    return {
        server,
        harnessPath,
        url: `http://127.0.0.1:${server.httpServer.address().port}/__genie-surface-harness.html`
    }
}

async function main() {
    const { server, harnessPath, url } = await startServer()
    const browser = await chromium.launch({
        channel: process.env.COREX_BROWSER_CHANNEL || 'chrome',
        headless: true
    })
    try {
        for (const motion of ['on', 'off']) {
            const fadePage = await browser.newPage({ viewport: { width: 1000, height: 760 } })
            await fadePage.goto(`${url}?motion=${motion}`, { waitUntil: 'domcontentloaded' })
            for (const [trigger, popup] of [
                ['.app-select-trigger', '.app-select-menu'],
                ['.app-date-trigger', '.app-date-popup']
            ]) {
                await fadePage.locator(trigger).click()
                await fadePage.waitForSelector(popup)
                const enter = await fadePage.locator(popup).evaluate((el) => ({
                    duration: getComputedStyle(el).transitionDuration,
                    animation: getComputedStyle(el).animationName
                }))
                assert.equal(enter.duration, '0.15s', `${motion}：展开应有淡入过渡`)
                assert.equal(enter.animation, 'none', `${motion}：不应使用其他入场动画`)
                await fadePage.locator(trigger).click()
                assert.equal(await fadePage.locator(`${popup}.popup-fade-leave-active`).count(), 1)
                await fadePage.waitForSelector(popup, { state: 'detached' })
                await fadePage.locator(trigger).click()
                await fadePage.locator(trigger).click()
                await fadePage.locator(trigger).click()
                await fadePage.waitForSelector(popup, { state: 'visible' })
                await fadePage.waitForTimeout(200)
                assert.equal(await fadePage.locator(popup).count(), 1, '连续点击后应保持打开')
                await fadePage.locator(trigger).click()
                await fadePage.waitForSelector(popup, { state: 'detached' })
            }
            await fadePage.close()
        }
        const page = await browser.newPage({ viewport: { width: 1000, height: 760 } })
        const errors = []
        page.on('pageerror', (error) => errors.push(error.stack || error.message))
        await page.goto(url, { waitUntil: 'domcontentloaded' })
        await page.getByRole('combobox').click()
        await page.waitForSelector('.app-select-menu')
        assert.equal(
            await page.locator('body > canvas[aria-hidden="true"]').count(),
            0,
            'AppSelect 应使用轻量 CSS 动效，不创建 Genie WebGL 画布'
        )
        await page.getByText('第二项').click()
        await page.waitForFunction(() => !document.querySelector('.app-select-menu'))
        console.log('[AppSelect] 轻量展开 / 选择后收回 ✓')

        await page.locator('.app-date-trigger').click()
        await page.waitForSelector('.app-date-popup')
        assert.equal(await page.locator('body > canvas[aria-hidden="true"]').count(), 0)
        await page.locator('.app-date-trigger').click()
        await page.waitForFunction(() => !document.querySelector('.app-date-popup'))
        console.log('[AppDatePicker] 展开 / 触发器收回 ✓')
        const scrollbarPixels = await page.evaluate(async () => {
            const fixture = window.makeScrollableFixture()
            const texture = await window.captureElementSnapshot(fixture)
            const pixels = texture
                .getContext('2d')
                .getImageData(0, 0, texture.width, texture.height).data
            let red = 0
            let blue = 0
            for (let i = 0; i < pixels.length; i += 4) {
                if (pixels[i] > 220 && pixels[i + 1] < 50 && pixels[i + 2] < 50) red += 1
                if (pixels[i] < 50 && pixels[i + 1] > 70 && pixels[i + 2] > 200) blue += 1
            }
            fixture.remove()
            return { red, blue }
        })
        assert.equal(scrollbarPixels.red, 0, '动画快照不应包含红色横竖滚动条')
        assert.ok(scrollbarPixels.blue > 100, '滚动容器中的可见内容应保留在快照中')
        console.log('[滚动条] 快照隐藏横竖滚动条且保留内容 ✓')
        assert.deepEqual(errors, [], `页面报错：${errors.join('\n')}`)
        await page.close()

        const offPage = await browser.newPage({ viewport: { width: 1000, height: 760 } })
        await offPage.goto(`${url}?motion=off`, { waitUntil: 'domcontentloaded' })
        await offPage.getByRole('combobox').click()
        await offPage.waitForSelector('.app-select-menu')
        assert.equal(
            await offPage
                .locator('.app-select-menu')
                .evaluate((el) => el.classList.contains('is-genie-surface')),
            false,
            '界面动效关闭时不能启用 Genie'
        )
        assert.equal(
            await offPage.locator('body > canvas[aria-hidden="true"]').count(),
            0,
            '界面动效关闭时不应创建 WebGL 画布'
        )
        await offPage.close()
        console.log('[开关关闭] 保持原有轻量弹层，不创建 WebGL ✓')

        const reducedPage = await browser.newPage({
            viewport: { width: 1000, height: 760 },
            reducedMotion: 'reduce'
        })
        await reducedPage.goto(url, { waitUntil: 'domcontentloaded' })
        await reducedPage.locator('.app-date-trigger').click()
        await reducedPage.waitForSelector('.app-date-popup')
        assert.equal(
            await reducedPage
                .locator('.app-date-popup')
                .evaluate((el) => el.classList.contains('is-genie-surface')),
            false,
            '系统减少动态效果时不能启用 Genie'
        )
        assert.equal(
            await reducedPage.locator('body > canvas[aria-hidden="true"]').count(),
            0,
            '系统减少动态效果时不应创建 WebGL 画布'
        )
        await reducedPage.close()
        console.log('[系统减少动态效果] 选择器不创建 WebGL ✓')
    } finally {
        await browser.close()
        await server.close()
        try {
            unlinkSync(harnessPath)
        } catch {
            // 清理失败不影响验证结论。
        }
    }
}

main().catch((error) => {
    console.error(error)
    process.exitCode = 1
})
