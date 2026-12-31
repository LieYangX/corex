/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
/** 使用模拟接口验证外部文件标签的界面行为。 @author xiangwei */
const assert = require('node:assert/strict')
const { resolve } = require('node:path')
const { chromium } = require('playwright-core')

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
    await server.listen()
    let browser
    try {
        browser = await chromium.launch({
            channel: process.env.COREX_BROWSER_CHANNEL || 'chrome',
            headless: true
        })
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
        page.setDefaultTimeout(10000)
        const errors = []
        const opened = []
        const reads = []
        const writes = []
        const savedDrafts = []
        const renameRequests = []
        let draftCount = 0
        let directoryGate
        const fileTimes = { mtime: '2026-12-18T08:00:00Z', birthtime: '2026-12-17T08:00:00Z' }
        const settings = {
            fileRoot: '/fake',
            versionControl: false,
            autoSave: true,
            fontFamily: '',
            motionEnabled: false,
            editorPairs: { brackets: true, quotes: true, chinese: true },
            kbRetrievalConfig: {
                weights: { model: 0.7, time: 0.2, click: 0.1 },
                fuseWeights: { vector: 1, keyword: 0.85 },
                cache: { ttlSeconds: 900, maxEntries: 2000 }
            }
        }
        const missingPaths = new Set()
        page.on('pageerror', (error) => errors.push(error.stack || error.message))
        await page.addInitScript(() => {
            Object.defineProperty(navigator, 'clipboard', {
                configurable: true,
                value: {
                    writeText: async (text) => {
                        window.__copiedEditorReference = text
                    }
                }
            })
        })
        const entries = [
            { name: 'note.md', path: '/fake/note.md', is_text: true, size: 16 },
            { name: 'archive.zip', path: '/fake/archive.zip', is_text: false, size: 256 },
            { name: 'report.xlsx', path: '/fake/report.xlsx', is_text: false, size: 256 },
            { name: 'large.md', path: '/fake/large.md', is_text: true, size: 11 * 1024 * 1024 }
        ].map((entry) => ({ ...entry, is_dir: false, ...fileTimes }))
        const taskEntry = {
            name: 'task-report.xlsx',
            path: '/fake/task/task-report.xlsx',
            is_text: false,
            is_dir: false,
            size: 256,
            mtime: ''
        }
        const sqlEntry = {
            ...taskEntry,
            name: 'source.sql',
            path: '/fake/task/source.sql',
            is_text: true
        }
        entries.push({
            name: 'task',
            path: '/fake/task',
            is_dir: true,
            is_text: false,
            size: 0,
            ...fileTimes
        })
        await page.addInitScript(() => {
            window.EventSource = class {
                constructor() {
                    this.listeners = new Map()
                    window.__fileEvents = this
                }
                addEventListener(type, listener) {
                    this.listeners.set(type, listener)
                }
                removeEventListener(type) {
                    this.listeners.delete(type)
                }
                close() {
                    this.listeners.clear()
                }
            }
        })
        await page.route('http://127.0.0.1:43110/**', async (route) => {
            const url = new URL(route.request().url())
            let data = []
            let status = 200
            if (url.pathname === '/api/file/data-dir') data = '/fake'
            else if (url.pathname === '/api/file/list') {
                const directory = url.searchParams.get('dir')
                if (directory === '/fake' && directoryGate) await directoryGate
                data =
                    directory === '/fake'
                        ? entries
                        : directory === '/fake/task'
                          ? [taskEntry, sqlEntry]
                          : []
            } else if (url.pathname === '/api/file/search') {
                const keyword = url.searchParams.get('keyword') || ''
                data = entries.filter((entry) => entry.name.includes(keyword))
            } else if (url.pathname === '/api/kb/search') {
                const query = url.searchParams.get('query')
                const hit =
                    query === '脚本正文'
                        ? sqlEntry
                        : query === '附件原文'
                          ? entries.find((entry) => entry.name === 'report.xlsx')
                          : undefined
                data = {
                    hits: hit
                        ? [{ file_name: hit.name, file_path: hit.path, preview: query, score: 1 }]
                        : []
                }
            } else if (url.pathname === '/api/file/read') {
                const path = url.searchParams.get('path')
                reads.push(path)
                if (missingPaths.has(path)) {
                    status = 500
                    data = { error: 'ENOENT: no such file or directory' }
                } else {
                    data = {
                        text: path.startsWith('/drafts/') ? '' : 'original',
                        encoding: 'utf-8',
                        bom: false
                    }
                }
            } else if (url.pathname === '/api/file/probe') {
                data = {
                    present: !missingPaths.has(url.searchParams.get('path')),
                    parentId: '1:2',
                    ...fileTimes
                }
            } else if (url.pathname === '/api/file/write') {
                writes.push(route.request().postDataJSON())
                data = true
            } else if (url.pathname === '/api/file/open') {
                opened.push(route.request().postDataJSON().path)
                data = true
            } else if (url.pathname === '/api/file/create-temp') {
                const name = `临时文件${++draftCount}.md`
                data = {
                    name,
                    path: `/drafts/${name}`,
                    is_dir: false,
                    is_text: true,
                    size: 0,
                    ...fileTimes
                }
            } else if (url.pathname === '/api/file/save-as') {
                savedDrafts.push(route.request().postDataJSON())
                data = {
                    saved: true,
                    path: `/fake/另存${savedDrafts.length}.${savedDrafts.at(-1).suggestedName.split('.').at(-1)}`
                }
            } else if (url.pathname === '/api/file/rename') {
                renameRequests.push(route.request().postDataJSON())
                status = 409
                data = { error: '同名文件或目录已存在' }
            } else if (url.pathname === '/api/settings') {
                data = settings
            } else if (url.pathname === '/api/settings/wrap-file-tabs') {
                settings.wrapFileTabs = route.request().postDataJSON().enabled
                data = settings
            } else if (url.pathname === '/api/settings/editor-pairs') {
                settings.editorPairs = route.request().postDataJSON()
                data = settings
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
        await page.goto(`http://127.0.0.1:${port}/#/files`, { waitUntil: 'domcontentloaded' })
        const tree = page.locator('.tree-list')
        const tabs = page.locator('.editor-tab')
        const editor = page.locator('.cm-content')
        const root = tree.locator('[data-path="/fake"]')
        await root.waitFor()
        assert.match(
            await root.getAttribute('data-tooltip'),
            /目录：fake\n路径：\/fake\n创建时间：.*\n修改时间：/
        )
        const note = tree.locator('[data-path="/fake/note.md"]')
        const tooltip = page.getByRole('tooltip')
        await note.hover()
        await tooltip.waitFor({ state: 'visible' })
        assert.equal(await note.getAttribute('title'), null)
        for (const field of ['note.md', '/fake/note.md', '创建时间', '修改时间', '16 B']) {
            await tooltip.getByText(field, { exact: true }).waitFor()
        }
        await tooltip.hover()
        await page.waitForTimeout(180)
        assert.equal(await tooltip.isVisible(), true, '移动到提示上不应消失')
        await page.keyboard.press('Escape')
        await tooltip.waitFor({ state: 'hidden' })

        const minimize = page.getByRole('button', { name: '最小化', exact: true })
        await minimize.hover()
        await tooltip.getByText('最小化', { exact: true }).waitFor()
        assert.equal(await minimize.getAttribute('aria-label'), '最小化')
        await page.keyboard.press('Escape')
        await tooltip.waitFor({ state: 'hidden' })
        assert.equal(await minimize.getAttribute('title'), '最小化')

        const searchAll = page.getByRole('button', { name: '搜索全部' })
        const nativeTitle = await searchAll.getAttribute('title')
        await searchAll.hover()
        await tooltip.getByText(nativeTitle, { exact: true }).waitFor()
        assert.equal(await searchAll.getAttribute('title'), '')
        await page.keyboard.press('Escape')
        await tooltip.waitFor({ state: 'hidden' })
        assert.equal(await searchAll.getAttribute('title'), nativeTitle)
        await page.keyboard.press('Tab')
        await searchAll.focus()
        await tooltip.getByText(nativeTitle, { exact: true }).waitFor()
        assert.equal(
            await searchAll.getAttribute('aria-describedby'),
            await tooltip.getAttribute('id')
        )

        await note.click()
        await tooltip.waitFor({ state: 'hidden' })
        await editor.waitFor()
        let finishDirectoryRead
        directoryGate = new Promise((finish) => {
            finishDirectoryRead = finish
        })
        const directoryRequest = page.waitForRequest((request) => {
            const url = new URL(request.url())
            return url.pathname === '/api/file/list' && url.searchParams.get('dir') === '/fake'
        })
        await page.locator('.breadcrumb-part').getByText('fake', { exact: true }).click()
        await directoryRequest
        const breadcrumbMenu = page.locator('.breadcrumb-menu')
        try {
            assert.equal(await breadcrumbMenu.count(), 0)
        } finally {
            finishDirectoryRead()
            directoryGate = undefined
        }
        await breadcrumbMenu.getByRole('button', { name: 'note.md', exact: true }).waitFor()
        await page.keyboard.press('Escape')
        await breadcrumbMenu.waitFor({ state: 'hidden' })
        await editor.click()
        await page.keyboard.press('End')
        await page.keyboard.insertText(' unsaved\n第二行\n第三行')
        const editorMenu = page.locator('.editor-ctx-menu')
        const copyReference = editorMenu.getByRole('button', { name: '复制引用', exact: true })
        await editor.getByText('第二行', { exact: true }).click({ button: 'right' })
        await copyReference.click()
        assert.equal(await page.evaluate(() => window.__copiedEditorReference), '/fake/note.md:2')
        assert.match(await editor.innerText(), /unsaved\n第二行\n第三行/)
        await editor.evaluate((element) => {
            window.__originalEditor = element
        })

        await page.getByRole('button', { name: '搜索全部' }).click()
        const search = page.getByRole('dialog', { name: '搜索工作内容' })
        await search.getByPlaceholder('搜索任务、文件、记忆、插件或流程模板').fill('archive.zip')
        await search.getByRole('tab', { name: /^文件名匹配/ }).click()
        await search.getByTitle('/fake/archive.zip', { exact: true }).click()
        await page.locator('.binary-note:visible').getByText('archive.zip').waitFor()
        await tree.locator('[data-path="/fake/archive.zip"].is-selected').waitFor()
        assert.equal(await tabs.count(), 2)
        assert.equal(await page.evaluate(() => window.__originalEditor.isConnected), true)
        assert.equal(await editor.isVisible(), false)
        const panelBox = await page.locator('.binary-note:visible').boundingBox()
        const openBox = await page
            .locator('.binary-note:visible')
            .getByRole('button', { name: '打开文件' })
            .boundingBox()
        assert.ok(Math.abs(openBox.x + openBox.width / 2 - panelBox.x - panelBox.width / 2) < 2)
        assert.deepEqual(opened, [])

        await page.getByRole('button', { name: '搜索全部' }).click()
        await search.getByPlaceholder('搜索任务、文件、记忆、插件或流程模板').fill('附件原文')
        await search.locator('.workspace-result').getByText('report.xlsx', { exact: true }).click()
        await search.waitFor({ state: 'hidden' })
        await page.locator('.binary-note:visible').getByText('report.xlsx').waitFor()
        await tree.locator('[data-path="/fake/report.xlsx"].is-selected').waitFor()
        await tree.locator('[data-path="/fake/large.md"]').click()
        await page.locator('.binary-note:visible').getByText('large.md').waitFor()
        await tree.locator('[data-path="/fake/archive.zip"]').click()
        assert.equal(await tabs.count(), 4)
        assert.deepEqual(opened, [])
        assert.deepEqual(reads, ['/fake/note.md'])
        assert.deepEqual(writes, [])

        await page.setViewportSize({ width: 690, height: 720 })
        const tabRows = () =>
            tabs.evaluateAll((items) => new Set(items.map((item) => item.offsetTop)).size)
        const tabPicker = page.getByRole('button', { name: '搜索已打开的文件' })
        const newDraft = page.getByRole('button', { name: '新建临时文件', exact: true })
        assert.ok((await tabRows()) > 1, '默认多行，窄窗口下标签应换行')
        assert.equal((await tabPicker.innerText()).trim(), '')
        assert.equal((await newDraft.innerText()).trim(), '')
        await tabPicker.click()
        const searchTabs = page.getByRole('searchbox', { name: '搜索已打开的文件' })
        await searchTabs.waitFor()
        await searchTabs.press('Escape')
        await searchTabs.waitFor({ state: 'hidden' })
        const wrapToggle = page.getByRole('switch', { name: '文件标签多行显示' })
        await page.evaluate(() => (location.hash = '#/settings?tab=files'))
        await wrapToggle.click()
        await page.locator('[aria-label="文件标签多行显示"][aria-checked="false"]').waitFor()
        await page.evaluate(() => (location.hash = '#/files'))
        await page.locator('.editor-tabs.is-single-row').waitFor()
        assert.equal(await tabRows(), 1)
        assert.equal((await tabPicker.innerText()).trim(), '4')
        assert.equal((await newDraft.innerText()).trim(), '')
        await tabPicker.click()
        assert.equal(await searchTabs.evaluate((input) => document.activeElement === input), true)
        await searchTabs.fill('未打开文件')
        await page.getByText('没有匹配的已打开文件').waitFor()
        await searchTabs.fill('fake\\LARGE.MD')
        await searchTabs.press('Enter')
        await page.locator('.editor-tab.is-active').getByText('large.md', { exact: true }).waitFor()
        await searchTabs.waitFor({ state: 'hidden' })
        assert.ok(await page.locator('.tabs-list').evaluate((list) => list.scrollLeft > 0))
        await page.evaluate(() => (location.hash = '#/settings?tab=files'))
        await wrapToggle.click()
        await page.locator('[aria-label="文件标签多行显示"][aria-checked="true"]').waitFor()
        await page.evaluate(() => (location.hash = '#/files'))
        await page.locator('.editor-tabs:not(.is-single-row)').waitFor()
        assert.ok((await tabRows()) > 1)
        await page.setViewportSize({ width: 1440, height: 900 })
        await tabs.filter({ hasText: 'archive.zip' }).click()

        const openResponse = page.waitForResponse((response) =>
            response.url().endsWith('/api/file/open')
        )
        await page.locator('.binary-note:visible').getByRole('button', { name: '打开文件' }).click()
        await openResponse
        assert.deepEqual(opened, ['/fake/archive.zip'])

        await tabs.filter({ hasText: 'note.md' }).click()
        assert.equal(await editor.evaluate((element) => element === window.__originalEditor), true)
        assert.match(await editor.innerText(), /unsaved/)
        await editor.click()
        await page.keyboard.press('Control+z')
        assert.doesNotMatch(await editor.innerText(), /unsaved/)
        await page.keyboard.press('End')
        await page.keyboard.insertText(' keep')
        await tabs.filter({ hasText: 'report.xlsx' }).hover()
        await tabs.filter({ hasText: 'report.xlsx' }).locator('.tab-close').click()
        assert.equal(await tabs.count(), 3)
        await tabs.filter({ hasText: 'archive.zip' }).click({ button: 'right' })
        await page.getByRole('button', { name: '向右拆分' }).click()
        await page.waitForFunction(() => document.querySelectorAll('.editor-pane').length === 2)
        assert.match(await editor.innerText(), /keep/)
        await page.locator('.binary-note:visible').getByText('archive.zip').waitFor()
        await page.waitForFunction(() => {
            const session = JSON.parse(localStorage.getItem('corex-file-session') || '{}')
            return (
                session.activePath === '/fake/archive.zip' &&
                session.tabs?.some((item) => item.path === '/fake/large.md' && item.external) &&
                session.tabs?.some((item) => item.path === '/fake/archive.zip' && item.external) &&
                session.layout?.t === 's'
            )
        })
        await page.reload({ waitUntil: 'domcontentloaded' })
        await page.locator('.binary-note:visible').getByText('archive.zip').waitFor()
        await page.waitForFunction(() => document.querySelectorAll('.editor-pane').length === 2)
        assert.equal(await tabs.count(), 3)
        assert.deepEqual(opened, ['/fake/archive.zip'])
        assert.ok(reads.every((path) => path === '/fake/note.md'))
        assert.deepEqual(writes, [])

        await page.evaluate(async () => {
            const workspace = await import('/src/utils/task-workspace.ts')
            const context = {
                taskId: 1,
                title: '测试任务',
                root: '/fake',
                directory: '/fake/task',
                requestId: 0,
                restore: true
            }
            workspace.saveTaskWorkspace(
                context,
                [
                    {
                        path: '/fake/task/task-report.xlsx',
                        mode: 'edit',
                        scrollTop: 0,
                        external: true
                    },
                    { path: '/fake/task/missing.zip', mode: 'edit', scrollTop: 0, external: true }
                ],
                '/fake/task/task-report.xlsx'
            )
            workspace.enterTaskWorkspace({ id: 1, title: '测试任务', workdir: 'task' }, '/fake')
        })
        await page.locator('.binary-note:visible').getByText('task-report.xlsx').waitFor()
        await page.getByText('1 个任务文件未能恢复，请检查文件是否存在').waitFor()
        assert.equal(await tabs.count(), 1)
        assert.deepEqual(opened, ['/fake/archive.zip'])
        assert.ok(reads.every((path) => path === '/fake/note.md'))
        assert.deepEqual(writes, [])
        missingPaths.add('/fake/task/task-report.xlsx')
        await page.evaluate(() => {
            const listener = window.__fileEvents.listeners.get('message')
            listener(
                new MessageEvent('message', {
                    data: JSON.stringify({ paths: ['/fake/task/task-report.xlsx'] })
                })
            )
        })
        await page.waitForFunction(() => !document.querySelector('.editor-tab'))
        assert.equal(await page.getByText('读取文件失败').count(), 0)
        await page.getByRole('button', { name: '退出任务工作区' }).click()
        await tree.locator('[data-path="/fake/note.md"]').click()
        await editor.waitFor()
        await editor.click()
        await page.keyboard.insertText(' pending edit')
        missingPaths.add('/fake/note.md')
        await page.evaluate(() => {
            const listener = window.__fileEvents.listeners.get('message')
            listener(
                new MessageEvent('message', { data: JSON.stringify({ paths: ['/fake/note.md'] }) })
            )
        })
        await page.waitForFunction(() => !document.querySelector('.editor-tab'))
        assert.equal(await page.getByText('读取文件失败').count(), 0)
        await page.getByRole('button', { name: '新建临时文件', exact: true }).click()
        const focusedEditor = page.locator('.cm-content:focus')
        const firstDraft = tabs.filter({ has: page.getByText('临时文件1.md', { exact: true }) })
        await focusedEditor.waitFor()
        await focusedEditor.locator('.cm-line').click({ button: 'right' })
        await editorMenu.waitFor()
        assert.equal(await copyReference.count(), 0)
        await focusedEditor.locator('.cm-line').click()
        for (const [opening, pair] of [
            ['(', '()'],
            ['"', '""'],
            ['（', '（）']
        ]) {
            await page.keyboard.insertText(opening)
            assert.equal(await focusedEditor.textContent(), pair)
            await page.keyboard.press('Backspace')
            assert.equal(await focusedEditor.textContent(), '')
        }
        const firstDraftPath = await firstDraft.getAttribute('data-tab')
        const draftContent = '{"draft":true}'
        await page.keyboard.insertText(draftContent)
        await focusedEditor.waitFor()
        const activeTab = page.locator('.editor-tab.is-active')
        await activeTab.getByText('临时文件1.json').waitFor()
        assert.equal(await activeTab.getAttribute('data-tab'), firstDraftPath)

        await page.getByRole('button', { name: 'JSON', exact: true }).click()
        const fileTypes = page.getByRole('dialog', { name: '修改文件类型' })
        await fileTypes.getByRole('button', { name: /纯文本/ }).click()
        await activeTab.getByText('临时文件1.txt').waitFor()
        assert.equal(await activeTab.getAttribute('data-tab'), firstDraftPath)
        await page.keyboard.press('Control+n')
        await activeTab.getByText('临时文件2.md').waitFor()
        await focusedEditor.waitFor()
        assert.notEqual(await activeTab.getAttribute('data-tab'), firstDraftPath)

        const bracketsToggle = page.getByRole('switch', { name: '括号', exact: true })
        await page.evaluate(() => (location.hash = '#/settings?tab=files'))
        await bracketsToggle.click()
        await page.locator('[aria-label="括号"][aria-checked="false"]').waitFor()
        assert.deepEqual(settings.editorPairs, { brackets: false, quotes: true, chinese: true })
        await page.evaluate(() => (location.hash = '#/files'))
        await activeTab.getByText('临时文件2.md').waitFor()
        await page.locator('.cm-content:visible').click()
        await page.keyboard.insertText('(')
        assert.equal(await focusedEditor.textContent(), '(')
        await page.keyboard.press('Backspace')
        assert.equal(await focusedEditor.textContent(), '')

        await tabs.getByText('临时文件1.txt').click()
        await page.getByRole('button', { name: 'TXT', exact: true }).click()
        await fileTypes.getByRole('button', { name: '自动识别' }).click()
        await activeTab.getByText('临时文件1.json').waitFor()
        await page.getByRole('button', { name: '另存为', exact: true }).click()
        await activeTab.getByText('另存1.json').waitFor()
        assert.equal(savedDrafts[0].path, firstDraftPath)
        assert.equal(savedDrafts[0].content, draftContent)
        assert.equal(savedDrafts[0].suggestedName, '临时文件1.json')
        await tabs.getByText('临时文件2.md').click()
        await page.keyboard.press('Control+s')
        await activeTab.getByText('另存2.md').waitFor()
        assert.equal(savedDrafts[1].content, '')
        assert.deepEqual(renameRequests, [])

        await page.goto(`http://127.0.0.1:${port}/#/settings`, { waitUntil: 'domcontentloaded' })
        await page.getByRole('button', { name: '搜索全部' }).click()
        await search.getByPlaceholder('搜索任务、文件、记忆、插件或流程模板').fill('脚本正文')
        await search.locator('.workspace-result').getByText(sqlEntry.name, { exact: true }).click()
        await activeTab.getByText(sqlEntry.name, { exact: true }).waitFor()
        await tree.locator(`[data-path="${sqlEntry.path}"].is-selected`).waitFor()
        await page.locator('.cm-content:visible').getByText('original', { exact: true }).waitFor()
        assert.deepEqual(errors, [])
        console.log('文件标签、布局设置、搜索、临时文件、目录菜单和自动配对验证通过')
    } finally {
        await browser?.close()
        await server.close()
    }
}

main().catch((error) => {
    console.error(error)
    process.exitCode = 1
})
