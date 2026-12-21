/**
 * MCP 工具装配（从统一工具定义层注册）
 *
 * 工具定义在 src/main/tools/ 只写一份，本文件把「进 MCP 服务的工具」
 * 注册到 McpServer（textResult 包装：人读文本 + 结构化数据分离）。
 * 以后更新 / 新增工具只改工具定义层，MCP 服务自动同步。
 *
 * 另含「插件注入的工具」：内嵌插件开启「AI 工具」后，其目录（mcp/plugin-tools.ts）
 * 会并入同一个服务器——MCP 每请求新建实例，开关变化在下一个请求即生效。
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { formatToolOutput, resolveMcpTools } from '../tools'
import type { ToolDefinition } from '../tools/types'
import { toStructured } from '../tools/types'
import { getBrowserSettings } from '../services/settings.service'
import { getPluginToolDefs } from './plugin-tools'
import { textResult } from './util'

/**
 * 注册单个工具（内置工具与插件工具共用同一包装）
 *
 * @param server MCP 服务器
 * @param def 工具定义
 */
function registerTool(server: McpServer, def: ToolDefinition): void {
    server.registerTool(
        def.name,
        {
            title: def.title,
            description: def.description,
            inputSchema: def.inputSchema
        },
        async (args) => {
            const output = await def.execute(args ?? {}, {})
            // 需要返回图片等非文本内容时，由工具自己组装结果（如桌面截图）
            const custom = def.buildResult?.(output)
            if (custom) {
                return custom
            }
            return textResult(null, {
                // 人读文本（模型 / 客户端回显省 token）；structured 承载机器可读完整数据
                text: formatToolOutput(def, output),
                structured: toStructured(output)
            })
        }
    )
}

/**
 * 注册全部共享工具到 MCP 服务器
 *
 * @param server MCP 服务器
 * @param options 注册选项（allowEvaluate：缺省读浏览器设置，测试可显式传入）
 */
export function registerSharedTools(
    server: McpServer,
    options?: { allowEvaluate?: boolean }
): void {
    const allowEvaluate = options?.allowEvaluate ?? getBrowserSettings().allowEvaluate
    for (const def of resolveMcpTools(allowEvaluate)) {
        registerTool(server, def)
    }
    // 插件注入的工具（内嵌插件页开启「AI 工具」后生效）
    for (const def of getPluginToolDefs()) {
        registerTool(server, def)
    }
}
