/**
 * 本地服务端口推导
 *
 * 开发环境与打包版可以同时运行（两者 userData 已分离，见 app/bootstrap），
 * 固定端口若共用会让后启动的一方监听失败（EADDRINUSE），
 * 因此开发环境的本地服务端口整体后移，与打包版错开。
 *
 * 打包环境端口保持不变（外部 AI 工具 / 外部程序已按这些端口配置接入）。
 */

import { app } from 'electron'

/** 开发环境端口偏移量（打包端口 + 该偏移 = 开发端口） */
const DEV_PORT_OFFSET = 100

/**
 * 推导本地服务的实际监听端口
 *
 * 端口常量在模块顶层求值，而单元测试直接加载这些模块时并无 Electron 运行时
 * （`electron` 包在非 Electron 进程中只导出二进制路径，`app` 为 undefined），
 * 故取不到运行环境时按打包端口处理，保证模块可独立加载。
 *
 * @param basePort 打包环境使用的端口
 * @returns 实际端口（开发环境为 basePort + 100）
 */
export function resolveLocalPort(basePort: number): number {
    const packaged = (app as { isPackaged?: boolean } | undefined)?.isPackaged
    return packaged === false ? basePort + DEV_PORT_OFFSET : basePort
}
