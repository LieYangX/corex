/**
 * MCP 公共工具函数
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

/** textResult 附加选项 */
export interface TextResultOptions {
    /** 人读文本（缺省将 data 序列化为 JSON） */
    text?: string
    /** 结构化内容（structuredContent，供客户端机器读取；提供后不再展示 JSON 全量） */
    structured?: Record<string, unknown>
}

/**
 * 组装文本结果（返回 SDK 的 CallToolResult，供 registerTool 回调直接返回）
 *
 * 文本与结构化内容分离：text 用于人读 / 客户端回显（省 token 的精简报摘要或内容本体），
 * structured 承载机器可读的完整数据。
 *
 * @param data 结构化数据（JSON 序列化）或纯文本（用作 text）
 * @param options 附加选项
 * @returns MCP 结果
 */
export function textResult(data: unknown, options?: TextResultOptions): CallToolResult {
    const text = options?.text ?? (typeof data === 'string' ? data : JSON.stringify(data, null, 2))
    const result: CallToolResult = { content: [{ type: 'text', text }] }
    if (options?.structured !== undefined) {
        result.structuredContent = options.structured
    }
    return result
}

/**
 * 知识库文档资源 URI（Windows 反斜杠转正斜杠 + URL 编码，避免 URI 模板匹配歧义）
 *
 * 块定位用独立 scheme kb://chunk/{path}/{index}（fragment 会被 URI 模板吞并，不可用）。
 *
 * @param filePath 文件绝对路径
 * @param chunkIndex 文本块序号（可选，命中定位用）
 * @returns kb:// 资源 URI
 */
export function kbDocUri(filePath: string, chunkIndex?: number): string {
    const encoded = encodeURIComponent(filePath.replace(/\\/g, '/'))
    return chunkIndex === undefined ? `kb://doc/${encoded}` : `kb://chunk/${encoded}/${chunkIndex}`
}

/**
 * 从 kb://doc/... 或 kb://chunk/... 资源 URI 还原文件路径
 *
 * @param uri 资源 URI
 * @returns 文件绝对路径
 */
export function kbDocPathFromUri(uri: string): string {
    const encoded = uri.replace(/^kb:\/\/(doc|chunk)\//, '').split('/')[0] ?? ''
    return decodeURIComponent(encoded)
}
