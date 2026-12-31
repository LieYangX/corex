/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
/** 使用模拟接口验证任务现场、搜索和记忆页面。 @author xiangwei */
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
    const browser = await chromium.launch({
        channel: process.env.COREX_BROWSER_CHANNEL || 'chrome',
        headless: true
    })
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.stack || error.message))
    const task = {
        id: 1,
        title: '示例任务',
        description: '测试任务',
        flow_id: 1,
        flow_name: '开发流程',
        flow_version_id: 1,
        version_no: 1,
        status: 'running',
        current_node_index: 1,
        current_node_name: '开发',
        parent_task_id: null,
        parent_task_title: '',
        workdir: '需求',
        created_at: '2026-11-14',
        updated_at: '2026-11-14',
        completed_at: null
    }
    const detail = {
        task,
        nodes: [
            { index: 0, node_key: 'start', node_name: '开始', node_type: 'start', state: 'done' },
            {
                index: 1,
                node_key: 'work',
                node_name: '开发',
                node_type: 'normal',
                state: 'current'
            },
            { index: 2, node_key: 'end', node_name: '结束', node_type: 'end', state: 'upcoming' }
        ],
        events: [],
        logs: [],
        parent_task: null,
        subtasks: [],
        context: {}
    }
    const entry = {
        name: '方案.md',
        path: '/fake/需求/方案.md',
        is_dir: false,
        is_text: true,
        size: 30,
        mtime: ''
    }
    const outsideEntry = { ...entry, name: '任务外.md', path: '/fake/任务外.md' }
    const outsideContent = [
        '```',
        'flowchart LR',
        String.raw`A[前端代码\n订阅关系] --> B{确认}`,
        'B -->|通过| A',
        '```',
        '',
        '```mermaid',
        'flowchart LR',
        'A[未闭合',
        '```'
    ].join('\n')
    const memory = {
        id: 2,
        type: 'knowledge',
        content: '示例规则',
        importance: 5,
        ttl_hours: null,
        expires_at: null,
        source: 'task',
        source_id: '1',
        link_path: null,
        project_key: '项目A',
        access_count: 0,
        last_access_at: null,
        status: 'active',
        expired: false,
        created_at: '2026-11-14',
        updated_at: '2026-11-14'
    }
    let diskContent = '# 示例内容'
    let writeGate = null
    let writeStarted = null
    let failMemoryRemoval = false
    let kbSearchCalls = 0
    let kbSearchGate = null
    let clipboardFiles = []
    let pastedFiles = []
    let failOnePaste = false
    let sharedInput = null
    let revealed = null
    let trashed = null
    const memoryQueries = []
    const plugin = {
        plugin_key: 'sql',
        name: 'SQL 查询',
        description: '查询工具',
        enabled: false,
        page_url: 'corex-plugin://sql',
        source: 'external',
        type: 'embed',
        version: '1',
        permissions: [],
        approved_permissions: [],
        requires: [],
        params_schema: [],
        api_version: 1
    }
    const flow = {
        id: 1,
        name: '开发流程',
        description: '示例',
        status: 'published',
        enabled: 1,
        latest_version_no: 1,
        node_count: 1
    }
    await page.route('http://127.0.0.1:43110/**', async (route) => {
        const url = new URL(route.request().url())
        let data = []
        let status = 200
        if (url.pathname === '/api/task/get/1') data = detail
        else if (url.pathname === '/api/task/list')
            data = url.searchParams.get('keyword') ? [] : [task]
        else if (url.pathname === '/api/task/workdirs')
            data = [
                {
                    task_id: task.id,
                    task_title: task.title,
                    status: task.status,
                    workdir: task.workdir
                }
            ]
        else if (url.pathname === '/api/task/stats') {
            data = {
                task_total: 1,
                task_pending: 0,
                task_running: 1,
                task_completed: 0,
                task_cancelled: 0,
                flow_total: 1,
                plugin_total: 0,
                recent_tasks: [task],
                recent_completed: [],
                recent_pending: []
            }
        } else if (url.pathname === '/api/todo/stats') {
            data = {
                todo_total: 0,
                todo_pending: 0,
                todo_done: 0,
                todo_due_today: 0,
                todo_overdue: 0,
                recent_todos: []
            }
        } else if (url.pathname === '/api/file/data-dir') data = '/fake'
        else if (url.pathname === '/api/file/list') {
            data =
                url.searchParams.get('dir') === '/fake'
                    ? [
                          {
                              name: '需求',
                              path: '/fake/需求',
                              is_dir: true,
                              is_text: false,
                              size: 0,
                              mtime: ''
                          },
                          {
                              name: '需求备份',
                              path: '/fake/需求备份',
                              is_dir: true,
                              is_text: false,
                              size: 0,
                              mtime: ''
                          },
                          outsideEntry
                      ]
                    : [
                          entry,
                          {
                              ...entry,
                              name: '原稿.docx',
                              path: '/fake/需求/原稿.docx',
                              is_text: false
                          },
                          { ...entry, name: '原稿.md', path: '/fake/需求/原稿.md' },
                          {
                              ...entry,
                              name: '未转换.xlsx',
                              path: '/fake/需求/未转换.xlsx',
                              is_text: false
                          }
                      ]
        } else if (url.pathname === '/api/kb/doc-links')
            data = [{ source_path: '/fake/需求/原稿.docx', md_path: '/fake/需求/原稿.md' }]
        else if (url.pathname === '/api/file/copy-to-clipboard') {
            clipboardFiles = route.request().postDataJSON().paths
            data = true
        } else if (url.pathname === '/api/file/clipboard-paths') data = clipboardFiles
        else if (url.pathname === '/api/file/check-conflicts') data = []
        else if (url.pathname === '/api/file/open') {
            revealed = route.request().postDataJSON()
            data = true
        } else if (url.pathname === '/api/file/trash') {
            trashed = route.request().postDataJSON().paths
            data = { deleted: [], failed: [{ path: trashed[0], reason: '回收站不可用' }] }
        } else if (url.pathname === '/api/file/save-image') data = 'C:/fake/images/pasted.png'
        else if (url.pathname === '/api/file/share-markdown') {
            sharedInput = route.request().postDataJSON()
            data = { ok: true }
        } else if (url.pathname === '/api/file/paste') {
            pastedFiles = route.request().postDataJSON().sources
            data = pastedFiles
                .slice(0, failOnePaste ? 1 : undefined)
                .map((path) => ({ ...entry, path }))
        } else if (url.pathname === '/api/file/read')
            data = {
                text:
                    url.searchParams.get('path') === outsideEntry.path
                        ? outsideContent
                        : diskContent,
                encoding: 'utf-8',
                bom: false
            }
        else if (url.pathname === '/api/file/write') {
            const input = route.request().postDataJSON()
            writeStarted?.()
            if (writeGate) await writeGate
            data = !input.expected || input.expected.text === diskContent
            if (data) diskContent = input.content
        } else if (url.pathname === '/api/file/search')
            data = url.searchParams.get('keyword') === '任务外' ? [outsideEntry] : [entry]
        else if (url.pathname === '/api/flow/list') data = [flow]
        else if (url.pathname === '/api/flow/get/1') data = { ...flow, nodes: [] }
        else if (url.pathname === '/api/plugin/list') data = [plugin]
        else if (url.pathname === '/api/mem/list') {
            memoryQueries.push(Object.fromEntries(url.searchParams))
            const project = url.searchParams.get('projectKey')
            const keyword = url.searchParams.get('keyword')
            const status = url.searchParams.get('status')
            data =
                (project && project !== memory.project_key) ||
                (keyword && !memory.content.includes(keyword)) ||
                (status && status !== memory.status)
                    ? []
                    : [memory]
        } else if (url.pathname === '/api/mem/update') {
            const input = route.request().postDataJSON()
            if ('projectKey' in input) memory.project_key = input.projectKey
            if ('status' in input) memory.status = input.status
            data = memory
        } else if (url.pathname === '/api/mem/remove') {
            if (failMemoryRemoval) {
                status = 500
                data = { error: '模拟删除失败' }
            } else {
                memory.status = 'forgotten'
                data = true
            }
        } else if (url.pathname === '/api/mem/stats')
            data = { active: 1, forgotten: 0, expired: 0, linked: 0, total: 1, byType: {} }
        else if (url.pathname === '/api/kb/search') {
            kbSearchCalls++
            if (kbSearchGate) await kbSearchGate
            data = { hits: [], rerank: null }
        } else if (url.pathname === '/api/kb/overview')
            data = {
                items: [],
                total: 0,
                actionable_paths: [],
                stats: {
                    indexed: 0,
                    not_indexed: 0,
                    stale: 0,
                    skipped: 0,
                    file_total: 0,
                    vector_total: 0,
                    index_bytes: 0,
                    source_bytes: 0,
                    vector_bytes: 0,
                    text_bytes: 0,
                    rewrite_model: { ready: false, enabled: false },
                    rerank_model: { ready: false, enabled: false }
                }
            }
        else if (url.pathname === '/api/kb/convert-scan')
            data = { items: [], total: 0, actionable_paths: [] }
        else if (url.pathname === '/api/kb/stats') data = { indexed: 1 }
        else if (url.pathname === '/api/settings')
            data = {
                fileRoot: '/fake',
                aiMemoryEnabled: true,
                versionControl: false,
                autoSave: false,
                fontFamily: '',
                kbRetrievalConfig: {
                    smartRetrievalEnabled: false,
                    weights: { model: 0.7, time: 0.2, click: 0.1 },
                    fuseWeights: { vector: 1, keyword: 0.85 },
                    cache: { ttlSeconds: 900, maxEntries: 2000 }
                }
            }
        else if (url.pathname === '/api/settings/kb-models/status') data = { bothReady: false }
        else if (url.pathname === '/api/git/status') data = { changes: [] }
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
    await page.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', {
            value: {
                writeText: async (text) => {
                    window.__sharedClipboard = text
                }
            },
            configurable: true
        })
        localStorage.setItem(
            'corex-task-workspaces-v1',
            JSON.stringify([
                {
                    version: 1,
                    taskId: 1,
                    title: '示例任务',
                    root: '/fake',
                    directory: '/fake/需求',
                    tabs: [{ path: '/fake/需求/方案.md', mode: 'edit', scrollTop: 0 }],
                    activePath: '/fake/需求/方案.md',
                    savedAt: 100
                }
            ])
        )
    })
    try {
        const port = server.httpServer.address().port
        const pageUrl = `http://127.0.0.1:${port}/#/`
        await page.goto(`${pageUrl}settings?tab=shortcuts`, { waitUntil: 'domcontentloaded' })
        const searchInput = page.getByPlaceholder(/搜索任务、文件/)
        const searchBinding = page.getByRole('button', { name: /^搜索全部：/ })
        await searchBinding.click()
        await page.keyboard.press('Control+s')
        await page.getByText(/已用于「保存当前文件」/).waitFor()
        assert.equal(await searchInput.isVisible(), false)
        await page.keyboard.press('Escape')
        assert.equal(await searchBinding.getAttribute('aria-label'), '搜索全部：Ctrl+K')
        await searchBinding.click()
        await page.keyboard.press('F8')
        await page.locator('.global-search kbd').getByText('F8', { exact: true }).waitFor()
        assert.equal(await searchInput.isVisible(), false)
        await page.reload()
        await page
            .getByRole('navigation', { name: '设置分类' })
            .getByRole('button', { name: '快捷键', exact: true })
            .click()
        assert.equal(await searchBinding.getAttribute('aria-label'), '搜索全部：F8')
        await page.keyboard.press('Shift')
        await page.keyboard.press('Shift')
        await page.keyboard.press('Control+k')
        assert.equal(await searchInput.isVisible(), false)
        await page.keyboard.press('F8')
        await searchInput.waitFor()
        await page.keyboard.press('Escape')
        await searchInput.waitFor({ state: 'hidden' })
        await page.getByRole('button', { name: '恢复搜索全部的默认快捷键' }).click()
        await page.keyboard.press('Control+k')
        await searchInput.waitFor()
        await page.keyboard.press('Escape')
        await searchInput.waitFor({ state: 'hidden' })

        const shortcutGroups = page.getByRole('navigation', { name: '快捷键分组' })
        await shortcutGroups.getByRole('button', { name: '工作空间' }).click()
        await page.getByRole('button', { name: /^展开或收起目录：/ }).click()
        await page.keyboard.press('Control+Alt+b')
        await page.getByRole('button', { name: /^打开或收起查找与替换：/ }).click()
        await page.keyboard.press('Control+Alt+f')
        await page
            .getByRole('navigation', { name: '界面切换' })
            .getByRole('button', { name: '工作空间', exact: true })
            .click()
        const directory = page.getByRole('complementary', { name: '文件目录' })
        await directory.waitFor()
        assert.equal(await page.getByRole('button', { name: '快捷键说明' }).count(), 0)
        await page.keyboard.press('Control+/')
        assert.equal(await page.getByRole('dialog', { name: '快捷键说明' }).count(), 0)
        await page.keyboard.press('Control+b')
        assert.equal(await directory.isVisible(), true)
        await page.keyboard.press('Control+Alt+b')
        await directory.waitFor({ state: 'hidden' })
        await page.keyboard.press('Control+Alt+b')
        await directory.waitFor()
        await page.locator('.tree-item[data-path="/fake/需求"]').click()
        await page.locator('.tree-item[data-path="/fake/需求/方案.md"]').click()
        const shortcutEditor = page.locator('.cm-content:visible').first()
        await shortcutEditor.click()
        const searchBar = page.locator('.editor-searchbar')
        await page.keyboard.press('Control+f')
        assert.equal(await searchBar.isVisible(), false)
        await page.keyboard.press('Control+Alt+f')
        await searchBar.waitFor()
        await page.keyboard.press('Control+Alt+f')
        await searchBar.waitFor({ state: 'hidden' })
        await page.goto(`${pageUrl}settings?tab=shortcuts`, { waitUntil: 'domcontentloaded' })
        await page.getByRole('button', { name: '恢复全部默认' }).click()
        await page.getByText('已恢复全部默认快捷键', { exact: true }).waitFor()
        assert.deepEqual(errors, [])
        console.log('快捷键录入、冲突、重载、恢复与旧入口移除流程通过')

        await page.evaluate(() => localStorage.clear())
        await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
        await page.reload()
        const homeHeader = page.locator('.view-head').first()
        await homeHeader.waitFor()
        assert.ok((await homeHeader.boundingBox()).height <= 42, '首页页头应保持紧凑')
        assert.equal(await page.locator('.view-kicker').count(), 0)
        const longFavorite = `/fake/${'归档目录/'.repeat(12)}商品资费审批现状-实施角色在流程中间.xlsx`
        await page.evaluate((path) => {
            localStorage.setItem('corex:file-favorites', JSON.stringify([path]))
        }, longFavorite)
        const titlebarNav = page.getByRole('navigation', { name: '界面切换' })
        const mainTab = titlebarNav.getByRole('button', { name: '主空间', exact: true })
        const workspaceTab = titlebarNav.getByRole('button', { name: '工作空间', exact: true })
        const mainNav = page.getByRole('navigation', { name: '主导航' })
        const workspacePanel = page.getByRole('region', { name: '工作空间', exact: true })
        const allFilesRoot = page.locator('.tree-item[data-path="/fake"]')
        const taskDirectory = page.locator('.tree-item[data-path="/fake/需求"]')
        const taskFile = page.locator('.tree-item[data-path="/fake/需求/方案.md"]')
        const otherDirectory = page.locator('.tree-item[data-path="/fake/需求备份"]')
        const editor = workspacePanel.locator('.cm-content:visible').first()
        assert.equal(await mainTab.getAttribute('aria-current'), 'page')
        assert.equal(
            await workspaceTab.evaluate((button) =>
                getComputedStyle(button).getPropertyValue('-webkit-app-region')
            ),
            'no-drag'
        )
        await workspaceTab.click()
        await otherDirectory.waitFor()
        await taskDirectory.click()
        await taskFile.click()
        await editor.waitFor()
        const sourceFile = page.locator('.tree-item[data-path="/fake/需求/原稿.docx"]')
        const convertedFile = page.locator('.tree-item[data-path="/fake/需求/原稿.md"]')
        const pendingFile = page.locator('.tree-item[data-path="/fake/需求/未转换.xlsx"]')
        await sourceFile.waitFor()
        assert.equal(await convertedFile.count(), 0)
        const humanView = page.getByRole('button', { name: '人类目录视图' })
        const aiView = page.getByRole('button', { name: 'AI 目录视图' })
        assert.equal(await humanView.getAttribute('aria-pressed'), 'true')
        assert.equal(
            await page.getByRole('button', { name: '在系统资源管理器中打开当前目录' }).count(),
            0
        )
        await aiView.click()
        assert.equal(await aiView.getAttribute('aria-pressed'), 'true')
        assert.equal(await humanView.getAttribute('aria-pressed'), 'false')
        await convertedFile.waitFor()
        await sourceFile.waitFor({ state: 'detached' })
        await pendingFile.waitFor({ state: 'detached' })
        assert.equal(await taskFile.count(), 1)
        await humanView.click()
        await sourceFile.waitFor()
        await taskFile.click()
        await sourceFile.click({ modifiers: ['Control'] })
        assert.equal(await taskFile.evaluate((el) => el.classList.contains('is-selected')), true)
        assert.equal(await sourceFile.evaluate((el) => el.classList.contains('is-selected')), true)
        const copied = page.waitForResponse((response) =>
            response.url().endsWith('/api/file/copy-to-clipboard')
        )
        await page.keyboard.press('Control+c')
        await copied
        assert.deepEqual(clipboardFiles, ['/fake/需求/方案.md', '/fake/需求/原稿.docx'])
        const pasted = page.waitForResponse((response) =>
            response.url().endsWith('/api/file/paste')
        )
        await page.keyboard.press('Control+v')
        await pasted
        assert.deepEqual(pastedFiles, clipboardFiles)
        assert.equal(
            await page.getByText(/已复制 .*可在其他程序中粘贴|已粘贴 \d+ 个条目/).count(),
            0
        )
        failOnePaste = true
        await page.keyboard.press('Control+v')
        await page.getByText('粘贴失败：1 个条目未能复制').waitFor()
        failOnePaste = false
        assert.ok(await otherDirectory.isVisible(), '打开首个文件后应保留左侧目录树')
        await editor.click()
        await page.keyboard.press('Control+w')
        await editor.waitFor({ state: 'detached' })
        const outsideFile = page.locator('.tree-item[data-path="/fake/任务外.md"]')
        const fileMenu = page.locator('.file-item-menu')
        await outsideFile.click({ button: 'right' })
        assert.equal(await fileMenu.getByRole('button', { name: '专注任务' }).count(), 0)
        await fileMenu.getByRole('button', { name: '复制为提示词' }).click()
        await page.waitForFunction(() =>
            window.__sharedClipboard?.startsWith('/fake/任务外.md\n\n')
        )
        assert.equal(
            await page.evaluate(() => window.__sharedClipboard),
            `${outsideEntry.path}\n\n${outsideContent}`
        )
        await outsideFile.click({ button: 'right' })
        const revealResponse = page.waitForResponse((response) =>
            response.url().endsWith('/api/file/open')
        )
        await fileMenu.getByRole('button', { name: '在文件管理器打开' }).click()
        await revealResponse
        assert.deepEqual(revealed, { path: outsideEntry.path, reveal: true })
        await outsideFile.click({ button: 'right' })
        await fileMenu.getByRole('button', { name: '移到回收站' }).click()
        const trashDialog = page.getByRole('dialog', { name: '移到回收站' })
        await trashDialog.getByText('移入后可从系统回收站恢复。').waitFor()
        await trashDialog.getByRole('button', { name: '移到回收站' }).click()
        await page.getByText(/1 项未移入/).waitFor()
        assert.deepEqual(trashed, [outsideEntry.path])
        assert.equal(await outsideFile.isVisible(), true)
        await outsideFile.click({ button: 'right' })
        await fileMenu.getByRole('button', { name: '收藏', exact: true }).click()
        await outsideFile.click({ button: 'right' })
        await fileMenu.getByRole('button', { name: '取消收藏', exact: true }).waitFor()
        await outsideFile.click()
        await editor.waitFor()
        await otherDirectory.click({ button: 'right' })
        const focusTask = fileMenu.getByRole('button', { name: '专注任务', exact: true })
        await fileMenu.waitFor()
        assert.equal(await focusTask.count(), 0)
        await taskDirectory.click({ button: 'right' })
        await focusTask.click()
        const leaveWorkspace = page.getByRole('button', { name: '退出任务工作区', exact: true })
        await leaveWorkspace.waitFor()
        await taskFile.waitFor()
        const editorTab = (path) => page.locator(`.editor-tab[data-tab="${path}"]`)
        await editorTab(entry.path).waitFor()
        assert.equal(await editorTab(outsideEntry.path).count(), 0)
        assert.equal(await page.locator('.browser-path').getAttribute('title'), '/fake/需求')
        assert.equal(await otherDirectory.count(), 0)
        assert.equal(await allFilesRoot.count(), 0)
        await leaveWorkspace.click()
        await otherDirectory.waitFor()
        await allFilesRoot.waitFor()
        assert.equal(await leaveWorkspace.isVisible(), false)
        console.log('目录右键专注任务、恢复任务文件和退出锁定通过')

        await outsideFile.click()
        await editorTab(outsideEntry.path).waitFor()
        await allFilesRoot.click()
        await otherDirectory.waitFor({ state: 'detached' })
        await mainTab.click()
        await page.getByRole('button', { name: '恢复工作现场' }).click({ timeout: 15000 })
        await workspacePanel.waitFor()
        assert.equal(await workspaceTab.getAttribute('aria-current'), 'page')
        assert.equal(await mainNav.isVisible(), false)
        await page.getByRole('button', { name: '退出任务工作区' }).waitFor()
        await page.getByText('方案.md', { exact: true }).first().waitFor()
        await page.waitForFunction(
            () => !document.querySelector('.editor-tabs')?.textContent?.includes('任务外.md')
        )
        await editor.waitFor()
        const searchDialog = page.getByRole('dialog', { name: '搜索工作内容' })
        const openOutside = searchDialog.getByRole('button', {
            name: '退出任务工作区并打开',
            exact: true
        })
        const outsideTab = editorTab(outsideEntry.path).getByRole('button', {
            name: '任务外.md',
            exact: true
        })
        await page.keyboard.press('Control+k')
        await searchInput.fill('方案')
        await searchDialog.getByRole('button', { name: /^方案\.md/ }).click()
        await searchInput.waitFor({ state: 'hidden' })
        await page.locator('.tree-item[data-path="/fake/需求/方案.md"].is-selected').waitFor()
        assert.equal(await leaveWorkspace.isVisible(), true)

        await page.keyboard.press('Control+k')
        await searchInput.fill('任务外')
        await searchDialog.getByRole('tab', { name: /^文件名匹配/ }).click()
        await searchDialog.getByTitle(outsideEntry.path, { exact: true }).click()
        await searchDialog
            .getByRole('status')
            .filter({ hasText: /请退出任务工作区后打开/ })
            .waitFor()
        assert.equal(await outsideTab.count(), 0)
        assert.equal(await searchInput.inputValue(), '任务外')
        await page.keyboard.press('Escape')
        await searchInput.waitFor({ state: 'hidden' })
        assert.equal(await leaveWorkspace.isVisible(), true)

        const favoritesButton = page.getByRole('button', { name: '收藏文件' })
        const favoritesDialog = page.getByRole('dialog', { name: '收藏文件' })
        await page.setViewportSize({ width: 520, height: 720 })
        await favoritesButton.click()
        const longRow = favoritesDialog.locator('.favorite-row').filter({ hasText: longFavorite })
        const cancelLong = longRow.getByRole('button', { name: /^取消收藏/ })
        await cancelLong.waitFor()
        const layout = await longRow.evaluate((row) => {
            const list = row.closest('.favorite-list')
            const path = row.querySelector('.favorite-path')
            const cancel = row.querySelector('.btn')
            const range = document.createRange()
            range.selectNodeContents(path)
            return {
                horizontalOverflow: list.scrollWidth > list.clientWidth,
                pathLines: range.getClientRects().length,
                cancelInside:
                    cancel.getBoundingClientRect().right <= list.getBoundingClientRect().right + 1,
                cancelWrap: getComputedStyle(cancel).whiteSpace
            }
        })
        assert.equal(layout.horizontalOverflow, false, '长路径不应把收藏列表撑宽')
        assert.ok(layout.pathLines > 1, '长路径应换行显示完整内容')
        assert.equal(layout.cancelInside, true, '取消收藏按钮不能被裁切')
        assert.equal(layout.cancelWrap, 'nowrap', '取消收藏文案应保持单行')
        await cancelLong.click()
        await page.keyboard.press('Escape')
        await favoritesDialog.waitFor({ state: 'hidden' })
        await page.keyboard.press('Control+k')
        const quickAction = searchDialog.getByRole('button', { name: '打开工作空间' })
        await quickAction.waitFor()
        assert.equal(await quickAction.evaluate((el) => getComputedStyle(el).whiteSpace), 'nowrap')
        await searchInput.fill('方案')
        const fileNameTab = searchDialog.getByRole('tab', { name: /^文件名匹配/ })
        await fileNameTab.waitFor()
        assert.equal(await fileNameTab.evaluate((el) => getComputedStyle(el).whiteSpace), 'nowrap')
        await page.keyboard.press('Escape')
        await searchDialog.waitFor({ state: 'hidden' })
        await page.setViewportSize({ width: 1440, height: 900 })
        await favoritesButton.click()
        await favoritesDialog.getByRole('button', { name: /^任务外\.md/ }).click()
        await outsideTab.waitFor()
        assert.equal(await leaveWorkspace.isVisible(), true)
        assert.equal(await outsideFile.count(), 0)
        await page.getByRole('button', { name: '预览', exact: true }).click()
        await page.waitForFunction(
            () => document.querySelector('.flowchart-image')?.naturalWidth > 0
        )
        await page.getByText('暂无法渲染流程图，以下是原始内容。').waitFor()
        await page.getByRole('button', { name: '编辑', exact: true }).click()
        assert.match(await editor.innerText(), /flowchart LR/)
        await favoritesButton.click()
        await favoritesDialog.getByRole('button', { name: '取消收藏 任务外.md' }).click()
        await favoritesDialog.getByText(/还没有收藏的文件/).waitFor()
        await page.keyboard.press('Escape')
        await favoritesDialog.waitFor({ state: 'hidden' })
        await editor.click()
        await page.keyboard.press('Control+w')
        await outsideTab.waitFor({ state: 'detached' })
        console.log('文件右键、跨任务工作区收藏与 Markdown 流程图预览通过')

        await mainTab.click()
        await page.keyboard.press('Control+k')
        await searchInput.fill('任务外')
        await searchDialog.getByRole('button', { name: /^任务外\.md/ }).click()
        await openOutside.click()
        await searchInput.waitFor({ state: 'hidden' })
        await outsideTab.waitFor()
        await otherDirectory.waitFor()
        assert.equal(await leaveWorkspace.isVisible(), false)
        assert.deepEqual(errors, [])
        console.log('全局搜索任务内直接打开、任务外退出提示和确认打开通过')

        await editor.click()
        await page.keyboard.insertText('任务外未保存')
        await mainTab.click()
        await page.getByRole('button', { name: '恢复工作现场' }).click()
        const outsideConfirm = page.getByRole('dialog', { name: '关闭任务外文件' })
        await outsideConfirm.getByRole('button', { name: '取消' }).click()
        await outsideTab.click()
        assert.match(await editor.innerText(), /任务外未保存/)
        await editor.click()
        await page.keyboard.press('Control+w')
        await page
            .getByRole('dialog', { name: '未保存的更改' })
            .getByRole('button', { name: '放弃修改' })
            .click()
        await editorTab(entry.path).getByRole('button', { name: '方案.md', exact: true }).click()
        await workspacePanel
            .locator('.editor-tabs')
            .getByRole('button', { name: '新建临时文件', exact: true })
            .waitFor()
        const workspaceStatus = page.locator('.workspace-status')
        await workspaceStatus.locator('.editor-statusbar').waitFor()
        assert.equal(
            await workspaceStatus.locator('.workspace-breadcrumbs').getAttribute('title'),
            '/fake/需求/方案.md'
        )
        const [treeBox, tabsBox, viewerBox, statusBox] = await page
            .locator('.file-page')
            .evaluate((workspace) =>
                ['.file-browser', '.editor-tabs', '.file-viewer', '.workspace-status'].map(
                    (selector) => workspace.querySelector(selector).getBoundingClientRect().toJSON()
                )
            )
        assert.ok(treeBox.right <= tabsBox.left + 1, '目录树应位于编辑器标签左侧')
        assert.ok(statusBox.top >= viewerBox.bottom - 1, '状态栏应位于编辑器下方')
        // 文件操作按钮已上移到标题栏，只在工作空间显示
        const titlebarActions = page.locator('.titlebar-file-actions')
        await titlebarActions.waitFor()
        const titlebarBox = await titlebarActions.boundingBox()
        assert.ok(titlebarBox && titlebarBox.y < 60, '编辑操作应位于顶部标题栏')
        await page.setViewportSize({ width: 800, height: 600 })
        const narrowStatus = await workspaceStatus.locator('.editor-statusbar').boundingBox()
        assert.ok(narrowStatus && narrowStatus.x + narrowStatus.width <= 800)
        await page.setViewportSize({ width: 1440, height: 900 })
        await workspacePanel.getByRole('button', { name: '新建文件', exact: true }).press('Enter')
        const createFileDialog = page.getByRole('dialog', { name: '新建文件', exact: true })
        await createFileDialog.getByRole('button', { name: '取消', exact: true }).click()
        await createFileDialog.waitFor({ state: 'hidden' })
        await editor.click()
        await page.keyboard.insertText('未保存修改')
        const clipboardBeforeShare = await page.evaluate(() => window.__sharedClipboard)
        await taskFile.click({ button: 'right' })
        const shareResponse = page.waitForResponse((response) =>
            response.url().endsWith('/api/file/share-markdown')
        )
        await page.getByRole('button', { name: '分享文件' }).click()
        await shareResponse
        assert.match(sharedInput.content, /未保存修改/)
        await page.getByText('分享文件已复制，可粘贴到聊天窗口或文件管理器').waitFor()
        assert.equal(await page.evaluate(() => window.__sharedClipboard), clipboardBeforeShare)
        await page.evaluate(() => {
            window.location.hash = '#/tasks/1'
        })
        const openTaskFiles = page.getByRole('button', { name: '打开任务文件' })
        await openTaskFiles.waitFor()
        await workspaceTab.click()
        await workspacePanel.waitFor()
        assert.match(await editor.innerText(), /未保存修改/)
        // 长文档中编辑预览后，滚动位置与修改内容都应保留。
        const previousText = await editor.innerText()
        const pasteImage = async (target) => {
            await target.evaluate((element) => {
                const clipboard = new DataTransfer()
                clipboard.items.add(
                    new File([new Uint8Array([137, 80, 78, 71])], '图.png', { type: 'image/png' })
                )
                element.dispatchEvent(
                    new ClipboardEvent('paste', {
                        bubbles: true,
                        cancelable: true,
                        clipboardData: clipboard
                    })
                )
            })
        }
        await editor.click()
        await pasteImage(editor)
        await page.waitForFunction(() =>
            Array.from(document.querySelectorAll('.cm-content')).some((el) =>
                el.textContent?.includes('C:/fake/images/pasted.png')
            )
        )
        assert.doesNotMatch(await editor.innerText(), /data:image\/png;base64/)
        await page.getByRole('button', { name: '预览', exact: true }).click()
        const previewBlock = page.locator('.markdown-body:visible .md-block-input').first()
        await previewBlock.click()
        await pasteImage(previewBlock)
        await page.waitForTimeout(500)
        await page.getByRole('button', { name: '编辑', exact: true }).click()
        const pastedMarkdown = await editor.innerText()
        assert.ok(pastedMarkdown.split('C:/fake/images/pasted.png').length >= 3, pastedMarkdown)
        await editor.click()
        await page.keyboard.press('Control+a')
        await page.keyboard.insertText('原段\n\n保留段')
        await page.getByRole('button', { name: '预览', exact: true }).click()
        const editableParagraph = page.locator('.markdown-body:visible .md-block-input').first()
        await editableParagraph.click()
        await page.keyboard.press('End')
        const cdp = await page.context().newCDPSession(page)
        await cdp.send('Input.imeSetComposition', {
            text: 'ce',
            selectionStart: 2,
            selectionEnd: 2
        })
        await page.waitForTimeout(500)
        await cdp.send('Input.imeSetComposition', {
            text: 'ceshi',
            selectionStart: 5,
            selectionEnd: 5
        })
        await page.waitForTimeout(500)
        await cdp.send('Input.insertText', { text: '测试' })
        await cdp.detach()
        await page.waitForTimeout(500)
        await page.keyboard.press('Enter')
        await page.keyboard.insertText('新增段')
        await page.waitForTimeout(500)
        await page.keyboard.insertText('后缀')
        await page.waitForTimeout(500)
        const visibleBlocks = page.locator('.markdown-body:visible .md-block-input')
        assert.equal(await visibleBlocks.count(), 2)
        const savedPreview = page.waitForResponse(
            (response) => response.url().endsWith('/api/file/write') && response.ok()
        )
        await page.keyboard.press('Control+s')
        await savedPreview
        await visibleBlocks.nth(2).waitFor()
        assert.deepEqual(await visibleBlocks.allTextContents(), [
            '原段测试',
            '新增段后缀',
            '保留段'
        ])
        assert.equal(diskContent, '原段测试\n\n新增段后缀\n\n保留段')
        await page.getByRole('button', { name: '编辑', exact: true }).click()
        assert.deepEqual(await editor.locator('.cm-line').allTextContents(), [
            '原段测试',
            '',
            '新增段后缀',
            '',
            '保留段'
        ])
        await editor.click()
        await page.keyboard.press('Control+a')
        await page.keyboard.insertText(
            Array.from({ length: 40 }, (_, i) => `## 章节 ${i}\n\n这是第 ${i} 段内容。`).join(
                '\n\n'
            )
        )
        // 目录只在 Markdown 预览显示：收起态横杠 hover 展开完整目录
        await page.getByRole('button', { name: '预览', exact: true }).click()
        const body = page.locator('.markdown-body:visible')
        await body.locator('.md-block-input').nth(30).waitFor()
        const rail = page.locator('.md-outline-rail:visible')
        assert.equal(await rail.locator('.md-outline-bar').count(), 40)
        await rail.locator('.md-outline-bar').first().hover()
        const outline = page.locator('.md-outline:visible')
        assert.equal(await outline.locator('.md-outline-item').count(), 40)
        assert.ok(
            await outline
                .locator('.md-outline-list')
                .evaluate((el) => el.scrollHeight > el.clientHeight)
        )
        assert.ok((await outline.locator('.md-outline-item').first().boundingBox()).height >= 20)

        // 固定后目录停靠右侧，正文让出空间；移开指针仍保持展开
        await outline.getByRole('button', { name: '固定目录到右侧' }).click()
        const pinned = page.locator('.md-outline-wrap.is-pinned')
        await pinned.waitFor()
        assert.ok(await body.evaluate((el) => parseFloat(getComputedStyle(el).paddingRight) >= 250))
        await page.mouse.move(1100, 800)
        assert.ok(await page.locator('.md-outline:visible').count())

        // 点击目录条目跳转，当前标题高亮随滚动更新
        await outline.getByRole('button', { name: '章节 30', exact: true }).click()
        await page.waitForFunction(
            () => {
                const body = [...document.querySelectorAll('.markdown-body')].find(
                    (el) => getComputedStyle(el).display !== 'none'
                )
                return (body?.scrollTop ?? 0) > 0
            },
            undefined,
            { timeout: 5000 }
        )
        await page.waitForFunction(
            () => document.querySelector('.md-outline-item.is-active')?.textContent === '章节 30',
            undefined,
            { timeout: 5000 }
        )
        assert.equal(await page.locator('.md-outline-item.is-active').textContent(), '章节 30')

        // 取消固定后退回左侧 hover 横杠模式
        await page.locator('.md-outline-pin').click()
        await page.locator('.md-outline-wrap.is-pinned').waitFor({ state: 'detached' })
        await page.mouse.move(1100, 800)
        await page.waitForTimeout(200)
        assert.equal(await page.locator('.md-outline:visible').count(), 0)

        await body.evaluate((el) => {
            el.scrollTop = 900
        })
        assert.ok((await body.evaluate((el) => el.scrollTop)) > 0)
        const selectAndCheckToolbar = async (target) => {
            await target.click()
            const selectionRect = await target.evaluate((el) => {
                const range = document.createRange()
                range.selectNodeContents(el)
                const selection = window.getSelection()
                selection.removeAllRanges()
                selection.addRange(range)
                el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
                return range.getBoundingClientRect().toJSON()
            })
            const toolbar = page.locator('.md-format-bar:visible')
            await toolbar.waitFor()
            const bounds = await toolbar.boundingBox()
            assert.ok(Math.abs(bounds.y + bounds.height - selectionRect.top) <= 12)
            assert.ok(bounds.x <= selectionRect.left + selectionRect.width / 2)
            assert.ok(bounds.x + bounds.width >= selectionRect.left + selectionRect.width / 2)
        }
        await selectAndCheckToolbar(body.locator('.md-block-input').nth(30))
        await body.locator('.md-block-input').nth(30).click()
        const editScroll = await body.evaluate((el) => el.scrollTop)
        await page.keyboard.press('End')
        await page.keyboard.insertText('滚动保持')
        await page.waitForTimeout(700)
        assert.equal(await body.evaluate((el) => el.scrollTop), editScroll)
        await page.getByRole('button', { name: '编辑', exact: true }).click()
        assert.match(await editor.innerText(), /滚动保持/)
        await page.getByRole('button', { name: '预览', exact: true }).click()
        await body.locator('.md-block-input').first().waitFor()
        assert.match(await body.textContent(), /滚动保持/)
        await page.getByRole('button', { name: '编辑', exact: true }).click()
        await editor.click()
        await page.keyboard.press('Control+a')
        const tableSource = '| 标题 | 其他 |\n| :--- | ---: |\n| 内容 | 保留 |'
        await page.keyboard.insertText(tableSource)
        await page.getByRole('button', { name: '预览', exact: true }).click()
        await selectAndCheckToolbar(body.locator('td').first())
        // 仅选择和失焦不能触发回写，更不能改变表格结构或其他单元格。
        await page.getByRole('button', { name: '编辑', exact: true }).click()
        assert.equal(await editor.innerText(), tableSource)
        await page.getByRole('button', { name: '预览', exact: true }).click()
        await selectAndCheckToolbar(body.locator('th').first())
        await page.getByRole('button', { name: '编辑', exact: true }).click()
        assert.equal(await editor.innerText(), tableSource)
        await page.getByRole('button', { name: '预览', exact: true }).click()
        await body.locator('td').first().click()
        await page.keyboard.press('End')
        await page.keyboard.insertText('已修改')
        await page.waitForTimeout(700)
        assert.equal(await page.locator('.md-cell-editor').count(), 0)
        await page.getByRole('button', { name: '编辑', exact: true }).click()
        assert.match(await editor.innerText(), /\| :--- \| ---: \|\n\| 内容已修改 \| 保留 \|/)
        // 长文档内选中表格时，工具条的出现不能恢复过期的滚动位置。
        await editor.click()
        await page.keyboard.press('Control+a')
        await page.keyboard.insertText(
            Array.from({ length: 30 }, (_, i) => `段落 ${i}\n\n`).join('') +
                tableSource +
                '\n\n' +
                Array.from({ length: 30 }, (_, i) => `后续 ${i}\n\n`).join('')
        )
        await page.getByRole('button', { name: '预览', exact: true }).click()
        const tableCell = body.locator('td').first()
        await tableCell.scrollIntoViewIfNeeded()
        const tableScroll = await body.evaluate((el) => el.scrollTop)
        assert.ok(tableScroll > 0)
        await selectAndCheckToolbar(tableCell)
        await page.waitForTimeout(100)
        assert.equal(await body.evaluate((el) => el.scrollTop), tableScroll)
        await page.getByRole('button', { name: '编辑', exact: true }).click()
        assert.match(await editor.innerText(), /\| :--- \| ---: \|\n\| 内容 \| 保留 \|/)
        await editor.click()
        await page.keyboard.press('Control+a')
        await page.keyboard.insertText(previousText)
        await mainTab.click()
        await openTaskFiles.waitFor()
        assert.match(page.url(), /#\/tasks\/1$/)
        assert.equal(await mainNav.isVisible(), true)
        assert.equal(await mainTab.getAttribute('aria-current'), 'page')
        await openTaskFiles.click()
        await page.getByRole('button', { name: '退出任务工作区' }).waitFor()
        await taskDirectory.waitFor()
        await taskFile.waitFor()
        assert.equal(await page.locator('.browser-path').getAttribute('title'), '/fake/需求')
        assert.equal(await otherDirectory.count(), 0)
        assert.equal(await allFilesRoot.count(), 0)
        await page.getByRole('button', { name: '退出任务工作区' }).click()
        await otherDirectory.waitFor()
        await taskDirectory.waitFor()
        assert.equal(await page.locator('.browser-path').getAttribute('title'), '/fake')
        assert.match(await editor.innerText(), /未保存修改/)
        await mainTab.click()
        await openTaskFiles.click()
        await page.getByRole('button', { name: '退出任务工作区' }).waitFor()
        // 慢写入期间继续输入，保存返回后必须仍有脏标记与关闭确认。
        let finishWrite
        writeGate = new Promise((done) => {
            finishWrite = done
        })
        const started = new Promise((done) => {
            writeStarted = done
        })
        await editor.click()
        await page.keyboard.press('Control+s')
        await started
        await page.keyboard.insertText('保存期间新增')
        finishWrite()
        await page.getByText('已保存 方案.md', { exact: true }).waitFor()
        writeGate = null
        writeStarted = null
        assert.equal(await page.locator('.tab-dirty').count(), 1)
        assert.equal(diskContent.includes('保存期间新增'), false)
        await page.keyboard.press('Control+w')
        await page.getByRole('dialog', { name: '未保存的更改' }).waitFor()
        await page
            .getByRole('dialog', { name: '未保存的更改' })
            .getByRole('button', { name: '取消' })
            .click()
        // 磁盘变化必须提示冲突，明确选择后才重新读取。
        diskContent = '# 外部修改'
        await editor.click()
        await page.keyboard.press('Control+s')
        const conflict = page.getByRole('dialog', { name: '文件已在外部修改' })
        await conflict.waitFor()
        if (process.env.COREX_SAVE_QA_PATH) {
            await page.screenshot({ path: process.env.COREX_SAVE_QA_PATH, animations: 'disabled' })
        }
        await conflict.getByRole('button', { name: '重新读取' }).click()
        await page.waitForFunction(() =>
            document.querySelector('.cm-content')?.textContent?.includes('外部修改')
        )
        assert.equal(await page.locator('.tab-dirty').count(), 0)
        // 离页期间文件变化，回页时补同步。
        await page.evaluate(() => {
            window.location.hash = '#/tasks/1'
        })
        diskContent = '# 离页期间更新'
        await page.getByRole('button', { name: '打开任务文件' }).click()
        await page.waitForFunction(() =>
            document.querySelector('.cm-content')?.textContent?.includes('离页期间更新')
        )
        await page.evaluate(() => {
            window.location.hash = '#/tasks/1'
        })
        const taskHeader = page.locator('.view-head').first()
        const back = taskHeader.getByRole('button', { name: '返回' })
        await back.waitFor()
        const [headerBox, backBox] = await taskHeader.evaluate((header) => [
            header.getBoundingClientRect().toJSON(),
            header.querySelector('.back-btn').getBoundingClientRect().toJSON()
        ])
        assert.ok(headerBox.height <= 48, '任务页头应与返回按钮保持同一行')
        assert.ok(
            backBox.y >= headerBox.y && backBox.y + backBox.height <= headerBox.y + headerBox.height
        )
        if (process.env.COREX_HEADER_QA_PATH) {
            await page.screenshot({
                path: process.env.COREX_HEADER_QA_PATH,
                animations: 'disabled'
            })
        }
        await page.setViewportSize({ width: 900, height: 750 })
        const headerOverflow = await taskHeader.evaluate((header) => {
            const boundary = header.getBoundingClientRect()
            return [...header.querySelectorAll('button')].some((button) => {
                const rect = button.getBoundingClientRect()
                return rect.left < boundary.left - 1 || rect.right > boundary.right + 1
            })
        })
        assert.equal(headerOverflow, false, '窄窗口的页头按钮应完整显示')
        await page.setViewportSize({ width: 1440, height: 900 })
        await page.getByRole('button', { name: '查看任务记忆' }).click()
        await page.getByText('示例规则', { exact: true }).waitFor()
        await page.getByText('项目：项目A', { exact: true }).waitFor()
        await page.getByLabel('项目范围', { exact: true }).fill('项目B')
        await page.getByText('没有找到对应记忆', { exact: true }).waitFor()
        await page.getByLabel('项目范围', { exact: true }).fill('项目A')
        await page.getByText('示例规则', { exact: true }).waitFor()
        assert.ok(
            memoryQueries.some((query) => query.projectKey === '项目A' && query.sourceId === '1')
        )
        await page.getByRole('button', { name: '编辑', exact: true }).click()
        await page.getByPlaceholder('输入项目名称或约定标识').fill('项目B')
        await page.getByRole('button', { name: '保存', exact: true }).click()
        await page.getByText('没有找到对应记忆', { exact: true }).waitFor()
        await page.getByLabel('项目范围', { exact: true }).fill('项目B')
        await page.getByText('项目：项目B', { exact: true }).waitFor()
        failMemoryRemoval = true
        await page.getByRole('button', { name: '删除', exact: true }).click()
        const deleteDialog = page.getByRole('dialog', { name: '删除记忆' })
        await deleteDialog.getByRole('button', { name: '遗忘', exact: true }).click()
        await page.getByText('删除记忆失败', { exact: true }).first().waitFor()
        assert.equal(await deleteDialog.isVisible(), true)
        assert.equal(await page.getByText('已遗忘该记忆', { exact: true }).count(), 0)
        const failedRemoval = page.waitForResponse(
            (response) => response.url().includes('/api/mem/remove') && response.status() === 500
        )
        await deleteDialog.getByRole('button', { name: '永久删除', exact: true }).click()
        await failedRemoval
        assert.equal(await deleteDialog.isVisible(), true)
        assert.equal(await page.getByText('已永久删除', { exact: true }).count(), 0)
        await deleteDialog.getByRole('button', { name: '取消', exact: true }).click()
        failMemoryRemoval = false
        await page.getByRole('button', { name: '标记过时' }).click()
        await page.getByRole('button', { name: '恢复', exact: true }).click()
        await page.getByRole('button', { name: '标记过时' }).waitFor()
        await page.keyboard.press('Control+k')
        await page.getByPlaceholder(/搜索任务、文件/).fill('SQL')
        await page.getByRole('button', { name: /SQL 查询.*已禁用/ }).click({ timeout: 10000 })
        await page.waitForURL('**/#/plugins')
        await page.keyboard.press('Control+k')
        await page.getByPlaceholder(/搜索任务、文件/).fill('开发')
        await page.getByRole('button', { name: '用此模板新建任务' }).click({ timeout: 10000 })
        await page.getByText('新建任务', { exact: true }).last().waitFor()
        await page.getByText('开发流程 · v1', { exact: true }).waitFor()
        assert.match(page.url(), /#\/tasks/)
        await page
            .getByRole('dialog', { name: '新建任务' })
            .getByRole('button', { name: '取消' })
            .click()
        await page.evaluate(() => {
            location.hash = '#/flows/run'
        })
        await page.getByRole('heading', { name: '流程测试', exact: true }).waitFor()
        await page
            .locator('.view-head')
            .getByRole('button', { name: '返回', exact: true })
            .waitFor()
        await page.evaluate(() => {
            location.hash = '#/flows/1/edit'
        })
        await page.getByRole('heading', { name: '开发流程', exact: true }).waitFor()
        await page
            .locator('.view-head')
            .getByRole('button', { name: '返回', exact: true })
            .waitFor()
        await page.evaluate(() => {
            location.hash = '#/plugins/pages'
        })
        const pluginBack = page
            .locator('.tabs-bar')
            .getByRole('button', { name: '返回', exact: true })
        await pluginBack.waitFor()
        const pluginBackBox = await pluginBack.boundingBox()
        assert.ok(Math.abs(pluginBackBox.height - backBox.height) < 1, '二级页面返回按钮尺寸应一致')
        // 文件名搜索不触发模型；综合搜索中的文件结果不等待慢模型。
        let finishKbSearch
        kbSearchGate = new Promise((done) => {
            finishKbSearch = done
        })
        const beforeKbSearch = kbSearchCalls
        await page.keyboard.press('Control+k')
        await page.getByPlaceholder(/搜索任务、文件/).fill('方案')
        await page.getByRole('tab', { name: /^文件名匹配/ }).click()
        await page.locator('.entry-item').first().waitFor()
        assert.equal(kbSearchCalls, beforeKbSearch)
        await page.getByRole('tab', { name: /^工作内容/ }).click()
        await page.locator('.workspace-result').filter({ hasText: '方案.md' }).waitFor()
        const pendingResponse = page.waitForResponse((response) =>
            response.url().includes('/api/kb/search')
        )
        finishKbSearch()
        await pendingResponse
        kbSearchGate = null
        await page.keyboard.press('Escape')
        await page.goto(`http://127.0.0.1:${port}/#/kb`, { waitUntil: 'domcontentloaded' })
        await page.getByText('高级检索选项', { exact: true }).click()
        for (const label of ['检索模式', '显示方式']) {
            const text = page
                .locator('.search-options .filter-item > span')
                .getByText(label, { exact: true })
            const metrics = await text.evaluate((el) => ({
                height: el.getBoundingClientRect().height,
                fontSize: parseFloat(getComputedStyle(el).fontSize)
            }))
            assert.ok(metrics.height < metrics.fontSize * 2, `${label}应保持一行`)
        }
        await page.getByRole('button', { name: '文档转换', exact: true }).click()
        await page.getByText('还没有可转换的文档').waitFor()
        assert.equal(await page.getByRole('button', { name: '前往工作空间添加资料' }).count(), 1)
        assert.equal(await page.getByRole('button', { name: '前往工作空间添加文档' }).count(), 0)
        await page.evaluate(() => {
            location.hash = '#/tasks'
        })
        const taskSearch = page.getByPlaceholder('搜索任务标题、描述或工作目录…')
        await taskSearch.fill('不存在的任务')
        await taskSearch.press('Enter')
        const taskEmpty = page.locator('.empty-wrap').filter({ hasText: '没有匹配的任务' })
        await taskEmpty.waitFor()
        assert.equal(await page.getByRole('button', { name: '清除筛选', exact: true }).count(), 1)
        // 插件独立窗口：标题栏与主窗口同款、标题显示插件名、支持最大化
        // 两处标题栏共用 .titlebar 类名，测量必须按容器限定，否则会拿到切换瞬间的旧节点
        const mainTitlebarBox = await page.locator('.shell .titlebar').boundingBox()
        await page.evaluate(() => {
            location.hash = '#/plugin-window?key=sql'
        })
        await page.locator('.plugin-window').waitFor()
        const pluginTitlebar = page.locator('.plugin-window .titlebar')
        await pluginTitlebar.waitFor()
        const pluginTitlebarBox = await pluginTitlebar.boundingBox()
        assert.ok(
            Math.abs(pluginTitlebarBox.height - mainTitlebarBox.height) < 1,
            '插件窗口标题栏应与主窗口同高'
        )
        await page.locator('.plugin-name').filter({ hasText: 'SQL 查询' }).waitFor()
        assert.equal(await page.title(), 'SQL 查询 · CoreX')
        // 插件窗口也要能最大化：三个按钮齐全，且最大化按钮可用
        const controlTitles = await page
            .locator('.window-controls .win-btn')
            .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('title')))
        assert.deepEqual(controlTitles, ['最小化', '最大化', '关闭'])
        await page.getByRole('button', { name: '最大化' }).isEnabled()
        assert.deepEqual(errors, [])
        console.log('文件保存与冲突、任务现场、记忆失败反馈、全局搜索流程通过')
    } finally {
        await browser.close()
        await server.close()
    }
}

main().catch((error) => {
    console.error(error)
    process.exitCode = 1
})
