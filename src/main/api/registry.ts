/**
 * 公共 API 注册表（双传输适配层）
 *
 * 后端接口在这里登记一次，IPC 与 HTTP 两种传输方式自动接入，
 * 新增接口只需实现 handler，无需分别维护 IPC 处理器和 HTTP 路由。
 */

import { validate, type Schema } from '@shared/validate'

/** 归一化的请求对象，IPC 与 HTTP 以相同结构交给 handler */
export interface ApiRequest {
    /** 路径参数（HTTP 从 URL 解析；IPC 由渲染层显式携带） */
    params: Record<string, string>
    /** 请求体（HTTP body / IPC 载荷），已通过 schema 校验 */
    body: unknown
}

/** 后端接口定义 */
export interface ApiDefinition {
    /** IPC 频道名，同时作为接口唯一标识 */
    channel: string
    /** HTTP 方法 */
    httpMethod: 'GET' | 'POST' | 'PUT' | 'DELETE'
    /** HTTP 路径，支持 :param 占位 */
    httpPath: string
    /** 请求体校验 schema（可选，有则自动校验） */
    schema?: Schema
    /** 业务处理：IPC 与 HTTP 共用同一实现 */
    handler: (request: ApiRequest) => unknown | Promise<unknown>
}

/** 全局接口注册表 */
const apiRegistry: ApiDefinition[] = []

/**
 * 登记一个后端接口
 *
 * @param api 接口定义
 * @returns 登记后的接口定义
 */
export function defineApi(api: ApiDefinition): ApiDefinition {
    apiRegistry.push(api)
    return api
}

/**
 * 获取全部已登记接口
 *
 * @returns 接口定义列表
 */
export function getApiRegistry(): ApiDefinition[] {
    return apiRegistry
}

/**
 * 归一化并校验请求体（IPC 与 HTTP 两条传输共用，保证调用语义完全一致）
 *
 * 未传请求体时按空对象校验：字段全可选的接口（如缺省 zipPath 由主进程弹选择框）
 * 应当允许无参调用，仅当真正缺少必填字段时才被拦截。
 *
 * @param body 原始请求体
 * @param schema 校验规则（接口未声明时不校验，原样透传）
 * @returns 校验通过的请求体
 * @throws 校验失败时抛出带中文提示的异常
 */
export function normalizeRequestBody(body: unknown, schema?: Schema): unknown {
    if (!schema) {
        return body
    }
    return validate(body ?? {}, schema)
}
