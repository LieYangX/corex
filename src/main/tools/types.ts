/**
 * 统一工具定义层类型（单一事实源）
 *
 * CoreX 的工具只在这里定义一次，由 MCP 服务（`src/main/mcp/registry.ts`）以
 * registerTool 暴露给外部 AI 工具。工具 execute 返回结构化数据，format 渲染人读文本
 * （内容与 structuredContent 同源，客户端读哪个都一致）。
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { z } from 'zod/v4'

/** 工具执行上下文（MCP 宿主传入，当前仅携带中断信号） */
export interface ToolExecContext {
    /** 中断信号（长时间操作可据此提前退出） */
    signal?: AbortSignal
}

/** 工具执行结果（保留四态便于日志 / 观测） */
export type ToolStatus = 'succeeded' | 'failed' | 'cancelled' | 'unknown'

/** 统一工具定义（写一次，MCP 服务装配） */
export interface ToolDefinition<TSchema extends z.ZodType = z.ZodType> {
    /** 工具名（唯一，MCP 客户端可见） */
    name: string
    /** MCP title（客户端展示名） */
    title: string
    /** 模型可见描述（决定 AI 何时调用） */
    description: string
    /** 入参 schema（zod，MCP 转 JSON Schema） */
    inputSchema: TSchema
    /** 执行函数（参数已按 schema 校验） */
    execute(args: z.infer<TSchema>, ctx: ToolExecContext): Promise<unknown> | unknown
    /** 执行结果 → 人读文本（缺省 JSON 序列化） */
    format?(output: unknown): string
    /**
     * 自定义 MCP 结果
     *
     * 需要返回图片等非文本内容时实现；返回 undefined 时走默认的文本包装。
     * 典型用途：computer_screenshot 把 PNG 直接作为 image 内容块交给模型。
     *
     * @param output 工具执行输出
     * @returns MCP 结果或 undefined
     */
    buildResult?(output: unknown): CallToolResult | undefined
    /** 工具分类（功能清单弹窗分组用） */
    category: string
}

/**
 * 工具定义工厂（让 execute 的 args 类型从 inputSchema 自动推断）
 *
 * @param def 工具定义对象
 * @returns 原样返回（仅类型推断用）
 */
export function defineTool<T extends z.ZodType>(def: ToolDefinition<T>): ToolDefinition<T> {
    return def
}

/**
 * 把工具输出对象转为可序列化记录（非对象类型仅保留文本）
 *
 * 数组输出统一包成 `{ items: [...] }`——MCP 的 structuredContent 必须是对象，
 * 否则客户端拿不到「命中项附 resourceUri」这类结构化字段。
 *
 * @param output 工具输出
 * @returns 结构化记录（供 MCP structuredContent）
 */
export function toStructured(output: unknown): Record<string, unknown> | undefined {
    if (Array.isArray(output)) {
        return { items: output }
    }
    if (typeof output === 'object' && output !== null) {
        return output as Record<string, unknown>
    }
    return undefined
}
