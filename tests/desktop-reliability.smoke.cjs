/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
/**
 * 用隔离的真实 Electron 应用验证启动迁移、文件保存、回页同步与搜索工作线程。
 *
 * 运行前先完成应用构建；本脚本只复制 out，不启动开发服务器、不切换原生模块 ABI。
 * 执行：node tests/desktop-reliability.smoke.cjs
 *
 * @author xiangwei
 */
const assert = require('node:assert/strict')
const {
    cpSync,
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    realpathSync,
    rmSync,
    symlinkSync,
    unlinkSync,
    writeFileSync
} = require('node:fs')
const { basename, dirname, isAbsolute, join, relative, resolve, sep } = require('node:path')
const { tmpdir } = require('node:os')
const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const { _electron: electron } = require('playwright-core')

/** 只允许清理本脚本按此前缀创建且带随机标记的临时根。 */
const TEMP_PREFIX = 'corex-desktop-smoke-'
/** 三个目录仅作为读取依赖来源，清理时先解除链接。 */
const LINKED_DIRECTORIES = ['node_modules', 'resources', 'plugins']
/** 启动与页面交互的单步等待上限。 */
const STEP_TIMEOUT_MS = 15000
/** 整个冒烟的最长等待，失败后仍进入应用关闭与临时目录清理。 */
const SMOKE_TIMEOUT_MS = 60000
/** 磁盘基线冲突是主动验证的预期业务结果。 */
const EXPECTED_CONFLICT = /文件已在外部修改|磁盘.*基线.*不匹配/

/**
 * 生成临时启动入口，先隔离 Electron 目录，再载入真正的应用产物。
 *
 * 此函数会序列化到临时根执行，只能引用内部依赖。
 * @author xiangwei
 */
function bootstrapIsolatedApplication() {
    const { app, dialog } = require('electron')
    const { join } = require('node:path')
    const { mkdirSync } = require('node:fs')
    const http = require('node:http')
    const assert = require('node:assert/strict')
    assert.equal(app.getAppPath(), __dirname, '应用根必须是临时根')
    const runtime = join(__dirname, 'runtime')
    for (const part of ['', 'user', 'session', 'crashes']) {
        mkdirSync(join(runtime, part), { recursive: true })
    }
    app.setPath('appData', runtime)
    app.setPath('userData', join(runtime, 'user'))
    app.setPath('sessionData', join(runtime, 'session'))
    app.setPath('crashDumps', join(runtime, 'crashes'))
    // 非打包模式会启动固定端口 HTTP；仅在测试入口改成随机端口，避免抢占真实实例。
    const originalListen = http.Server.prototype.listen
    const ports = []
    http.Server.prototype.listen = function (...args) {
        if (args[0] === 43110) {
            args[0] = 0
            args[1] = '127.0.0.1'
            this.once('listening', () => ports.push(this.address().port))
        }
        return originalListen.apply(this, args)
    }
    // 启动失败应让自动化立即失败，避免原生模态错误框挂住清理。
    dialog.showErrorBox = (title, content) => {
        console.error('[smoke-startup-error]', title, content)
        app.exit(1)
    }
    globalThis.__corexSmoke = {
        ports,
        /** 只读检查迁移，使用应用本身的 Electron ABI。 @author xiangwei */
        inspectMigrations() {
            const Database = require('better-sqlite3')
            const database = new Database(join(__dirname, 'data', 'starter-dev.db'), {
                readonly: true,
                fileMustExist: true
            })
            try {
                return database.prepare('SELECT hash FROM __drizzle_migrations ORDER BY hash').all()
            } finally {
                database.close()
            }
        }
    }
    require('./out/main/index.js')
}

/**
 * 准备完全独立的运行目录与关闭后台服务的设置。
 *
 * @param {string} root 已创建的临时根
 * @param {string} workspace 源码工作区
 * @param {string} marker 本次清理凭据
 * @author xiangwei
 */
