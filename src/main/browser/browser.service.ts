/**
 * 浏览器服务（Playwright + 系统 Chrome / Edge，独立自动化 profile）
 *
 * - 无 electron 依赖（profile / artifacts 目录由调用方传入），可独立冒烟测试
 * - 单例：一个浏览器实例 + 一个活动页面；网络抓包随页面挂载
 * - 页面元素编号（e1/e2…）通过 data-corex-ref 属性锚定，操作前做新鲜度校验
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type BrowserContext, type Page } from 'playwright-core'
import { logger } from '../utils/logger'
import {
    NetworkRecorder,
    NETWORK_BODY_LIMIT,
    matchNetworkFilter,
    type NetworkQuery,
    type NetworkRecord
} from './network-recorder'
import {
    SNAPSHOT_ELEMENT_LIMIT,
    summarizeText,
    type PageSnapshot,
    type SnapshotElement
} from './snapshot'

/** 启动参数（由工具层按设置解析后传入） */
export interface BrowserLaunchOptions {
    /** 浏览器通道（chrome / msedge） */
    channel: 'chrome' | 'msedge'
    /** 无头模式 */
    headless: boolean
    /** 专用自动化配置目录（登录态持久） */
    profileDir: string
    /** 截图等产物目录 */
    artifactsDir: string
}

/** 页面元素收集原始返回（Node 侧再裁剪） */
interface RawPageData {
    url: string
    title: string
    text: string
    elements: SnapshotElement[]
}

/**
 * 页面内脚本（字符串形式交给 page.evaluate 原样求值）
 *
 * 必须用字符串：打包器（esbuild / tsx 的 keepNames 等）会改写函数源码并注入
 * `__name(...)` 辅助调用，序列化到页面上下文后报 `__name is not defined`；
 * 字符串原样求值不受任何转译影响。
 */
const COLLECT_ELEMENTS_SCRIPT = `(() => {
    const limit = ${SNAPSHOT_ELEMENT_LIMIT}
    const selector = 'a[href], button, input, select, textarea, [role="button"], [role="link"], [role="checkbox"], [role="tab"], [role="combobox"], [contenteditable="true"]'
    const roleOf = (tag, type) => {
        if (tag === 'a') return 'link'
        if (tag === 'button') return 'button'
        if (tag === 'select') return 'select'
        if (tag === 'textarea') return 'textbox'
        if (tag === 'input') {
            if (type === 'checkbox' || type === 'radio') return type
            if (type === 'submit' || type === 'button') return 'button'
            return 'textbox'
        }
        return tag
    }
    const elements = []
    let index = 0
    for (const node of Array.from(document.querySelectorAll(selector))) {
        const el = node
        const rect = el.getBoundingClientRect()
        const style = window.getComputedStyle(el)
        const visible = rect.width > 1 && rect.height > 1 && style.visibility !== 'hidden' && style.display !== 'none'
        if (!visible) continue
        index += 1
        const ref = 'e' + index
        el.setAttribute('data-corex-ref', ref)
        const tag = el.tagName.toLowerCase()
        const inputType = el.type || ''
        const role = el.getAttribute('role') || roleOf(tag, inputType)
        // 提交 / 按钮类 input 的可见文案在 value 上（innerText 恒为空），真实表单极常见
        const isButtonInput = inputType === 'submit' || inputType === 'button' || inputType === 'reset'
        const rawName = el.getAttribute('aria-label') || el.getAttribute('placeholder') || (el.innerText || '').trim() || (isButtonInput ? el.value : '') || el.getAttribute('name') || el.getAttribute('title') || ''
        // 勾选类元素的当前值就是勾选状态（value 属性恒为 "on"，对决策无意义）
        const toggle = role === 'checkbox' || role === 'radio'
        const state = toggle ? (el.checked ? 'checked' : 'unchecked') : el.value
        elements.push({
            ref,
            role,
            name: String(rawName).replace(/\\s+/g, ' ').trim().slice(0, 80),
            value: typeof state === 'string' && state ? String(state).slice(0, 60) : undefined,
            placeholder: el.getAttribute('placeholder') || undefined,
            disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true',
            checked: toggle ? el.checked === true : undefined,
            href: tag === 'a' ? String(el.href).slice(0, 200) : undefined
        })
        if (elements.length >= limit) break
    }
    return {
        url: location.href,
        title: document.title,
        text: (document.body ? document.body.innerText : '').slice(0, 40000),
        elements
    }
})()`

