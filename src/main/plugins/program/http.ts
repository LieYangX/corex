/**
 * 插件 HTTP 能力（ProgramHttpApi）
 *
 * 从外部插件 SDK 的 request 逻辑提升为程序能力：http / https 按协议自动选择，
 * 超时自动中断，响应体以 Buffer 返回（二进制安全）。http 权限门控由上下文组装控制。
 */

import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type { ProgramHttpApi } from './types'

/** 默认请求超时（毫秒） */
const HTTP_TIMEOUT = 30000

/**
 * 通用 HTTP 请求（http / https 按协议自动选择）
 *
 * @param method 请求方法
 * @param url 请求地址
 * @param options 请求选项
 * @returns 响应（body 为 Buffer，二进制安全）
 */
async function request(
    method: string,
    url: string,
    options: { headers?: Record<string, string>; body?: Buffer | string; timeout?: number } = {}
): Promise<{ body: Buffer; statusCode: number; headers: Record<string, unknown> }> {
    const parsed = new URL(url)
    const transport = parsed.protocol === 'https:' ? httpsRequest : httpRequest
    const timeout = options.timeout ?? HTTP_TIMEOUT
    const headers: Record<string, string> = { ...(options.headers ?? {}) }
    let body: Buffer | undefined
    if (options.body !== undefined) {
        body = typeof options.body === 'string' ? Buffer.from(options.body, 'utf-8') : options.body
        if (!headers['Content-Type']) {
            headers['Content-Type'] = 'application/json;charset=UTF-8'
        }
        headers['Content-Length'] = String(body.length)
    } else if (method === 'POST') {
        // 兼容无请求体的 POST 接口
        headers['Content-Length'] = '0'
    }
    return await new Promise((resolve, reject) => {
        let settled = false
        const req = transport(
            {
                hostname: parsed.hostname,
                port: parsed.port,
                path: parsed.pathname + parsed.search,
                method,
                timeout,
                headers
            },
            (res) => {
                const chunks: Buffer[] = []
                res.on('data', (chunk: Buffer) => {
                    chunks.push(chunk)
                })
                res.on('end', () => {
                    if (settled) {
                        return
                    }
                    settled = true
                    const responseBody = Buffer.concat(chunks)
                    if (res.statusCode && (res.statusCode < 200 || res.statusCode >= 300)) {
                        reject(
                            new Error(
                                `HTTP ${res.statusCode}: ${res.statusMessage}\n${responseBody
                                    .toString('utf-8')
                                    .slice(0, 300)}`
                            )
                        )
                        return
                    }
                    resolve({
                        body: responseBody,
                        statusCode: res.statusCode ?? 0,
                        headers: res.headers as Record<string, unknown>
                    })
                })
            }
        )
        req.on('error', (error) => {
            if (!settled) {
                settled = true
                reject(error)
            }
        })
        req.on('timeout', () => {
            if (!settled) {
                settled = true
                req.destroy()
                reject(new Error('请求超时'))
            }
        })
        req.end(body)
    })
}

/**
 * 解析 JSON 响应体
 *
 * @param body 响应体
 * @returns 解析后的 JSON
 * @throws JSON 解析失败时抛出异常
 */
function parseJson(body: Buffer): unknown {
    try {
        return JSON.parse(body.toString('utf-8')) as unknown
    } catch (error) {
        throw new Error(
            `JSON 解析失败: ${error instanceof Error ? error.message : String(error)}\n原始内容: ${body
                .toString('utf-8')
                .slice(0, 300)}`
        )
    }
}

/**
 * 创建 HTTP 能力
 *
 * @returns HTTP 能力
 */
export function createHttpApi(): ProgramHttpApi {
    return {
        request,
        get: (url, options) => request('GET', url, options).then((res) => res.body),
        getJson: async (url, options) =>
            parseJson(await request('GET', url, options).then((res) => res.body)),
        post: (url, options) => request('POST', url, options).then((res) => res.body),
        postJson: async (url, options) =>
            parseJson(await request('POST', url, options).then((res) => res.body))
    }
}
