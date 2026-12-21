/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
/** 使用模拟接口验证设置页开机自启，不修改系统启动项。 @author xiangwei */
const assert = require('node:assert/strict')
const { resolve } = require('node:path')
const { chromium } = require('playwright-core')

/**
 * 等待开关呈现服务端返回的实际状态。
 * @param {import('playwright-core').Page} page 设置页面
 * @param {boolean} checked 预期状态
 * @author xiangwei
 */
async function waitForToggle(page, checked) {
    await page
        .locator(`[role="switch"][aria-label="开机自启"][aria-checked="${checked}"]`)
        .waitFor()
    assert.equal(await page.getByRole('switch', { name: '开机自启' }).isEnabled(), true)
}

/**
 * 启动临时前端并验证开关保存、失败恢复和受限环境行为。
 * @author xiangwei
 */
async function main() {
    const { createServer } = await import('vite')
    const { default: vue } = await import('@vitejs/plugin-vue')
    const server = await createServer({
        configFile: false,
        root: resolve('src/renderer'),
        plugins: [vue()],
        resolve: {
            alias: {
                '@shared': resolve('src/shared'),
                vue: 'vue/dist/vue.esm-bundler.js'
            }
        },
        server: { host: '127.0.0.1', port: 0 },
        logLevel: 'error'
    })
    let browser
    let releaseWrite
    try {
        await server.listen()
        browser = await chromium.launch({ channel: 'chrome', headless: true })
        const page = await browser.newPage({ viewport: { width: 900, height: 800 } })
        page.setDefaultTimeout(15000)
        const errors = []
        page.on('pageerror', (error) => errors.push(error.stack || error.message))
        const settings = {
            openAtLogin: false,
            openAtLoginSupported: true,
            fileRoot: '/fake',
            dataDir: '/fake/data',
            defaultFileRoot: '/fake',
            versionControl: false,
            editorFontSize: 13,
            fontFamily: '',
            aiMemoryEnabled: true,
            kbIdleUnloadMin: 10,
            kbRetrievalConfig: {
                smartRetrievalEnabled: false,
                weights: { model: 0.7, time: 0.2, click: 0.1 },
                fuseWeights: { vector: 1, keyword: 0.85 },
                cache: { ttlSeconds: 900, maxEntries: 2000 }
            }
        }
        let writeGate = null
        let failWrite = false
        let writes = 0
        await page.route('http://127.0.0.1:43110/**', async (route) => {
            const request = route.request()
            const url = new URL(request.url())
            let data = []
            let status = 200
            if (url.pathname === '/api/settings') data = settings
            else if (url.pathname === '/api/settings/open-at-login' && request.method() === 'PUT') {
                writes++
                assert.equal(typeof request.postDataJSON().enabled, 'boolean')
                if (writeGate) await writeGate
                if (failWrite) {
                    status = 500
                    data = { error: '模拟系统写入失败' }
                } else {
                    settings.openAtLogin = request.postDataJSON().enabled
                    data = settings
                }
            } else if (url.pathname === '/api/settings/kb-models/status') {
                data = { bothReady: false }
            }
            await route.fulfill({
                status,
                headers: {
                    'Access-Control-Allow-Origin': '*',
                    'Access-Control-Allow-Headers': '*',
                    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS'
                },
                contentType: 'application/json',
                body: JSON.stringify(data)
            })
        })
        const port = server.httpServer.address().port
        await page.goto(`http://127.0.0.1:${port}/#/settings`, {
            waitUntil: 'domcontentloaded'
        })
        const toggle = page.getByRole('switch', { name: '开机自启' })
        await waitForToggle(page, false)
        assert.equal(await page.getByRole('heading', { name: '通用', exact: true }).count(), 1)

        writeGate = new Promise((done) => {
            releaseWrite = done
        })
        const started = page.waitForRequest(
            (request) =>
                request.url().endsWith('/api/settings/open-at-login') && request.method() === 'PUT'
        )
        await toggle.click()
        await started
        assert.equal(await toggle.isDisabled(), true)
        assert.equal(await toggle.getAttribute('aria-checked'), 'false')
        await toggle.evaluate((button) => button.click())
        assert.equal(writes, 1, '保存期间不能重复提交')
        releaseWrite()
        writeGate = null
        await waitForToggle(page, true)

        failWrite = true
        await toggle.click()
        await page.locator('.save-status.is-error').waitFor()
        assert.equal(await toggle.getAttribute('aria-checked'), 'true')
        assert.match(await page.locator('.save-status').innerText(), /保存失败.*原设置保留/)
        failWrite = false
        await toggle.click()
        await waitForToggle(page, false)
        await toggle.click()
        await waitForToggle(page, true)
        await page.reload({ waitUntil: 'domcontentloaded' })
        await waitForToggle(page, true)

        const layout = await toggle.evaluate((button) => ({
            box: button.getBoundingClientRect().toJSON(),
            viewport: window.innerWidth,
            contentWidth: document.documentElement.scrollWidth
        }))
        assert.ok(layout.box.width > 0 && layout.box.x >= 0, '窄屏开关应可见')
        assert.ok(layout.box.right <= layout.viewport, '窄屏开关应位于视口内')
        assert.ok(layout.contentWidth <= layout.viewport, '设置页不应水平溢出')
        if (process.env.COREX_AUTOSTART_QA_PATH) {
            await page.screenshot({
                path: process.env.COREX_AUTOSTART_QA_PATH,
                animations: 'disabled'
            })
        }

        settings.openAtLogin = false
        settings.openAtLoginSupported = false
        const previousWrites = writes
        await page.reload({ waitUntil: 'domcontentloaded' })
        await page.getByText('开机自启仅支持 Windows 和 macOS 安装版。').waitFor()
        assert.equal(await toggle.isDisabled(), true)
        await toggle.evaluate((button) => button.click())
        assert.equal(writes, previousWrites, '不支持的环境不能提交启动项修改')
        assert.deepEqual(errors, [])
        console.log(
            '[settings-autostart] 开启、关闭、串行保存、失败恢复、刷新读取、受限环境与 900px 布局通过'
        )
    } finally {
        releaseWrite?.()
        await browser?.close()
        await server.close()
    }
}

main().catch((error) => {
    console.error(error)
    process.exitCode = 1
})
