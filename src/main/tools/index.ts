/**
 * 统一工具定义层（单一事实源）
 *
 * 全部工具在这里定义一次，经 MCP 服务（`mcp/registry.ts`）以 registerTool 暴露给
 * 外部 AI 工具（opencode / Claude Code / Codex 等）。内置智能体已移除，工具面只服务
 * 外部接入，数据域仍与本机一致：知识库 / 记忆 / 任务 / 待办 / 受控浏览器。
 *
 * 规则：名字唯一；高危工具由 `resolveMcpTools` 按运行时开关过滤（browser_evaluate）。
 */

import type { ToolDefinition } from './types'
import { KB_TOOLS } from './kb'
import { MEMORY_TOOLS } from './memory'
import { TASK_TOOLS } from './task'
import { TODO_TOOLS } from './todo'
import { BROWSER_TOOLS } from './browser'
import { COMPUTER_TOOLS } from './computer'

/** 全部工具定义（知识库 / 记忆 / 任务 / 待办 / 浏览器 / 桌面操作） */
export const ALL_TOOLS: ToolDefinition[] = [
    ...KB_TOOLS,
    ...MEMORY_TOOLS,
    ...TASK_TOOLS,
    ...TODO_TOOLS,
    ...BROWSER_TOOLS,
    ...COMPUTER_TOOLS
]

/** 进 MCP 服务的工具（当前全部工具都对外，保留导出名便于调用方按开关过滤） */
export const MCP_TOOLS: ToolDefinition[] = ALL_TOOLS

/** 高危工具：仅在对应设置开启时注册（在页面执行任意 JS） */
const EVALUATE_TOOL_NAME = 'browser_evaluate'

/**
 * 进 MCP 服务的工具（按运行时开关过滤高危工具）
 *
 * browser_evaluate 受「允许执行 JS」控制——未开启时不注册，客户端完全不可见。
 *
 * @param allowEvaluate 是否允许执行页面 JS（settings.browser.allowEvaluate）
 * @returns 待注册的工具定义清单
 */
export function resolveMcpTools(allowEvaluate: boolean): ToolDefinition[] {
    if (allowEvaluate) {
        return MCP_TOOLS
    }
    return MCP_TOOLS.filter((tool) => tool.name !== EVALUATE_TOOL_NAME)
}

/**
 * 把工具输出转为人读文本（format 缺省 JSON 序列化）
 *
 * @param def 工具定义
 * @param output 执行输出
 * @returns 人读文本
 */
export function formatToolOutput(def: ToolDefinition, output: unknown): string {
    if (def.format) {
        return def.format(output)
    }
    if (typeof output === 'string') {
        return output
    }
    return JSON.stringify(output, null, 2)
}
