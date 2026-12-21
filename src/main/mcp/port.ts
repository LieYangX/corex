/**
 * MCP 服务端口
 *
 * 独立成轻量模块：端口被服务端（监听）与客户端（外部 AI 工具接入）共用，
 * 而服务端 mcp-server 的模块链含 electron 顶层副作用，客户端需要在单元测试中
 * 动态导入，故端口单独放置，避免把整条链拖进来。
 */

import { resolveLocalPort } from '../utils/local-port'

/** MCP 服务端口（打包 43111 / 开发 43211；与开发 HTTP API 43110 区分，打包后也启动） */
export const MCP_PORT = resolveLocalPort(43111)