function prepareApplication(root, workspace, marker) {
    assert.ok(existsSync(join(workspace, 'out', 'main', 'index.js')), '请先构建主进程')
    assert.ok(existsSync(join(workspace, 'out', 'renderer', 'index.html')), '请先构建渲染层')
    writeFileSync(join(root, '.smoke-owner'), marker)
    cpSync(join(workspace, 'out'), join(root, 'out'), { recursive: true })
    for (const name of LINKED_DIRECTORIES) {
        const source = join(workspace, name)
        assert.ok(lstatSync(source).isDirectory(), `缺少依赖目录：${name}`)
        symlinkSync(source, join(root, name), process.platform === 'win32' ? 'junction' : 'dir')
    }
    mkdirSync(join(root, 'data', 'corex'), { recursive: true })
    writeFileSync(
        join(root, 'data', 'settings.json'),
        JSON.stringify({
            kbAutoMaintain: false,
            memoryAutoMaintain: false,
            mcpEnabled: false,
            layaApiEnabled: false,
            autoSave: false,
            versionControl: false,
            transfer: { autoStart: false, clipboardWatch: false }
        })
    )
    writeFileSync(
        join(root, 'package.json'),
        JSON.stringify({ name: 'corex-desktop-smoke', version: '1.0.0', main: 'bootstrap.cjs' })
    )
    writeFileSync(join(root, 'bootstrap.cjs'), `(${bootstrapIsolatedApplication.toString()})()`)
}

/**
 * 验证绝对路径仍位于本次临时根，避免文件操作误落到真实数据。
 *
 * @param {string} root 临时根
 * @param {string} target 待检查的绝对路径
 * @author xiangwei
 */
