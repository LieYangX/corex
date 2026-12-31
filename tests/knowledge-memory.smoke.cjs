/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
const assert = require('node:assert/strict')
const { resolve } = require('node:path')
const { chromium } = require('playwright-core')

const stats = {
    file_total: 10,
    indexed: 3,
    stale: 2,
    not_indexed: 5,
    skipped: 0,
    meta_only: 0,
    vector_total: 30,
    index_bytes: 2560,
    ready: true,
    rewrite_model: { ready: false },
    rerank_model: { ready: false }
}
const responses = {
    '/api/settings': { fontFamily: '', editorFontSize: 13, fileRoot: '/fake', motionEnabled: true },
    '/api/kb/stats': stats,
    '/api/mem/stats': { active: 16, total: 20, expired: 4, linked: 1, byType: { knowledge: 9 } },
    '/api/mem/list': [{ id: 1, type: 'knowledge', importance: 8, content: '合同审批时先核对原文' }],
    '/api/file/data-dir': '/fake',
    '/api/file/probe': { present: true, parentId: '1:2' },
    '/api/file/read': { text: '按审批顺序核对合同金额。', encoding: 'utf-8', bom: false }
}

async function animationOf(element, pseudo) {
    return element.evaluate((node, target) => getComputedStyle(node, target).animationName, pseudo)
}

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
    try {
        await server.listen()
        browser = await chromium.launch({
            channel: process.env.COREX_BROWSER_CHANNEL || 'chrome',
            headless: true
        })
        const page = await browser.newPage({ viewport: { width: 1720, height: 880 } })
        const errors = []
        page.on('pageerror', (error) => errors.push(error.message))
        const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' }
        let resolveSearch
        let requested
        let cleanCalls = 0
        let overviewCalls = 0
        await page.route('http://127.0.0.1:43110/**', async (route) => {
            const url = new URL(route.request().url())
            if (url.pathname === '/api/kb/clean-orphans') {
                assert.equal(route.request().method(), 'POST')
                cleanCalls += 1
                await route.fulfill({ headers, json: cleanCalls === 1 ? 1 : 0 })
                return
            }
            if (url.pathname === '/api/kb/overview') {
                overviewCalls += 1
                await route.fulfill({
                    headers,
                    json: { stats, items: [], total: 0, actionable_paths: [] }
                })
                return
            }
            if (url.pathname === '/api/kb/search') {
                requested = url.searchParams.get('query')
                await new Promise((complete) => (resolveSearch = complete))
                await route.fulfill({
                    headers,
                    json: {
                        query: requested,
                        hits: [
                            {
                                file_path: '/fake/policy.md',
                                file_name: '审批规则.md',
                                chunk_index: 0,
                                chunk_text: '按审批顺序核对合同金额。',
                                score: 0.92
                            }
                        ]
                    }
                })
                return
            }
            await route.fulfill({ headers, json: responses[url.pathname] ?? [] })
        })

        const base = `http://127.0.0.1:${server.httpServer.address().port}`
        responses['/api/settings'].kbAutoMaintain = true
        await page.goto(`${base}/#/kb`)
        await page.getByText('已开启自动维护', { exact: true }).waitFor()
        const clean = page.getByRole('button', { name: '清理失效索引', exact: true })
        const confirm = page.getByRole('dialog', { name: '清理失效索引' })
        await clean.click()
        await confirm.getByRole('button', { name: '取消', exact: true }).click()
        await confirm.waitFor({ state: 'hidden' })
        assert.equal(cleanCalls, 0)
        const overviewBefore = overviewCalls
        await clean.click()
        await confirm.getByRole('button', { name: '确认清理', exact: true }).click()
        await page.getByText('已清理 1 个失效文件索引', { exact: true }).waitFor()
        await clean.click()
        assert.ok(overviewCalls > overviewBefore)
        await confirm.getByRole('button', { name: '确认清理', exact: true }).click()
        await page.getByText('没有需要清理的失效索引', { exact: true }).waitFor()
        await clean.and(page.locator(':enabled')).waitFor()
        assert.equal(cleanCalls, 2)
        assert.deepEqual(errors, [])
        console.log('知识库：自动维护开启时的失效索引清理、取消和刷新验证通过')
        delete responses['/api/settings'].kbAutoMaintain

        await page.goto(`${base}/#/knowledge-memory`)
        await page.getByText('更新于', { exact: false }).waitFor()
        const dashboard = page.locator('.knowledge-dashboard')
        const details = dashboard.locator('.status-details')
        const retrieval = dashboard.locator('.retrieval-panel')
        const search = page.getByRole('searchbox', { name: '检索知识库' })
        const searchArt = dashboard.locator('.search-art')
        const orbit = searchArt.locator('.search-orbit')
        const cards = dashboard.locator('.dashboard-panel, .stats-bar')
        const backgrounds = await cards.evaluateAll((elements) =>
            elements.map((element) => getComputedStyle(element).backgroundImage)
        )
        assert.equal(backgrounds.length, 7)
        assert.ok(backgrounds.every((background) => background.includes('url(')))
        assert.match(backgrounds.join('\n'), /card-knowledge\.png/)
        assert.match(backgrounds.join('\n'), /card-memory\.png/)

        for (const theme of ['dark', 'light']) {
            await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme)
            for (const width of [1720, 1150, 720, 440]) {
                await page.setViewportSize({ width, height: 880 })
                const [head, ...panels] = await dashboard.evaluate((element) =>
                    ['.view-head', '.search-panel', '.stats-bar', '.dashboard-grid'].map(
                        (selector) =>
                            element.querySelector(selector).getBoundingClientRect().toJSON()
                    )
                )
                for (const bounds of panels) {
                    assert.ok(
                        Math.abs(bounds.x - head.x) < 1,
                        `${theme}/${width} 正文左侧 ${bounds.x} 应对齐页头 ${head.x}`
                    )
                    assert.ok(Math.abs(bounds.width - head.width) < 1, '正文应与页头等宽')
                }
                const availableWidth = await dashboard.evaluate((element) => {
                    const style = getComputedStyle(element)
                    return (
                        element.parentElement.clientWidth -
                        parseFloat(style.paddingLeft) -
                        parseFloat(style.paddingRight)
                    )
                })
                assert.ok(Math.abs(head.width - availableWidth) < 1, '不应保留独立的最大宽度')
                assert.ok(panels[0].height >= (availableWidth > 500 ? 156 : 108))
                assert.equal(await searchArt.isVisible(), true)
                assert.equal(
                    await dashboard.evaluate(
                        (element) => element.scrollWidth <= element.clientWidth
                    ),
                    true
                )
                const grid = dashboard.locator('.dashboard-grid').first()
                const columns = await grid.evaluate(
                    (element) => getComputedStyle(element).gridTemplateColumns
                )
                assert.equal(columns.split(' ').length, width >= 1150 ? 2 : 1)
            }
        }

        await page.setViewportSize({ width: 1440, height: 880 })
        assert.match(await animationOf(searchArt, '::after'), /orb-float/)
        assert.match(await animationOf(orbit, '::after'), /orb-orbit/)
        await page.getByRole('button', { name: '已索引 3' }).click()
        await details.getByText('已索引', { exact: true }).waitFor()
        assert.match(await animationOf(details.locator('.detail-content')), /detail-reveal/)
        await page.getByRole('button', { name: /合同审批时先核对原文/ }).click()
        await details.getByText('合同审批时先核对原文').waitFor()
        await details.getByText('重要度', { exact: false }).waitFor()

        await search.fill('合同审批')
        await search.press('Enter')
        await retrieval.getByText('正在检索').waitFor()
        assert.match(await animationOf(retrieval, '::after'), /retrieval-scan/)
        await page.emulateMedia({ reducedMotion: 'reduce' })
        assert.equal(await animationOf(retrieval, '::after'), 'none')
        assert.equal(await animationOf(searchArt, '::after'), 'none')
        assert.equal(await animationOf(orbit, '::after'), 'none')
        await page.emulateMedia({ reducedMotion: 'no-preference' })
        await page.evaluate(() => (document.documentElement.dataset.motion = 'off'))
        assert.equal(await animationOf(retrieval, '::after'), 'none')
        assert.equal(await animationOf(searchArt, '::after'), 'none')
        assert.equal(await animationOf(orbit, '::after'), 'none')
        await page.evaluate(() => (document.documentElement.dataset.motion = 'on'))
        assert.equal(requested, '合同审批')
        resolveSearch()
        const hit = retrieval.getByRole('button', { name: /审批规则\.md/ })
        await hit.waitFor()
        assert.match(await animationOf(retrieval.locator('.step-marker').first()), /step-pulse/)
        await hit.click()
        await page.locator('.editor-tab').getByText('policy.md', { exact: true }).waitFor()
        assert.deepEqual(errors, [])
        console.log('知识全景：双主题、宽窄布局、详情、检索和动效开关验证通过')
    } finally {
        await browser?.close()
        await server.close()
    }
}

main().catch((error) => {
    console.error(error)
    process.exitCode = 1
})