/** 主体区文本提取脚本 */
const EXTRACT_MAIN_SCRIPT = `(() => {
    const main = document.querySelector('main, article, [role="main"]') || document.body
    return main ? (main.innerText || '').slice(0, 20000) : ''
})()`

/** 全文提取脚本 */
const EXTRACT_TEXT_SCRIPT = `document.body ? document.body.innerText.slice(0, 20000) : ''`

/** 链接列表提取脚本 */
const EXTRACT_LINKS_SCRIPT = `Array.from(document.querySelectorAll('a[href]')).slice(0, 200).map((anchor) => ({
    text: (anchor.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 80),
    href: anchor.href
}))`

/** 页面脚本求值重试次数（跳转瞬间会抛「执行上下文被销毁」） */
const SCRIPT_RETRY_TIMES = 3

/** 脚本求值重试等待（同时用作文档就绪等待上限，毫秒） */
const SCRIPT_RETRY_WAIT_MS = 1500

/** 单例（全应用共享一个浏览器实例） */
let instance: BrowserService | null = null

/**
 * 获取浏览器服务单例
 *
 * @returns 浏览器服务
 */
export function getBrowserService(): BrowserService {
    if (!instance) {
        instance = new BrowserService()
    }
    return instance
}

/**
 * 停止浏览器（应用退出清理）
 */
export async function stopBrowserService(): Promise<void> {
    if (instance) {
        await instance.close()
    }
    instance = null
}

/** 浏览器服务（Playwright 封装） */
export class BrowserService {
    /** 持久化上下文（launchPersistentContext 返回值） */
    private context: BrowserContext | null = null
    /** 活动页面 */
    private page: Page | null = null
    /** 网络记录器（随活动页面挂载） */
    private recorder: NetworkRecorder | null = null
    /** 最近一次动作描述（供决策状态使用） */
    private lastAction = '（无）'
    /** 启动参数 */
    private options: BrowserLaunchOptions | null = null

    /** 是否已启动 */
    isRunning(): boolean {
        return this.context !== null
    }

    /** 最近一次动作描述 */
    getLastAction(): string {
        return this.lastAction
    }

    /**
     * 启动浏览器（独立自动化 profile；Chrome / Edge）
     *
     * @param options 启动参数
     */
    async launch(options: BrowserLaunchOptions): Promise<void> {
        if (this.context) {
            return
        }
        mkdirSync(options.profileDir, { recursive: true })
        mkdirSync(options.artifactsDir, { recursive: true })
        logger.info(`[浏览器] 启动 ${options.channel}（headless=${options.headless}）`)
        this.context = await chromium.launchPersistentContext(options.profileDir, {
            channel: options.channel,
            headless: options.headless,
            viewport: { width: 1280, height: 800 },
            locale: 'zh-CN',
            // 降低导航自动化特征（不影响登录态，仅供演示 / 内网系统使用）
            args: ['--disable-blink-features=AutomationControlled']
        })
        this.options = options
        const existing = this.context.pages()
        this.page = existing[0] ?? (await this.context.newPage())
        this.attachRecorder(this.page)
    }

    /**
     * 关闭浏览器并释放资源
     */
    async close(): Promise<void> {
        if (this.context) {
            await this.context.close().catch(() => undefined)
        }
        this.context = null
        this.page = null
        this.recorder = null
        this.options = null
        this.lastAction = '（无）'
        logger.info('[浏览器] 已关闭')
    }

