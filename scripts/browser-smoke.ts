/**
 * 浏览器服务冒烟测试（独立运行，不依赖 Electron）
 *
 * 运行：npx tsx --tsconfig tsconfig.node.json scripts/browser-smoke.ts
 * 覆盖：启动系统 Chrome（headless）→ 打开本地页面 → 元素识别 → 输入 / 点击
 *      → XHR/fetch 抓包（含响应体）→ 等待接口 → 截图 → 主体提取 → 关闭。
 */

import { createServer } from 'node:http'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserService } from '../src/main/browser/browser.service'

/** 本地测试页（含登录表单与接口调用） */
const TEST_HTML = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8" /><title>冒烟页面</title></head>
<body>
    <h1>登录演示</h1>
    <input placeholder="用户名" aria-label="用户名" />
    <input placeholder="密码" type="password" aria-label="密码" />
    <button id="login">登录</button>
    <div id="result">未登录</div>
    <script>
        document.getElementById('login').addEventListener('click', async () => {
            const response = await fetch('/api/hello')
            const data = await response.json()
            document.getElementById('result').textContent = '已登录:' + data.message
        })
    </script>
</body>
</html>`

async function main(): Promise<void> {
    const root = mkdtempSync(join(tmpdir(), 'corex-browser-smoke-'))
    const results: string[] = []
    const server = createServer((request, response) => {
        if (request.url?.startsWith('/api/hello')) {
            response.setHeader('Content-Type', 'application/json')
            response.end(JSON.stringify({ ok: true, message: 'hello from api' }))
            return
        }
        response.setHeader('Content-Type', 'text/html; charset=utf-8')
        response.end(TEST_HTML)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0

    const service = new BrowserService()
    try {
        await service.launch({
            channel: process.env['SMOKE_CHANNEL'] === 'msedge' ? 'msedge' : 'chrome',
            headless: true,
            profileDir: join(root, 'profile'),
            artifactsDir: join(root, 'artifacts')
        })
        results.push('启动浏览器（headless）')

        const opened = await service.open(`http://127.0.0.1:${port}/`)
        if (!opened.title.includes('冒烟页面')) {
            throw new Error(`打开页面标题不符：${opened.title}`)
        }
        results.push(`打开页面：${opened.title}`)

        const snapshot = await service.observe()
        const loginButton = snapshot.elements.find((item) => item.name === '登录')
        const userInput = snapshot.elements.find((item) => item.name === '用户名')
        if (!loginButton || !userInput) {
            throw new Error(`元素识别失败：${JSON.stringify(snapshot.elements)}`)
        }
        results.push(`元素识别 ${snapshot.elements.length} 个（登录=${loginButton.ref}）`)

        await service.type(userInput.ref, 'tom')
        results.push('输入文本')

        const responsePromise = service.waitForResponse('/api/hello', 8000)
        await service.click(loginButton.ref)
        const hit = await responsePromise
        results.push(`等待接口：${hit.method} ${hit.status}`)

        await new Promise((resolve) => setTimeout(resolve, 300))
        const records = service.queryNetwork({ filter: '/api/hello', includeBody: true })
        if (
            !records.length ||
            records[0].status !== 200 ||
            !records[0].responseBody?.includes('hello from api')
        ) {
            throw new Error(`抓包失败：${JSON.stringify(records)}`)
        }
        results.push(`接口抓包：${records[0].method} ${records[0].status}（含响应体）`)

        const shot = await service.screenshot()
        if (!existsSync(shot.path) || statSync(shot.path).size === 0) {
            throw new Error('截图失败')
        }
        results.push(`截图：${Math.round(shot.bytes / 1024)}KB`)

        const extracted = await service.extract('main')
        if (!String(extracted).includes('登录')) {
            throw new Error('主体提取失败')
        }
        results.push('主体提取')

        const target = await service.info()
        results.push(`页面状态：${target.url}`)
    } finally {
        await service.close()
        server.close()
        rmSync(root, { recursive: true, force: true })
    }

    console.log('\n浏览器冒烟测试通过：')
    for (const line of results) {
        console.log(`  ✓ ${line}`)
    }
}

main().catch((error: unknown) => {
    console.error('浏览器冒烟测试失败：', error)
    process.exit(1)
})
