/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
const assert = require('node:assert/strict')
const { resolve } = require('node:path')
const { chromium } = require('playwright-core')

const record = { id: 1, description: '', updated_at: '2026-12-18' }
const plugin = {
    plugin_key: 'sample',
    name: '测试插件',
    description: '',
    version: '1',
    type: 'embed',
    source: 'external',
    enabled: false,
    page_url: 'corex-plugin://sample',
    permissions: [],
    approved_permissions: []
}
const responses = {
    '/api/settings': { motionEnabled: false },
    '/api/task/list': [
        { ...record, title: '进行中任务', status: 'running' },
        { ...record, id: 2, title: '已完成任务', status: 'completed' }
    ],
    '/api/todo/list': [{ ...record, title: '测试待办', status: 'pending', priority: 'low' }],
    '/api/plugin/list': [plugin]
}

async function checkActions(page, base, path, items, action, dialogTitle) {
    await page.goto(`${base}/#/${path}`)
    const trigger = page.getByRole('button', { name: '更多操作', exact: true }).first()
    await trigger.click()
    const panel = page.locator('.more-actions-popover:popover-open')
    const actionNames = async () =>
        (await panel.getByRole('button').allTextContents()).map((text) => text.trim())
    assert.deepEqual(await actionNames(), items)

    const anchor = await trigger.boundingBox()
    const bounds = await panel.boundingBox()
    assert.ok(bounds.y >= anchor.y + anchor.height, '菜单应开在按钮下方')
    assert.ok(Math.abs(bounds.x + bounds.width - anchor.x - anchor.width) < 2, '菜单应右对齐')

    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'hidden' })
    await trigger.focus()
    await page.keyboard.press('Enter')
    await panel.waitFor()
    await page.keyboard.press('Tab')
    await panel.locator('button:focus').waitFor()
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'hidden' })
    assert.equal(await trigger.evaluate((button) => button === document.activeElement), true)
    await trigger.click()
    await page.locator('h1').click()
    await panel.waitFor({ state: 'hidden' })

    if (path === 'tasks') {
        const other = page.getByRole('button', { name: '更多操作', exact: true }).nth(1)
        await trigger.click()
        await other.click()
        assert.equal(await panel.count(), 1)
        assert.deepEqual(await actionNames(), ['删除'])
    }
    if (path === 'plugins') {
        await trigger.click()
        assert.equal(await panel.getByRole('button', { name: '新窗口打开' }).isDisabled(), true)
        await page.keyboard.press('Escape')
    }
    await trigger.click()
    await panel.getByRole('button', { name: action, exact: true }).click()
    const dialog = page.getByRole('dialog', { name: dialogTitle })
    await dialog.waitFor()
    await panel.waitFor({ state: 'hidden' })
    assert.equal(new URL(page.url()).hash, `#/${path}`)
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
}

async function main() {
    const { createServer } = await import('vite')
    const { default: vue } = await import('@vitejs/plugin-vue')
    const server = await createServer({
        configFile: false,
        root: resolve('src/renderer'),
        plugins: [vue()],
        resolve: { alias: { '@shared': resolve('src/shared') } },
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
        const page = await browser.newPage({ viewport: { width: 1000, height: 620 } })
        await page.route('http://127.0.0.1:43110/**', (route) => {
            const { pathname } = new URL(route.request().url())
            return route.fulfill({
                headers: {
                    'Access-Control-Allow-Origin': '*',
                    'Access-Control-Allow-Headers': '*'
                },
                json: responses[pathname] ?? []
            })
        })

        const base = `http://127.0.0.1:${server.httpServer.address().port}`
        await checkActions(page, base, 'tasks', ['取消', '删除'], '取消', '取消任务')
        await checkActions(page, base, 'todos', ['删除'], '删除', '删除待办')
        await checkActions(
            page,
            base,
            'plugins',
            ['新窗口打开', '更改打开方式', '重载', '重新授权', '卸载'],
            '卸载',
            '卸载插件「测试插件」'
        )
        console.log('三页更多操作：菜单定位、键盘、关闭行为和原有操作通过')
    } finally {
        await browser?.close()
        await server.close()
    }
}

main().catch((error) => {
    console.error(error)
    process.exitCode = 1
})