    /** 运行状态摘要 */
    async info(): Promise<{ running: boolean; url: string; title: string }> {
        if (!this.page) {
            return { running: this.isRunning(), url: '', title: '' }
        }
        return {
            running: this.isRunning(),
            url: this.page.url(),
            title: await this.page.title().catch(() => '')
        }
    }

    /**
     * 打开页面（支持 http / https / file / data URL）
     *
     * @param url 目标地址
     * @returns 打开后的地址与标题
     */
    async open(url: string): Promise<{ url: string; title: string }> {
        const page = this.requirePage()
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 })
        // 给 SPA 首屏渲染留一点时间（失败忽略）
        await page.waitForTimeout(400)
        this.lastAction = `打开 ${url}`
        return { url: page.url(), title: await page.title().catch(() => '') }
    }

    /**
     * 观察页面：编号元素表 + 可见文本摘要
     *
     * @returns 页面快照
     */
    async observe(): Promise<PageSnapshot> {
        const page = this.requirePage()
        const raw = await this.evaluateScript<RawPageData>(page, COLLECT_ELEMENTS_SCRIPT)
        const text = summarizeText(raw.text)
        return {
            url: raw.url,
            title: raw.title,
            text,
            elements: raw.elements,
            truncated: raw.elements.length >= SNAPSHOT_ELEMENT_LIMIT
        }
    }

    /**
     * 点击元素（执行前新鲜度校验）
     *
     * @param ref 元素编号
     * @returns 点击结果
     */
    async click(ref: string): Promise<{ ref: string; role: string; name: string }> {
        const info = await this.ensureFresh(ref)
        await this.locator(ref).first().click({ timeout: 10000 })
        this.lastAction = `点击 ${ref}（${info.name}）`
        return { ref, ...info }
    }

    /**
     * 输入文本
     *
     * @param ref 元素编号
     * @param text 要输入的文本（必须由调用方提供，模型不生成）
     * @param submit 输入后是否回车提交
     * @returns 输入结果
     */
    async type(
        ref: string,
        text: string,
        submit = false
    ): Promise<{ ref: string; role: string; name: string; submitted: boolean }> {
        const info = await this.ensureFresh(ref)
        const locator = this.locator(ref).first()
        await locator.fill(text, { timeout: 10000 })
        if (submit) {
            await locator.press('Enter')
        }
        this.lastAction = `输入 ${ref}（${info.name}）`
        return { ref, ...info, submitted: submit }
    }

    /**
     * 下拉选择
     *
     * @param ref 元素编号
     * @param option 选项文案或值
     * @returns 选择结果
     */
    async select(
        ref: string,
        option: string
    ): Promise<{ ref: string; role: string; name: string; option: string }> {
        const info = await this.ensureFresh(ref)
        const locator = this.locator(ref).first()
        try {
            await locator.selectOption({ label: option }, { timeout: 10000 })
        } catch {
            await locator.selectOption(option, { timeout: 10000 })
        }
        this.lastAction = `选择 ${ref} = ${option}`
        return { ref, ...info, option }
    }

    /**
     * 按键（Enter / Escape / Tab 等）
     *
     * @param key 键名
     * @returns 按键结果
     */
    async press(key: string): Promise<{ key: string }> {
        await this.requirePage().keyboard.press(key)
        this.lastAction = `按键 ${key}`
        return { key }
    }

    /**
     * 滚动（无 ref 时滚动一屏；有 ref 时滚动到元素可见）
     *
     * @param direction 方向
     * @param ref 目标元素（可选）
     * @returns 滚动结果
     */
    async scroll(
        direction: 'up' | 'down',
        ref?: string
    ): Promise<{ direction: string; ref?: string }> {
        const page = this.requirePage()
        if (ref) {
            await this.ensureFresh(ref)
            await this.locator(ref).first().scrollIntoViewIfNeeded({ timeout: 5000 })
        } else {
            const delta = direction === 'down' ? 600 : -600
            await page.evaluate((value: number) => window.scrollBy(0, value), delta)
        }
        this.lastAction = `滚动 ${direction}${ref ? `（到 ${ref}）` : ''}`
        return { direction, ref }
    }

    /**
     * 悬停元素
     *
     * @param ref 元素编号
     * @returns 悬停结果
     */
    async hover(ref: string): Promise<{ ref: string; role: string; name: string }> {
        const info = await this.ensureFresh(ref)
        await this.locator(ref).first().hover({ timeout: 10000 })
        this.lastAction = `悬停 ${ref}`
        return { ref, ...info }
    }

    /**
     * 截图（落盘 artifacts 目录）
     *
     * @param fullPage 是否整页截图
     * @returns 文件路径与字节数
     */
    async screenshot(fullPage = false): Promise<{ path: string; bytes: number }> {
        const page = this.requirePage()
        if (!this.options) {
            throw new Error('浏览器未启动')
        }
        const buffer = await page.screenshot({ fullPage, timeout: 15000 })
        const file = join(this.options.artifactsDir, `screenshot-${Date.now()}.png`)
        writeFileSync(file, buffer)
        this.lastAction = '截图'
        return { path: file, bytes: buffer.length }
    }

    /**
     * 结构化提取
     *
     * @param mode 提取模式：text / main / links / elements
     * @returns 提取结果
     */
    async extract(mode: 'text' | 'main' | 'links' | 'elements'): Promise<unknown> {
        const page = this.requirePage()
        if (mode === 'links') {
            return this.evaluateScript(page, EXTRACT_LINKS_SCRIPT)
        }
        if (mode === 'elements') {
            const snapshot = await this.observe()
            return snapshot.elements
        }
        if (mode === 'main') {
            return this.evaluateScript(page, EXTRACT_MAIN_SCRIPT)
        }
        return this.evaluateScript(page, EXTRACT_TEXT_SCRIPT)
    }

    /**
     * 执行页面内 JS 表达式（高危，默认不注入工具）
     *
     * @param script 表达式文本
     * @returns 执行结果
     */
    async evaluate(script: string): Promise<unknown> {
        const page = this.requirePage()
        this.lastAction = '执行 JS'
        return page.evaluate(script)
    }

    /**
     * 查询网络请求（XHR / fetch 抓包）
     *
     * @param query 查询参数
     * @returns 记录列表
     */
    queryNetwork(query: NetworkQuery): NetworkRecord[] {
        return this.recorder?.query(query) ?? []
    }

    /**
     * 等待特定接口返回
     *
     * @param urlPattern URL 过滤（子串或 /正则/）
     * @param timeoutMs 超时毫秒
     * @returns 命中响应摘要
     */
    async waitForResponse(
        urlPattern: string,
        timeoutMs = 30000
    ): Promise<{ url: string; status: number; method: string }> {
        const page = this.requirePage()
        const response = await page.waitForResponse(
            (candidate) => matchNetworkFilter(candidate.url(), urlPattern),
            { timeout: timeoutMs }
        )
        return {
            url: response.url(),
            status: response.status(),
            method: response.request().method()
        }
    }

    /**
     * 关闭当前页面并重新打开空白页（保持浏览器实例）
     */
    async resetPage(): Promise<void> {
        if (!this.context) {
            return
        }
        if (this.page && !this.page.isClosed()) {
            await this.page.close().catch(() => undefined)
        }
        this.page = await this.context.newPage()
        this.recorder = new NetworkRecorder()
        this.attachRecorder(this.page)
        this.lastAction = '（无）'
    }

    /**
     * 挂载网络记录器（xhr / fetch 主动捕获响应体，其余仅元数据）
     *
     * @param page 页面
     */
    private attachRecorder(page: Page): void {
        const recorder = new NetworkRecorder()
        this.recorder = recorder
        page.on('response', (response) => {
            const request = response.request()
            const timing = request.timing()
            const startedAt = timing.requestStart > 0 ? timing.requestStart : Date.now()
            const durationMs =
                timing.responseEnd > 0 && timing.requestStart > 0
                    ? Math.max(0, Math.round(timing.responseEnd - timing.requestStart))
                    : 0
            const record: Omit<NetworkRecord, 'id'> = {
                method: request.method(),
                url: response.url(),
                status: response.status(),
                ok: response.ok(),
                resourceType: request.resourceType(),
                startedAt: Math.round(startedAt),
                durationMs,
                postData: truncate(request.postData() ?? undefined)
            }
            const resourceType = request.resourceType()
            if (resourceType === 'xhr' || resourceType === 'fetch') {
                void response
                    .body()
                    .then((buffer) => {
                        record.responseBody = truncate(buffer.toString('utf8'))
                    })
                    .catch(() => undefined)
                    .finally(() => recorder.push(record))
            } else {
                recorder.push(record)
            }
        })
        page.on('requestfailed', (request) => {
            recorder.push({
                method: request.method(),
                url: request.url(),
                status: 0,
                ok: false,
                resourceType: request.resourceType(),
                startedAt: Date.now(),
                durationMs: 0,
                failed: request.failure()?.errorText ?? '请求失败'
            })
        })
    }

    /**
     * 执行前新鲜度校验：元素仍存在且可见
     *
     * @param ref 元素编号
     * @returns 元素角色与名称
     */
    private async ensureFresh(ref: string): Promise<{ role: string; name: string }> {
        const locator = this.locator(ref)
        const count = await locator.count()
        if (count === 0) {
            throw new Error(`元素 ${ref} 已不存在（页面可能已变化），请重新 browser_observe`)
        }
        const visible = await locator
            .first()
            .isVisible()
            .catch(() => false)
        if (!visible) {
            throw new Error(`元素 ${ref} 当前不可见，请重新 browser_observe`)
        }
        return locator.first().evaluate((el) => ({
            role: el.getAttribute('role') ?? el.tagName.toLowerCase(),
            name: (el.getAttribute('aria-label') ?? (el as HTMLElement).innerText ?? '')
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, 40)
        }))
    }

    /**
     * 在页面上下文求值脚本（带导航重试）
     *
     * 页面正在跳转时 `page.evaluate` 会因「执行上下文被销毁」抛错（点击链接后立刻观察就会撞上），
     * 等文档就绪后重试即可拿到新页面；不重试会在跳转瞬间直接失败。
     *
     * @param page 页面
     * @param script 页面内脚本（字符串形式）
     * @returns 脚本返回值
     */
    private async evaluateScript<T>(page: Page, script: string): Promise<T> {
        let lastError: unknown
        for (let attempt = 1; attempt <= SCRIPT_RETRY_TIMES; attempt += 1) {
            try {
                return (await page.evaluate(script)) as T
            } catch (error) {
                lastError = error
                await page
                    .waitForLoadState('domcontentloaded', { timeout: SCRIPT_RETRY_WAIT_MS })
                    .catch(() => undefined)
                await new Promise((resolve) => setTimeout(resolve, SCRIPT_RETRY_WAIT_MS))
            }
        }
        throw lastError
    }

    /**
     * 元素定位器（锚定 data-corex-ref）
     *
     * @param ref 元素编号
     * @returns Playwright 定位器
     */
    private locator(ref: string): ReturnType<Page['locator']> {
        return this.requirePage().locator(`[data-corex-ref="${ref}"]`)
    }

    /**
     * 取活动页面（未启动时报错）
     *
     * @returns 页面
     */
    private requirePage(): Page {
        if (!this.page) {
            throw new Error('浏览器未启动（请先调用 browser_open）')
        }
        return this.page
    }
}

/**
 * 体内容截断（请求体 / 响应体保存上限）
 *
 * @param value 原始文本
 * @returns 截断后的文本
 */
function truncate(value: string | undefined): string | undefined {
    if (!value) {
        return undefined
    }
    return value.length > NETWORK_BODY_LIMIT ? value.slice(0, NETWORK_BODY_LIMIT) : value
}