function assertUnderRoot(root, target) {
    const child = relative(root, resolve(target))
    assert.ok(
        child && !isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`),
        '路径必须位于临时根内'
    )
    assert.equal(resolve(root, child), resolve(target))
}

/**
 * 安全清理本次临时根：先校验所有权，再只删除链接节点，最后删除临时实体文件。
 *
 * @param {string} root 临时根
 * @param {string} marker 创建时的清理凭据
 * @author xiangwei
 */
function cleanupApplication(root, marker) {
    assert.equal(dirname(root), realpathSync(tmpdir()), '拒绝清理临时目录之外的路径')
    assert.match(basename(root), /^corex-desktop-smoke-[a-zA-Z0-9]+$/)
    assert.ok(lstatSync(root).isDirectory() && !lstatSync(root).isSymbolicLink())
    assert.equal(readFileSync(join(root, '.smoke-owner'), 'utf8'), marker)
    for (const name of LINKED_DIRECTORIES) {
        const link = join(root, name)
        assertUnderRoot(root, link)
        const info = lstatSync(link, { throwIfNoEntry: false })
        if (!info) continue
        assert.ok(info.isSymbolicLink(), `拒绝递归清理非链接依赖：${name}`)
        unlinkSync(link)
    }
    assert.equal(realpathSync(root), root)
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    assert.equal(existsSync(root), false, '临时运行数据必须清理完成')
}

/**
 * 为异步检查设置上限，超时后由外层 finally 关闭真实应用。
 *
 * @param {Promise<unknown>} action 待完成操作
 * @param {number} timeout 最长等待毫秒
 * @returns {Promise<unknown>} 操作结果
 * @author xiangwei
 */
async function withTimeout(action, timeout) {
    let timer
    try {
        return await Promise.race([
            action,
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error(`冒烟等待超过 ${timeout}ms`)), timeout)
            })
        ])
    } finally {
        clearTimeout(timer)
    }
}

/**
 * 读取当前临时应用的日志，供启动检查与失败诊断使用。
 *
 * @param {string} root 临时根
 * @returns {string} 日志文本
 * @author xiangwei
 */
function readApplicationLog(root) {
    const logs = join(root, 'data', 'logs')
    if (!existsSync(logs)) return ''
    return readdirSync(logs)
        .filter((name) => name.endsWith('.log'))
        .map((name) => readFileSync(join(logs, name), 'utf8'))
        .join('\n')
}

/**
 * 确认真正启动了窗口、全新迁移和隔离后的路径与服务设置。
 *
 * @param {object} application Playwright Electron 应用
 * @param {object} page 主窗口
 * @param {string} root 临时根
 * @returns {Promise<number>} 已完成迁移数
 * @author xiangwei
 */
async function verifyStartup(application, page, root) {
    await page.waitForFunction(() => Boolean(window.electronAPI))
    await page.getByRole('button', { name: '首页', exact: true }).waitFor()
    const paths = await application.evaluate(({ app, BrowserWindow }) => ({
        appPath: app.getAppPath(),
        userData: app.getPath('userData'),
        sessionData: app.getPath('sessionData'),
        windowCount: BrowserWindow.getAllWindows().length,
        ports: globalThis.__corexSmoke.ports
    }))
    assert.equal(resolve(paths.appPath), root)
    assertUnderRoot(root, paths.userData)
    assertUnderRoot(root, paths.sessionData)
    assert.equal(paths.windowCount, 1)
    assert.ok(paths.ports.every((port) => port > 0 && port !== 43110))
    const settings = await page.evaluate(() => window.electronAPI.settings.get())
    assert.equal(resolve(settings.fileRoot), join(root, 'data', 'corex'))
    assert.equal(resolve(settings.dataDir), join(root, 'data'))
    for (const key of ['kbAutoMaintain', 'memoryAutoMaintain', 'mcpEnabled', 'layaApiEnabled']) {
        assert.equal(settings[key], false, `后台服务必须关闭：${key}`)
    }
    assert.equal(settings.transfer.autoStart, false)
    const applied = await application.evaluate(() => globalThis.__corexSmoke.inspectMigrations())
    const expected = readdirSync(join(root, 'out', 'main', 'database', 'drizzle', 'migrations'))
        .filter((name) => name.endsWith('.sql'))
        .map((name) => name.slice(0, -4))
        .sort()
    assert.ok(expected.length > 0)
    assert.deepEqual(
        applied.map((row) => row.hash),
        expected
    )
    const deadline = Date.now() + STEP_TIMEOUT_MS
    while (!readApplicationLog(root).includes('流程引擎初始化完成')) {
        assert.ok(Date.now() < deadline, '等待流程引擎初始化超时')
        await delay(100)
    }
    assert.deepEqual(
        readApplicationLog(root)
            .split('\n')
            .filter((line) => /\[error\]/i.test(line)),
        []
    )
    console.log(
        `[desktop-smoke] 启动成功：窗口、${applied.length} 个迁移、独立数据目录，无启动错误`
    )
    return applied.length
}

/**
 * 验证真实文件 IPC 的预期基线契约及正则工作线程。
 *
 * @param {object} page 主窗口
 * @param {string} root 临时根
 * @author xiangwei
 */
async function verifyFileIpc(page, root) {
    const path = join(root, 'data', 'corex', 'ipc-contract.txt')
    assertUnderRoot(root, path)
    writeFileSync(path, '原始磁盘基线', 'utf8')
    const baseline = await page.evaluate((file) => window.electronAPI.file.read(file), path)
    assert.equal(baseline.text, '原始磁盘基线')
    const saved = await page.evaluate(
        ({ path, baseline }) =>
            window.electronAPI.file.write(
                path,
                'IPC保存内容',
                baseline.encoding,
                baseline.bom,
                baseline
            ),
        { path, baseline }
    )
    assert.equal(saved, true)
    writeFileSync(path, '外部更新不可覆盖', 'utf8')
    const rejected = await page.evaluate(
        ({ path, baseline }) =>
            window.electronAPI.file.write(
                path,
                '旧基线覆盖',
                baseline.encoding,
                baseline.bom,
                baseline
            ),
        { path, baseline }
    )
    assert.equal(rejected, false)
    assert.equal(readFileSync(path, 'utf8'), '外部更新不可覆盖')
    const grepPath = join(root, 'data', 'corex', 'regex.txt')
    writeFileSync(grepPath, 'first\nneedle 😀\n😀', 'utf8')
    const anchored = await page.evaluate(() =>
        window.electronAPI.kb.grep({ query: '^needle', useRegex: true })
    )
    assert.equal(anchored.file_count, 1)
    assert.equal(anchored.files[0].matches[0].line, 2)
    assert.deepEqual(anchored.files[0].matches[0].spans, [{ start: 0, end: 6 }])
    const zero = await page.evaluate(() =>
        window.electronAPI.kb.grep({ query: '(?=.)', useRegex: true })
    )
    assert.equal(zero.match_count, 0)
    console.log('[desktop-smoke] IPC保存成功、旧基线拒写、第二行正则与emoji零宽通过')
}

/**
 * 在新数据库中创建真实流程、任务与工作文件，作为编辑器测试夹具。
 *
 * @param {object} page 主窗口
 * @param {string} root 临时根
 * @returns {Promise<object>} 任务与工作文件
 * @author xiangwei
 */
async function createTaskFixture(page, root) {
    const task = await page.evaluate(async () => {
        const api = window.electronAPI
        const flow = await api.flow.create({ name: '桌面冒烟流程' })
        await api.flow.node.add({ flow_id: flow.id, name: '编辑文件' })
        await api.flow.publish(flow.id, { note: '隔离冒烟' })
        return api.task.create({ title: '桌面冒烟任务', flow_id: flow.id, workdir: '冒烟工作区' })
    })
    const path = join(root, 'data', 'corex', task.workdir, '工作笔记.txt')
    assertUnderRoot(root, path)
    writeFileSync(path, '工作区初始内容', 'utf8')
    return { task, path }
}

/**
 * 从首页进入真实任务工作区，编辑保存，再验证离页期间外部变化的补同步。
 *
 * @param {object} page 主窗口
 * @param {object} fixture 真实任务夹具
 * @author xiangwei
 */
async function verifyWorkspace(page, fixture) {
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: '进入任务', exact: true }).click()
    await page.getByRole('button', { name: '打开任务文件', exact: true }).click()
    await page.getByText('任务工作区', { exact: true }).waitFor()
    await page.locator('.tree-item').filter({ hasText: '工作笔记.txt' }).click()
    const editor = page.locator('.cm-content:visible').first()
    await editor.waitFor()
    assert.equal(await editor.innerText(), '工作区初始内容')
    await editor.click()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.insertText('真实编辑器保存内容')
    await page.keyboard.press('ControlOrMeta+s')
    await page.getByText('已保存 工作笔记.txt', { exact: true }).waitFor()
    assert.equal(readFileSync(fixture.path, 'utf8'), '真实编辑器保存内容')
    assert.equal(await page.locator('.tab-dirty').count(), 0)
    await page.getByRole('button', { name: fixture.task.title, exact: true }).click()
    await page.getByRole('button', { name: '打开任务文件', exact: true }).waitFor()
    writeFileSync(fixture.path, '离页期间外部更新', 'utf8')
    await page.getByRole('button', { name: '打开任务文件', exact: true }).click()
    await page.waitForFunction(() =>
        [...document.querySelectorAll('.cm-content')].some(
            (node) => node.textContent === '离页期间外部更新'
        )
    )
    assert.equal(await editor.innerText(), '离页期间外部更新')
    assert.equal(await page.locator('.tab-dirty').count(), 0)
    await page.getByRole('button', { name: '首页', exact: true }).click()
    await page.getByRole('button', { name: '恢复工作现场', exact: true }).click()
    await page.getByText('任务工作区', { exact: true }).waitFor()
    assert.equal(await editor.innerText(), '离页期间外部更新')
    console.log('[desktop-smoke] 首页进入任务、真实编辑保存、返回补同步、恢复工作现场通过')
}

/**
 * 按需验证真实 DOCX 的副本，转换输出全部留在隔离目录，原文档不得改变。
 *
 * @param {object} page 主窗口
 * @param {string} root 临时根
 * @author xiangwei
 */
async function verifyDocxConversion(page, root) {
    const source = process.env.COREX_DOCX_SMOKE_SOURCE
    if (!source) return
    const original = readFileSync(source)
    const target = join(root, 'data', 'corex', 'docx-regression.docx')
    assertUnderRoot(root, target)
    writeFileSync(target, original)
    const result = await page.evaluate((path) => window.electronAPI.kb.convert([path]), target)
    assert.equal(result.ok, 1, JSON.stringify(result.items))
    assert.equal(result.failed, 0)
    const markdown = readFileSync(target.replace(/\.docx$/, '.md'), 'utf8')
    assert.ok(markdown.trim().length > 0, '真实文档应生成非空 Markdown')
    const images = readdirSync(join(root, 'data', 'images'))
    for (const name of images) assert.ok(markdown.includes(name), '生成的图片应被产物引用')
    assert.deepEqual(readFileSync(source), original, '源文档必须保持不变')
    console.log(
        `[desktop-smoke] 真实DOCX副本转换成功：Markdown ${Buffer.byteLength(markdown)} 字节，图片 ${images.length} 个，原文件未修改`
    )
}

/**
 * 收集程序错误，预期冲突单独计数，启动与渲染异常均必须为零。
 *
 * @param {string} root 临时根
 * @param {string[]} pageErrors 页面异常
 * @returns {number} 预期冲突日志数
 * @author xiangwei
 */
function verifyErrors(root, pageErrors) {
    const errors = readApplicationLog(root)
        .split('\n')
        .filter((line) => /\[error\]/i.test(line))
    const expected = errors.filter((line) => EXPECTED_CONFLICT.test(line))
    assert.deepEqual(
        errors.filter((line) => !EXPECTED_CONFLICT.test(line)),
        []
    )
    assert.deepEqual(
        pageErrors.filter((line) => !EXPECTED_CONFLICT.test(line)),
        []
    )
    return expected.length
}

/**
 * 关闭本次应用；正常退出失败时只终止自己启动的子进程，并等待确认退出。
 *
 * @param {object} application Playwright Electron 应用
 * @author xiangwei
 */
async function closeApplication(application) {
    const child = application.process()
    try {
        await withTimeout(application.close(), 10000)
    } catch (error) {
        if (child.exitCode === null && child.signalCode === null) {
            child.kill()
            await withTimeout(new Promise((done) => child.once('exit', done)), 5000)
        }
        throw error
    }
}

/**
 * 运行完整冒烟，并在任何失败后关闭应用与回收临时根。
 *
 * @author xiangwei
 */
async function main() {
    const workspace = resolve(__dirname, '..')
    const root = mkdtempSync(join(realpathSync(tmpdir()), TEMP_PREFIX))
    const marker = randomUUID()
    writeFileSync(join(root, '.smoke-owner'), marker)
    let application
    let child
    let passed = false
    const pageErrors = []
    let output = ''
    try {
        prepareApplication(root, workspace, marker)
        const env = { ...process.env, NODE_ENV: 'production' }
        delete env.ELECTRON_RUN_AS_NODE
        delete env.ELECTRON_RENDERER_URL
        application = await electron.launch({
            executablePath: require('electron'),
            args: [root],
            cwd: root,
            env,
            timeout: STEP_TIMEOUT_MS
        })
        // 关闭后 Playwright 应用句柄失效，清理阶段必须使用启动时保存的进程引用。
        child = application.process()
        for (const stream of [child.stdout, child.stderr]) {
            stream?.on('data', (chunk) => {
                output = (output + chunk.toString()).slice(-30000)
            })
        }
        const page = await application.firstWindow({ timeout: STEP_TIMEOUT_MS })
        page.setDefaultTimeout(STEP_TIMEOUT_MS)
        page.on('pageerror', (error) => pageErrors.push(error.stack || error.message))
        page.on('console', (message) => {
            if (message.type() === 'error') pageErrors.push(message.text())
        })
        await withTimeout(
            (async () => {
                await verifyStartup(application, page, root)
                await verifyFileIpc(page, root)
                await verifyWorkspace(page, await createTaskFixture(page, root))
                await verifyDocxConversion(page, root)
            })(),
            SMOKE_TIMEOUT_MS
        )
        passed = true
    } finally {
        try {
            if (application) await closeApplication(application)
            if (passed) {
                const conflicts = verifyErrors(root, pageErrors)
                console.log(`[desktop-smoke] 无真实主进程/渲染错误；预期冲突日志 ${conflicts} 条`)
            } else {
                console.error(readApplicationLog(root).slice(-20000))
                console.error(output)
            }
        } finally {
            assert.ok(
                !child || child.exitCode !== null || child.signalCode !== null,
                `应用仍未退出，保留临时根供排查：${root}`
            )
            cleanupApplication(root, marker)
            console.log('[desktop-smoke] 应用已关闭，临时数据与链接已清理')
        }
    }
}

main().catch((error) => {
    console.error(error)
    process.exitCode = 1
})
