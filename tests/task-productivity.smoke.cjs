/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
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
            alias: { '@shared': resolve('src/shared'), vue: 'vue/dist/vue.esm-bundler.js' }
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
        page.on('pageerror', (error) => errors.push(error.stack || error.message))
        await page.addInitScript(() => {
            Object.defineProperty(navigator, 'clipboard', {
                configurable: true,
                value: {
                    writeText: async (text) => {
                        window.__briefClipboard = text
                    }
                }
            })
        })
        const root = '/fake'
        const workdir = '/fake/验收'
        const entry = (name, path, directory = false) => ({
            name,
            path,
            is_dir: directory,
            is_text: !directory,
            size: 10,
            mtime: ''
        })
        const note = entry('方案.md', `${workdir}/方案.md`)
        const attachment = entry('未选稿.md', `${workdir}/未选稿.md`)
        const files = [note, attachment]
        const task = {
            id: 1,
            title: '验收任务',
            description: '验收文件工作区',
            flow_id: 1,
            flow_name: '开发流程',
            flow_version_id: 1,
            version_no: 1,
            status: 'running',
            current_node_index: 1,
            current_node_name: '验收',
            parent_task_id: null,
            parent_task_title: '',
            workdir: '验收',
            created_at: '',
            updated_at: '',
            completed_at: null
        }
        const nodes = [
            { index: 0, node_key: 'start', node_name: '开始', node_type: 'start', state: 'done' },
            {
                index: 1,
                node_key: 'work',
                node_name: '验收',
                node_type: 'normal',
                state: 'current'
            },
            { index: 2, node_key: 'end', node_name: '结束', node_type: 'end', state: 'upcoming' }
        ]
        const detail = {
            task,
            nodes,
            events: [],
            logs: [],
            parent_task: null,
            subtasks: [],
            context: {}
        }
        const todo = { id: 1, title: '未完成的回访', status: 'pending', priority: 'medium' }
        const saved = []
        const memWrites = []
        const indexed = []
        const fileSearches = []
        let draftCount = 0
        let failIndex = true
        await page.route('http://127.0.0.1:43110/**', async (route) => {
            const url = new URL(route.request().url())
            let data = []
            switch (url.pathname) {
                case '/api/settings':
                    data = { motionEnabled: false, autoSave: false, fontFamily: '' }
                    break
                case '/api/task/list':
                    data = [task]
                    break
                case '/api/task/get/1':
                    data = detail
                    break
                case '/api/task/stats':
                    data = { recent_tasks: [task], recent_pending: [], recent_completed: [] }
                    break
                case '/api/task/move/1':
                    task.status = 'completed'
                    task.current_node_index = 2
                    task.current_node_name = '结束'
                    data = detail
                    break
                case '/api/todo/stats':
                    data = { todo_pending: 1, recent_todos: [todo] }
                    break
                case '/api/todo/list':
                    data = [todo]
                    break
                case '/api/file/data-dir':
                    data = root
                    break
                case '/api/file/list':
                    data =
                        url.searchParams.get('dir') === workdir
                            ? files
                            : [entry('验收', workdir, true)]
                    break
                case '/api/file/read':
                    data = {
                        text:
                            saved.find((file) => file.path === url.searchParams.get('path'))
                                ?.content ??
                            Array.from({ length: 300 }, (_, index) => `第 ${index} 行`).join(
                                '\n\n'
                            ),
                        encoding: 'utf-8',
                        bom: false
                    }
                    break
                case '/api/file/probe':
                    data = { present: true, parentId: '1:1', mtime: '', size: 10 }
                    break
                case '/api/file/create-temp':
                    data = entry(`临时文件${++draftCount}.md`, `/drafts/${draftCount}.md`)
                    break
                case '/api/file/search':
                    fileSearches.push(url.searchParams.get('keyword'))
                    break
                case '/api/file/create': {
                    const { dir, name, content } = route.request().postDataJSON()
                    assert.equal(dir, workdir)
                    data = entry(name, `${dir}/${name}`)
                    files.push(data)
                    saved.push({ ...data, content })
                    break
                }
                case '/api/kb/vectorize': {
                    const input = route.request().postDataJSON()
                    const paths = Array.isArray(input) ? input : input.paths
                    indexed.push(...paths)
                    data = { items: paths.map((path) => ({ path, ok: !failIndex })) }
                    break
                }
                case '/api/mem/add':
                    memWrites.push(route.request().postDataJSON())
                    data = { id: 1 }
                    break
            }
            await route.fulfill({
                contentType: 'application/json',
                body: JSON.stringify(data),
                headers: {
                    'Access-Control-Allow-Origin': '*',
                    'Access-Control-Allow-Headers': '*',
                    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS'
                }
            })
        })
        const address = `http://127.0.0.1:${server.httpServer.address().port}`
        const navigate = (path) =>
            page.evaluate((target) => {
                location.hash = target
            }, path)
        const search = page.getByRole('dialog', { name: '搜索工作内容' })
        const command = async (query, result) => {
            await page.keyboard.press('Control+k')
            const input = search.getByPlaceholder(/^搜索任务/)
            await input.fill(`>${query}`)
            await search.getByRole('button', { name: result }).waitFor()
            await input.press('Enter')
            await search.waitFor({ state: 'hidden' })
        }
        const tab = (path) => page.locator('.editor-tab').filter({ hasText: path })
        const activeTab = page.locator('.editor-tab.is-active')
        const editorScroll = page.locator('.cm-scroller:visible')
        const resumeAfterRestart = async () => {
            await page.goto('about:blank')
            await page.goto(`${address}/#/`)
            await page.waitForFunction(() => location.hash === '#/files')
            await page.getByRole('button', { name: '主空间', exact: true }).click()
            await page.getByRole('button', { name: '恢复工作现场' }).click()
            await activeTab.getByText('方案.md').waitFor()
            await tab('未选稿.md').waitFor()
        }

        await page.goto(`${address}/#/`)
        await page.locator('.continue-panel').getByText('未完成的回访').waitFor()
        await command('聚焦任务', /聚焦任务：验收任务/)
        await page.getByRole('button', { name: '退出任务工作区' }).waitFor()
        await page.locator(`.tree-list [data-path="${note.path}"]`).click()
        await editorScroll.waitFor()
        await page.locator(`.tree-list [data-path="${attachment.path}"]`).click()
        await command('切换标签：方案.md', /切换标签：方案.md/)
        await activeTab.getByText('方案.md').waitFor()
        await editorScroll.hover()
        await page.mouse.wheel(0, 900)
        await page.waitForFunction(() =>
            [...document.querySelectorAll('.cm-scroller')].some(
                (element) => element.scrollTop > 800
            )
        )
        await resumeAfterRestart()
        await page.waitForFunction(() =>
            [...document.querySelectorAll('.cm-scroller')].some(
                (element) => element.scrollTop > 800
            )
        )

        await page.getByRole('button', { name: '预览', exact: true }).click()
        const markdown = page.locator('.markdown-body:visible')
        await markdown.hover()
        await page.mouse.wheel(0, 700)
        await page.waitForFunction(() => document.querySelector('.markdown-body')?.scrollTop > 600)
        await resumeAfterRestart()
        await markdown.waitFor()
        await page.waitForFunction(() => document.querySelector('.markdown-body')?.scrollTop > 600)

        await command('新建临时文件', /新建临时文件/)
        await activeTab.getByText('临时文件1.md').waitFor()
        assert.equal(draftCount, 1)
        await command('新建待办', /新建待办/)
        await page.getByRole('dialog', { name: '新建待办' }).waitFor()
        await page.keyboard.press('Escape')
        assert.deepEqual(fileSearches, [])

        await navigate('/tasks/1')
        await page.getByRole('button', { name: '复制任务上下文' }).click()
        const context = page.getByRole('dialog', { name: '复制任务上下文' })
        await context.getByLabel('已有结论').fill('已完成联调')
        await context.getByRole('checkbox', { name: '方案.md' }).check()
        const preview = await context.getByLabel('复制预览').inputValue()
        assert.ok(preview.includes(note.path) && preview.includes('已完成联调'))
        assert.ok(!preview.includes(attachment.path))
        await context.getByRole('button', { name: '复制给 AI' }).click()
        await page.waitForFunction(() => typeof window.__briefClipboard === 'string')
        assert.equal(await page.evaluate(() => window.__briefClipboard), preview)
        await context
            .locator('.modal-foot')
            .getByRole('button', { name: '关闭', exact: true })
            .click()

        await page.getByRole('button', { name: '推进到「结束」' }).click()
        const move = page.getByRole('dialog', { name: '推进到下一个节点' })
        await move.getByRole('button', { name: '确定', exact: true }).click()
        const handoff = page.getByRole('dialog', { name: '任务交接' })
        await handoff.getByLabel('已有结论').fill('验收通过')
        await handoff.getByLabel('待跟进事项').fill('下周回访')
        await handoff.getByRole('checkbox', { name: '方案.md' }).check()
        const knowledge = handoff.getByRole('checkbox', { name: '将交接记录加入知识库' })
        const remember = handoff.getByRole('checkbox', { name: /^将结论存为任务记忆/ })
        assert.equal(await knowledge.isChecked(), false)
        assert.equal(await remember.isChecked(), false)
        await knowledge.check()
        await remember.check()
        await handoff.getByRole('button', { name: '保存交接', exact: true }).click()
        await handoff.getByText('已存为记忆', { exact: false }).waitFor()
        assert.equal(saved.length, 1)
        assert.ok(saved[0].content.includes('## 待跟进事项\n下周回访'))
        assert.ok(saved[0].content.includes(note.path))
        assert.deepEqual(memWrites, [
            {
                type: 'knowledge',
                content: '验收通过',
                source: 'task',
                sourceId: '1',
                linkPath: saved[0].path
            }
        ])
        failIndex = false
        await handoff.getByRole('button', { name: '保存所选归档' }).click()
        await handoff.getByText('已加入知识库', { exact: false }).waitFor()
        assert.equal(saved.length, 1)
        assert.equal(memWrites.length, 1)
        assert.deepEqual(indexed, [saved[0].path, saved[0].path])
        await handoff.getByRole('button', { name: '打开交接记录' }).click()
        await activeTab.getByText(saved[0].name).waitFor()
        assert.deepEqual(errors, [])
        console.log('任务恢复、命令面板、上下文复制和交接归档验证通过')
    } finally {
        await browser?.close()
        await server.close()
    }
}

main().catch((error) => {
    console.error(error)
    process.exitCode = 1
})
