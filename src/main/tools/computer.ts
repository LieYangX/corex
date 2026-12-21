/**
 * 桌面操作工具（computer_*，经 MCP 服务暴露给外部 AI 工具）
 *
 * 与 browser_* 的区别：browser_* 操作的是受控浏览器里的页面，本组工具操作的是
 * 整台电脑的屏幕与鼠标键盘——能点任何窗口（含 CoreX 自身与原生程序），
 * 但只认坐标、不认 DOM，模型必须先用 computer_screenshot 看图定位。
 *
 * 坐标约定：所有坐标都是「截图上看到的像素坐标」。服务端按最近一次截图的
 * 缩放比换算成物理像素，模型不需要做任何换算。
 *
 * 使用期间主进程会广播活动状态，CoreX 页面显示全屏遮罩提醒用户不要动鼠标。
 */

import { z } from 'zod/v4'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { getComputerService, type ScreenShot } from '../computer/computer.service'
import { defineTool, type ToolDefinition } from './types'

/** computer_screenshot：整屏截图 */
const computerScreenshot = defineTool({
    name: 'computer_screenshot',
    title: '截图看桌面',
    description:
        '截取整个桌面（含全部显示器）并返回图片。这是操作任何窗口前的第一步：先看这张图确认目标位置，' +
        '后续点击 / 拖拽 / 滚动直接传这张图上的像素坐标。',
    inputSchema: z.object({}),
    category: '桌面',
    async execute() {
        return getComputerService().screenshot()
    },
    buildResult(output) {
        const shot = output as ScreenShot
        const result: CallToolResult = {
            content: [
                { type: 'image', data: shot.base64, mimeType: 'image/png' },
                {
                    type: 'text',
                    text:
                        `桌面截图：物理 ${shot.width}x${shot.height}，视图 ${shot.viewWidth}x${shot.viewHeight}` +
                        `（缩放 ${shot.scale.toFixed(3)}）\n文件：${shot.path}\n` +
                        '后续操作请直接使用你在这张图上看到的坐标。'
                }
            ],
            structuredContent: {
                path: shot.path,
                width: shot.width,
                height: shot.height,
                viewWidth: shot.viewWidth,
                viewHeight: shot.viewHeight,
                scale: shot.scale,
                bytes: shot.bytes
            }
        }
        return result
    }
})

/** computer_click：点击 */
const computerClick = defineTool({
    name: 'computer_click',
    title: '点击屏幕',
    description:
        '在指定坐标点击鼠标（坐标取自 computer_screenshot 的图片）。可指定左 / 右 / 中键与点击次数。',
    inputSchema: z.object({
        x: z.number().describe('横坐标（截图像素）'),
        y: z.number().describe('纵坐标（截图像素）'),
        button: z.enum(['left', 'right', 'middle']).optional().describe('鼠标键（默认左键）'),
        count: z.number().int().min(1).max(3).optional().describe('点击次数（默认 1，2 = 双击）')
    }),
    category: '桌面',
    async execute(args) {
        return getComputerService().click(args.x, args.y, args.button ?? 'left', args.count ?? 1)
    },
    format(output) {
        const data = output as { x: number; y: number; button: string; count: number }
        return `已${data.count > 1 ? '双击' : '点击'}（${data.button}）物理坐标 ${data.x},${data.y}`
    }
})

/** computer_move：移动鼠标 */
const computerMove = defineTool({
    name: 'computer_move',
    title: '移动鼠标',
    description: '把鼠标移到指定坐标（用于触发悬停菜单、展开提示，不产生点击）。',
    inputSchema: z.object({
        x: z.number().describe('横坐标（截图像素）'),
        y: z.number().describe('纵坐标（截图像素）')
    }),
    category: '桌面',
    async execute(args) {
        return getComputerService().move(args.x, args.y)
    },
    format(output) {
        const data = output as { x: number; y: number }
        return `鼠标已移动到物理坐标 ${data.x},${data.y}`
    }
})

/** computer_scroll：滚轮 */
const computerScroll = defineTool({
    name: 'computer_scroll',
    title: '滚动滚轮',
    description: '滚动鼠标滚轮。正数向上、负数向下，一格约 120；可先把鼠标移到指定坐标再滚。',
    inputSchema: z.object({
        delta: z.number().describe('滚动量（正数向上，负数向下，一格 120）'),
        x: z.number().optional().describe('可选：先移动到的横坐标（截图像素）'),
        y: z.number().optional().describe('可选：先移动到的纵坐标（截图像素）')
    }),
    category: '桌面',
    async execute(args) {
        return getComputerService().scroll(args.delta, args.x, args.y)
    },
    format(output) {
        const data = output as { delta: number }
        return `已滚动 ${data.delta}`
    }
})

/** computer_drag：拖拽 */
const computerDrag = defineTool({
    name: 'computer_drag',
    title: '拖拽',
    description: '按住左键从起点拖到终点（用于拖动文件、滑块、选中文本）。坐标取自截图。',
    inputSchema: z.object({
        fromX: z.number().describe('起点横坐标（截图像素）'),
        fromY: z.number().describe('起点纵坐标（截图像素）'),
        toX: z.number().describe('终点横坐标（截图像素）'),
        toY: z.number().describe('终点纵坐标（截图像素）')
    }),
    category: '桌面',
    async execute(args) {
        return getComputerService().drag(args.fromX, args.fromY, args.toX, args.toY)
    },
    format(output) {
        const data = output as { fromX: number; fromY: number; toX: number; toY: number }
        return `已拖拽：${data.fromX},${data.fromY} → ${data.toX},${data.toY}`
    }
})

/** computer_type：输入文本 */
const computerType = defineTool({
    name: 'computer_type',
    title: '输入文本',
    description:
        '向当前焦点窗口输入文本，支持中文。默认走剪贴板粘贴（兼容性最好，粘贴后恢复原剪贴板）；' +
        'method=unicode 时直接投递 Unicode 字符，不占用剪贴板，但个别自绘控件可能丢字。' +
        '输入前请先用 computer_click 点中目标输入框。',
    inputSchema: z.object({
        text: z.string().describe('要输入的文本'),
        method: z
            .enum(['clipboard', 'unicode'])
            .optional()
            .describe('输入方式：clipboard 走剪贴板（默认）；unicode 直发字符（不碰剪贴板）')
    }),
    category: '桌面',
    async execute(args) {
        return getComputerService().typeText(args.text, args.method ?? 'clipboard')
    },
    format(output) {
        const data = output as { length: number; method: string }
        const how = data.method === 'unicode' ? 'Unicode 直发' : '剪贴板粘贴'
        return `已输入 ${data.length} 个字符（${how}）`
    }
})

/** computer_key：组合键 */
const computerKey = defineTool({
    name: 'computer_key',
    title: '按下快捷键',
    description:
        '按下组合键或单键，如 ctrl+c、alt+tab、enter、esc、win、f5。多个键用 + 连接。' +
        '用于提交表单、切换窗口、取消弹窗等。',
    inputSchema: z.object({
        keys: z.string().min(1).describe('组合键文本（如 ctrl+shift+t）')
    }),
    category: '桌面',
    async execute(args) {
        return getComputerService().pressKeys(args.keys)
    },
    format(output) {
        const data = output as { keys: string }
        return `已按键：${data.keys}`
    }
})

/** 桌面操作工具清单（经 MCP 服务集成；随 MCP 服务总开关一起启停） */
export const COMPUTER_TOOLS: ToolDefinition[] = [
    computerScreenshot,
    computerClick,
    computerMove,
    computerScroll,
    computerDrag,
    computerType,
    computerKey
]
