/**
 * 浏览器操作工具（经 MCP 服务暴露给外部 AI 工具）
 *
 * 可用性跟随 MCP 服务总开关（「设置 → MCP 服务」）：服务关闭时不再监听，
 * 这些工具随之不可见；browser_evaluate（执行页面 JS）另受 allowEvaluate 控制。
 *
 * 工具集（全部为无模型的精确单步，由调用方模型自行决策）：
 * - 页面与元素：open / observe / close
 * - 操作：click / type / select / press / scroll / hover / extract
 * - 抓包与截图：network / wait_for_response / screenshot
 * - 高危：evaluate（执行页面 JS，受 allowEvaluate 控制）
 */

import { z } from 'zod/v4'
import { logger } from '../utils/logger'
import { getBrowserSettings, getSettings } from '../services/settings.service'
import { getBrowserService, type BrowserService } from '../browser/browser.service'
import {
    detectBrowserChannel,
    resolveBrowserArtifactsDir,
    resolveBrowserProfileDir
} from '../browser/browser-paths'
import { compactElements, type PageSnapshot } from '../browser/snapshot'
import type { NetworkRecord } from '../browser/network-recorder'
import { defineTool, type ToolDefinition } from './types'

/**
 * 取浏览器服务（未启动则按设置懒启动；MCP 服务关闭时拒绝）
 *
 * @returns 浏览器服务
 * @throws MCP 服务未开启时抛出异常
 */
async function requireBrowserService(): Promise<BrowserService> {
    if (!getSettings().mcpEnabled) {
        throw new Error('浏览器操作未启用：请在「设置 → MCP 服务」开启 MCP 服务')
    }
    const settings = getBrowserSettings()
    const service = getBrowserService()
    if (!service.isRunning()) {
        logger.info('[浏览器] 工具调用触发懒启动')
        await service.launch({
            channel: detectBrowserChannel(settings.channel),
            headless: settings.headless,
            profileDir: resolveBrowserProfileDir(settings),
            artifactsDir: resolveBrowserArtifactsDir()
        })
    }
    return service
}

/**
 * 渲染页面快照文本（先元素后正文，便于模型定位）
 *
 * @param snapshot 页面快照
 * @returns 人读文本
 */
function formatSnapshot(snapshot: PageSnapshot): string {
    const head = `页面：${snapshot.title || '（无标题）'}\n地址：${snapshot.url}`
    const elements = compactElements(snapshot.elements)
    const elementBlock = elements
        ? `\n元素（${snapshot.elements.length}）：\n${elements}`
        : '\n元素（0）：无'
    const textBlock = snapshot.text ? `\n正文摘要：\n${snapshot.text}` : ''
    return `${head}${elementBlock}${textBlock}`
}

/**
 * 渲染网络记录列表
 *
 * @param records 记录
 * @returns 人读文本
 */
function formatNetwork(records: NetworkRecord[]): string {
    if (!records.length) {
        return '没有符合条件的请求（提示：页面加载后 XHR/fetch 才会被记录）'
    }
    return records
        .map((record) => {
            const base = `#${record.id} ${record.method} ${record.status || '-'} ${record.url}`
            const extra: string[] = []
            if (record.failed) {
                extra.push(`失败:${record.failed}`)
            }
            if (record.responseBody) {
                const body =
                    record.responseBody.length > 500
                        ? `${record.responseBody.slice(0, 500)}…`
                        : record.responseBody
                extra.push(`响应:${body}`)
            }
            return extra.length ? `${base}\n  ${extra.join('\n  ')}` : base
        })
        .join('\n')
}

/** browser_open：打开页面 */
const browserOpen = defineTool({
    name: 'browser_open',
    title: '打开浏览器页面',
    description:
        '在受控浏览器中打开指定地址（http / https / file / data URL），返回标题与元素概览；后续用 browser_observe 查看元素后逐步操作。',
    inputSchema: z.object({
        url: z.string().min(1).describe('目标地址')
    }),
    category: '浏览器',
    async execute(args) {
        const service = await requireBrowserService()
        return service.open(args.url)
    },
    format(output) {
        const data = output as { url: string; title: string }
        return `已打开：${data.title || '（无标题）'}\n${data.url}`
    }
})

/** browser_observe：查看编号元素表 + 文本 */
const browserObserve = defineTool({
    name: 'browser_observe',
    title: '查看页面元素',
    description:
        '返回当前页面的编号元素表（e1/e2…，含角色与名称）与正文摘要；点击 / 输入等操作使用这些编号。',
    inputSchema: z.object({}),
    category: '浏览器',
    async execute() {
        const service = await requireBrowserService()
        return service.observe()
    },
    format(output) {
        return formatSnapshot(output as PageSnapshot)
    }
})

