/**
 * MCP 文件路径锚定（兼容入口）
 *
 * 锚定规则已下沉到主进程共享层 src/main/utils/path-anchor.ts
 * （MCP 工具 / file:// 资源 / corex-file 预览协议三通道共用同一套判定），
 * 本文件保留原导出形态，让既有 MCP 模块 import 路径不变。
 */

export { getAiStagingDir, isAllowedPath, resolveAllowedPath } from '../utils/path-anchor'
