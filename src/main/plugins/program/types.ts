/**
 * 插件程序能力面（Program API）命名空间类型定义
 *
 * 插件默认拥有全部程序能力，通过 PluginContext（types.ts 聚合定义）统一访问：
 * - api：业务接口动态代理（注册表 defineApi 登记的接口自动可用）
 * - fs / http / config / db：系统能力，按已确认授权（approved）挂载，未授权命名空间为 undefined
 * - log / ui / env：基础能力恒挂载
 * - run：运行数据袋（flow 插件场景为真实数据袋，operation 场景为独立执行数据袋）
 */

import type { PluginPermission } from '@shared/types'

/** 程序业务接口代理（恒开放，动态代理 API 注册表） */
export interface ProgramApiProxy {
    /**
     * 调用程序业务接口
     *
     * 注册表新增接口后插件自动可用，入参复用接口声明的 schema 校验。
     *
     * @param channel 接口频道（如 'flow.list' / 'task.get'）
     * @param payload 调用载荷（params 路径参数 / body 请求体）
     * @returns 接口返回
     * @throws PluginError 接口不存在 / 校验失败 / 调用失败时抛出
     */
    call(
        channel: string,
        payload?: { params?: Record<string, string>; body?: unknown }
    ): Promise<unknown>
    /**
     * 命名空间便捷调用（ns('flow').list() 等价于 call('flow.list')）
     *
     * @param namespace 接口命名空间
     * @returns 命名空间代理对象
     */
    ns<T = Record<string, (payload?: unknown) => Promise<unknown>>>(namespace: string): T
    /** 列出全部可用接口（供插件运行时自省） */
    listChannels(): Array<{ channel: string; httpMethod: string; httpPath: string }>
}

/** 文件能力（数据目录内受限，方法级权限检查） */
export interface ProgramFsApi {
    /** 读取文本文件（fs:read） */
    readText(relPath: string): string
    /** 读取 JSON 文件（fs:read） */
    readJson(relPath: string): unknown
    /** 判断文件或目录是否存在（fs:read） */
    exists(relPath: string): boolean
    /** 列出目录条目名（fs:read） */
    readdir(relPath: string): string[]
    /** 获取文件或目录信息（fs:read） */
    stat(relPath: string): { size: number; isDir: boolean; mtimeMs: number }
    /** 写入文本文件（fs:write） */
    writeText(relPath: string, content: string): void
    /** 写入 JSON 文件（fs:write） */
    writeJson(relPath: string, value: unknown): void
    /** 创建目录（fs:write，多级自动创建） */
    mkdir(relPath: string): void
    /** 移动 / 重命名文件或目录（fs:write，目录连同子项一并移动） */
    move(relFrom: string, relTo: string): void
    /** 复制文件或目录（fs:write，目录连同子项一并复制） */
    copy(relFrom: string, relTo: string): void
    /** 删除文件或目录（fs:delete） */
    remove(relPath: string): void
    /** 在系统文件管理器中打开目录（fs:read + system） */
    openDir(relPath: string): void
}

/** HTTP 能力（fs 外的外部请求，http 权限门控） */
export interface ProgramHttpApi {
    /**
     * 通用 HTTP 请求（http / https 按协议自动选择）
     *
     * @param method 请求方法
     * @param url 请求地址
     * @param options 请求选项（headers / body / timeout）
     * @returns 响应（body 为 Buffer，二进制安全）
     */
    request(
        method: string,
        url: string,
        options?: {
            headers?: Record<string, string>
            body?: Buffer | string
            timeout?: number
        }
    ): Promise<{ body: Buffer; statusCode: number; headers: Record<string, unknown> }>
    /** GET 请求返回 Buffer */
    get(url: string, options?: Parameters<ProgramHttpApi['request']>[2]): Promise<Buffer>
    /** GET 请求并解析 JSON */
    getJson(url: string, options?: Parameters<ProgramHttpApi['request']>[2]): Promise<unknown>
    /** POST 请求返回 Buffer */
    post(url: string, options?: Parameters<ProgramHttpApi['request']>[2]): Promise<Buffer>
    /** POST 请求并解析 JSON */
    postJson(url: string, options?: Parameters<ProgramHttpApi['request']>[2]): Promise<unknown>
}

/** 程序设置能力（config 权限门控，白名单键） */
export interface ProgramConfigApi {
    /** 读取全部程序设置（深拷贝，config 权限） */
    get(): unknown
    /** 读取单个设置键（config 权限） */
    getKey(key: string): unknown
    /** 写入设置键（仅白名单简单键：autoSave / editorFontSize / showHiddenFiles / kbAutoMaintain） */
    set(key: string, value: unknown): void
    /** 文件管理根目录绝对路径 */
    getFileRoot(): string
}

/** 数据库能力（db:read / db:write 权限门控，SQL 守卫） */
export interface ProgramDbApi {
    /**
     * 只读查询（db:read，仅单条 SELECT，参数化必填）
     *
     * @param sql SQL 语句（SELECT）
     * @param params 绑定参数
     * @returns 查询结果行
     */
    query<T = Record<string, unknown>>(sql: string, params?: unknown[]): T[]
    /**
     * 数据变更（db:write，仅单条 INSERT / UPDATE / DELETE，禁 DDL 与多语句）
     *
     * @param sql SQL 语句
     * @param params 绑定参数
     * @returns 变更行数
     */
    execute(sql: string, params?: unknown[]): { changes: number }
}

/** UI 能力（恒挂载，低危） */
export interface ProgramUiApi {
    /** 弹出全局 Toast 通知 */
    notify(message: string, type?: 'info' | 'success' | 'warn' | 'error'): void
}

/** 环境信息（只读恒挂载） */
export interface ProgramEnvApi {
    /** 程序版本 */
    appVersion: string
    /** 平台（win32 / darwin / linux） */
    platform: string
    /** CPU 架构 */
    arch: string
    /** 是否开发模式 */
    isDev: boolean
    /** 关键路径 */
    paths: {
        /** 程序数据目录 */
        appData: string
        /** 用户数据目录 */
        userData: string
        /** 文件管理根目录 */
        fileRoot: string
    }
}

/** 已授权权限集合（空集合表示未授权任何能力） */
export type ApprovedPermissions = ReadonlySet<PluginPermission>
