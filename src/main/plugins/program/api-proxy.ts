/**
 * 程序业务接口代理
 *
 * 动态代理 API 注册表：插件调用程序业务接口与渲染层走同一套 handler，
 * 入参复用接口声明的 schema 校验，新增接口插件自动可用（无需改插件系统）。
 */

import { getApiRegistry } from '../../api/registry'
import { validate } from '@shared/validate'
import { PluginError } from '../plugin-error'
import type { ProgramApiProxy } from './types'

/**
 * 创建业务接口代理
 *
 * @returns 接口代理
 */
export function createApiProxy(): ProgramApiProxy {
    const proxy: ProgramApiProxy = {
        async call(channel, payload) {
            const def = getApiRegistry().find((item) => item.channel === channel)
            if (!def) {
                throw new PluginError(`程序接口不存在：${channel}`, 'API_NOT_FOUND', channel)
            }
            // 复用接口声明的入参校验（body 为 undefined 时跳过，接口自行兜底）
            if (def.schema && payload?.body !== undefined) {
                try {
                    validate(payload.body, def.schema)
                } catch (error) {
                    throw new PluginError(
                        `程序接口 ${channel} 入参校验失败：${messageOf(error)}`,
                        'API_VALIDATE_FAILED',
                        channel
                    )
                }
            }
            try {
                // handler 可能同步返回，统一按 Promise 处理
                return await Promise.resolve(
                    def.handler({ params: payload?.params ?? {}, body: payload?.body })
                )
            } catch (error) {
                throw new PluginError(
                    `程序接口 ${channel} 调用失败：${messageOf(error)}`,
                    'API_CALL_FAILED',
                    channel
                )
            }
        },
        ns(namespace) {
            // 命名空间代理：ns('flow').list() 等价于 call('flow.list')
            return new Proxy(
                {},
                {
                    get: (_target, method) => {
                        if (typeof method !== 'string') {
                            return undefined
                        }
                        return (payload?: { params?: Record<string, string>; body?: unknown }) =>
                            proxy.call(`${namespace}.${method}`, payload)
                    }
                }
            ) as never
        },
        listChannels() {
            return getApiRegistry().map((item) => ({
                channel: item.channel,
                httpMethod: item.httpMethod,
                httpPath: item.httpPath
            }))
        }
    }
    return proxy
}

/**
 * 提取异常信息
 *
 * @param error 异常
 * @returns 异常信息字符串
 */
function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}