/** browser_click：点击元素 */
const browserClick = defineTool({
    name: 'browser_click',
    title: '点击元素',
    description: '按元素编号（如 e3）点击页面元素；编号来自 browser_observe 的页面快照。',
    inputSchema: z.object({
        ref: z.string().min(1).describe('元素编号（e1 / e2…）')
    }),
    category: '浏览器',
    async execute(args) {
        const service = await requireBrowserService()
        return service.click(args.ref)
    },
    format(output) {
        const data = output as { ref: string; name: string }
        return `已点击 ${data.ref}（${data.name}）`
    }
})

/** browser_type：输入文本 */
const browserType = defineTool({
    name: 'browser_type',
    title: '输入文本',
    description: '向指定元素输入文本（文本必须由你提供，浏览器不会自行编造）；可选回车提交。',
    inputSchema: z.object({
        ref: z.string().min(1).describe('元素编号'),
        text: z.string().describe('要输入的文本'),
        submit: z.boolean().optional().describe('输入后是否回车提交（默认否）')
    }),
    category: '浏览器',
    async execute(args) {
        const service = await requireBrowserService()
        return service.type(args.ref, args.text, args.submit === true)
    },
    format(output) {
        const data = output as { ref: string; name: string; submitted: boolean }
        return `已输入 ${data.ref}（${data.name}）${data.submitted ? '（已回车）' : ''}`
    }
})

/** browser_select：下拉选择 */
const browserSelect = defineTool({
    name: 'browser_select',
    title: '下拉选择',
    description: '在指定下拉框中按选项文案（或值）选择一项。',
    inputSchema: z.object({
        ref: z.string().min(1).describe('元素编号'),
        option: z.string().min(1).describe('选项文案或值')
    }),
    category: '浏览器',
    async execute(args) {
        const service = await requireBrowserService()
        return service.select(args.ref, args.option)
    },
    format(output) {
        const data = output as { ref: string; option: string }
        return `已选择 ${data.ref} = ${data.option}`
    }
})

/** browser_press：按键 */
const browserPress = defineTool({
    name: 'browser_press',
    title: '按键',
    description: '发送键盘按键（Enter / Escape / Tab / ArrowDown 等）。',
    inputSchema: z.object({
        key: z.string().min(1).describe('键名（Playwright 键名，如 Enter）')
    }),
    category: '浏览器',
    async execute(args) {
        const service = await requireBrowserService()
        return service.press(args.key)
    },
    format(output) {
        const data = output as { key: string }
        return `已按键 ${data.key}`
    }
})

/** browser_scroll：滚动 */
const browserScroll = defineTool({
    name: 'browser_scroll',
    title: '滚动页面',
    description: '向上 / 向下滚动一屏；指定 ref 时滚动到该元素可见位置。',
    inputSchema: z.object({
        direction: z.enum(['up', 'down']).describe('方向'),
        ref: z.string().optional().describe('目标元素编号（可选）')
    }),
    category: '浏览器',
    async execute(args) {
        const service = await requireBrowserService()
        return service.scroll(args.direction, args.ref)
    },
    format(output) {
        const data = output as { direction: string; ref?: string }
        return `已滚动 ${data.direction}${data.ref ? `（到 ${data.ref}）` : ''}`
    }
})

/** browser_hover：悬停 */
const browserHover = defineTool({
    name: 'browser_hover',
    title: '悬停元素',
    description: '将鼠标悬停到指定元素（用于展开悬停菜单等）。',
    inputSchema: z.object({
        ref: z.string().min(1).describe('元素编号')
    }),
    category: '浏览器',
    async execute(args) {
        const service = await requireBrowserService()
        return service.hover(args.ref)
    },
    format(output) {
        const data = output as { ref: string; name: string }
        return `已悬停 ${data.ref}（${data.name}）`
    }
})

/** browser_extract：结构化提取 */
const browserExtract = defineTool({
    name: 'browser_extract',
    title: '提取页面数据',
    description:
        '结构化提取当前页面数据：text 全文 / main 主体区 / links 链接列表 / elements 元素表。',
    inputSchema: z.object({
        mode: z.enum(['text', 'main', 'links', 'elements']).describe('提取模式')
    }),
    category: '浏览器',
    async execute(args) {
        const service = await requireBrowserService()
        return { mode: args.mode, data: await service.extract(args.mode) }
    },
    format(output) {
        const data = output as { mode: string; data: unknown }
        if (data.mode === 'links' && Array.isArray(data.data)) {
            return data.data
                .map((item) => {
                    const link = item as { text: string; href: string }
                    return `${link.text || '（无文字）'} → ${link.href}`
                })
                .join('\n')
        }
        if (typeof data.data === 'string') {
            return data.data
        }
        return JSON.stringify(data.data, null, 2)
    }
})

/** browser_network：抓包查询 */
const browserNetwork = defineTool({
    name: 'browser_network',
    title: '查询接口请求',
    description:
        '查询当前页面已发生的 XHR/fetch 请求（method / url / 状态码 / 请求体 / 响应体）；' +
        'filter 支持子串或 /正则/；需要响应体时传 includeBody=true。',
    inputSchema: z.object({
        filter: z.string().optional().describe('URL 过滤（子串或 /正则/）'),
        method: z.string().optional().describe('HTTP 方法过滤（GET / POST…）'),
        resourceType: z.string().optional().describe('资源类型（xhr / fetch / document…）'),
        limit: z.number().int().min(1).max(500).optional().describe('返回条数（默认 50）'),
        includeBody: z.boolean().optional().describe('是否返回请求体 / 响应体（默认否）')
    }),
    category: '浏览器',
    async execute(args) {
        const service = await requireBrowserService()
        return { records: service.queryNetwork(args) }
    },
    format(output) {
        const data = output as { records: NetworkRecord[] }
        return formatNetwork(data.records)
    }
})

/** browser_wait_for_response：等待接口 */
const browserWaitForResponse = defineTool({
    name: 'browser_wait_for_response',
    title: '等待接口返回',
    description: '等待匹配的接口响应（子串或 /正则/），用于「点完按钮等接口返回」的场景。',
    inputSchema: z.object({
        urlPattern: z.string().min(1).describe('URL 过滤（子串或 /正则/）'),
        timeoutMs: z
            .number()
            .int()
            .min(1000)
            .max(120000)
            .optional()
            .describe('超时毫秒（默认 30000）')
    }),
    category: '浏览器',
    async execute(args) {
        const service = await requireBrowserService()
        return service.waitForResponse(args.urlPattern, args.timeoutMs ?? 30000)
    },
    format(output) {
        const data = output as { url: string; status: number; method: string }
        return `接口已返回：${data.method} ${data.status} ${data.url}`
    }
})

/** browser_screenshot：截图 */
const browserScreenshot = defineTool({
    name: 'browser_screenshot',
    title: '页面截图',
    description: '对当前页面截图并保存为 PNG（返回文件路径，可在文件页查看）。',
    inputSchema: z.object({
        fullPage: z.boolean().optional().describe('是否整页截图（默认仅视口）')
    }),
    category: '浏览器',
    async execute(args) {
        const service = await requireBrowserService()
        return service.screenshot(args.fullPage === true)
    },
    format(output) {
        const data = output as { path: string; bytes: number }
        return `截图已保存：${data.path}（${Math.round(data.bytes / 1024)}KB）`
    }
})

/** browser_evaluate：执行 JS（高危，默认不注入） */
const browserEvaluate = defineTool({
    name: 'browser_evaluate',
    title: '执行页面 JS',
    description:
        '在当前页面执行 JavaScript 表达式并返回结果（高危：仅在设置中开启后可用，优先使用其他工具）。',
    inputSchema: z.object({
        script: z.string().min(1).describe('JS 表达式（在页面上下文求值）')
    }),
    category: '浏览器',
    async execute(args) {
        const settings = getBrowserSettings()
        if (!settings.allowEvaluate) {
            throw new Error('browser_evaluate 未启用：请在「设置 → 浏览器 → 工具设置」中开启')
        }
        const service = await requireBrowserService()
        return { result: await service.evaluate(args.script) }
    },
    format(output) {
        const data = output as { result: unknown }
        return typeof data.result === 'string' ? data.result : JSON.stringify(data.result, null, 2)
    }
})

/** browser_close：关闭浏览器 */
const browserClose = defineTool({
    name: 'browser_close',
    title: '关闭浏览器',
    description: '关闭受控浏览器并释放资源（登录态保存在专用配置目录中，下次打开仍有效）。',
    inputSchema: z.object({}),
    category: '浏览器',
    async execute() {
        await getBrowserService().close()
        return { ok: true }
    },
    format() {
        return '浏览器已关闭'
    }
})

/** 浏览器工具清单（经 MCP 服务集成；随 MCP 服务总开关一起启停） */
export const BROWSER_TOOLS: ToolDefinition[] = [
    browserOpen,
    browserObserve,
    browserClick,
    browserType,
    browserSelect,
    browserPress,
    browserScroll,
    browserHover,
    browserExtract,
    browserNetwork,
    browserWaitForResponse,
    browserScreenshot,
    browserEvaluate,
    browserClose
]
